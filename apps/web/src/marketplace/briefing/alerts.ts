import type {MarketDb} from "../passkey-api";
import type {IndexMarket, IndexQuote} from "./mapae-index";
import {closeDay} from "./upbit";
import {
    MAPAE_INTERVAL,
    MAPAE_SOURCE,
    instrument,
    MARKET_SOURCE,
    UPBIT_SOURCE,
    QUOTE_TTL,
    symbols,
    type Coin,
    type KrwMarket,
    type KrwQuote,
    type Market,
    type PriceMove,
    type Quote,
} from "./watch";

type Baseline = {[MAPAE_SOURCE]?: Omit<IndexMarket, "block">; [MARKET_SOURCE]?: Market; [UPBIT_SOURCE]?: KrwMarket};
type Crossing = {instrument: string; period: "hour" | "day"; since: number; low: number; high: number; change: PriceMove};
const maxGap = 30 * 60_000;

function addBand(bands: Crossing[], since: number, prior: number, change: PriceMove) {
    const high = Math.abs(change.change);
    const low = Math.max(0, prior * Math.sign(change.change));
    if (high <= low || high < 0.1 || change.at <= since || change.at - since > maxGap) return;
    bands.push({
        instrument: instrument(change.coin, change.source),
        period: change.period === "close" ? "day" : change.period,
        since,
        low,
        high,
        change,
    });
}

/** A reversal through zero can trigger the opposite side. Each instrument has its own observation time. */
export function crossings(previous: Market, latest: Market) {
    const bands: Crossing[] = [];
    if (previous.at >= latest.at || latest.at - previous.at > maxGap) return bands;
    for (const coin of symbols) {
        const was = previous.coins[coin],
            current = latest.coins[coin];
        if (!was || !current || was.check.status === "diverged" || current.check.status === "diverged") continue;
        if (current.at < latest.at - QUOTE_TTL) continue;
        for (const period of ["hour", "day"] as const)
            addBand(bands, was.at, was[period], {
                kind: "swing",
                source: MARKET_SOURCE,
                coin,
                period,
                change: current[period],
                at: current.at,
                usd: current.usd,
                check: current.check,
            });
    }
    return bands;
}

export function closeCrossings(previous: KrwMarket, latest: KrwMarket) {
    const bands: Crossing[] = [];
    if (previous.at >= latest.at || latest.at - previous.at > maxGap) return bands;
    for (const coin of symbols) {
        const was = previous.coins[coin],
            current = latest.coins[coin];
        if (!was || !current || current.at < latest.at - QUOTE_TTL || closeDay(was.at) !== closeDay(current.at)) continue;
        addBand(bands, was.at, was.close, {
            kind: "swing",
            source: UPBIT_SOURCE,
            coin,
            period: "close",
            change: current.close,
            at: current.at,
            krw: current.krw,
        });
    }
    return bands;
}

// Only consecutive, fresh MAPAE observations may trigger an alert. The median can
// change between blocks even if the latest oracle round has not advanced.
function indexCrossings(previous: Omit<IndexMarket, "block">, latest: IndexMarket) {
    const bands: Crossing[] = [];
    if (latest.at - previous.at !== MAPAE_INTERVAL) return bands;
    for (const coin of symbols) {
        const was = previous.coins[coin],
            current = latest.coins[coin];
        if (!was || !current || was.at < previous.at - QUOTE_TTL || current.at < latest.at - QUOTE_TTL) continue;
        for (const period of ["hour", "day"] as const) {
            const prior = was[period],
                value = current[period];
            if (prior === null || value === null) continue;
            addBand(bands, previous.at, prior, {
                kind: "swing",
                source: MAPAE_SOURCE,
                coin,
                period,
                change: value,
                usd: current.usd,
                at: latest.at,
                block: latest.block,
            });
        }
    }
    return bands;
}

export async function recordPrices(
    db: MarketDb,
    market: Market | undefined,
    now: number,
    upbit?: KrwMarket,
    index?: IndexMarket | null,
) {
    const fresh = (at: number) => at <= now + 60_000 && at >= now - QUOTE_TTL;
    if (market && !fresh(market.at)) market = undefined;
    if (upbit && !fresh(upbit.at)) upbit = undefined;
    if (index && !fresh(index.at)) index = undefined;
    if (index) {
        const coins: IndexMarket["coins"] = {};
        for (const coin of symbols) {
            const quote = index.coins[coin];
            if (quote && fresh(quote.at)) coins[coin] = quote;
        }
        index = {...index, coins};
    }
    if (!market && !upbit && !index) return;
    const row = await db.prepare("SELECT quotes FROM market_brief_baseline WHERE id=1").first<{quotes: string}>();
    const prior: Baseline = row ? JSON.parse(row.quotes) : {};
    const statements: ReturnType<MarketDb["prepare"]>[] = [];
    // Sources share one row but have independent clocks. Check and advance only the
    // publisher we observed so concurrent or partial responses cannot erase the other.
    function advance(source: keyof Baseline, latest: Market | KrwMarket | IndexMarket, bands: Crossing[]) {
        const before = prior[source]?.at ?? 0;
        if (latest.at <= before) return;
        const path = "$." + source;
        // Save missing trades only for the next comparison. Never fill a current
        // quote or create a notification from an old trade.
        const coins: Partial<Record<Coin, Quote | KrwQuote | IndexQuote>> = {...latest.coins};
        for (const coin of symbols) {
            const old = prior[source]?.coins[coin],
                current = coins[coin];
            if (source !== MAPAE_SOURCE && old && old.at >= latest.at - maxGap && (!current || current.at < old.at))
                coins[coin] = old;
        }
        if (bands.length)
            statements.push(
                db
                    .prepare(
                        `INSERT INTO market_brief_messages(profile,event,created,content,device,push_at)
        SELECT r.profile,'s:'||r.coin||':'||json_extract(b.value,'$.change.at'),?2,json_set(json_extract(b.value,'$.change'),'$.threshold',r.threshold),
            p.device,CASE WHEN p.device IS NOT NULL THEN ?2 END
        FROM json_each(?3) b
        CROSS JOIN market_brief_rules r INDEXED BY market_brief_threshold
        CROSS JOIN market_brief_profiles p
        WHERE r.coin=json_extract(b.value,'$.instrument') AND r.period=json_extract(b.value,'$.period')
          AND r.threshold>json_extract(b.value,'$.low') AND r.threshold<=json_extract(b.value,'$.high')
          AND p.id=r.profile AND p.updated<=json_extract(b.value,'$.since')
          AND (SELECT json_extract(quotes,?4) FROM market_brief_baseline WHERE id=1)=?1
        ON CONFLICT(profile,event) DO NOTHING`,
                    )
                    .bind(before, now, JSON.stringify(bands), path + ".at"),
            );
        statements.push(
            db
                .prepare(
                    `INSERT INTO market_brief_baseline(id,source_at,quotes) VALUES(1,?1,json_set('{}',?2,json(?3)))
        ON CONFLICT(id) DO UPDATE SET source_at=max(source_at,excluded.source_at),quotes=json_set(quotes,?2,json(?3))
        WHERE coalesce(json_extract(quotes,?2||'.at'),0)=?4`,
                )
                .bind(latest.at, path, JSON.stringify({at: latest.at, coins}), before),
        );
    }
    const previous = prior[MARKET_SOURCE],
        korean = prior[UPBIT_SOURCE];
    if (market) advance(MARKET_SOURCE, market, previous ? crossings(previous, market) : []);
    if (upbit) advance(UPBIT_SOURCE, upbit, korean ? closeCrossings(korean, upbit) : []);
    if (index) advance(MAPAE_SOURCE, index, prior[MAPAE_SOURCE] ? indexCrossings(prior[MAPAE_SOURCE], index) : []);
    if (statements.length) await db.batch(statements);
}
