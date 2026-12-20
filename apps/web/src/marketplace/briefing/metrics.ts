import type {MarketplaceApiDependencies} from "../api";
import type {Service} from "../service";
import {crossCheck, references} from "./chainlink";
import {fetchMetric, history, INDEX_TTL, quotes, sentiment, type Metric} from "./coinmarketcap";
import {marketReader} from "./market-cache";
import {fetchCloses, fetchUpbit} from "./upbit";
import {marketTrends, performanceFor, type UpbitSummary} from "./upbit-trends";
import {QUOTE_TTL, symbols} from "./watch";

const DAY = 86_400_000;
export type MarketAccess = Pick<MarketplaceApiDependencies, "db" | "cmcKey" | "development" | "upbitDisplay">;
export function usdEnabled({development, cmcKey}: MarketAccess) {
    return development === true || !!cmcKey?.trim();
}

// An omitted provider is disabled. A configured but temporarily unavailable feed returns null.
export function emptyMetrics(access: MarketAccess) {
    return {mood: null, ...(usdEnabled(access) && {market: null}), ...(access.upbitDisplay && {upbit: null})};
}

export type BriefingMode = "page" | "report" | "alerts";
export async function marketMetrics(access: MarketAccess, fetcher: Service["fetcher"], now: number, mode: BriefingMode) {
    const {db, cmcKey, development, upbitDisplay} = access;
    const local = development === true;
    const global = usdEnabled(access);
    if (!db || (!global && !upbitDisplay)) return emptyMetrics(access);
    const shared = await marketReader(db, fetcher, now);
    const read = (metric: Metric, request: Service["fetcher"]) => fetchMetric(metric, request, cmcKey?.trim(), local);
    const marketOnly = mode === "alerts";
    const trends = upbitDisplay && mode === "page";
    const [upbit, market, index, series, btc, eth] = await Promise.all([
        upbitDisplay ? shared("upbit", (request) => fetchUpbit(request, now)) : null,
        !global
            ? null
            : shared("quotes", async (request) => {
                  const [prices, feeds] = await Promise.all([read("quotes", request), references(fetcher, now).catch(() => ({}))]);
                  const market = quotes(prices, now);
                  return market && crossCheck(market, feeds, now);
              }),
        !global || marketOnly ? null : shared("mood", async (request) => sentiment(await read("mood", request), now)),
        !global || marketOnly ? null : shared("week", async (request) => history(await read("week", request), now)),
        trends ? shared("upbitBTC", (request) => fetchCloses(request, "BTC", now)).catch(() => null) : null,
        trends ? shared("upbitETH", (request) => fetchCloses(request, "ETH", now)).catch(() => null) : null,
    ]);
    // An individual quote may have been close to expiry when the shared batch arrived.
    let localPrices: {checked: number; value: UpbitSummary} | null = null;
    if (upbit) {
        const {at, coins, trades} = upbit.value;
        for (const coin of symbols) {
            const q = coins[coin];
            if (q && q.at < now - QUOTE_TTL) delete coins[coin];
        }
        const value: UpbitSummary = {at, coins};
        if (trends) {
            value.trends = marketTrends(trades, now);
            const bitcoin = performanceFor(coins.BTC, btc?.value ?? null);
            const ether = performanceFor(coins.ETH, eth?.value ?? null);
            if (bitcoin || ether) value.periods = {...(bitcoin && {BTC: bitcoin}), ...(ether && {ETH: ether})};
        }
        if (value.trends || Object.keys(coins).length) localPrices = {checked: upbit.checked, value};
    }
    if (market) {
        for (const coin of symbols) {
            const q = market.value.coins[coin];
            if (!q) continue;
            if (q.at < now - QUOTE_TTL) delete market.value.coins[coin];
            else if (q.check.status === "matched" && q.check.at < now - QUOTE_TTL)
                q.check = {status: "delayed", at: q.check.at, block: q.check.block};
        }
    }
    const daily = series && series.value.through >= now - 2 * DAY ? series.value : null;
    return {
        ...(upbitDisplay && {upbit: localPrices}),
        ...(global && {market: market && Object.keys(market.value.coins).length ? market : null}),
        mood:
            index && index.value.at >= now - INDEX_TTL
                ? {
                      checked: index.checked,
                      value: {...index.value, week: daily?.week ?? [], through: daily?.through ?? null},
                  }
                : null,
    };
}
