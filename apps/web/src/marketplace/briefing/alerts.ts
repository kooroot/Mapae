import type {MarketDb} from "../passkey-api";
import {symbols, type Market, type Swing} from "./watch";

type Crossing = {low: number; high: number; change: Omit<Swing, "threshold">};

/** Only subscribers whose boundary was crossed need a read. A reversal through zero can trigger the opposite side. */
export function crossings(previous: Market, latest: Market) {
    const bands: Crossing[] = [];
    if (previous.at >= latest.at || latest.at - previous.at > 30 * 60_000) return bands;
    for (const coin of symbols) {
        const was = previous.coins[coin],
            current = latest.coins[coin];
        if (!was || !current) continue;
        for (const period of ["hour", "day"] as const) {
            const change = current[period],
                high = Math.abs(change);
            const low = Math.max(0, was[period] * Math.sign(change));
            if (high > low && high >= 0.1)
                bands.push({low, high, change: {kind: "swing", coin, period, change, at: latest.at, usd: current.usd}});
        }
    }
    return bands;
}

export async function recordPrices(db: MarketDb, latest: Market, now: number) {
    if (latest.at > now + 60_000 || latest.at < now - 15 * 60_000) return;
    const row = await db
        .prepare("SELECT source_at,quotes FROM market_brief_baseline WHERE id=1")
        .first<{source_at: number; quotes: string}>();
    if (row && row.source_at >= latest.at) return;
    const before = row?.source_at ?? 0;
    const bands = row ? crossings({at: before, coins: JSON.parse(row.quotes)}, latest) : [];
    // The prior timestamp is checked in the same atomic batch. Replayed and out-of-order
    // queue deliveries cannot generate duplicate alerts or roll the baseline backwards.
    const statements = [];
    if (bands.length)
        statements.push(
            db
                .prepare(
                    `INSERT INTO market_brief_messages(profile,event,created,content,device,push_at)
        SELECT r.profile,'s:'||r.coin||':'||?1,?2,json_set(json_extract(b.value,'$.change'),'$.threshold',r.threshold),
            p.device,CASE WHEN p.device IS NOT NULL THEN ?2 END
        FROM json_each(?3) b
        CROSS JOIN market_brief_rules r INDEXED BY market_brief_threshold
        CROSS JOIN market_brief_profiles p
        WHERE r.coin=json_extract(b.value,'$.change.coin') AND r.period=json_extract(b.value,'$.change.period')
          AND r.threshold>json_extract(b.value,'$.low') AND r.threshold<=json_extract(b.value,'$.high')
          AND p.id=r.profile AND p.updated<=?4 AND (SELECT source_at FROM market_brief_baseline WHERE id=1)=?4
        ON CONFLICT(profile,event) DO NOTHING`,
                )
                .bind(latest.at, now, JSON.stringify(bands), before),
        );
    statements.push(
        db
            .prepare(
                `INSERT INTO market_brief_baseline(id,source_at,quotes)
        SELECT 1,?,? WHERE coalesce((SELECT source_at FROM market_brief_baseline WHERE id=1),0)=?
        ON CONFLICT(id) DO UPDATE SET source_at=excluded.source_at,quotes=excluded.quotes`,
            )
            .bind(latest.at, JSON.stringify(latest.coins), before),
    );
    await db.batch(statements);
}
