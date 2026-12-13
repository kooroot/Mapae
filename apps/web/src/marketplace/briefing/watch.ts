/** Fixed CoinLore IDs avoid ambiguous tickers and per-user queries to the publisher. */
export const COINS = {
    BTC: "90",
    ETH: "80",
    XRP: "58",
    SOL: "48543",
    DOGE: "2",
    BNB: "2710",
    ADA: "257",
    TRX: "2713",
    LINK: "2751",
    AVAX: "44883",
    SUI: "93845",
    DOT: "45219",
    LTC: "1",
    BCH: "2321",
    AAVE: "46018",
    UNI: "47305",
    XLM: "89",
    NEAR: "48563",
    SHIB: "45088",
    USDT: "518",
};
export type Coin = keyof typeof COINS;
export const symbols = Object.keys(COINS) as Coin[];
export const MAX_WATCH = 8;
export type Period = "hour" | "day";
export type Quote = {usd: number; hour: number; day: number};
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
        (period !== "day" && period !== "hour") ||
        typeof threshold !== "number" ||
        !Number.isInteger(threshold * 10) ||
        threshold < 0.1 ||
        threshold > 100 ||
        typeof daily !== "boolean" ||
        !validZone(zone) ||
        typeof time !== "string" ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
        (news !== "all" && news !== "security" && news !== "off")
    )
        return null;
    return {coins, alerts, period, threshold, daily, time, zone, news};
}

export type Swing = {kind: "swing"; coin: Coin; at: number; usd: number; period: Period; change: number; threshold: number};
export type BriefView = "overview" | "watch" | "flows" | "inbox";

export function briefingView(hash: string): BriefView | undefined {
    if (hash === "#briefing") return "overview";
    return (["watch", "flows", "inbox"] as const).find((name) => hash === "#briefing/" + name);
}

export const viewLink = (name: BriefView) => (name === "overview" ? "#briefing" : "#briefing/" + name);
