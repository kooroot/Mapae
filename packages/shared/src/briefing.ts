/** Public briefing rules used by both the publisher and its independent monitor. */
const MINUTE = 60_000;
export const MAPAE_INTERVAL = 5 * MINUTE;
export const QUOTE_TTL = 15 * MINUTE;
export const giwaNetworkStates = ["operational", "degraded_performance", "partial_outage", "major_outage", "under_maintenance"] as const;
export const giwaExplorerLines = ["newTxns", "opStackNewOperationalTxns", "activeAccounts"] as const;
export const venueNames = {
    coinmarketcap: "CoinMarketCap",
    coingecko: "CoinGecko",
    bitstamp: "Bitstamp",
    binance: "Binance",
    kraken: "Kraken",
    hyperliquid: "Hyperliquid",
} as const;

export const referenceSlot = (now: number) => now - (now % MAPAE_INTERVAL) - 15_000;

export function freshAt(at: unknown, now: number, ttl: number): at is number {
    return typeof at === "number" && Number.isSafeInteger(at) && at > 0 && at >= now - ttl && at <= now + MINUTE;
}

const fast = new Set(["BTC", "ETH", "SOL", "DOGE", "BNB", "LINK", "AVAX", "AAVE", "UNI"]);

// The feed was read at the OP block, not when the page or monitor fetched it.
// A 20-minute heartbeat starts a new round. Allow one minute for publication.
// https://docs.chain.link/data-feeds/overview
export function validFeedTime(coin: string, at: unknown, blockAt: number): boolean {
    return freshAt(at, blockAt, (fast.has(coin) ? 21 : 360) * MINUTE) && at <= blockAt;
}
