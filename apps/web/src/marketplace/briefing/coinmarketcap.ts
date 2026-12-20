import {z} from "zod";
import {object} from "../../lib/siwe-session";
import {boundedJson, type Service} from "../service";
import {SENTIMENT} from "./topics";
import {COINS, QUOTE_TTL, symbols, type Market} from "./watch";

const MINUTE = 60_000;
const DAY = 86_400_000;
const routes = {
    quotes: "cryptocurrency/quotes/latest?id=" + Object.values(COINS).join(",") + "&convert=USD&aux=cmc_rank&skip_invalid=true",
    mood: "fear-and-greed/latest",
    week: "fear-and-greed/historical?limit=7",
};
export type Metric = keyof typeof routes;

export async function fetchMetric(metric: Metric, fetcher: Service["fetcher"], key: string | undefined, local: boolean) {
    if (!local && !key) return null;
    const base = local ? "https://pro-api.coinmarketcap.com/public-api/v3/" : "https://pro-api.coinmarketcap.com/v3/";
    const response = await fetcher(base + routes[metric], {
        method: "GET",
        headers: local ? undefined : {"X-CMC_PRO_API_KEY": key!},
        redirect: "manual",
        signal: AbortSignal.timeout(5500),
    });
    if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
        await response.body?.cancel();
        return null;
    }
    return boundedJson(response, metric === "quotes" ? 65536 : 8192);
}

const timestamp = z.iso.datetime().transform(Date.parse);
const status = z.object({timestamp, error_code: z.union([z.literal(0), z.literal("0")])});
const change = z.number().min(-100).max(100_000);
// The V3 quote array has one entry per conversion currency. Only USD is requested.
const currency = z.object({
    id: z.literal(2781),
    symbol: z.literal("USD"),
    price: z.number().positive().max(1e14),
    percent_change_1h: change,
    percent_change_24h: change,
    last_updated: timestamp,
});

function reportTime(raw: unknown, now: number) {
    if (!object(raw)) return null;
    const parsed = status.safeParse(raw.status);
    if (!parsed.success) return null;
    const at = parsed.data.timestamp;
    return at >= now - QUOTE_TTL && at <= now + MINUTE ? at : null;
}

export function quotes(raw: unknown, now: number): Market | null {
    const at = reportTime(raw, now);
    if (!at || !object(raw) || !Array.isArray(raw.data)) return null;
    const rows: unknown[] = raw.data;
    const coins: Market["coins"] = {};
    for (const symbol of symbols) {
        const matches = rows.filter((row) => object(row) && row.id === COINS[symbol]);
        const item = matches[0];
        if (
            matches.length !== 1 ||
            !object(item) ||
            item.symbol !== symbol ||
            !Array.isArray(item.quote) ||
            item.quote.length !== 1
        )
            continue;
        const result = currency.safeParse(item.quote[0]);
        if (!result.success) continue;
        const q = result.data;
        if (q.last_updated < now - QUOTE_TTL || q.last_updated > Math.min(now, at) + MINUTE) continue;
        coins[symbol] = {
            at: q.last_updated,
            usd: q.price,
            hour: q.percent_change_1h,
            day: q.percent_change_24h,
            check: {status: "unavailable"},
        };
    }
    return Object.keys(coins).length ? {at, coins} : null;
}

const score = z.number().int().min(0).max(100);
const index = z.object({value: score, value_classification: z.string(), update_time: timestamp});
const observation = z.object({timestamp: z.string().regex(/^\d{10}$/), value: score});
export const INDEX_TTL = 90 * MINUTE;

export function sentiment(raw: unknown, now: number) {
    if (!reportTime(raw, now) || !object(raw)) return null;
    const result = index.safeParse(raw.data);
    if (!result.success) return null;
    const {update_time: at, value, value_classification} = result.data;
    const label = SENTIMENT.find((s) => s.toLowerCase() === value_classification.toLowerCase());
    if (!label || at > now + MINUTE || at < now - INDEX_TTL) return null;
    return {at, score: value, label};
}

/** UTC daily observations are a separate series. Never append a live intraday value as a daily close. */
export function history(raw: unknown, now: number) {
    if (!reportTime(raw, now) || !object(raw)) return null;
    const result = z.array(observation).length(7).safeParse(raw.data);
    if (!result.success) return null;
    const rows = result.data;
    const through = Number(rows[0]!.timestamp) * 1000;
    if (through % DAY !== 0 || through > now || through < now - 2 * DAY) return null;
    if (!rows.every((row, i) => through - Number(row.timestamp) * 1000 === i * DAY)) return null;
    return {through, week: rows.reverse().map((row) => row.value)};
}
