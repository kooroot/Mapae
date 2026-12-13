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

export async function recentTick(db: MarketDb, now: number, maxAge = 5 * 60_000) {
    const row = await db.prepare("SELECT last_success FROM market_scheduler WHERE id = 1").first<{last_success: number}>();
    return !!row && row.last_success <= now && now - row.last_success <= maxAge;
}
