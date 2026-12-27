import {isDelegationRevoked} from "@mapae/delegation/revocation";
import {REDEEMED_DELEGATION_EVENT, ROOT_AUTHORITY} from "@mapae/delegation/delegation-abi";
import {giwaSepolia, MOCK_USDC, PAYMENT_SIGNATURE_HEADER} from "@mapae/shared";
import {inspectPayload, usablePayload} from "@mapae/shared/delivery";
import {erc20Abi, keccak256, type TransactionReceipt} from "viem";
import type {ProfileRepository} from "../../arcade/profile/repository";
import {deployment, publicClient} from "../../lib/chain-client";
import {tokenHash} from "../../lib/siwe-session";
import {parseBudget, PROMPT_LIMIT, sensitiveInput} from "../agent";
import {agentResponse, type MarketAI} from "../agent-api";
import {sameListing, record} from "../checkout";
import {currentListing, readFacilitators, relay} from "../checkout-api";
import {requestProduct} from "../charge";
import {confirmSale} from "../sales";
import {canonicalReceipt, confirmation, matchSale, safeHeight} from "../orders/evidence";
import {accepts, inspectResult} from "../orders/model";
import type {Service} from "../service";
import type {MarketDb} from "../passkey-api";
import type {Result, StepRow, TaskRow} from "./model";
import {checkWatch} from "./condition";
import {taskRoot, type Permit} from "./authority";
import {MINUTE, shouldRun, type Plan} from "./plan";
import {claim, enqueue, readResult, release, reserve, tag} from "./store";
import type {Vault} from "./vault";

export type Runtime = {
    db: MarketDb;
    vault: Vault;
    service: Service;
    repo: ProfileRepository;
    ai?: MarketAI;
    chain: typeof publicClient;
    now: () => number;
};
const manager = deployment.environment.DelegationManager;

export async function listed(service: Service, plan: Plan) {
    const signers = await readFacilitators(service);
    if (!signers || signers.join() !== plan.facilitators.join()) return false;
    for (const {listing} of plan.items) {
        const fresh = await currentListing(service, listing);
        if (!fresh || !sameListing(fresh, listing)) return false;
    }
    return true;
}

const sealResult = (rt: Runtime, task: TaskRow, step: StepRow, result: Result) =>
    rt.vault.seal(tag(task.owner, task.id) + "|result|" + step.pos, result);

/** Without a result of its own, a settlement found later keeps the one `keep` stored. */
async function settle(
    rt: Runtime,
    task: TaskRow,
    step: StepRow,
    receipt: TransactionReceipt,
    result?: Result,
    reason: string | null = null,
) {
    const proof = {leaf: step.leaf, payer: task.payer, pay_to: step.pay_to, price: step.price};
    if (!matchSale(proof, receipt)) return false;
    const sealed = result ? await sealResult(rt, task, step, result) : null;
    const changed = await rt.db
        .prepare(
            `UPDATE market_steps SET state = 'paid', tx = ?1, result = coalesce(?2, result),
            reason = CASE WHEN ?2 IS NOT NULL THEN ?6 WHEN result IS NULL THEN 'delivery' ELSE reason END
        WHERE task = ?3 AND pos = ?4 AND state = 'sent' AND leaf = ?5 RETURNING pos`,
        )
        .bind(receipt.transactionHash, sealed, task.id, step.pos, step.leaf, reason)
        .first();
    if (!changed) return false;
    await confirmSale(rt.db, receipt, rt.now()).catch(() => {});
    return true;
}

/** Only the call that paid ever holds what the seller delivered. When it cannot prove the
 * settlement, the content waits on the sent step: `recover` opens it or drops it with the step.
 * A slow seller can answer after `recover` has already found the payment and called it lost. */
async function keep(rt: Runtime, task: TaskRow, step: StepRow, result: Result, reason: string | null) {
    await rt.db
        .prepare(
            `UPDATE market_steps SET result = ?, reason = ?
        WHERE task = ? AND pos = ? AND state IN ('sent','paid') AND result IS NULL AND leaf = ?`,
        )
        .bind(await sealResult(rt, task, step, result), reason, task.id, step.pos, step.leaf)
        .run();
}

/** Permit removal and reservation commit before the signed leg is sent. Any failure
 * beyond that point is uncertain until the original leaf is found or its window ends. */
async function pay(rt: Runtime, plan: Plan, task: TaskRow, step: StepRow) {
    const item = plan.items[step.pos % plan.items.length]!;
    const {listing, values} = item;
    if (!step.permit) return false;
    const permit = await rt.vault.open<Permit>(tag(task.owner, task.id) + "|permit|" + step.pos, step.permit);
    let sent = false;
    let output: Result | undefined;
    const result = await requestProduct({...item, facilitators: plan.facilitators}, async () => permit, (async (_target, init) => {
        const signature = new Headers(init?.headers).get(PAYMENT_SIGNATURE_HEADER);
        if (sent) throw new Error("already_sent");
        if (signature) {
            const fresh = await currentListing(rt.service, listing);
            if (!fresh || !sameListing(fresh, listing)) throw new Error("changed");
            const block = await rt.chain.getBlock();
            const balance = await rt.chain.readContract({
                address: MOCK_USDC.address,
                abi: erc20Abi,
                functionName: "balanceOf",
                args: [task.payer],
                blockNumber: block.number,
            });
            if (balance < BigInt(step.price) + parseBudget(plan.keep)!) throw new Error("balance");
            const timestamp = Number(block.timestamp) * 1000;
            if (
                block.gasLimit <= 0n ||
                timestamp < step.due ||
                timestamp + 30_000 >= step.expires ||
                block.gasUsed * 100n > BigInt(plan.maxGas) * block.gasLimit
            )
                throw new Error("window");
            if (!(await reserve(rt.db, task, step.pos, block.number, rt.now()))) throw new Error("cancelled");
            step.block_start = String(block.number);
            sent = true;
        }
        return relay(rt.service, listing, signature, values, "task", (body) => {
            if (body.text || body.invalid || body.truncated) output = body;
        });
    }) as typeof fetch);
    if (!sent) return false;
    // A receipt this node does not have yet is an answer about the node, not about the payment.
    const receipt =
        result.transaction && (await canonicalReceipt(rt.chain, result.transaction, null, BigInt(step.block_start!)).catch(() => null));
    const valid =
        output &&
        accepts(
            inspectResult(
                output,
                {...listing, payer: task.payer, pay_to: step.pay_to, price: step.price, tx: receipt?.transactionHash ?? ""},
                !listing.external,
                listing,
                receipt?.settledAt,
            ),
        ) &&
        (!receipt || confirmation(output, receipt, step.price).state !== "mismatch");
    const reason = output && !valid ? "incomplete" : null;
    if (receipt && (await settle(rt, task, step, receipt, output, reason).catch(() => false))) return true;
    // The slot stops here, so the summary it was bought for never runs.
    const unanalyzed = plan.action !== "collect" && listing.external;
    if (output) await keep(rt, task, step, unanalyzed ? {...output, analysisUnavailable: true} : output, reason);
    return false;
}

async function analyze(rt: Runtime, task: TaskRow, plan: Plan, first: number) {
    if (plan.action === "collect") return;
    // Only purchased, external text from this run goes to AI, and only by explicit opt-in.
    const parts: string[] = [];
    let complete = true;
    let last = -1;
    const prefix = tag(task.owner, task.id) + "|result|";
    for (const [index, item] of plan.items.entries()) {
        if (!item.listing.external) continue;
        const row = await rt.db
            .prepare("SELECT result,reason FROM market_steps WHERE task = ? AND pos = ? AND state = 'paid'")
            .bind(task.id, first + index)
            .first<{result: string | null; reason: string | null}>();
        if (!row?.result || row.reason) {
            complete = false;
            continue;
        }
        const saved = await rt.vault.open<Result>(prefix + (first + index), row.result);
        if (!saved.text || saved.analysis || saved.analysisUnavailable || !usablePayload(inspectPayload(saved, item.listing.required))) {
            complete = false;
            continue;
        }
        last = first + index;
        if (!sensitiveInput(saved.text)) parts.push(saved.text);
        else complete = false;
    }
    if (last < 0) return;
    const perPart = Math.floor(PROMPT_LIMIT / Math.max(1, parts.length)) - 2;
    const prompt = parts.map((p) => p.slice(0, perPart)).join("\n\n");
    const response =
        complete &&
        prompt &&
        (await agentResponse(
            {locale: plan.locale, tool: plan.action, prompt, previous: "", candidates: []},
            rt.repo,
            rt.ai,
            "task-" + (await tokenHash(task.owner)),
            rt.now(),
        ).catch(() => null));
    const data = response && response.ok ? await response.json() : null;
    const row = await rt.db
        .prepare("SELECT result FROM market_steps WHERE task = ? AND pos = ?")
        .bind(task.id, last)
        .first<{result: string}>();
    if (!row) return;
    const output = await rt.vault.open<Result>(prefix + last, row.result);
    if (record(data) && typeof data.answer === "string") output.analysis = data.answer;
    else output.analysisUnavailable = true;
    await rt.db
        .prepare("UPDATE market_steps SET result = ? WHERE task = ? AND pos = ? AND state = 'paid'")
        .bind(await rt.vault.seal(prefix + last, output), task.id, last)
        .run();
}

async function execute(rt: Runtime, task: TaskRow) {
    const plan = await rt.vault.open<Plan>(tag(task.owner, task.id), task.plan);
    const {db, chain} = rt;
    const steps = (await db.prepare("SELECT * FROM market_steps WHERE task = ? ORDER BY pos").bind(task.id).all<StepRow>()).results;
    const step = steps.find((s) => s.state === "ready");
    if (!step || step.due > rt.now()) return;
    const size = plan.items.length,
        run = Math.floor(step.pos / size);
    const slot = steps.filter((s) => s.due === step.due && s.state === "ready");
    const skip = async (reason: string) => {
        await db
            .prepare(
                `UPDATE market_steps SET state = ?, reason = ?, permit = NULL WHERE task = ? AND due = ? AND state = 'ready'
            AND EXISTS (SELECT 1 FROM market_tasks WHERE id = ? AND lease = ? AND state = 'active')`,
            )
            .bind(
                ["window", "gas", "balance", "unchanged", "unknown"].includes(reason) ? "skipped" : "failed",
                reason,
                task.id,
                step.due,
                task.id,
                task.lease,
            )
            .run();
    };
    if (step.expires <= rt.now() + MINUTE) return skip("window");
    const remaining = BigInt(
        task.budget - steps.filter((s) => s.state === "paid" || s.state === "sent").reduce((sum, s) => sum + s.price, 0),
    );
    if ((await chain.getChainId()) !== giwaSepolia.id) throw new Error("wrong_chain");
    const [block, balance] = await Promise.all([
        chain.getBlock(),
        chain.readContract({address: MOCK_USDC.address, abi: erc20Abi, functionName: "balanceOf", args: [task.payer]}),
    ]);
    if (Number(block.timestamp) * 1000 < step.due) return;
    const verdict = shouldRun(
        {...plan, items: slot.map((s) => plan.items[s.pos % size]!)},
        run,
        {
            now: Number(block.timestamp) * 1000,
            gasLimit: block.gasLimit,
            gasUsed: block.gasUsed,
            balance,
        },
        remaining,
    );
    if (verdict !== "go") return skip(verdict);
    if (!(await listed(rt.service, plan))) return skip("changed");
    for (const row of slot) {
        const root = taskRoot(plan, row.pos % size, task.payer, row.agent);
        if (await isDelegationRevoked({publicClient: chain, delegationManager: manager, delegation: root})) {
            await db
                .prepare("UPDATE market_steps SET state = 'failed', reason = 'revoked', permit = NULL WHERE task = ? AND state = 'ready'")
                .bind(task.id)
                .run();
            return;
        }
    }
    // Re-read settled evidence even on a resumed run. A crash after step one must not bypass the condition.
    const first = run * size;
    for (const [index, row] of slot.entries()) {
        if (plan.watch && row.pos > first && (index === 0 || row.pos === first + 1)) {
            const output = (pos: number) => readResult(db, rt.vault, task.owner, task.id, pos);
            const verdict = checkWatch(
                plan.watch,
                await output(first),
                run ? await output(first - size) : undefined,
                plan.items[0]!.listing.required,
            );
            if (verdict !== "go") return skip(verdict);
        }
        if (!(await pay(rt, plan, task, row).catch(() => false))) return skip("interrupted");
    }
    await analyze(rt, task, plan, first);
}

export async function runTask(rt: Runtime, id: string) {
    const task = await claim(rt.db, id, rt.now());
    if (!task) return;
    let retryAfter = 0;
    try {
        await execute(rt, task);
    } catch (cause) {
        // Let other queued jobs run first when checks fail before a send.
        // A sent step is never eligible for dispatch, including on this retry.
        retryAfter = rt.now() + MINUTE;
        throw cause;
    } finally {
        await release(rt.db, task, retryAfter);
    }
}

/** Only read evidence after an uncertain send. Never sign again and never retry a payment. */
async function recover(rt: Runtime, task: TaskRow, step: StepRow, safe: bigint | null) {
    if (!step.block_start || safe === null) return;
    const {chain, db} = rt;
    const fromBlock = BigInt(step.block_start);
    if (safe < fromBlock) return;
    const toBlock = safe > fromBlock + 600n ? fromBlock + 600n : safe;
    const logs = await chain.getLogs({
        address: manager,
        event: REDEEMED_DELEGATION_EVENT,
        args: {rootDelegator: task.payer},
        fromBlock,
        toBlock,
        strict: true,
    });
    const event = logs.find((e) => e.args.delegation.authority !== ROOT_AUTHORITY && keccak256(e.args.delegation.signature) === step.leaf);
    const end = await chain.getBlock({blockNumber: toBlock});
    if (end.number !== toBlock) return;
    if (event?.transactionHash) {
        const receipt = await canonicalReceipt(chain, event.transactionHash, toBlock, fromBlock);
        if (!receipt || !(await settle(rt, task, step, receipt))) return;
    } else if (Number(end.timestamp) * 1000 > step.expires + MINUTE) {
        await db
            .prepare(
                "UPDATE market_steps SET state = 'failed', reason = 'expired', result = NULL WHERE task = ? AND pos = ? AND state = 'sent'",
            )
            .bind(step.task, step.pos)
            .run();
    } else {
        await db
            .prepare("UPDATE market_steps SET block_start = ? WHERE task = ? AND pos = ? AND state = 'sent'")
            .bind(String(toBlock > fromBlock + 10n ? toBlock - 10n : fromBlock), step.task, step.pos)
            .run();
        return;
    }
    await db
        .prepare(
            `UPDATE market_tasks SET state = 'done', next_at = NULL WHERE id = ? AND state IN ('active','paused') AND
        NOT EXISTS (SELECT 1 FROM market_steps WHERE task = ? AND state IN ('sent','ready'))`,
        )
        .bind(step.task, step.task)
        .run();
}

/** A scan and each due job run in independent Worker invocations. Only opaque task IDs are dispatched.
 * The scan shares its invocation, and the 50 D1 queries that has, with the tools and briefing scans.
 * A recovery takes up to four of them. Eight brought the busiest minute to 49, so a scan makes six.
 * A task whose message could not be sent is due again when its mark runs out. */
export async function tick(rt: Runtime, dispatch: (id: string) => Promise<unknown>) {
    const now = rt.now(),
        {db} = rt;
    const pending = (
        await db
            .prepare(
                `UPDATE market_steps SET checked = ? WHERE rowid IN
        (SELECT rowid FROM market_steps WHERE state = 'sent' AND checked < ? ORDER BY checked LIMIT 6) RETURNING *`,
            )
            .bind(now, now - 90_000)
            .all<StepRow>()
    ).results;
    const doubted = pending.length
        ? (
              await db
                  .prepare(`SELECT * FROM market_tasks WHERE id IN (${pending.map(() => "?").join(",")})`)
                  .bind(...pending.map((s) => s.task))
                  .all<TaskRow>()
          ).results
        : [];
    const queued = await enqueue(db, now);
    const safe = doubted.length ? await safeHeight(rt.chain) : null;
    const jobs = [
        // One sent step per task at most.
        ...doubted.map((task) =>
            recover(
                rt,
                task,
                pending.find((s) => s.task === task.id)!,
                safe,
            ),
        ),
        ...queued.map((id) => dispatch(id)),
    ];
    if ((await Promise.allSettled(jobs)).some((r) => r.status === "rejected")) throw new Error("task_processing_failed");
}
