import {isHash} from "viem";
import {parseFields, type InputName} from "./inputs";
import {STORED_NAME} from "./contract";
import {record} from "./checkout";

export type SalesReport = {
    calls: number;
    delivered: number;
    orders: number;
    amount: number;
    buyers: number;
    repeat: number;
    items: {slug: string; item: string; calls: number; orders: number; amount: number}[];
    recent: {slug: string; item: string; price: number; created: number; tx: string | null; delivered: number}[];
    daily: {day: number; orders: number; amount: number}[];
    inputs: {slug: string; item: string; url: string; fields: InputName[]}[];
};

export function parseReport(r: unknown): SalesReport {
    const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
    const key = (v: unknown) => typeof v === "string" && STORED_NAME.test(v);
    const row = (v: unknown) => record(v) && key(v.slug) && key(v.item);
    if (
        !record(r) ||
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
            (v) => row(v) && [v.created, v.price, v.delivered].every(count) && (v.tx === null || (typeof v.tx === "string" && isHash(v.tx))),
        ) ||
        !Array.isArray(r.inputs) ||
        !r.inputs.every((v) => row(v) && typeof v.url === "string" && parseFields(v.fields))
    )
        throw new Error("invalid_report");
    return r as SalesReport;
}

export function ordersCsv(report: SalesReport): string {
    const rows = report.recent.map((r) => [new Date(r.created).toISOString(), r.slug, r.item, r.price, r.delivered, r.tx ?? ""].join(","));
    return ["time_utc,shop,item,price_base_units,delivered,settled_transaction", ...rows].join("\r\n");
}
