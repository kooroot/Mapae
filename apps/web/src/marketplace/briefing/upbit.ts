import {z} from "zod";
import {object} from "../../lib/siwe-session";
import {boundedJson, type Service} from "../service";
import {krwSymbols, QUOTE_TTL, type KrwMarket} from "./watch";

// Query the public KRW market once. A listing change cannot break all the other pairs.
// https://docs.upbit.com/kr/reference/list-quote-tickers
export const UPBIT_TICKER = "https://api.upbit.com/v1/ticker/all?quote_currencies=KRW";
const price = z.number().positive().max(1e14);
const time = z.number().int().positive();
const ticker = z.object({
    trade_price: price,
    prev_closing_price: price,
    signed_change_rate: z.number().min(-1).max(1000),
    trade_timestamp: time,
    timestamp: time,
    trade_date: z.string().regex(/^\d{8}$/),
});
const day = 86_400_000;
export const closeDay = (at: number) => Math.floor(at / day);
export type RankedTrade = {symbol: string; at: number; close: number; turnover: number};

/** The daily comparator resets at 00:00 UTC (09:00 KST). Never read it as a rolling 24-hour change. */
export function krwMarket(raw: unknown, now: number) {
    if (!Array.isArray(raw)) return null;
    const today = new Date(now).toISOString().slice(0, 10).replaceAll("-", "");
    const coins: KrwMarket["coins"] = {};
    const trades: RankedTrade[] = [];
    const unique = new Map<string, Record<string, unknown> | null>();
    for (const row of raw) {
        if (!object(row) || typeof row.market !== "string" || !/^KRW-[A-Z0-9]{1,16}$/.test(row.market)) continue;
        const symbol = row.market.slice(4);
        unique.set(symbol, unique.has(symbol) ? null : row);
    }
    for (const [symbol, row] of unique) {
        if (!row) continue;
        const parsed = ticker.safeParse(row);
        if (!parsed.success) continue;
        const {
            trade_price: krw,
            trade_timestamp: at,
            prev_closing_price: prior,
            signed_change_rate: rate,
            trade_date,
            timestamp,
        } = parsed.data;
        if (at > timestamp || timestamp > now + 60_000 || at < now - QUOTE_TTL) continue;
        if (trade_date !== today || closeDay(at) !== closeDay(now)) continue;
        // The exchange quotes signed_change_rate as a fraction to ten decimal places.
        if (Math.abs((krw - prior) / prior - rate) > 1e-9) continue;
        const close = Number((rate * 100).toFixed(8));
        // Rankings cover validated KRW pairs. Only supported symbols can become alert rules.
        const supported = krwSymbols.find((s) => s === symbol);
        if (supported) coins[supported] = {at, krw, close};
        const turnover = row.acc_trade_price_24h;
        if (typeof turnover === "number" && turnover >= 1 && turnover <= Number.MAX_SAFE_INTEGER)
            trades.push({symbol, at, close, turnover: Math.round(turnover)});
    }
    return Object.keys(coins).length || trades.length ? {at: now, coins, trades} : null;
}

async function readUpbit(fetcher: Service["fetcher"], url: string, limit: number) {
    const response = await fetcher(url, {method: "GET", redirect: "manual", signal: AbortSignal.timeout(5500)});
    if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
        await response.body?.cancel();
        return null;
    }
    return boundedJson(response, limit);
}

export async function fetchUpbit(fetcher: Service["fetcher"], now: number) {
    return krwMarket(await readUpbit(fetcher, UPBIT_TICKER, 512 * 1024), now);
}

export type TrendCoin = "BTC" | "ETH";
const daily = z.object({market: z.string(), candle_date_time_utc: z.string(), trade_price: price, timestamp: time});

// D-1 is the last completed UTC candle. Never treat today's partial candle as a close
// or slide the comparison date if a venue omits a day without trades.
export function dailyCloses(raw: unknown, symbol: TrendCoin, now: number) {
    if (!Array.isArray(raw) || raw.length < 90 || raw.length > 91) return null;
    const today = closeDay(now) * day;
    const past = new Map<number, number>();
    for (const item of raw) {
        const parsed = daily.safeParse(item);
        if (!parsed.success || parsed.data.market !== "KRW-" + symbol) return null;
        const {candle_date_time_utc: stamp, trade_price, timestamp} = parsed.data;
        if (!/^\d{4}-\d{2}-\d{2}T00:00:00$/.test(stamp)) return null;
        const start = Date.parse(stamp + "Z");
        // timestamp is the last tick's storage time. It can fall just after midnight.
        if (
            !Number.isFinite(start) ||
            new Date(start).toISOString().slice(0, 19) !== stamp ||
            start > today ||
            timestamp < start ||
            timestamp > start + day + 60_000 ||
            timestamp > now + 60_000 ||
            past.has(start)
        )
            return null;
        past.set(start, trade_price);
    }
    for (let n = 1; n <= 90; n++) if (!past.has(today - n * day)) return null;
    return {
        week: Array.from({length: 7}, (_, i) => past.get(today - (7 - i) * day)!),
        month: past.get(today - 30 * day)!,
        quarter: past.get(today - 90 * day)!,
    };
}

export async function fetchCloses(fetcher: Service["fetcher"], symbol: TrendCoin, now: number) {
    const url = "https://api.upbit.com/v1/candles/days?market=KRW-" + symbol + "&count=91";
    return dailyCloses(await readUpbit(fetcher, url, 96 * 1024), symbol, now);
}
