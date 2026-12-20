import type {dailyCloses, RankedTrade, TrendCoin} from "./upbit";
import {QUOTE_TTL, type KrwMarket, type KrwQuote} from "./watch";

type Closes = ReturnType<typeof dailyCloses>;
type Rank = {symbol: string; value: number};
export type Trends = {up: number; flat: number; down: number; turnover: Rank[]; gainers: Rank[]; losers: Rank[]};
export type Performance = {line: number[]; d7: number; d30: number; d90: number};
export type UpbitSummary = KrwMarket & {trends?: Trends; periods?: Partial<Record<TrendCoin, Performance>>};

export function marketTrends(trades: RankedTrade[], now: number): Trends | undefined {
    const fresh = trades.filter((trade) => trade.at >= now - QUOTE_TTL);
    if (!fresh.length) return;
    const up = fresh.filter(({close}) => close > 0);
    const down = fresh.filter(({close}) => close < 0);
    function top(rows: RankedTrade[], field: "close" | "turnover", order: number) {
        return rows
            .sort((a, b) => order * (b[field] - a[field]) || a.symbol.localeCompare(b.symbol, "en"))
            .slice(0, 3)
            .map((row) => ({symbol: row.symbol, value: row[field]}));
    }
    return {
        up: up.length,
        down: down.length,
        flat: fresh.length - up.length - down.length,
        turnover: top(fresh, "turnover", 1),
        gainers: top(up, "close", 1),
        losers: top(down, "close", -1),
    };
}

export function performanceFor(quote: KrwQuote | undefined, closes: Closes): Performance | undefined {
    if (!quote || !closes) return;
    const change = (price: number) => Number((((quote.krw - price) / price) * 100).toFixed(8));
    if (Math.abs(change(closes.week[6]!) - quote.close) > 1e-7) return;
    return {
        line: [...closes.week, quote.krw],
        d7: change(closes.week[0]!),
        d30: change(closes.month),
        d90: change(closes.quarter),
    };
}
