import type {MarketDb} from "../passkey-api";

export async function markTick(db: MarketDb, at: number) {
    await db
        .prepare(
            `INSERT INTO market_scheduler(id,last_success) VALUES (1,?)
        ON CONFLICT(id) DO UPDATE SET last_success = excluded.last_success
        WHERE last_success < excluded.last_success`,
        )
        .bind(at)
        .run();
}

/** A live cron can still have a stalled consumer. Use the three partial due-time indexes. */
export async function deliveriesOnTime(db: MarketDb, now: number) {
    const limit = now - 15 * 60_000;
    const status = await db.prepare(
        `SELECT EXISTS(SELECT 1 FROM market_brief_profiles WHERE next_daily IS NOT NULL AND next_daily <= ?)
            OR EXISTS(SELECT 1 FROM market_brief_messages WHERE push_at IS NOT NULL AND push_at <= ?)
            OR EXISTS(SELECT 1 FROM market_tool_agents WHERE next_at IS NOT NULL AND next_at <= ?) AS late`,
    ).bind(limit, limit, limit).first<{late: number}>();
    return status?.late === 0;
}

export async function recentTick(db: MarketDb, now: number, maxAge = 5 * 60_000) {
    const row = await db.prepare("SELECT last_success FROM market_scheduler WHERE id = 1").first<{last_success: number}>();
    return !!row && row.last_success <= now && now - row.last_success <= maxAge;
}
