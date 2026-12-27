import type {giwaExplorerLines} from "@mapae/shared/briefing";
import {RELEASE_CHECK_PREFIX} from "@mapae/shared/marketplace";
import {object} from "../../lib/siwe-session";
import type {MarketDb} from "../passkey-api";
import type {Service} from "../service";
import {cachedSnapshot, snapshot} from "./snapshot";
import {SOURCES} from "./topics";

const DAY = 86_400_000;
type Line = (typeof giwaExplorerLines)[number];

// Compare exact UTC dates from the same Blockscout stats service. The v2 explorer
// chart has a separate indexing schedule and cannot be used for the subtraction.
// Only the newest day may still be unpublished. Never use its provisional value.
export function giwaLine(raw: unknown, id: Line, dates: string[]) {
    if (!object(raw) || !object(raw.info) || raw.info.id !== id || !Array.isArray(raw.chart) || raw.chart.length > dates.length)
        return null;
    const values = new Map<string, number | null>();
    for (const row of raw.chart as unknown[]) {
        if (
            !object(row) ||
            typeof row.date !== "string" ||
            row.date_to !== row.date ||
            !dates.includes(row.date) ||
            values.has(row.date) ||
            (row.is_approximate !== undefined && typeof row.is_approximate !== "boolean") ||
            (row.is_approximate === true && row.date !== dates.at(-1)) ||
            typeof row.value !== "string" ||
            !/^(0|[1-9]\d{0,15})$/.test(row.value)
        )
            return null;
        values.set(row.date, row.is_approximate ? null : Number(row.value));
    }
    if (dates.slice(0, -1).some((day) => !values.has(day))) return null;
    const counts = dates.map((day) => values.get(day) ?? null);
    return Number.isSafeInteger(counts.reduce<number>((a, b) => a + (b ?? 0), 0)) ? counts : null;
}

// Keep malformed publisher data distinct from transport failures and a pending close.
type Series = (number | null)[] | "rejected";
const lineLifetime = (values: Series) => (values === "rejected" ? 30 : values.at(-1) === null ? 300 : 3600);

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
        return snapshot<Series>(url, fetcher, now, cache, key + id, source, lineLifetime, 64 * 1024, (body) => {
            try {
                return giwaLine(JSON.parse(body), id, dates) ?? "rejected";
            } catch {
                return "rejected";
            }
        });
    }
    const [total, operational, accounts, sales] = await Promise.all([
        line("newTxns"),
        line("opStackNewOperationalTxns"),
        line("activeAccounts"),
        db ? cachedSnapshot(url, now, cache, key + "payments", 300, () => dailyPayments(db, end, now)) : null,
    ]);
    const rejected: Line[] = [];
    function verified(id: Line, values?: Series, totals?: (number | null)[]) {
        if (values === "rejected" || values?.some((n, i) => n !== null && totals?.[i] != null && n > totals[i])) {
            rejected.push(id);
            return undefined;
        }
        return values;
    }
    const counts = verified("newTxns", total?.value);
    const operations = verified("opStackNewOperationalTxns", operational?.value, counts);
    const active = verified("activeAccounts", accounts?.value, counts);
    // An empty local sales ledger must never trigger delivery during a publisher outage.
    if (!counts && !active) return null;
    const days = dates.map((day, i) => {
        const count = counts?.[i] ?? null;
        const nonL1 = operations?.[i];
        return {
            day,
            count,
            system: count !== null && nonL1 != null ? count - nonL1 : null,
            active: active?.[i] ?? null,
            payments: sales?.value[i] ?? null,
        };
    });
    const checked = Math.min(...[total, operational, accounts, sales].map((s) => s?.checked ?? now));
    return {checked, value: {days, ...(rejected.length > 0 && {rejected})}};
}
