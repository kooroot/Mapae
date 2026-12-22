import type {MarketplaceApiDependencies} from "../api";
import {catalog, isAI, isReview, label} from "./catalog";
import {giwaCheck} from "./giwa";
import {reviewOrders} from "./orders";
import {developer} from "./developer";
import {signalReport} from "./signals";
import {whaleReader, whaleWatch} from "./portfolio";
import {onchain} from "./chain";
import {ToolError, type Plan, type Sample, type Snapshot, type Result} from "./model";
import {compareSamples, monitor} from "./monitor";
import {publicReader} from "./public-web";
import {evidence} from "./evidence";
import {research} from "./research";
import {write} from "./ai";
import {aiBudget} from "../agent-api";

export type Execution = {deps: MarketplaceApiDependencies; actor: string; owner?: string; at: number};

export async function execute(plan: Plan, ctx: Execution, previous: Snapshot[] = [], onlyChanges = false) {
    const {deps, at} = ctx;
    const group = catalog[plan.tool].group;
    if (isReview(plan.tool) && (plan.steps.length || plan.instruction)) throw new ToolError("invalid_request");
    let samples: Sample[];
    if (plan.tool === "giwa") samples = await giwaCheck(plan, ctx, previous);
    else if (plan.tool === "signals") samples = await signalReport(plan, ctx);
    else if (plan.tool === "whales") samples = await whaleWatch(plan, whaleReader(deps.rpcUrl), previous);
    else if (plan.tool === "orders") samples = [await reviewOrders(ctx, plan.locale === "ko")];
    else if (group === "web") samples = await monitor(plan, publicReader(deps, at));
    else if (plan.tool === "evidence") samples = await evidence(plan, publicReader(deps, at));
    else if (group === "research") samples = await research(plan, publicReader(deps, at));
    else if (group === "writing" || group === "documents")
        samples = [{id: plan.tool, lines: plan.inputs, output: {title: label(plan.tool, plan.locale), text: ""}}];
    else if (group === "developers") samples = await developer(plan, ctx);
    else samples = await onchain(plan, ctx);
    const {snapshots, change} = await compareSamples(samples, previous, plan.locale === "ko");
    const outputs = samples.map((item) => item.output);
    const result: Result = {at, outputs, change, ai: false};
    if (isReview(plan.tool)) {
        result.review = plan.tool;
        return {result, snapshots};
    }
    if (onlyChanges && change === "same") {
        // Preserve the latest source report in the dashboard even when there is no notification.
        if (!isAI(plan.tool)) return {result, snapshots};
        result.outputs = [
            {
                title: label(plan.tool, plan.locale),
                text:
                    plan.locale === "ko"
                        ? "자료에 변화가 없어 추가 분석을 건너뛰었어요."
                        : "No change in sources. Further processing was skipped.",
            },
        ];
        return {result, snapshots};
    }
    const writer = {ai: deps.ai, budget: aiBudget(deps.repo, ctx.actor, at)};
    if (isAI(plan.tool)) {
        const first = await write(writer, plan, outputs);
        result.outputs = [first.output];
        result.ai = first.ai;
    }
    for (const [i, step] of plan.steps.entries()) {
        const next = await write(writer, plan, i === 0 ? result.outputs : result.outputs.slice(-1), step);
        result.outputs.push(next.output);
        result.ai = true;
    }
    return {result, snapshots};
}
