import {isHash} from "viem";
import {outputTerms, type OutputTerms} from "@mapae/shared/delivery";
import {parseFields, type InputName} from "./inputs";
import {STORED_NAME} from "./contract";
import {record} from "./checkout";
import {openRequest, type OpenRequest} from "./orders/model";

export type SalesReport = {
    requests: OpenRequest[];
    calls: number;
    delivered: number;
    orders: number;
    amount: number;
    buyers: number;
    repeat: number;
    items: {slug: string; item: string; calls: number; orders: number; amount: number}[];
    recent: {
        slug: string;
        item: string;
        price: number;
        created: number;
        tx: string | null;
        delivered: number;
        http: number | null;
        respondedAt: number | null;
        requested: number | null;
        replied: number | null;
        received: number | null;
    }[];
    daily: {day: number; orders: number; amount: number}[];
    inputs: ({slug: string; item: string; url: string; fields: InputName[]} & OutputTerms)[];
};

export function parseReport(r: unknown): SalesReport {
    const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
    const key = (v: unknown) => typeof v === "string" && STORED_NAME.test(v);
    const row = (v: unknown) => record(v) && key(v.slug) && key(v.item);
    const time = (v: unknown) => v === null || count(v);
    if (
        !record(r) ||
        !Array.isArray(r.requests) ||
        r.requests.length > 100 ||
        !r.requests.every(openRequest) ||
        ![r.calls, r.delivered, r.orders, r.amount, r.buyers, r.repeat].every(count) ||
        !Array.isArray(r.items) ||
        r.items.length > 100 ||
        !r.items.every((v) => row(v) && [v.calls, v.orders, v.amount].every(count)) ||
        !Array.isArray(r.daily) ||
        r.daily.length > 90 ||
        !r.daily.every((v) => record(v) && [v.day, v.orders, v.amount].every(count)) ||
        !Array.isArray(r.recent) ||
        r.recent.length > 100 ||
        !r.recent.every(
            (v) =>
                row(v) &&
                [v.created, v.price, v.delivered].every(count) &&
                [v.requested, v.replied, v.received, v.http, v.respondedAt].every(time) &&
                (v.tx === null || (typeof v.tx === "string" && isHash(v.tx))),
        ) ||
        !Array.isArray(r.inputs) ||
        !r.inputs.every((v) => row(v) && typeof v.url === "string" && parseFields(v.fields) && Array.isArray(v.required) && outputTerms(v))
    )
        throw new Error("invalid_report");
    return r as SalesReport;
}

export function ordersCsv(report: SalesReport): string {
    const time = (ms: number | null) => (ms === null ? "" : new Date(ms).toISOString());
    const rows = report.recent.map((r) =>
        [
            time(r.created),
            r.slug,
            r.item,
            r.price,
            r.delivered,
            r.tx ?? "",
            r.http ?? "",
            time(r.respondedAt),
            time(r.requested),
            time(r.replied),
            time(r.received),
        ].join(","),
    );
    return [
        "time_utc,shop,item,price_base_units,http_success,settled_transaction,http_status,response_utc,open_request_utc,redelivered_utc,received_utc",
        ...rows,
    ].join("\r\n");
}
