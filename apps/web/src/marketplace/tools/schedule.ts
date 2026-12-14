import type {MarketplaceApiDependencies} from "../api";
import {vault} from "../tasks/vault";
import {tokenHash} from "../../lib/siwe-session";
import {execute} from "./execute";
import {ToolError, failureOf, uuid} from "./model";
import {claim, finish, ttl, type Store, type Outcome} from "./store";

export async function dispatchTools({db, jobs, taskKey}: MarketplaceApiDependencies, at: number) {
    if (!db || !jobs || !taskKey) return;
    if (new Date(at).getUTCMinutes() === 37) {
        await db
            .prepare(
                `DELETE FROM market_tool_runs WHERE id IN (
            SELECT id FROM market_tool_runs WHERE created<? ORDER BY created LIMIT 500)`,
            )
            .bind(at - ttl)
            .run();
    }
    const pending = await db
        .prepare(
            `SELECT id FROM market_tool_agents WHERE next_at IS NOT NULL AND next_at<=? AND claimed_until<=?
        ORDER BY next_at LIMIT 10`,
        )
        .bind(at, at)
        .all<{id: string}>();
    await Promise.all(pending.results.map((row) => jobs.send("tools:" + row.id)));
}

export async function runAgent(
    deps: MarketplaceApiDependencies,
    store: Store,
    id: string,
    manual?: {owner: string; revision: string; actor: string},
) {
    const start = deps.now ?? Date.now();
    const task = await claim(store, id, start, manual);
    if (!task) {
        if (manual) throw new ToolError("stale");
        return;
    }
    const owner = task.row.owner;
    let outcome: Outcome;
    try {
        const actor = manual?.actor ?? "saved-" + (await tokenHash(owner));
        outcome = await execute(
            task.plan,
            {deps, actor, owner, at: start},
            task.previous,
            !manual && !task.row.issue && task.schedule.notify === "changed",
        );
    } catch (err) {
        outcome = {failure: failureOf(err)};
    }
    await finish(store, task, outcome, !!manual, deps.now ?? Date.now());
    if (manual) {
        if ("failure" in outcome) throw new ToolError(outcome.failure);
        return outcome.result;
    }
}

export async function consumeTools(deps: MarketplaceApiDependencies, message: string) {
    const id = message.slice(6);
    if (!message.startsWith("tools:") || !uuid.safeParse(id).success || !deps.db || !deps.taskKey) throw Error("invalid_tool_message");
    try {
        await runAgent(deps, {db: deps.db, key: await vault(deps.taskKey)}, id);
    } catch {
        throw Error("tool_processing_failed");
    }
}
