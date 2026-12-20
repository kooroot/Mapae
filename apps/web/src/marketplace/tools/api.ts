import {z} from "zod";
import {body, error, json, limited} from "../../lib/siwe-session";
import type {MarketplaceApiDependencies} from "../api";
import {vault} from "../tasks/vault";
import {execute} from "./execute";
import {catalog, isReview} from "./catalog";
import {planSchema, scheduleSchema, ToolError, uuid} from "./model";
import {runAgent} from "./schedule";
import {controlAgent, listAgents, readRun, saveAgent} from "./store";

const ref = z.strictObject({id: uuid, revision: uuid});
const index = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const action = z.discriminatedUnion("action", [
    z.strictObject({action: z.literal("list"), before: index.optional()}),
    z.strictObject({action: z.literal("read"), run: index}),
    z.strictObject({action: z.literal("save"), plan: planSchema, schedule: scheduleSchema, editing: ref.optional()}),
    z.strictObject({action: z.enum(["delete", "pause", "resume", "start"]), ...ref.shape}),
    z.strictObject({action: z.literal("preview"), plan: planSchema}),
]);

export async function toolsApi(request: Request, deps: MarketplaceApiDependencies, actor: string, now: number, owner?: string) {
    const minute = Math.floor(now / 60000),
        until = (minute + 1) * 60000;
    const allow = (key: string, quota: number) => deps.repo.rateLimit("tools-" + key + ":" + minute, until, quota);
    if (!(await allow((owner ? "access:" : "guest:") + actor, owner ? 45 : 10))) return limited(until, now);
    const input = action.safeParse(await body(request, 92 * 1024));
    if (!input.success) return error("invalid_request", 400);
    const v = input.data;
    if (!owner && (v.action !== "preview" || catalog[v.plan.tool].input === "account")) return error("login_required", 401);
    if ((v.action === "preview" || v.action === "start") && !(await allow("run:" + actor, 7))) return limited(until, now);
    try {
        if (v.action === "preview") {
            return json((await execute(v.plan, {actor, owner, at: now, deps})).result);
        }
        if (!owner || !deps.db || !deps.taskKey) return error("unavailable", 503);
        const store = {db: deps.db, key: await vault(deps.taskKey)};
        if (v.action === "list") return json(await listAgents(store, owner, now, v.before));
        if (v.action === "read") return json(await readRun(store, owner, v.run, now));
        if (!(await allow("update:" + owner, 12))) return limited(until, now);
        if (v.action === "save") {
            if (isReview(v.plan.tool) && v.schedule.notify !== "changed") return error("invalid_request", 400);
            if (v.schedule.cadence !== "manual" && !deps.jobs) throw new ToolError("no_schedule");
            return json(await saveAgent(store, owner, {plan: v.plan, schedule: v.schedule}, now, v.editing));
        }
        if (v.action === "start") return json(await runAgent(deps, store, v.id, {owner, revision: v.revision, actor}));
        await controlAgent(store, owner, v.id, v.revision, v.action, now);
        return json({ok: true});
    } catch (e) {
        if (!(e instanceof ToolError)) throw e;
        if (e.code === "rate_limited") return error("rate_limited", 429);
        // Keep tool failures separate from Marketplace purchase refusal codes.
        return json({failure: e.code});
    }
}
