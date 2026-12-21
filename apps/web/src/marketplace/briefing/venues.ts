import {freshAt} from "@mapae/shared/briefing";
import {z} from "zod";
import {object} from "../../lib/siwe-session";
import {boundedJson, type Service} from "../service";
import {cmcQuotesPath, quotes} from "./coinmarketcap";
import {marketReader} from "./market-cache";
import type {MarketDb} from "../passkey-api";
import {MAPAE_INTERVAL, type Coin} from "./watch";
import {readHyperliquid} from "./hyperliquid";
import {assets, majors, positive, price, type Readings, type VenueResult} from "./venue-data";
import type {Venue, VenueAccess} from "./venue-settings";

type SpotVenue = Exclude<Venue, "hyperliquid">;
type SpotRequest = {url: string; init?: RequestInit};

const geckoIds = {
    BTC: "bitcoin",
    ETH: "ethereum",
    XRP: "ripple",
    SOL: "solana",
    DOGE: "dogecoin",
    BNB: "binancecoin",
    ADA: "cardano",
    TRX: "tron",
    LINK: "chainlink",
    AVAX: "avalanche-2",
    SUI: "sui",
    DOT: "polkadot",
    LTC: "litecoin",
    BCH: "bitcoin-cash",
    AAVE: "aave",
    UNI: "uniswap",
    XLM: "stellar",
    NEAR: "near",
    SHIB: "shiba-inu",
} satisfies Record<Exclude<Coin, "USDT">, string>;

const geckoPath =
    "/api/v3/simple/price?ids=" +
    Object.values(geckoIds).join(",") +
    "&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true&precision=full";
const binancePairs = assets.map((coin) => coin + "USDT");

const gecko = z.object({usd: positive, usd_24h_change: z.number().min(-100).max(100_000), last_updated_at: z.number().int()});
const bitstamp = z.object({
    market_type: z.literal("SPOT"),
    timestamp: z.string().regex(/^\d{10}$/),
    open_24: price,
    last: price,
    volume: price,
});
const binance = z.object({
    openTime: z.number().int(),
    closeTime: z.number().int(),
    openPrice: price,
    lastPrice: price,
    count: z.number().int().positive(),
});
const kraken = z.object({c: z.tuple([price, price])});
const change = (end: number, start: number) => 100 * (end / start - 1);

function decode(venue: SpotVenue, body: unknown, now: number, served: number): Readings {
    const result: Readings = {};
    if (venue === "coinmarketcap") {
        const market = quotes(body, now);
        for (const coin of assets) {
            const q = market?.coins[coin];
            if (q) result[coin] = {at: q.at, usd: q.usd, day: q.day};
        }
    } else if (venue === "coingecko" && object(body)) {
        for (const coin of assets) {
            const {data} = gecko.safeParse(body[geckoIds[coin]]);
            if (data) result[coin] = {at: data.last_updated_at * 1000, usd: data.usd, day: data.usd_24h_change};
        }
    } else if (venue === "bitstamp" && Array.isArray(body)) {
        for (const coin of assets) {
            const rows = body.filter((row) => object(row) && row.pair === coin + "/USD" && row.market_type === "SPOT");
            if (rows.length !== 1) continue;
            const {data} = bitstamp.safeParse(rows[0]);
            if (data) result[coin] = {at: Number(data.timestamp) * 1000, usd: data.last, day: change(data.last, data.open_24)};
        }
    } else if (venue === "binance" && Array.isArray(body)) {
        for (const coin of assets) {
            const rows = body.filter((row) => object(row) && row.symbol === coin + "USDT");
            if (rows.length !== 1) continue;
            const {data} = binance.safeParse(rows[0]);
            if (data && Math.abs(data.closeTime - data.openTime - 86_400_000) <= 60_000)
                result[coin] = {at: data.closeTime, usdt: data.lastPrice, day: change(data.lastPrice, data.openPrice)};
        }
    } else if (venue === "kraken" && object(body) && Array.isArray(body.error) && !body.error.length && object(body.result)) {
        // Kraken's "o" is the UTC daily open. It is not a rolling 24-hour comparison.
        for (const coin of majors) {
            const row = body.result[coin === "BTC" ? "XXBTZUSD" : "XETHZUSD"];
            const {data} = kraken.safeParse(row);
            if (data) result[coin] = {at: served, usd: data.c[0]};
        }
    }
    return result;
}

function endpoint(venue: SpotVenue, access: VenueAccess, local: boolean): SpotRequest | null {
    switch (venue) {
        case "coinmarketcap":
            if (access.cmcKey)
                return {
                    url: "https://pro-api.coinmarketcap.com" + cmcQuotesPath,
                    init: {headers: {"X-CMC_PRO_API_KEY": access.cmcKey}},
                };
            return local ? {url: "https://pro-api.coinmarketcap.com/public-api" + cmcQuotesPath} : null;
        case "coingecko":
            if (access.geckoKey)
                return {
                    url: "https://pro-api.coingecko.com" + geckoPath,
                    init: {headers: {"x-cg-pro-api-key": access.geckoKey}},
                };
            return local ? {url: "https://api.coingecko.com" + geckoPath} : null;
        case "bitstamp":
            return {url: "https://www.bitstamp.net/api/v2/ticker/"};
        case "binance":
            return {
                url:
                    "https://data-api.binance.vision/api/v3/ticker/24hr?symbols=" +
                    encodeURIComponent(JSON.stringify(binancePairs)),
            };
        case "kraken":
            return {url: "https://api.kraken.com/0/public/Ticker?pair=XBTUSD,ETHUSD"};
    }
}

function fresh(coins: Readings, now: number) {
    for (const coin of assets) {
        const q = coins[coin];
        if (q && (!freshAt(q.at, now, 2 * MAPAE_INTERVAL) || (q.day != null && (q.day < -100 || q.day > 100_000))))
            delete coins[coin];
    }
    return Object.keys(coins).length > 0;
}

async function readSpot(venue: SpotVenue, req: SpotRequest, read: Service["fetcher"], now: number) {
    const r = await read(req.url, {...req.init, redirect: "manual", signal: AbortSignal.timeout(3500)});
    const served = Date.parse(r.headers.get("date") ?? "");
    if (
        r.status !== 200 ||
        r.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json" ||
        (Number.isFinite(served) && !freshAt(served, now, MAPAE_INTERVAL))
    ) {
        await r.body?.cancel();
        // Share the reason across page loads for the full Retry-After interval.
        return r.status === 429 ? "limited" : null;
    }
    const coins = decode(venue, await boundedJson(r, 256 * 1024), now, Number.isFinite(served) ? served : now);
    return fresh(coins, now) ? coins : null;
}

function collector(venue: Venue, access: VenueAccess, local: boolean, now: number) {
    if (venue === "hyperliquid") return (read: Service["fetcher"]) => readHyperliquid(read, now);
    const req = endpoint(venue, access, local);
    return req && ((read: Service["fetcher"]) => readSpot(venue, req, read, now));
}

// Radar and its scheduled checks share the same observations. A failed venue is isolated and has no vote.
export async function readVenues(db: MarketDb, fetcher: Service["fetcher"], now: number, access: VenueAccess, local: boolean) {
    const shared = await marketReader(db, fetcher, now, "market_brief_venues");
    return Promise.all(
        access.sources.map(async (venue): Promise<VenueResult> => {
            const collect = collector(venue, access, local, now);
            if (!collect) return null;
            const sample = await shared<Readings | "limited">(
                venue,
                collect,
                (value) => venue === "hyperliquid" && value !== "limited" && majors.some((coin) => !value[coin]?.perp),
            ).catch(() => null);
            if (sample?.value === "limited") return {venue, limited: true};
            if (!sample || !freshAt(sample.checked, now, MAPAE_INTERVAL) || !fresh(sample.value, now)) return null;
            return {venue, checked: sample.checked, coins: sample.value};
        }),
    );
}
