/** CoinMarketCap IDs, never ticker-only lookups or per-user queries to a publisher. */
export const COINS = {
    BTC: 1,
    ETH: 1027,
    XRP: 52,
    SOL: 5426,
    DOGE: 74,
    BNB: 1839,
    ADA: 2010,
    TRX: 1958,
    LINK: 1975,
    AVAX: 5805,
    SUI: 20947,
    DOT: 6636,
    LTC: 2,
    BCH: 1831,
    AAVE: 7278,
    UNI: 7083,
    XLM: 512,
    NEAR: 6535,
    SHIB: 5994,
    USDT: 825,
} as const;
// Explicit KRW listings, checked against Upbit's market directory. Do not substitute another venue.
export const UPBIT_SOURCE = "Upbit";
export const MAPAE_SOURCE = "MAPAE";
export const MARKET_SOURCE = "CoinMarketCap";
export const MAPAE_INTERVAL = 5 * 60_000;
export const QUOTE_TTL = 15 * 60_000;
export const MAX_TIME_GAP = 5 * 60_000;
export const MAX_PRICE_GAP = 1; // percent of the CMC quote
export type Coin = keyof typeof COINS;
export const symbols = Object.keys(COINS) as Coin[];
export const krwSymbols: Coin[] = symbols.filter((symbol) => symbol !== "LTC");
export const MAX_WATCH = 8;
export type Period = "hour" | "day" | "close" | "mapae1h" | "mapae24h";

export function isMapaePeriod(period: unknown): period is "mapae1h" | "mapae24h" {
    return period === "mapae1h" || period === "mapae24h";
}

export function rulePeriod(period: Period) {
    return period === "hour" || period === "mapae1h" ? "hour" : "day";
}

export function instrument(coin: Coin, source: string) {
    if (source === MAPAE_SOURCE) return "MAPAE-" + coin;
    return source === UPBIT_SOURCE ? "KRW-" + coin : coin;
}

export function watchSource(period: Period) {
    if (isMapaePeriod(period)) return MAPAE_SOURCE;
    return period === "close" ? UPBIT_SOURCE : MARKET_SOURCE;
}
export type KrwQuote = {at: number; krw: number; close: number};
export type KrwMarket = {at: number; coins: Partial<Record<Coin, KrwQuote>>};
export type PriceCheck =
    | {status: "unavailable"}
    | {status: "delayed"; at: number; block: number}
    | {status: "matched" | "diverged"; at: number; block: number; gap: number};
export type Quote = {at: number; usd: number; hour: number; day: number; check: PriceCheck};
export type Market = {at: number; coins: Partial<Record<Coin, Quote>>};
export type Watch = {
    coins: Coin[];
    alerts: boolean;
    period: Period;
    threshold: number;
    daily: boolean;
    time: string;
    zone: string;
    news: "all" | "security" | "off";
};

export function defaults(zone: string): Watch {
    return {coins: ["BTC", "ETH"], alerts: false, period: "day", threshold: 5, daily: false, time: "08:00", zone, news: "all"};
}

export function addCoins(watch: Watch, requested: Coin[]): Watch | null {
    const coins = [...new Set([...watch.coins, ...requested])];
    if (coins.length > MAX_WATCH || (watch.period === "close" && coins.some((c) => !krwSymbols.includes(c)))) return null;
    return {...watch, coins};
}

export function validThreshold(value: unknown): value is number {
    return typeof value === "number" && value >= 0.1 && value <= 100 && Number.isInteger(value * 10);
}

export function validZone(zone: unknown): zone is string {
    if (typeof zone !== "string" || zone.length > 60 || !/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z_0-9+-]+){1,2})$/.test(zone)) return false;
    try {
        return !!new Intl.DateTimeFormat("en", {timeZone: zone}).resolvedOptions().timeZone;
    } catch {
        return false;
    }
}

export function parseWatch(value: unknown): Watch | null {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 8) return null;
    const {coins, alerts, period, threshold, daily, time, zone, news} = value as Partial<Watch>;
    if (
        !Array.isArray(coins) ||
        !coins.length ||
        coins.length > MAX_WATCH ||
        new Set(coins).size !== coins.length ||
        !coins.every((s) => typeof s === "string" && Object.hasOwn(COINS, s)) ||
        typeof alerts !== "boolean" ||
        (period !== "day" && period !== "hour" && period !== "close" && !isMapaePeriod(period)) ||
        (period === "close" && coins.some((s) => !krwSymbols.includes(s))) ||
        !validThreshold(threshold) ||
        typeof daily !== "boolean" ||
        !validZone(zone) ||
        typeof time !== "string" ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
        (news !== "all" && news !== "security" && news !== "off")
    )
        return null;
    return {coins, alerts, period, threshold, daily, time, zone, news};
}

type Movement = {kind: "swing"; coin: Coin; at: number; change: number};
export type PriceMove = Movement &
    (
        | {source: typeof MAPAE_SOURCE; period: "hour" | "day"; usd: number; block: number}
        | {source: typeof MARKET_SOURCE; period: "hour" | "day"; usd: number; check: PriceCheck}
        | {source: typeof UPBIT_SOURCE; period: "close"; krw: number}
    );
export type Swing = PriceMove & {threshold: number};
export type BriefView = "overview" | "daily" | "radar" | "explorer" | "watch" | "flows" | "inbox";

export function watchCoin(hash: string): Coin | undefined {
    return symbols.find((symbol) => hash === "#briefing/watch/" + symbol);
}

export function briefingView(hash: string): BriefView | undefined {
    if (hash === "#briefing") return "overview";
    if (watchCoin(hash)) return "watch";
    return (["daily", "radar", "explorer", "watch", "flows", "inbox"] as const).find((name) => hash === "#briefing/" + name);
}

export const viewLink = (name: BriefView) => (name === "overview" ? "#briefing" : "#briefing/" + name);
