import {assets, majors, type Major, type Observation, type VenueResult} from "./venue-data";
import type {MapaeIndex} from "./mapae-index";
import type {Venue} from "./venue-settings";
import {MAX_TIME_GAP, type Coin} from "./watch";

function median(values: number[]) {
    const sorted = values.toSorted((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const round = (n: number) => Number(n.toFixed(2)) || 0;
const aligned = (times: number[]) => times.length >= 2 && Math.max(...times) - Math.min(...times) <= MAX_TIME_GAP;

function movement(sample: Observation, coin: Coin) {
    const day = sample.coins[coin]?.day;
    return day === undefined ? null : round(day);
}

type Reference = Pick<MapaeIndex, "at" | "coins" | "delayed" | "breadth">;

// A USD source can be displayed alongside a USDT quote. Only multiple aligned USD
// observations can establish a median, vote on direction, or contribute to rankings.
function dailyReturns(feeds: Observation[], binance?: Observation) {
    return assets.flatMap((symbol) => {
        const quotes = feeds.flatMap(({venue, coins}) => {
            const q = coins[symbol];
            return q?.day == null ? [] : [{venue, at: q.at, day: q.day}];
        });
        const times = quotes.map((row) => row.at);
        if (!quotes.length || quotes.length !== feeds.length) return [];
        const b = binance?.coins[symbol];
        const usdt = b?.day != null && aligned([...times, b.at]) ? round(b.day) : null;
        const value = aligned(times) ? round(median(quotes.map((row) => row.day))) : null;
        if (value === null && usdt === null) return [];
        return [{symbol, value, usdt, evidence: quotes.map(({venue, day}) => ({venue, day: round(day)}))}];
    });
}

function agreement(feeds: Observation[], matrix: ReturnType<typeof dailyReturns>, reference?: Reference | null) {
    const mixed: Coin[] = [];
    const differences: {symbol: Coin; mapae: number; spot: number}[] = [];
    const rows = matrix.flatMap(({symbol, value, evidence}) => {
        if (value === null) return [];
        if (new Set(evidence.map((row) => Math.sign(row.day))).size > 1) mixed.push(symbol);
        // Compare the two published 24h readings without giving the reference index a spot vote.
        const mapae = reference?.coins[symbol]?.day;
        if (
            reference?.breadth &&
            !reference.delayed &&
            mapae != null &&
            Math.sign(mapae) !== Math.sign(value) &&
            aligned([...feeds.map((s) => s.coins[symbol]!.at), reference.at])
        ) {
            differences.push({symbol, mapae, spot: value});
        }
        return [{symbol, value, evidence}];
    });
    if (!rows.length) return null;
    const positive = rows.filter((r) => r.value > 0);
    const negative = rows.filter((r) => r.value < 0);
    const eligible = rows.length >= 15 && majors.every((coin) => rows.some((row) => row.symbol === coin));
    const top = (items: typeof rows, order: number) =>
        items.sort((a, b) => order * (b.value - a.value) || a.symbol.localeCompare(b.symbol, "en")).slice(0, 3);
    return {
        total: rows.length,
        mixed,
        count: feeds.length,
        board: eligible
            ? {
                  differences,
                  up: positive.length,
                  down: negative.length,
                  flat: rows.length - positive.length - negative.length,
                  gainers: top(positive, 1),
                  losers: top(negative, -1),
              }
            : null,
    };
}

function spot(coin: Major, returns: Observation[], markets: Observation[]) {
    const days = returns.flatMap(({coins}) => {
        const q = coins[coin];
        return q?.day == null ? [] : [{at: q.at, day: q.day}];
    });
    const prices = markets
        .flatMap(({venue, coins}) => {
            const q = coins[coin];
            return q?.usd == null ? [] : [{venue, at: q.at, usd: q.usd}];
        })
        .sort((a, b) => a.usd - b.usd);
    const low = prices.at(0),
        high = prices.at(-1);
    const grouped = aligned(prices.map((q) => q.at));
    return {
        prices,
        median: grouped ? median(prices.map((q) => q.usd)) : null,
        day: aligned(days.map((q) => q.at)) ? round(median(days.map((q) => q.day))) : null,
        range:
            low && high && grouped
                ? {
                      gap: (100 * (high.usd - low.usd)) / low.usd,
                      low: low.venue,
                      high: high.venue,
                      count: prices.length,
                  }
                : null,
    };
}

export function compareMarkets(enabled: Venue[], samples: VenueResult[], reference?: Reference | null) {
    const active = samples.filter((s): s is Observation => !!s && "coins" in s);
    const dollars = active.filter((s) => s.venue !== "binance" && s.venue !== "hyperliquid");
    const returns = dollars.filter((s) => s.venue !== "kraken");
    const dex = active.find((s) => s.venue === "hyperliquid");
    const binance = active.find((s) => s.venue === "binance");
    const matrix = dailyReturns(returns, binance);
    const changes = active
        .filter((s) => s.venue !== "kraken" && s.venue !== "hyperliquid")
        .map((sample) => {
            const days = assets.flatMap((coin) => movement(sample, coin) ?? []);
            return {
                venue: sample.venue,
                count: days.length,
                up: days.filter((n) => n > 0).length,
                BTC: movement(sample, "BTC"),
                ETH: movement(sample, "ETH"),
            };
        });
    return {
        checked: active.length ? Math.min(...active.map((s) => s.checked)) : null,
        unavailable: enabled
            .filter((venue) => !active.some((s) => s.venue === venue))
            .map((venue) => ({venue, limited: samples.some((s) => s?.venue === venue && "limited" in s)})),
        sources: active.map((s) => s.venue),
        changes,
        matrix,
        agreement: agreement(returns, matrix, reference),
        btc: spot("BTC", returns, dollars),
        eth: spot("ETH", returns, dollars),
        perps: majors.flatMap((coin) => {
            const quote = dex?.coins[coin];
            if (!quote?.perp) return [];
            const spot = binance?.coins[coin];
            const {mark} = quote.perp;
            // The mark and spot pair share a quote currency. Never substitute a USD price or an oracle.
            const pair =
                spot?.usdt && mark > 0 && aligned([quote.at, spot.at])
                    ? {
                          at: spot.at,
                          price: spot.usdt,
                          premium: (100 * (mark - spot.usdt)) / spot.usdt,
                      }
                    : null;
            return [{coin, at: quote.at, ...quote.perp, pair}];
        }),
    };
}

export type Comparison = ReturnType<typeof compareMarkets>;
export type SpotBoard = NonNullable<NonNullable<Comparison["agreement"]>["board"]>;
