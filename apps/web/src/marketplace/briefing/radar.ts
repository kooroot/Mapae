import type {IndexMarket, IndexQuote} from "./mapae-index";
import {quoteCoins} from "./topics";
import {addCoins, isMapaePeriod, parseWatch, QUOTE_TTL, symbols, type Coin, type Watch} from "./watch";

export const assetNames = {
    BTC: ["비트코인", "Bitcoin"],
    ETH: ["이더리움", "Ethereum"],
    XRP: ["리플", "XRP"],
    SOL: ["솔라나", "Solana"],
    DOGE: ["도지코인", "Dogecoin"],
    BNB: ["바이낸스코인", "BNB"],
    ADA: ["에이다", "Cardano"],
    TRX: ["트론", "TRON"],
    LINK: ["체인링크", "Chainlink"],
    AVAX: ["아발란체", "Avalanche"],
    SUI: ["수이", "Sui"],
    DOT: ["폴카닷", "Polkadot"],
    LTC: ["라이트코인", "Litecoin"],
    BCH: ["비트코인 캐시", "Bitcoin Cash"],
    AAVE: ["에이브", "Aave"],
    UNI: ["유니스왑", "Uniswap"],
    XLM: ["스텔라루멘", "Stellar"],
    NEAR: ["니어프로토콜", "NEAR Protocol"],
    SHIB: ["시바이누", "Shiba Inu"],
    USDT: ["테더", "Tether"],
} satisfies Record<Coin, [string, string]>;

export type RadarPeriod = "hour" | "day";
export type Direction = "all" | "up" | "down" | "mixed";
export type RadarFilter = {period: RadarPeriod; direction: Direction; search: string; minimum: number};
export type AlertRequest = {coin: Coin; period: RadarPeriod; threshold: number};

// Opposite signs describe two returns ending at the same time. They do not
// establish when a price reversed. Flat or missing readings never qualify.
export function mixed(quote?: IndexQuote) {
    return quote?.hour != null && quote.day != null && quote.hour * quote.day < 0;
}

function searchCoins(input: string) {
    const text = input.normalize("NFKC").trim().toUpperCase();
    if (!text) return symbols;
    const term = text.replace(/\s+/g, "");
    const partial: Coin[] = [];
    for (const coin of symbols) {
        const names = [coin, ...assetNames[coin]].map((name) => name.toUpperCase().replace(/\s+/g, ""));
        if (names.includes(term)) return [coin];
        if (names.some((name) => name.includes(term))) partial.push(coin);
    }
    // In the dedicated search box, LINK and NEAR are tickers even in lowercase.
    return partial.length ? partial : quoteCoins(text);
}

export function radarRows(index: IndexMarket, filter: RadarFilter) {
    const {period, direction, minimum} = filter;
    const rows = searchCoins(filter.search).flatMap((coin) => {
        const quote = index.coins[coin];
        const change = quote?.[period] ?? null;
        if (change === null && (minimum > 0 || direction !== "all")) return [];
        if (
            change !== null &&
            (Math.abs(change) < minimum || (direction === "up" && change <= 0) || (direction === "down" && change >= 0))
        )
            return [];
        if (direction === "mixed" && !mixed(quote)) return [];
        return [{coin, quote, change}];
    });
    const score = (change: number | null) => (change === null ? -1 : Math.abs(change));
    return rows.sort((a, b) => score(b.change) - score(a.change) || a.coin.localeCompare(b.coin, "en"));
}

export function alertReady(index: IndexMarket, coin: Coin, period: RadarPeriod) {
    const q = index.coins[coin];
    return q?.[period] != null && q.at >= index.at - QUOTE_TTL && q.at <= index.at;
}

// The existing watchlist has one shared rule. Never silently switch the
// provider, discard another coin, or reset a daily subscription.
export function radarWatch(base: Watch, request: AlertRequest) {
    if (!isMapaePeriod(base.period)) return null;
    const list = addCoins(base, [request.coin]);
    if (!list) return null;
    return parseWatch({
        ...list,
        alerts: true,
        period: request.period === "hour" ? "mapae1h" : "mapae24h",
        threshold: request.threshold,
    });
}
