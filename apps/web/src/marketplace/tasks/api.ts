import {getAddress} from "viem";
import {body, error, json, limited, object} from "../../lib/siwe-session";
import type {MarketplaceApiDependencies} from "../api";
import {SELLER_ORIGIN} from "../checkout";
import {marketReader, type Service} from "../service";
import {validateApprovals} from "./authority";
import {inHorizon, MAX_PAYMENTS, MINUTE, parsePlan, taskId} from "./plan";
import {listed, runTask, tick, type Runtime} from "./runner";
import {controlTask, createTask, existingTask, expireTasks, readResult, taskPage} from "./store";
import {markTick, recentTick} from "./scheduler";
import {revokeTaskGrant} from "./revoke-api";
import {vault} from "./vault";

async function runtime(deps: MarketplaceApiDependencies, service: Service): Promise<Runtime> {
    if (!deps.db) throw new Error("missing_task_db");
    return {
        db: deps.db,
        repo: deps.repo,
        ai: deps.ai,
        service,
        vault: await vault(deps.taskKey),
        chain: marketReader(deps.rpcUrl),
        now: () => deps.now ?? Date.now(),
    };
}

export async function taskApi(
    request: Request,
    deps: MarketplaceApiDependencies,
    service: Service,
    identity: {owner: string; wallet: boolean},
    now: number,
) {
    const {owner, wallet} = identity;
    const minute = Math.floor(now / MINUTE),
        until = (minute + 1) * MINUTE;
    if (!(await deps.repo.rateLimit(`market-task:${owner}:${minute}`, until, 45))) return limited(until, now);
    const input = await body(request, 72 * 1024);
    if (!object(input)) return error("invalid_request", 400);
    const {action, id} = input;
    const rt = await runtime(deps, service);
    if (action === "list" && typeof input.page === "number" && Number.isInteger(input.page) && input.page >= 0 && input.page <= 5000)
        return json(await taskPage(rt.db, rt.vault, owner, input.page));
    if (
        action === "result" &&
        taskId(id) &&
        typeof input.pos === "number" &&
        Number.isInteger(input.pos) &&
        input.pos >= 0 &&
        input.pos < MAX_PAYMENTS
    ) {
        const result = await readResult(rt.db, rt.vault, owner, id, input.pos);
        return result ? json(result) : error("not_found", 404);
    }
    if (!wallet && !["pause", "cancel", "stop-all"].includes(String(action))) return error("login_required", 401);
    if (action === "revoke") {
        if (!(await deps.repo.rateLimit(`market-revoke:${owner}:${minute}`, until, 6))) return limited(until, now);
        return revokeTaskGrant(rt, owner, input);
    }
    if (action === "create") {
        if (!deps.jobs || !deps.defer) return error("unavailable", 503);
        if (!(await deps.repo.rateLimit(`market-create:${owner}:${minute}`, until, 4))) return limited(until, now);
        const plan = parsePlan(input.plan);
        if (!plan || !inHorizon(plan, now)) return error("invalid_request", 400);
        const approvals = await validateApprovals(plan, getAddress(owner), input.approvals).catch(() => null);
        if (!approvals) return error("invalid_signature", 403);
        const existing = () => existingTask(rt.db, rt.vault, owner, plan);
        if (await existing()) return json({id: plan.id});
        if (!(await listed(service, plan))) return error("listing_changed", 409);
        try {
            if (!(await createTask(rt.db, rt.vault, owner, plan, approvals, now))) return error("task_limit", 409);
        } catch (cause) {
            if (await existing()) return json({id: plan.id});
            throw cause;
        }
        // The D1 row stays due if delivery fails. The next scan can safely dispatch its ID again.
        if (plan.start <= rt.now())
            deps.defer(
                deps.jobs.send(plan.id).then(
                    () => {},
                    () => {
                        throw new Error("task_dispatch_failed");
                    },
                ),
            );
        return json({id: plan.id}, 201);
    }
    if (action === "stop-all" || (taskId(id) && (action === "pause" || action === "cancel" || action === "resume"))) {
        const changed = await controlTask(rt.db, owner, action, taskId(id) ? id : "", now);
        if (!changed) return error("not_found", 404);
        return json({ok: true});
    }
    return error("invalid_request", 400);
}

function background(deps: MarketplaceApiDependencies) {
    return runtime(deps, {
        base: SELLER_ORIGIN,
        db: deps.db,
        rpcUrl: deps.rpcUrl,
        defer: deps.defer,
        fetcher: deps.fetcher ?? ((url, init) => fetch(url, init)),
    });
}

export async function scheduledMarket(deps: MarketplaceApiDependencies, at: number) {
    const {jobs} = deps;
    if (!jobs) throw new Error("missing_task_queue");
    const rt = await background(deps);
    if (new Date(at).getUTCMinutes() === 17) await expireTasks(rt.db, rt.now());
    await tick(rt, (id) => jobs.send(id));
    // The consumer, not the producer, confirms end-to-end availability even on idle days.
    if (!(await recentTick(rt.db, at, 2 * MINUTE))) await jobs.send(at);
}

export async function consumeMarket(deps: MarketplaceApiDependencies, message: unknown) {
    const rt = await background(deps);
    if (typeof message === "number" && Number.isSafeInteger(message) && message > 0 && message <= rt.now()) {
        await markTick(rt.db, message);
        return;
    }
    if (!taskId(message)) throw new Error("invalid_task_message");
    // D1 checks the lease, owner, state and due time again on every delivery.
    try {
        await runTask(rt, message);
    } catch {
        throw new Error("task_processing_failed");
    }
}
