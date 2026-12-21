import {RELEASE_CHECK_PREFIX} from "@mapae/shared/marketplace";
import {object} from "../../lib/siwe-session";
import type {MarketDb} from "../passkey-api";
import type {Service} from "../service";
import {cachedSnapshot, snapshot} from "./snapshot";
import {SOURCES} from "./topics";

const DAY = 86_400_000;
type Line = "newTxns" | "opStackNewOperationalTxns" | "activeAccounts";

// Compare exact UTC dates from the same Blockscout stats service. The v2 explorer
// chart has a separate indexing schedule and cannot be used for the subtraction.
export function giwaLine(raw: unknown, id: Line, dates: string[]) {
    if (!object(raw) || !object(raw.info) || raw.info.id !== id || !Array.isArray(raw.chart) || raw.chart.length !== dates.length)
        return null;
    const values = new Map<string, number>();
    for (const row of raw.chart as unknown[]) {
        if (
            !object(row) ||
            typeof row.date !== "string" ||
            row.date_to !== row.date ||
            values.has(row.date) ||
            (row.is_approximate !== undefined && row.is_approximate !== false) ||
            typeof row.value !== "string" ||
            !/^(0|[1-9]\d{0,15})$/.test(row.value)
        )
            return null;
        values.set(row.date, Number(row.value));
    }
    if (dates.some((day) => !values.has(day))) return null;
    const counts = dates.map((day) => values.get(day)!);
    return Number.isSafeInteger(counts.reduce((a, b) => a + b, 0)) ? counts : null;
}

// Direct and scheduled purchases share market_sales. Its unique tx is recorded
// after receipt verification. Like the shop report, group by order date.
export async function dailyPayments(db: MarketDb, end: number, now: number) {
    const start = end - 14 * DAY;
    const {results} = await db
        .prepare(
            `SELECT CAST((created - ?) / 86400000 AS INTEGER) AS bucket, count(*) AS n
           FROM market_sales
          WHERE created >= ? AND created < ? AND tx IS NOT NULL
            AND confirmed >= created AND confirmed <= ? AND slug NOT GLOB ?
          GROUP BY bucket`,
        )
        .bind(start, start, end, now, RELEASE_CHECK_PREFIX + "*")
        .all<{bucket: number; n: number}>();
    const counts = Array<number>(14).fill(0);
    for (const {bucket, n} of results) counts[bucket] = n;
    return counts;
}

export async function readGiwaWeek(url: URL, fetcher: Service["fetcher"], now: number, db?: MarketDb, cache?: Cache) {
    const end = Math.floor(now / DAY) * DAY;
    const dates = Array.from({length: 14}, (_, i) => new Date(end - (14 - i) * DAY).toISOString().slice(0, 10));
    const key = "giwa/" + dates[13] + "/";
    function line(id: Line) {
        const source =
            SOURCES.explorer + "/stats-service/api/v1/lines/" + id + "?from=" + dates[0] + "&to=" + dates[13] + "&resolution=DAY";
        return snapshot(url, fetcher, now, cache, key + id, source, 3600, 64 * 1024, (body) => giwaLine(JSON.parse(body), id, dates));
    }
    const [total, operational, accounts, sales] = await Promise.all([
        line("newTxns"),
        line("opStackNewOperationalTxns"),
        line("activeAccounts"),
        db ? cachedSnapshot(url, now, cache, key + "payments", 300, () => dailyPayments(db, end, now)) : null,
    ]);
    // An empty local sales ledger must never trigger delivery during a publisher outage.
    if (!total && !accounts) return null;
    const system =
        total && operational && operational.value.every((n, i) => n <= total.value[i]!)
            ? total.value.map((n, i) => n - operational.value[i]!)
            : null;
    const active = total && accounts?.value.some((n, i) => n > total.value[i]!) ? null : accounts?.value;
    const days = dates.map((day, i) => ({
        day,
        count: total?.value[i] ?? null,
        system: system?.[i] ?? null,
        active: active?.[i] ?? null,
        payments: sales?.value[i] ?? null,
    }));
    const checked = Math.min(...[total, operational, accounts, sales].map((s) => s?.checked ?? now));
    return {checked, value: {days}};
}
