import {
    inspectPayload,
    outputTerms,
    PAYLOAD_CHECKS,
    usablePayload,
    type OutputTerms,
    type Payload,
    type PayloadCheck,
} from "@mapae/shared/delivery";
import {fromTokenAmount, GIWA_SEPOLIA_CAIP2, MOCK_USDC} from "@mapae/shared";
import {formatListingPrice} from "@mapae/shared/marketplace";
import {isHash, type Hex} from "viem";
import {productRef, record, ticketCode, type ProductRef} from "../checkout";
import type {Result} from "../tasks/model";
import type {Settlement} from "./evidence";

export type OrderItem = ProductRef & {
    tx: Hex;
    source: "checkout" | "task";
    price: number;
    created: number;
};
export type ListedOrder = OrderItem & {
    shop: string | null;
    name: string | null;
    progress: "received" | "requested" | "replied" | "open";
};
export type Review = PayloadCheck | "ticket" | "wrong_ticket" | "mismatch" | "unreadable";
export const REVIEWS = [...PAYLOAD_CHECKS, "ticket", "wrong_ticket", "mismatch", "unreadable"] as const;
export type OrderEvent = {revision: number; action: "request" | "reply" | "restore" | "receive"; at: number; reason: Review};
export type OrderObservation = {
    tx: Hex;
    proof: Settlement["state"];
    settledAt: number | null;
    http: number | null;
    respondedAt: number | null;
    responded: boolean;
    storage: "full" | "partial" | "none" | "unknown" | "unreadable";
    check: Review;
    requested: number | null;
    replied: number | null;
    received: number | null;
};
export type CheckedOrder = OrderItem &
    OrderObservation &
    OutputTerms & {
        kind: "hosted" | "external" | "unknown";
        revision: number;
        history: OrderEvent[];
        result?: Result;
    };
export type OpenRequest = OrderItem & OutputTerms & {requested: number; revision: number; reason: Review};
export const accepts = (check: Review) => check === "ticket" || check === "complete" || check === "review";

export function inspectResult(
    body: Payload | null,
    order: ProductRef & {price: number; tx: string; payer?: string; pay_to?: string},
    hosted: boolean,
    terms?: Partial<OutputTerms>,
    settledAt?: number | null,
): Review {
    const check = inspectPayload(body, terms?.required, terms?.timing, settledAt);
    if (!hosted || !usablePayload(check)) return check;
    if (!body?.text || !ticketCode(body.text, order, order.tx)) return "wrong_ticket";
    const {ticket, receipt} = JSON.parse(body.text);
    if (
        ticket.amount !== formatListingPrice(BigInt(order.price)) + " " + MOCK_USDC.symbol ||
        (ticket.status !== undefined && ticket.status !== "paid")
    )
        return "wrong_ticket";
    const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
    if (
        receipt !== undefined &&
        (!record(receipt) ||
            receipt.method !== "erc7710" ||
            receipt.network !== GIWA_SEPOLIA_CAIP2 ||
            !same(receipt.transaction, order.tx) ||
            !same(receipt.asset, MOCK_USDC.address) ||
            receipt.amount !== fromTokenAmount(BigInt(order.price)) ||
            (order.payer && !same(receipt.payer, order.payer)) ||
            (order.pay_to && !same(receipt.payTo, order.pay_to)))
    )
        return "mismatch";
    return "ticket";
}

function orderItem(v: unknown): v is OrderItem & Record<string, unknown> {
    return (
        record(v) &&
        !!productRef(v) &&
        typeof v.tx === "string" &&
        isHash(v.tx) &&
        Number.isSafeInteger(v.price) &&
        Number(v.price) > 0 &&
        Number.isSafeInteger(v.created) &&
        (v.source === "checkout" || v.source === "task")
    );
}
const date = (v: unknown) => v === null || Number.isSafeInteger(v);
export function openRequest(v: unknown): v is OpenRequest {
    return (
        orderItem(v) &&
        Number.isSafeInteger(v.revision) &&
        Number.isSafeInteger(v.requested) &&
        REVIEWS.some((r) => r === v.reason) &&
        Array.isArray(v.required) &&
        !!outputTerms(v)
    );
}
export function parsePage(v: unknown): {orders: ListedOrder[]; pending: boolean; more: boolean} {
    const title = (x: unknown) => x === null || (typeof x === "string" && x.length <= 400);
    if (
        !record(v) ||
        typeof v.pending !== "boolean" ||
        !Array.isArray(v.orders) ||
        v.orders.length > 12 ||
        !v.orders.every(
            (row) =>
                orderItem(row) &&
                title(row.shop) &&
                title(row.name) &&
                ["requested", "received", "replied", "open"].some((p) => p === row.progress),
        ) ||
        typeof v.more !== "boolean"
    )
        throw new Error("invalid_orders");
    return {orders: v.orders, pending: v.pending, more: v.more};
}
export function observation(v: unknown, tx: string): v is OrderObservation {
    return (
        record(v) &&
        v.tx === tx &&
        isHash(tx) &&
        typeof v.responded === "boolean" &&
        ["matched", "ambiguous", "mismatch", "unavailable", "unconfirmed"].some((x) => x === v.proof) &&
        ["full", "partial", "none", "unknown", "unreadable"].some((x) => x === v.storage) &&
        REVIEWS.some((r) => r === v.check) &&
        [v.requested, v.replied, v.received, v.settledAt, v.respondedAt, v.http].every(date)
    );
}
function validChecked(v: unknown, tx: string): v is CheckedOrder {
    if (
        !orderItem(v) ||
        !observation(v, tx) ||
        !Number.isSafeInteger(v.revision) ||
        !["hosted", "external", "unknown"].some((x) => x === v.kind) ||
        !Array.isArray(v.history) ||
        v.history.length > 12 ||
        !v.history.every(
            (e) =>
                record(e) &&
                Number.isSafeInteger(e.at) &&
                Number.isSafeInteger(e.revision) &&
                REVIEWS.some((r) => r === e.reason) &&
                ["request", "reply", "restore", "receive"].some((a) => a === e.action),
        ) ||
        !Array.isArray(v.required)
    )
        return false;
    const terms = outputTerms(v);
    if (!terms) return false;
    const check = v.check;
    if (v.result === undefined) return !accepts(check);
    const r = v.result;
    if (
        v.proof !== "matched" ||
        v.storage !== "full" ||
        !accepts(check) ||
        !record(r) ||
        typeof r.text !== "string" ||
        (r.truncated !== undefined && r.truncated !== false) ||
        (r.invalid !== undefined && r.invalid !== false) ||
        (r.analysis !== undefined && typeof r.analysis !== "string") ||
        (r.analysisUnavailable !== undefined && typeof r.analysisUnavailable !== "boolean")
    )
        return false;
    return inspectResult({text: r.text}, v, v.kind === "hosted", terms, v.settledAt) === check;
}
export function parseChecked(v: unknown, tx: string): CheckedOrder {
    if (!validChecked(v, tx)) throw new Error("invalid_order");
    return v;
}
