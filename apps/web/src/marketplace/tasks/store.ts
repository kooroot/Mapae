import {decodeDelegations} from "@metamask/smart-accounts-kit/utils";
import {keccak256} from "viem";
import {toTokenAmount} from "@mapae/shared";
import type {MarketDb} from "../passkey-api";
import {due, ends, HORIZON, MINUTE, WINDOW, type Plan} from "./plan";
import type {Control, Result, StepRow, Task, TaskPage, TaskRow} from "./model";
import type {Vault} from "./vault";
import type {validateApprovals} from "./authority";

export const tag = (owner: string, id: string) => owner.toLowerCase() + "|" + id;
const PAGE = 12;

/** A lost registration response may be retried using the original plan ID.
 * Never reopen a stopped task or let the same ID identify a different plan. */
export async function existingTask(db: MarketDb, vault: Vault, owner: string, plan: Plan) {
    const found = await db.prepare("SELECT plan FROM market_tasks WHERE id = ? AND owner = ?").bind(plan.id, owner).first<{plan: string}>();
    if (!found) return false;
    const saved = await vault.open<Plan>(tag(owner, plan.id), found.plan);
    return JSON.stringify(saved) === JSON.stringify(plan);
}

export async function createTask(
    db: MarketDb,
    vault: Vault,
    owner: string,
    plan: Plan,
    validated: Awaited<ReturnType<typeof validateApprovals>>,
    now: number,
) {
    const label = tag(owner, plan.id);
    const {payer, permits, agents} = validated;
    const stored = await vault.seal(label, plan);
    const header = db
        .prepare(
            `INSERT INTO market_tasks(id,owner,payer,plan,created,expires,budget,state,next_at)
        SELECT ?,?,?,?,?,?,?,'active',? WHERE (SELECT count(*) FROM market_tasks WHERE owner = ? AND state IN ('active','paused')) < 20`,
        )
        .bind(plan.id, owner, payer, stored, now, ends(plan), Number(toTokenAmount(plan.budget)), plan.start, owner);
    const items = await Promise.all(
        permits.map(async (permit, pos) => {
            const start = due(plan, Math.floor(pos / plan.items.length));
            const index = pos % plan.items.length;
            const {listing} = plan.items[index]!;
            const leaf = keccak256(decodeDelegations(permit.permissionContext)[0]!.signature);
            const encrypted = await vault.seal(label + "|permit|" + pos, permit);
            return db
                .prepare(
                    `INSERT INTO market_steps(task,pos,agent,leaf,pay_to,price,due,expires,permit,state)
            SELECT ?,?,?,?,?,?,?,?,?,'ready' WHERE EXISTS (SELECT 1 FROM market_tasks WHERE id = ? AND owner = ? AND created = ?)`,
                )
                .bind(
                    plan.id,
                    pos,
                    agents[index],
                    leaf,
                    listing.payTo,
                    Number(toTokenAmount(listing.price)),
                    start,
                    start + WINDOW,
                    encrypted,
                    plan.id,
                    owner,
                    now,
                );
        }),
    );
    // One D1 transaction. A duplicate task ID or a reused authorization rolls it all back.
    await db.batch([header, ...items]);
    return !!(await db.prepare("SELECT id FROM market_tasks WHERE id = ? AND owner = ? AND created = ?").bind(plan.id, owner, now).first());
}

export async function taskPage(db: MarketDb, vault: Vault, owner: string, page: number): Promise<TaskPage> {
    const rows = (
        await db
            .prepare("SELECT * FROM market_tasks WHERE owner = ? ORDER BY created DESC, id DESC LIMIT ? OFFSET ?")
            .bind(owner, PAGE + 1, page * PAGE)
            .all<TaskRow>()
    ).results;
    if (!rows.length) return {tasks: [], more: false};
    const list = rows.slice(0, PAGE);
    const steps = (
        await db
            .prepare(
                `SELECT task,pos,agent,price,due,state,reason,started,tx,(state = 'paid' AND result IS NOT NULL) AS available
        FROM market_steps WHERE task IN (${list.map(() => "?").join(",")}) ORDER BY pos`,
            )
            .bind(...list.map((r) => r.id))
            .all<Pick<StepRow, "task" | "pos" | "agent" | "price" | "due" | "state" | "reason" | "started" | "tx"> & {available: number}>()
    ).results;
    const tasks = await Promise.all(
        list.map(async (row): Promise<Task> => ({
            plan: await vault.open<Plan>(tag(owner, row.id), row.plan),
            payer: row.payer,
            state: row.state,
            created: row.created,
            next: row.next_at,
            steps: steps
                .filter((s) => s.task === row.id)
                .map((s) => ({
                    pos: s.pos,
                    agent: s.agent,
                    price: s.price,
                    due: s.due,
                    state: s.state,
                    reason: s.reason,
                    started: s.started,
                    tx: s.tx,
                    available: !!s.available,
                })),
        })),
    );
    return {tasks, more: rows.length > PAGE};
}

export function openResult(vault: Vault, owner: string, id: string, pos: number, sealed: string) {
    return vault.open<Result>(tag(owner, id) + "|result|" + pos, sealed);
}

export async function readResult(db: MarketDb, vault: Vault, owner: string, id: string, pos: number) {
    const step = await db
        .prepare(
            `SELECT result FROM market_steps JOIN market_tasks ON id = task
        WHERE owner = ? AND task = ? AND pos = ? AND market_steps.state = 'paid' AND market_steps.reason IS NULL`,
        )
        .bind(owner, id, pos)
        .first<{result: string | null}>();
    return step?.result ? openResult(vault, owner, id, pos, step.result) : null;
}

/** Longer than a message normally waits in the queue. A lost one is sent again after it. */
const MARK = 3 * MINUTE;
/** A stopped task must not keep the wallet's next one waiting for a message that will do nothing. */
const dropMark = "claimed_until = CASE WHEN lease = 'queued' THEN 0 ELSE claimed_until END";

export async function controlTask(db: MarketDb, owner: string, action: Control, id: string, now: number) {
    if (action === "resume" || action === "pause") {
        const resume = action === "resume";
        const changed = await db
            .prepare(
                `UPDATE market_tasks SET state = ?, ${dropMark}
            WHERE id = ? AND owner = ? AND state = ? AND expires > ? AND next_at IS NOT NULL RETURNING id`,
            )
            .bind(resume ? "active" : "paused", id, owner, resume ? "paused" : "active", now)
            .first();
        return !!changed;
    }
    const filter = action === "stop-all" ? "owner = ?" : "owner = ? AND id = ?";
    const args = action === "stop-all" ? [owner] : [owner, id];
    // Recheck task state at the point of release. In-flight payments can still settle.
    await db.batch([
        db
            .prepare(
                `UPDATE market_tasks SET state = 'cancelled', next_at = NULL, ${dropMark}
            WHERE ${filter} AND state IN ('active','paused')`,
            )
            .bind(...args),
        db
            .prepare(
                `UPDATE market_steps SET permit = NULL, state = 'cancelled'
            WHERE state = 'ready' AND task IN (SELECT id FROM market_tasks WHERE ${filter} AND state = 'cancelled')`,
            )
            .bind(...args),
    ]);
    return (
        action === "stop-all" ||
        !!(await db.prepare("SELECT 1 FROM market_tasks WHERE id = ? AND owner = ? AND state = 'cancelled'").bind(id, owner).first())
    );
}

/** Serialise dispatches from the same wallet across all jobs. A run or a message on its way to
 * another task takes the wallet's turn, while a task's own mark is what lets its message in.
 * An uncertain settlement holds later work until it is reconciled, so two jobs cannot spend
 * the same reserve. */
const availableOwner = `NOT EXISTS (
    SELECT 1 FROM market_tasks other
    WHERE other.owner = market_tasks.owner
      AND ((other.claimed_until > ? AND (other.id != market_tasks.id OR other.lease != 'queued')) OR EXISTS (
        SELECT 1 FROM market_steps s WHERE s.task = other.id AND s.state = 'sent'
      ))
)`;

/** Marks the first due task of each free wallet, so that no other scan sends it while its message
 * is on the way. One write, and only the head of a wallet's line: a wallet never has two marks. */
export async function enqueue(db: MarketDb, now: number) {
    const {results} = await db
        .prepare(
            `UPDATE market_tasks SET lease = 'queued', claimed_until = ? WHERE id IN (
            SELECT id FROM market_tasks WHERE state = 'active' AND next_at <= ? AND claimed_until <= ?
            AND ${availableOwner}
            AND id = (SELECT q.id FROM market_tasks q WHERE q.owner = market_tasks.owner
               AND q.state = 'active' AND q.next_at IS NOT NULL ORDER BY q.next_at, q.created, q.id LIMIT 1)
            ORDER BY next_at, created, id LIMIT 50) RETURNING id`,
        )
        .bind(now + MARK, now, now, now)
        .all<{id: string}>();
    return results.map(({id}) => id);
}

/** The first message to arrive replaces the mark with a lease of its own. Every later one finds it taken. */
export async function claim(db: MarketDb, id: string, now: number) {
    return db
        .prepare(
            `UPDATE market_tasks SET lease = ?, claimed_until = ?
        WHERE id = ? AND state = 'active' AND next_at <= ? AND (claimed_until <= ? OR lease = 'queued')
        AND ${availableOwner} RETURNING *`,
        )
        .bind(crypto.randomUUID(), now + 6 * MINUTE, id, now, now, now)
        .first<TaskRow>();
}

export async function release(db: MarketDb, task: TaskRow, retryAfter = 0) {
    const next = await db
        .prepare("SELECT min(due) AS at FROM market_steps WHERE task = ? AND state = 'ready'")
        .bind(task.id)
        .first<{at: number | null}>();
    await db
        .prepare(
            `UPDATE market_tasks SET lease = NULL, claimed_until = 0,
        next_at = CASE WHEN state = 'cancelled' THEN NULL ELSE ? END,
        state = CASE WHEN state != 'cancelled' AND ? IS NULL AND NOT EXISTS
            (SELECT 1 FROM market_steps WHERE task = ? AND state = 'sent') THEN 'done' ELSE state END
        WHERE id = ? AND lease = ?`,
        )
        .bind(next?.at ? Math.max(next.at, retryAfter) : null, next?.at ?? null, task.id, task.id, task.lease)
        .run();
}

/** Step ownership, expiry and budget reservation form one conditional write. A sent step never becomes ready again. */
export async function reserve(db: MarketDb, task: TaskRow, pos: number, block: bigint, now: number) {
    const changed = await db
        .prepare(
            `UPDATE market_steps SET state = 'sent', started = ?, block_start = ?, checked = ?, permit = NULL
        WHERE task = ? AND pos = ? AND state = 'ready' AND due <= ? AND expires > ?
        AND EXISTS (SELECT 1 FROM market_tasks t WHERE t.id = ? AND t.state = 'active' AND t.lease = ? AND t.claimed_until > ?
          AND t.budget >= market_steps.price + (SELECT coalesce(sum(s.price), 0) FROM market_steps s
            WHERE s.task = t.id AND s.state IN ('sent','paid')))
        AND NOT EXISTS (SELECT 1 FROM market_steps s WHERE s.task = ? AND s.state = 'sent')
        RETURNING pos`,
        )
        .bind(now, String(block), now, task.id, pos, now, now + 30_000, task.id, task.lease, now, task.id)
        .first();
    return !!changed;
}

export async function expireTasks(db: MarketDb, now: number) {
    await db.batch([
        db
            .prepare(
                `UPDATE market_steps SET state = 'skipped', reason = 'window', permit = NULL
            WHERE state = 'ready' AND expires <= ?`,
            )
            .bind(now),
        db
            .prepare(
                `UPDATE market_tasks SET state = 'done', next_at = NULL WHERE expires <= ?
            AND state IN ('paused','active') AND NOT EXISTS (SELECT 1 FROM market_steps s WHERE s.task = market_tasks.id AND s.state = 'sent')`,
            )
            .bind(now),
        db.prepare("DELETE FROM market_tasks WHERE id IN (SELECT id FROM market_tasks WHERE expires < ? LIMIT 100)").bind(now - HORIZON),
        // A scheduled result stays available for 90 days after task expiry, including
        // the first purchase of a long schedule. The leaf index scopes each lookup.
        db.prepare(`DELETE FROM market_sales WHERE leaf IN (SELECT a.leaf FROM market_sales a WHERE a.created < ?
            AND NOT EXISTS (SELECT 1 FROM market_steps s WHERE s.leaf=a.leaf) LIMIT 500)`).bind(now - HORIZON),
    ]);
}
