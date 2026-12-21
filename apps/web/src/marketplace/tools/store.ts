import type {MarketDb} from "../passkey-api";
import type {Vault} from "../tasks/vault";
import {limit} from "./catalog";
import {ToolError, type Failure, type Library, type Plan, type Result, type Run, type Schedule, type Snapshot} from "./model";
import {nextCheck} from "./time";

export const ttl = 30 * 86_400_000;
export type Settings = {plan: Plan; schedule: Schedule};
export type Store = {db: MarketDb; key: Vault};
type Agent = {
    id: string;
    owner: string;
    revision: string;
    config: string;
    next_at: number | null;
    paused: number;
    last_at: number | null;
    issue: Failure | null;
};
type Claim = Agent & {lease: string; observed: string | null};
const agentFields = "id,owner,revision,config,next_at,paused,last_at,issue";
const configLabel = (owner: string, id: string, revision: string) => ["tools:config", owner, id, revision].join("|");
const reportLabel = (owner: string, id: string, event: string) => ["tools:result", owner, id, event].join("|");
const observedLabel = (a: Agent) => "tools:observed|" + a.owner + "|" + a.id + "|" + a.revision;

// Check ownership, revision and capacity inside the write. Two simultaneous saves cannot
// both claim the final slot. An edit invalidates an in-flight observation, even if the URL is unchanged.
export async function saveAgent(
    {db, key}: Store,
    owner: string,
    settings: Settings,
    now: number,
    editing?: {id: string; revision: string},
) {
    const id = editing?.id ?? crypto.randomUUID(),
        revision = crypto.randomUUID();
    const next = nextCheck(settings.schedule, now);
    const config = await key.seal(configLabel(owner, id, revision), settings);
    const room = `(? IS NULL OR (SELECT COUNT(*) FROM market_tool_agents WHERE owner=? AND next_at IS NOT NULL AND id<>?)<${limit.schedules})`;
    const row = editing
        ? await db
              .prepare(
                  `UPDATE market_tool_agents SET revision=?, config=?,updated=?, next_at=?,
        paused=0,lease=NULL,claimed_until=0,observed=NULL,last_at=NULL,issue=NULL
        WHERE owner=? AND id=? AND revision=? AND ${room} RETURNING id`,
              )
              .bind(revision, config, now, next, owner, id, editing.revision, next, owner, id)
              .first()
        : await db
              .prepare(
                  `INSERT INTO market_tool_agents(id,owner,revision,config,created,updated,next_at)
        SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM market_tool_agents WHERE owner=?)<${limit.agents} AND ${room} RETURNING id`,
              )
              .bind(id, owner, revision, config, now, now, next, owner, next, owner, id)
              .first();
    if (!row) {
        if (
            editing &&
            !(await db
                .prepare("SELECT id FROM market_tool_agents WHERE id=? AND owner=? AND revision=?")
                .bind(id, owner, editing.revision)
                .first())
        )
            throw new ToolError("stale");
        throw new ToolError("agent_limit");
    }
    return {id, revision};
}
export async function savedAgents({db, key}: Store, owner: string) {
    const agents = await db
        .prepare("SELECT " + agentFields + " FROM market_tool_agents WHERE owner=? ORDER BY updated DESC,id")
        .bind(owner)
        .all<Agent>();
    return Promise.all(
        agents.results.map(async (a) => ({
            id: a.id,
            revision: a.revision,
            next: a.next_at,
            last: a.last_at,
            paused: !!a.paused,
            issue: a.issue,
            ...(await key.open<Settings>(configLabel(owner, a.id, a.revision), a.config)),
        })),
    );
}

export async function listAgents({db, key}: Store, owner: string, now: number, before = Number.MAX_SAFE_INTEGER): Promise<Library> {
    const agents = await savedAgents({db, key}, owner);
    const runs = await db
        .prepare(
            `SELECT r.id,r.agent,r.created AS at,r.changed,r.unread,r.failure FROM market_tool_runs r WHERE r.owner=? AND r.created>=? AND r.id<? ORDER BY r.id DESC LIMIT ${limit.history + 1}`,
        )
        .bind(owner, now - ttl, before)
        .all<Run>();
    return {
        agents,
        runs: runs.results.slice(0, limit.history).map((r) => ({...r, changed: !!r.changed, unread: !!r.unread})),
        more: runs.results.length > limit.history,
    };
}

export async function readRun({db, key}: Store, owner: string, id: number, now: number) {
    const row = await db
        .prepare(
            `SELECT agent,event,report,failure FROM market_tool_runs r JOIN market_tool_agents a ON a.id=r.agent
        WHERE r.id=? AND a.owner=? AND r.created>=?`,
        )
        .bind(id, owner, now - ttl)
        .first<{agent: string; event: string; report: string | null; failure: Failure | null}>();
    if (!row) throw new ToolError("stale");
    const result = row.report ? await key.open<Result>(reportLabel(owner, row.agent, row.event), row.report) : null;
    await db.prepare("UPDATE market_tool_runs SET unread=0 WHERE id=? AND agent=?").bind(id, row.agent).run();
    return {result, failure: row.failure};
}

export async function controlAgent(
    {db, key}: Store,
    owner: string,
    id: string,
    revision: string,
    action: "delete" | "pause" | "resume",
    now: number,
) {
    if (action === "delete") {
        const removed = await db
            .prepare("DELETE FROM market_tool_agents WHERE owner=? AND id=? AND revision=? RETURNING id")
            .bind(owner, id, revision)
            .first();
        if (!removed) throw new ToolError("stale");
        return;
    }
    const agent = await db
        .prepare("SELECT " + agentFields + " FROM market_tool_agents WHERE owner=? AND id=? AND revision=?")
        .bind(owner, id, revision)
        .first<Agent>();
    if (!agent || !!agent.paused !== (action === "resume")) throw new ToolError("stale");
    const settings = await key.open<Settings>(configLabel(owner, id, revision), agent.config);
    if (settings.schedule.cadence === "manual") throw new ToolError("no_schedule");
    const next = action === "pause" ? null : nextCheck(settings.schedule, now);
    const updated = await db
        .prepare(
            `UPDATE market_tool_agents SET next_at=?,paused=?,updated=?,lease=NULL,claimed_until=0
        WHERE owner=? AND id=? AND revision=? AND paused=? AND (? IS NULL OR
        (SELECT COUNT(*) FROM market_tool_agents WHERE owner=? AND next_at IS NOT NULL)<${limit.schedules}) RETURNING id`,
        )
        .bind(next, Number(action === "pause"), now, owner, id, revision, agent.paused, next, owner)
        .first();
    if (!updated) throw new ToolError("agent_limit");
}

export async function claim({db, key}: Store, id: string, now: number, manual?: {owner: string; revision: string}) {
    const lease = crypto.randomUUID();
    const condition = manual ? "owner=? AND revision=?" : "next_at IS NOT NULL AND next_at<=? AND paused=0";
    const row = await db
        .prepare(
            `UPDATE market_tool_agents SET lease=?,claimed_until=?
        WHERE id=? AND claimed_until<=? AND ${condition} RETURNING ${agentFields},lease,observed`,
        )
        .bind(lease, now + 240_000, id, now, ...(manual ? [manual.owner, manual.revision] : [now]))
        .first<Claim>();
    if (!row) return null;
    const settings = await key.open<Settings>(configLabel(row.owner, id, row.revision), row.config);
    const previous = row.observed ? await key.open<Snapshot[]>(observedLabel(row), row.observed) : [];
    return {row, ...settings, previous};
}

export type Claimed = NonNullable<Awaited<ReturnType<typeof claim>>>;
export type Outcome = {result: Result; snapshots: Snapshot[]} | {failure: Failure};

// Commit the report and the comparison baseline together. A stopped, edited or
// deleted agent cannot publish late results. A failed read preserves the baseline.
export async function finish({db, key}: Store, task: Claimed, outcome: Outcome, manual: boolean, now: number) {
    const {row, schedule} = task;
    const {id, owner, lease, revision} = row;
    const next = manual ? row.next_at : nextCheck(schedule, now);
    const success = "result" in outcome ? outcome : null;
    const failure = "failure" in outcome ? outcome.failure : null;
    const changed = success?.result.change === "changed";
    const firstMatch = success?.result.change === "initial" && success.snapshots.some((sample) => sample.matched);
    const notify = !manual && (failure ? failure !== row.issue : changed || firstMatch || !!row.issue || schedule.notify === "always");
    const body = success ? await key.seal(reportLabel(owner, id, lease), success.result) : null;
    const observed = success ? await key.seal(observedLabel(row), success.snapshots) : row.observed;
    const statements = [
        db
            .prepare(
                `INSERT INTO market_tool_runs(agent,owner,event,created,changed,unread,failure,report)
        SELECT id,owner,?,?,?,?,?,? FROM market_tool_agents WHERE id=? AND lease=? AND revision=?`,
            )
            .bind(lease, now, Number(changed), Number(notify), failure, body, id, lease, revision),
    ];
    if (notify && schedule.push) {
        // Optional mirror in an existing briefing inbox. No names, source or result data leave this table.
        statements.push(
            db
                .prepare(
                    `INSERT INTO market_brief_messages(profile,event,created,content,device,push_at)
            SELECT id,?,?,?,device,CASE WHEN device IS NOT NULL THEN ? END FROM market_brief_profiles
            WHERE owner=? AND EXISTS(SELECT 1 FROM market_tool_runs WHERE event=?) ON CONFLICT(profile,event) DO NOTHING`,
                )
                .bind("t:" + lease, now, JSON.stringify({kind: "tools", failed: !!failure}), now, owner, lease),
        );
    }
    statements.push(
        db
            .prepare(
                `UPDATE market_tool_agents SET last_at=?,next_at=?,issue=?,observed=?,claimed_until=0,lease=NULL
        WHERE id=? AND lease=? AND revision=?`,
            )
            .bind(now, next, failure, observed, id, lease, revision),
    );
    await db.batch(statements);
    if (manual && !(await db.prepare("SELECT id FROM market_tool_runs WHERE event=?").bind(lease).first()))
        throw new ToolError("stale");
}
