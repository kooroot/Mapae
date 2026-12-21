import {MAPAE_INTERVAL} from "@mapae/shared/briefing";
import type {MarketDb} from "../passkey-api";
import type {Service} from "../service";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LEASE = 15_000;
const intervals = {
    upbit: MINUTE,
    quotes: 5 * MINUTE,
    mood: 30 * MINUTE,
    week: DAY,
    upbitBTC: DAY,
    upbitETH: DAY,
    reference: MINUTE,
    history: DAY,
    fx: 60 * MINUTE,
    coinmarketcap: MAPAE_INTERVAL,
    coingecko: MAPAE_INTERVAL,
    bitstamp: MAPAE_INTERVAL,
    binance: MAPAE_INTERVAL,
    kraken: MAPAE_INTERVAL,
    hyperliquid: MAPAE_INTERVAL,
};
type Series = keyof typeof intervals;
const extraPerDay: Partial<Record<Series, number>> = {quotes: 2, mood: 2, week: 12, upbitBTC: 12, upbitETH: 12, history: 12, fx: 4};
type Row = {metric: Series; checked: number; next_at: number; retries: number; sample: string | null};
type Fetch = Service["fetcher"];
type Sample<T> = {checked: number; value: T} | null;

function retryAfter(header: string | null, now: number) {
    if (!header) return 0;
    const at = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
    return Number.isSafeInteger(at) && at > now ? at : 0;
}

// One budget per feed across pages, Workers and scheduled jobs. Normal reads use UTC
// boundaries. A transient failure may retry earlier, but never before Retry-After.
export async function marketReader(
    db: MarketDb,
    fetcher: Fetch,
    now: number,
    table: "market_brief_sources" | "market_brief_index" | "market_brief_venues" = "market_brief_sources",
) {
    const rows = (await db.prepare(`SELECT * FROM ${table}`).all<Row>()).results;
    return async function shared<T>(metric: Series, collect: (read: Fetch) => Promise<T | null>): Promise<Sample<T>> {
        const row = rows.find((r) => r.metric === metric);
        if (!row || row.next_at <= now) {
            const interval = intervals[metric];
            const start = now - (now % interval);
            const boundary = start + interval;
            const retries = row && row.checked >= now - (now % DAY) ? row.retries + Number(row.checked >= start) : 0;
            const canRetry = retries < (extraPerDay[metric] ?? 0);
            // A stopped Worker must not lock a series until the next day. A late
            // completion can only write its own reservation.
            const claim = await db
                .prepare(
                    `INSERT INTO ${table}(metric,checked,next_at,retries,sample) VALUES(?,?,?,?,NULL)
                 ON CONFLICT(metric) DO UPDATE SET checked=excluded.checked,next_at=excluded.next_at,
                 retries=excluded.retries,sample=NULL WHERE ${table}.next_at<=excluded.checked
                 RETURNING metric`,
                )
                .bind(metric, now, canRetry ? now + LEASE : Math.max(boundary, now + LEASE), retries)
                .first();
            if (claim) {
                let waitUntil = 0,
                    retryable = false;
                const read: Fetch = async (url, init) => {
                    const response = await fetcher(url, init);
                    // A 200 response can still contain an incomplete or invalid daily series.
                    retryable =
                        response.status === 200 || response.status === 429 || response.status === 408 || response.status >= 500;
                    if (response.status === 429 && table === "market_brief_venues") waitUntil = Math.max(waitUntil, now + interval);
                    if (response.status !== 200)
                        waitUntil = Math.max(waitUntil, retryAfter(response.headers.get("Retry-After"), now));
                    return response;
                };
                const value = await collect(read).catch(() => {
                    retryable = true;
                    return null;
                });
                let next = boundary;
                if (value === null && retryable && canRetry) {
                    const minutes = interval === DAY ? Math.min(2 ** retries, 240) : metric === "quotes" ? 2 : 5;
                    next = Math.min(boundary, now + minutes * MINUTE);
                }
                const committed = await db
                    .prepare(`UPDATE ${table} SET sample=?,next_at=? WHERE metric=? AND checked=? RETURNING metric`)
                    .bind(JSON.stringify(value), Math.max(next, waitUntil), metric, now)
                    .first();
                if (committed) return value === null ? null : {checked: now, value};
            }
        }
        // SQL NULL indicates a racing writer. JSON null is a finished, unavailable observation.
        let current = row;
        for (const delay of [0, 250, 750, 1500, 3000]) {
            if (current && current.next_at > now && current.sample !== null) break;
            if (current && current.sample === null && current.next_at > now && current.checked + LEASE <= now) return null;
            if (delay) await new Promise((done) => setTimeout(done, delay));
            current = (await db.prepare(`SELECT * FROM ${table} WHERE metric=?`).bind(metric).first<Row>()) ?? undefined;
        }
        if (!current || current.next_at <= now || current.sample === null) return null;
        const value = JSON.parse(current.sample) as T | null;
        return value === null ? null : {checked: current.checked, value};
    };
}
