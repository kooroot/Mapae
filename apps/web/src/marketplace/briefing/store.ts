import type {MarketDb} from "../passkey-api";
import type {Vault} from "../tasks/vault";
import {nextDaily, type DailyReport} from "./daily";
import type {Watch, Swing} from "./watch";

export const RETENTION = 30 * 86_400_000;
const PAGE = 12;
export type Profile = {
    id: string;
    owner: string;
    rev: string;
    preferences: string;
    updated: number;
    next_daily: number | null;
    last_day: string | null;
    seen: number;
    device: string | null;
};
export type Message = {id: number; created: number; content: Swing | DailyReport | {kind:"tools";failed:boolean}};
export type SubscriptionInfo = {revision: string; watch: Watch; next: number | null; device: string | null};
export type Inbox = {profile: SubscriptionInfo | null; messages: Message[]; more: boolean; seen: number; unread: number};

export function profileFor(db: MarketDb, owner: string) {
    return db
        .prepare("SELECT id,owner,rev,preferences,updated,next_daily,last_day,seen,device FROM market_brief_profiles WHERE owner=?")
        .bind(owner)
        .first<Profile>();
}

const label = (id: string, revision: string) => "brief:settings|" + id + "|" + revision;
export function preferences(vault: Vault, row: Profile) {
    return vault.open<Watch>(label(row.id, row.rev), row.preferences);
}

/** A stale tab cannot resurrect a deleted profile or overwrite a newer device's changes. */
export async function saveWatch(db: MarketDb, vault: Vault, owner: string, watch: Watch, revision: string | null, now: number) {
    const old = await profileFor(db, owner);
    if ((old?.rev ?? null) !== revision) return false;
    const id = old?.id ?? crypto.randomUUID(),
        rev = crypto.randomUUID();
    const sealed = await vault.seal(label(id, rev), watch);
    const due = nextDaily(watch, now, old?.last_day ?? null);
    // The indexed instrument is the Upbit KRW pair for daily close rules, the CMC symbol for rolling USD rules.
    const instruments = watch.alerts ? watch.coins.map((coin) => watch.period === "close" ? "KRW-" + coin : coin) : [];
    await db.batch([
        old
            ? db
                  .prepare(
                      `UPDATE market_brief_profiles SET rev=?,preferences=?,updated=?,next_daily=?
            WHERE id=? AND owner=? AND rev=?`,
                  )
                  .bind(rev, sealed, now, due, id, owner, revision)
            : db
                  .prepare(
                      `INSERT INTO market_brief_profiles(id,owner,rev,preferences,updated,next_daily)
                VALUES(?,?,?,?,?,?) ON CONFLICT(owner) DO NOTHING`,
                  )
                  .bind(id, owner, rev, sealed, now, due),
        db
            .prepare(
                `DELETE FROM market_brief_rules WHERE profile=? AND
            EXISTS (SELECT 1 FROM market_brief_profiles WHERE id=? AND rev=?)`,
            )
            .bind(id, id, rev),
        db
            .prepare(
                `INSERT INTO market_brief_rules(profile,coin,period,threshold)
            SELECT id_profile.id, picks.value, ?, ? FROM market_brief_profiles AS id_profile, json_each(?) AS picks
            WHERE id_profile.id=? AND id_profile.rev=?`,
            )
            .bind(watch.period === "close" ? "day" : watch.period, watch.threshold, JSON.stringify(instruments), id, rev),
    ]);
    return (await profileFor(db, owner))?.rev === rev;
}

export async function readInbox(db: MarketDb, vault: Vault, owner: string, now: number, before: number): Promise<Inbox> {
    const row = await profileFor(db, owner);
    if (!row) return {profile: null, messages: [], more: false, seen: 0, unread: 0};
    const [watch, items, count] = await Promise.all([
        preferences(vault, row),
        db
            .prepare(
                `SELECT id,created,content FROM market_brief_messages
            WHERE profile=? AND id<? AND created>=? ORDER BY id DESC LIMIT ?`,
            )
            .bind(row.id, before, now - RETENTION, PAGE + 1)
            .all<{id: number; created: number; content: string}>(),
        db
            .prepare(
                `SELECT count(*) AS n FROM (SELECT id FROM market_brief_messages
            WHERE profile=? AND id>? AND created>=? ORDER BY id DESC LIMIT 100)`,
            )
            .bind(row.id, row.seen, now - RETENTION)
            .first<{n: number}>(),
    ]);
    return {
        profile: {revision: row.rev, watch, next: row.next_daily, device: row.device},
        messages: items.results.slice(0, PAGE).map((r) => ({id: r.id, created: r.created, content: JSON.parse(r.content)})),
        more: items.results.length > PAGE,
        seen: row.seen,
        unread: count?.n ?? 0,
    };
}

export async function markRead(db: MarketDb, owner: string, through: number) {
    await db
        .prepare(
            `UPDATE market_brief_profiles SET seen=max(seen,?) WHERE owner=?
        AND EXISTS (SELECT 1 FROM market_brief_messages WHERE profile=market_brief_profiles.id AND id=?)`,
        )
        .bind(through, owner, through)
        .run();
}

export async function deleteWatch(db: MarketDb, owner: string, revision: string) {
    return !!(await db.prepare("DELETE FROM market_brief_profiles WHERE owner=? AND rev=? RETURNING id").bind(owner, revision).first());
}
