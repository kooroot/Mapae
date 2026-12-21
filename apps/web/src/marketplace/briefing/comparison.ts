import {assets, majors, type Major, type Observation} from "./venues";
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

// Compare only the intersection. USDT pairs, derivatives and a UTC daily open do not supply USD returns.
function agreement(feeds: Observation[], reference?: Reference | null) {
    if (feeds.length < 2) return null;
    const mixed: Coin[] = [];
    const differences: {symbol: Coin; mapae: number; spot: number}[] = [];
    const rows = assets.flatMap((symbol) => {
        const quotes = feeds.flatMap(({venue, coins}) => {
            const q = coins[symbol];
            return q?.day == null ? [] : [{venue, at: q.at, day: q.day}];
        });
        const times = quotes.map((row) => row.at);
        if (quotes.length !== feeds.length || !aligned(times)) return [];
        const evidence = quotes.map(({venue, day}) => ({venue, day: round(day)}));
        if (new Set(evidence.map((row) => Math.sign(row.day))).size > 1) mixed.push(symbol);
        const value = round(median(quotes.map((row) => row.day)));
        // Compare the two published 24h readings without giving the reference index a spot vote.
        const mapae = reference?.coins[symbol]?.day;
        if (
            reference?.breadth &&
            !reference.delayed &&
            mapae != null &&
            Math.sign(mapae) !== Math.sign(value) &&
            aligned([...times, reference.at])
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
    return {
        day: aligned(days.map((q) => q.at)) ? round(median(days.map((q) => q.day))) : null,
        range:
            low && high && aligned(prices.map((q) => q.at))
                ? {
                      gap: (100 * (high.usd - low.usd)) / low.usd,
                      low: low.venue,
                      high: high.venue,
                      count: prices.length,
                  }
                : null,
    };
}

export function compareMarkets(enabled: Venue[], samples: (Observation | null)[], reference?: Reference | null) {
    const active = samples.filter((s): s is Observation => !!s);
    const dollars = active.filter((s) => s.venue !== "binance" && s.venue !== "hyperliquid");
    const returns = dollars.filter((s) => s.venue !== "kraken");
    const dex = active.find((s) => s.venue === "hyperliquid");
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
        unavailable: enabled.filter((venue) => !active.some((s) => s.venue === venue)),
        sources: active.map((s) => s.venue),
        changes,
        agreement: agreement(returns, reference),
        btc: spot("BTC", returns, dollars),
        eth: spot("ETH", returns, dollars),
        perps: majors.flatMap((coin) => {
            const p = dex?.coins[coin]?.perp;
            return p ? [{coin, funding: p.funding, interest: p.interest, basis: p.basis}] : [];
        }),
    };
}

export type Comparison = ReturnType<typeof compareMarkets>;
export type SpotBoard = NonNullable<NonNullable<Comparison["agreement"]>["board"]>;
