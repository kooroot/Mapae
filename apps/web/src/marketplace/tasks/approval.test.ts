import {describe, expect, test} from "bun:test";
import {decodeDelegations} from "@metamask/smart-accounts-kit/utils";
import {ownerPayerAccount} from "@mapae/delegation/account-bootstrap";
import {summarizePermissionTerms} from "@mapae/delegation/delegation-status";
import {withDelegationSignature} from "@mapae/delegation/policy";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";
import {getAddress, toHex} from "viem";
import {giwaSepolia} from "@mapae/shared";
import {MARKETPLACE_FACILITATOR_URL} from "@mapae/shared/marketplace";
import {buildRevocationUserOperation, SPONSORED_REVOCATION_GAS} from "@mapae/delegation/revocation";
import {validateRevocationSubmission} from "@mapae/delegation/revocation-submission";
import {revokeTaskGrant} from "./revoke-api";
import {deployment} from "../../lib/chain-client";
import {transferReview} from "../../lib/transfer-review";
import {marketTestDb} from "../market-test-db";
import {taskRoot, taskLeaf, typed, validateApprovals, type Authorization} from "./authority";
import {parseTasks} from "./model";
import {inHorizon, parsePlan, due, shouldRun, totalCost, WINDOW, type Plan} from "./plan";
import {claim, controlTask, createTask, existingTask, expireTasks, readResult, release, reserve, taskPage} from "./store";
import {vault} from "./vault";

const owner = privateKeyToAccount(generatePrivateKey()),
    seller = privateKeyToAccount(generatePrivateKey()).address;
const {address: payer} = await ownerPayerAccount(deployment.environment, owner.address);
const agent = privateKeyToAccount(generatePrivateKey());
const shop = "tea-shop";
const now = Math.floor(Date.now() / 1000) * 1000;
const plan = parsePlan({
    id: crypto.randomUUID(),
    name: "Weekly tea",
    locale: "ko",
    budget: "3",
    start: now,
    every: 10080,
    runs: 2,
    keep: "0.5",
    maxGas: 80,
    action: "collect",
    facilitators: [getAddress("0x" + "03".repeat(20))],
    items: ["matcha", "oolong"].map((key) => ({
        listing: {
            slug: shop,
            key,
            shop: "Tea",
            name: key,
            description: "Hot tea",
            price: "0.75",
            payTo: seller,
            url: "https://seller.mapae.io/s/" + shop + "/" + key,
            external: false,
        },
        values: {},
    })),
})!;
const safe = await vault("ab".repeat(32));

async function approved(p: Plan) {
    const signatures: Authorization[] = [];
    for (const [i] of p.items.entries()) {
        const signer = i ? privateKeyToAccount(generatePrivateKey()) : agent;
        const unsigned = taskRoot(p, i, payer, signer.address);
        const root = withDelegationSignature(unsigned, await owner.signTypedData(typed(unsigned)));
        const leaves: Authorization["leaves"] = [];
        for (let j = 0; j < p.runs; j++) leaves.push(await signer.signTypedData(typed(taskLeaf(p, i, j, root))));
        signatures.push({agent: signer.address, root: root.signature, leaves});
    }
    return signatures;
}
const approvals = await approved(plan);
const validated = await validateApprovals(plan, owner.address, approvals);
const save = (state: ReturnType<typeof marketTestDb>) => createTask(state.db, safe, owner.address, plan, validated, now);

describe("signed plans", () => {
    test("fixed maximum, reserve and chain conditions, duplicate selections and time windows", () => {
        expect(totalCost(plan)).toBe(3_000_000n);
        for (const change of [
            {budget: "2.999999"},
            {runs: 0},
            {runs: 20},
            {every: 1},
            {items: [plan.items[0], plan.items[0]]},
            {name: generatePrivateKey()},
            {action: "summarize"},
            {maxGas: 0},
            {items: []},
            {start: now + 1},
            {keep: "-1"},
        ])
            expect(parsePlan({...plan, ...change})).toBeNull();
        expect(inHorizon(plan, now)).toBeTrue();
        expect(inHorizon(plan, now + 360000)).toBeFalse();
        const chain = {now, gasUsed: 80n, gasLimit: 100n, balance: 2_000_000n};
        expect(shouldRun(plan, 0, chain, 1_500_000n)).toBe("go");
        expect(shouldRun(plan, 0, chain, 1_499_999n)).toBe("budget");
        expect(shouldRun(plan, 0, {...chain, balance: 1_999_999n}, 2_000_000n)).toBe("balance");
        expect(shouldRun(plan, 0, {...chain, gasUsed: 81n}, 2_000_000n)).toBe("gas");
        expect(shouldRun(plan, 1, chain, 2_000_000n)).toBe("window");
    });
    test("two real wallet approvals issue four independent time-bounded leaves, with a readable transfer summary", () => {
        const root = taskRoot(plan, 0, payer, agent.address);
        expect(transferReview(typed(root))).toMatchObject({recipient: seller, total: "1.5"});
        expect(validated.permits).toHaveLength(4);
        expect(new Set(validated.permits.map((v) => v.permissionContext)).size).toBe(4);
        for (const [i, permit] of validated.permits.entries()) {
            const chain = decodeDelegations(permit.permissionContext);
            expect(chain).toHaveLength(2);
            const at = due(plan, Math.floor(i / 2)) / 1000;
            expect(summarizePermissionTerms(chain, deployment.environment).validity).toEqual({
                notBefore: BigInt(at - 1),
                notAfter: BigInt(at + WINDOW / 1000),
            });
        }
    });
    test("neither an altered job nor a different signer or swapped time slot can use the signatures", async () => {
        for (const diff of [
            {keep: "0"},
            {maxGas: 100},
            {id: crypto.randomUUID()},
            {start: now + 60000},
            {budget: "4"},
            {items: [...plan.items].reverse()},
        ])
            await expect(validateApprovals({...plan, ...diff}, owner.address, approvals)).rejects.toThrow();
        await expect(validateApprovals(plan, agent.address, approvals)).rejects.toThrow();
        await expect(
            validateApprovals(
                plan,
                owner.address,
                approvals.map((s) => ({...s, leaves: [...s.leaves].reverse()})),
            ),
        ).rejects.toThrow();
        await expect(
            validateApprovals(
                plan,
                owner.address,
                approvals.map((s) => ({...s, privateKey: "rejected"})),
            ),
        ).rejects.toThrow();
    });
    test("authenticated encryption binds owner, slot and purpose and fails closed without a dedicated key", async () => {
        const entry = await safe.seal("task|0", {x: "secret"});
        expect(entry).not.toContain("secret");
        expect(await safe.open("task|0", entry)).toEqual({x: "secret"});
        await expect(safe.open("task|1", entry)).rejects.toThrow();
        await expect((await vault("bc".repeat(32))).open("task|0", entry)).rejects.toThrow();
        await expect(vault(undefined)).rejects.toThrow();
    });
});
describe("task accounting", () => {
    test("no raw context in the DB or owner page, owner isolated, replays rejected atomically", async () => {
        using state = marketTestDb();
        expect(await save(state)).toBeTrue();
        await expect(save(state)).rejects.toThrow();
        const rows = state.sqlite.query("SELECT * FROM market_steps").all();
        expect(rows).toHaveLength(4);
        const raw = JSON.stringify(rows);
        const page = parseTasks(await taskPage(state.db, safe, owner.address, 0));
        expect(page.tasks[0]?.plan).toEqual(plan);
        expect(page.tasks[0]?.steps).toHaveLength(4);
        for (const secret of [validated.permits[0]!.permissionContext, approvals[0]!.root, approvals[0]!.leaves[0]!]) {
            expect(raw).not.toContain(secret);
            expect(JSON.stringify(page)).not.toContain(secret);
        }
        expect((await taskPage(state.db, safe, seller, 0)).tasks).toHaveLength(0);
        expect(await readResult(state.db, safe, seller, plan.id, 0)).toBeNull();
    });
    test("claim, wallet isolation, cancellation and release are checked at the last possible moment", async () => {
        using state = marketTestDb();
        await save(state);
        const claims = (await Promise.all([claim(state.db, plan.id, now), claim(state.db, plan.id, now)])).filter((c) => c !== null);
        expect(claims).toHaveLength(1);
        const task = claims[0]!;
        expect(await controlTask(state.db, seller, "pause", plan.id, now)).toBeFalse();
        expect(await controlTask(state.db, owner.address, "pause", plan.id, now)).toBeTrue();
        expect(await reserve(state.db, task, 0, 100n, now)).toBeFalse();
        expect(await controlTask(state.db, owner.address, "resume", plan.id, now)).toBeTrue();
        expect(await reserve(state.db, task, 2, 100n, now)).toBeFalse();
        expect(await reserve(state.db, task, 0, 100n, now)).toBeTrue();
        expect(await reserve(state.db, task, 0, 100n, now)).toBeFalse();
        expect(await reserve(state.db, task, 1, 100n, now)).toBeFalse();
        await release(state.db, task);
        expect(await claim(state.db, plan.id, now + 600000)).toBeNull();
        expect(await controlTask(state.db, owner.address, "stop-all", "", now)).toBeTrue();
        expect(state.sqlite.query("SELECT count(*) n FROM market_steps WHERE permit IS NOT NULL").get()).toEqual({n: 0});
        const result = (await taskPage(state.db, safe, owner.address, 0)).tasks[0]!;
        expect(result.state).toBe("cancelled");
        expect(result.steps.map((s) => s.state)).toEqual(["sent", "cancelled", "cancelled", "cancelled"]);
        expect(await controlTask(state.db, owner.address, "resume", plan.id, now)).toBeFalse();
    });
    test("registration retries keep the same plan and a cancellation stays final", async () => {
        using state = marketTestDb();
        const existing = (input: Plan) => existingTask(state.db, safe, owner.address, input);
        expect(await existing(plan)).toBeFalse();
        await save(state);
        expect(await existing(plan)).toBeTrue();
        expect(await existing({...plan, budget: "4"})).toBeFalse();
        expect(await existingTask(state.db, safe, seller, plan)).toBeFalse();
        await controlTask(state.db, owner.address, "cancel", plan.id, now);
        expect(await existing(plan)).toBeTrue();
        expect((await taskPage(state.db, safe, owner.address, 0)).tasks[0]?.state).toBe("cancelled");
    });
    test("one owner cannot dispatch concurrent jobs against the same reserve", async () => {
        using state = marketTestDb();
        const next = {...plan, id: crypto.randomUUID()};
        const second = await validateApprovals(next, owner.address, await approved(next));
        await save(state);
        await createTask(state.db, safe, owner.address, next, second, now);
        const first = (await claim(state.db, plan.id, now))!;
        expect(await claim(state.db, next.id, now)).toBeNull();
        expect(await reserve(state.db, first, 0, 100n, now)).toBeTrue();
        await release(state.db, first);
        expect(await claim(state.db, next.id, now)).toBeNull();
        state.sqlite.run("UPDATE market_steps SET state='paid' WHERE state='sent'");
        expect(await claim(state.db, next.id, now)).not.toBeNull();
    });
    test("budget reservation is enforced inside SQLite even if a stale reader thought it could pay", async () => {
        using state = marketTestDb();
        await save(state);
        const task = await claim(state.db, plan.id, now);
        state.sqlite.run("UPDATE market_tasks SET budget=749999");
        expect(await reserve(state.db, task!, 0, 10n, now)).toBeFalse();
        await expireTasks(state.db, now + WINDOW);
        expect((await taskPage(state.db, safe, owner.address, 0)).tasks[0]!.steps.map((s) => s.state)).toEqual([
            "skipped",
            "skipped",
            "ready",
            "ready",
        ]);
    });
});

test("only the owner can revoke a cancelled task using a new signature over the reconstructed root", async () => {
    using state = marketTestDb();
    await save(state);
    const root = taskRoot(plan, 0, payer, agent.address);
    const operation = buildRevocationUserOperation({
        delegation: root,
        nonce: 1n,
        gas: SPONSORED_REVOCATION_GAS,
        entryPoint: deployment.environment.EntryPoint,
        chainId: giwaSepolia.id,
    });
    const signature = await owner.signTypedData({...operation.typedData, primaryType: "PackedUserOperation"});
    const input = {action: "revoke", id: plan.id, index: 0, nonce: "1", signature};
    let sends = 0;
    const tx = toHex(42, {size: 32});
    const runtime = {
        db: state.db,
        vault: safe,
        now: () => now,
        service: {
            base: "https://seller.mapae.io",
            fetcher: async (url: string, init?: RequestInit) => {
                sends++;
                expect(url).toBe(MARKETPLACE_FACILITATOR_URL + "/revoke");
                expect(init?.redirect).toBe("manual");
                const raw = String(init?.body);
                expect(raw).not.toContain(approvals[0]!.root.slice(2));
                expect(raw).not.toContain(approvals[0]!.leaves[0]!.slice(2));
                const verified = validateRevocationSubmission(JSON.parse(raw), {
                    payer,
                    maxCallGasLimit: 300000n,
                    maxVerificationGasLimit: 300000n,
                    maxPreVerificationGas: 100000n,
                    maxFeePerGas: 10000000n,
                });
                expect(verified.packed).toEqual({...operation.packed, signature});
                return Response.json({success: true, transaction: tx, private: "filtered"});
            },
        },
    };
    const submit = (diff = {}, signer = owner.address) => revokeTaskGrant(runtime, signer, {...input, ...diff});
    expect((await submit()).status).toBe(404);
    await controlTask(state.db, owner.address, "cancel", plan.id, now);
    expect((await submit({}, seller)).status).toBe(404);
    expect((await submit({nonce: "2"})).status).toBe(403);
    expect((await submit({index: 1})).status).toBe(403);
    expect((await submit({index: 2})).status).toBe(404);
    expect((await submit({permissionContext: "0xab"})).status).toBe(400);
    expect((await submit({nonce: String(1n << 64n)})).status).toBe(400);
    expect(sends).toBe(0);
    expect(await (await submit()).json()).toEqual({success: true, transaction: tx});
    expect(sends).toBe(1);
});
