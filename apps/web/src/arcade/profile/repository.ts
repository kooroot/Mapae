import type {D1Database} from "@cloudflare/workers-types";

type Identity = {owner: string; origin: string; expires_at: number};
export type Challenge = Identity & {message: string};
export interface ProfileRepository {
    /** Takes `cost` (one when absent) from the bucket, or nothing at all when that would pass `limit`. */
    rateLimit(bucket: string, until: number, limit: number, cost?: number): Promise<boolean>;
    challenge(hash: string, value: Challenge): Promise<void>;
    consumeChallenge(hash: string, origin: string, now: number): Promise<Challenge | null>;
    session(hash: string, value: Identity): Promise<void>;
    identity(hash: string, origin: string, now: number): Promise<Identity | null>;
    logout(hash: string): Promise<void>;
    cleanup(now: number): Promise<void>;
}
/** SQL conditions, not process memory, serialize challenge consumption and session access. */
export function profileRepository(db: Pick<D1Database, "prepare" | "batch">): ProfileRepository {
    return {
        async rateLimit(bucket, until, limit, cost = 1) {
            const row = await db.prepare("INSERT INTO arcade_auth_limits (bucket, count, expires_at) SELECT ?1, ?4, ?2 WHERE ?4 <= ?3 ON CONFLICT(bucket) DO UPDATE SET count = count + ?4 WHERE count + ?4 <= ?3 RETURNING count").bind(bucket, until, limit, cost).first();
            return !!row;
        },
        async challenge(hash, v) {await db.prepare("INSERT INTO arcade_login_challenges (token_hash, owner, origin, message, expires_at) VALUES (?, ?, ?, ?, ?)").bind(hash, v.owner, v.origin, v.message, v.expires_at).run();},
        consumeChallenge(hash, origin, now) {return db.prepare("DELETE FROM arcade_login_challenges WHERE token_hash = ? AND origin = ? AND expires_at > ? RETURNING owner, origin, message, expires_at").bind(hash, origin, now).first<Challenge>();},
        async session(hash, v) {await db.prepare("INSERT INTO arcade_sessions (token_hash, owner, origin, expires_at) VALUES (?, ?, ?, ?)").bind(hash, v.owner, v.origin, v.expires_at).run();},
        identity(hash, origin, now) {return db.prepare("SELECT owner, origin, expires_at FROM arcade_sessions WHERE token_hash = ? AND origin = ? AND expires_at > ?").bind(hash, origin, now).first<Identity>();},
        async logout(hash) {await db.prepare("DELETE FROM arcade_sessions WHERE token_hash = ?").bind(hash).run();},
        async cleanup(now) {await db.batch([
            db.prepare("DELETE FROM arcade_login_challenges WHERE expires_at <= ?").bind(now),
            db.prepare("DELETE FROM arcade_sessions WHERE expires_at <= ?").bind(now),
            db.prepare("DELETE FROM arcade_auth_limits WHERE expires_at <= ?").bind(now),
        ]);},
    };
}
