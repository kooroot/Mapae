import {expect, test} from "bun:test";
import {ownerPayerAccount} from "@mapae/delegation/account-bootstrap";
import {REDEEMED_DELEGATION_EVENT} from "@mapae/delegation/delegation-abi";
import {withDelegationSignature} from "@mapae/delegation/policy";
import {
    buildErc7710PaymentRequirements,
    buildErc7710SupportedPayload,
    decodePaymentHeader,
    encodePaymentResponseHeader,
    giwaSepolia,
    GIWA_SEPOLIA_CAIP2,
    MOCK_USDC,
    PAYMENT_SIGNATURE_HEADER,
    PAYMENT_RESPONSE_HEADER,
} from "@mapae/shared";
import {MARKETPLACE_FACILITATOR_URL} from "@mapae/shared/marketplace";
import {decodeDelegations} from "@metamask/smart-accounts-kit/utils";
import {encodeAbiParameters, encodeEventTopics, erc20Abi, keccak256, parseEventLogs, toHex} from "viem";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";
import {profileRepository} from "../../arcade/profile/repository";
import {deployment} from "../../lib/chain-client";
import {SELLER_ORIGIN} from "../checkout";
import {buyerOrders} from "../orders/api";
import {parseChecked} from "../orders/model";
import {marketTestDb} from "../market-test-db";
import {taskLeaf, taskRoot, typed, validateApprovals} from "./authority";
import {checkWatch, parseWatch} from "./condition";
import {parsePlan, WINDOW} from "./plan";
import {runTask, tick as dispatchDue, type Runtime} from "./runner";
import {controlTask, createTask, readResult, taskPage} from "./store";
import {vault} from "./vault";

const tick = (rt: Runtime) => dispatchDue(rt, (id) => runTask(rt, id));
const {environment} = deployment;
const manager = environment.DelegationManager;
const buyer = privateKeyToAccount(generatePrivateKey());
const signer = privateKeyToAccount(generatePrivateKey()).address;
const payTo = privateKeyToAccount(generatePrivateKey()).address;
const {address: payer} = await ownerPayerAccount(environment, buyer.address);
const start = 1_800_000_000_000;
const asset = MOCK_USDC.address;
const origin = "https://api.example.com",
    url = origin + "/news";
const listing = {
    slug: "news",
    shop: "News",
    key: "api",
    name: "Latest",
    description: "Local",
    price: "0.75",
    url,
    payTo,
    external: true,
    fields: ["city"],
};
const offer = buildErc7710PaymentRequirements({payTo, amount: 750000n, facilitatorAddresses: [signer], delegationManager: manager});

/** The transfer and the redemption one settlement leaves on chain. */
const redemption = (signature: `0x${string}`) => [
    {
        address: asset,
        data: toHex(750000n, {size: 32}),
        topics: encodeEventTopics({abi: erc20Abi, eventName: "Transfer", args: {from: payer, to: payTo}}),
    },
    {
        address: manager,
        topics: encodeEventTopics({
            abi: [REDEEMED_DELEGATION_EVENT],
            eventName: "RedeemedDelegation",
            args: {rootDelegator: payer, redeemer: signer},
        }),
        data: encodeAbiParameters(
            [REDEEMED_DELEGATION_EVENT.inputs[2]],
            [{delegate: signer, delegator: buyer.address, authority: toHex(42, {size: 32}), caveats: [], signature, salt: 1n}],
        ),
    },
];

function paymentReceipt(signature: `0x${string}`, transactionHash: `0x${string}`, blockNumber: bigint) {
    const base = {transactionHash, blockNumber, blockHash: toHex(blockNumber, {size: 32}), transactionIndex: 0};
    return {...base, status: "success", logs: redemption(signature).map((log, logIndex) => ({...log, ...base, removed: false, logIndex}))};
}

async function scenario(
    state: ReturnType<typeof marketTestDb>,
    mode: "ok" | "loss" | "changed" | "balance" | "sensitive" | "revoked",
    prices?: (string | number | null)[],
    cities = ["서울", "부산"],
    required?: string[],
    timing?: {field: string; minutes: number},
) {
    const {db, repo, sqlite} = state;
    sqlite.run("INSERT OR IGNORE INTO market_inputs VALUES (?,?,?,?)", [listing.slug, listing.key, url, '["city"]']);
    if (required)
        sqlite.run("INSERT INTO market_outputs VALUES (?,?,?,?)", [listing.slug, listing.key, url, JSON.stringify({required, timing})]);
    const runs = prices?.length ?? 1;
    const plan = parsePlan({
        id: crypto.randomUUID(),
        name: "Reports",
        locale: "ko",
        budget: String(0.75 * cities.length * runs),
        start,
        every: runs > 1 ? 60 : 0,
        runs,
        watch: prices && {path: "data.price", initial: "9.50"},
        keep: "0.5",
        maxGas: 80,
        action: "summarize",
        items: cities.map((city) => ({listing: {...listing, required, timing}, values: {city}})),
        facilitators: [signer],
    })!;
    const signed = await Promise.all(
        plan.items.map(async (_, i) => {
            const agent = privateKeyToAccount(generatePrivateKey());
            const root = taskRoot(plan, i, payer, agent.address);
            const sealed = withDelegationSignature(root, await buyer.signTypedData(typed(root)));
            const leaves = await Promise.all(
                Array.from({length: runs}, (_, run) => agent.signTypedData(typed(taskLeaf(plan, i, run, sealed)))),
            );
            return {agent: agent.address, root: sealed.signature, leaves};
        }),
    );
    const key = await vault("bc".repeat(32));
    await createTask(db, key, buyer.address, plan, await validateApprovals(plan, buyer.address, signed), start);
    const stats = {
        signed: 0,
        receipts: 0,
        background: [] as Promise<void>[],
        inputs: [] as string[],
        prompts: [] as string[],
        time: start + 5000,
    };
    let signature = "0x" as `0x${string}`;
    const hash = () => toHex(stats.signed, {size: 32});
    const chain = {
        getBlock: async ({blockNumber = 42n} = {}) => ({
            number: blockNumber,
            hash: toHex(blockNumber, {size: 32}),
            timestamp: BigInt(stats.time / 1000),
            gasUsed: 30n,
            gasLimit: 100n,
        }),
        getChainId: async () => giwaSepolia.id,
        request: async ({method}: {method: string}) => {
            if (method !== "eth_call") throw new Error("unexpected rpc");
            return toHex(mode === "revoked" ? 1 : 0, {size: 32});
        },
        readContract: async ({functionName}: {functionName: string}) =>
            functionName === "balanceOf" ? (mode === "balance" && stats.signed ? 900000n : 4000000n) : mode === "revoked",
        getLogs: async () => [],
        getTransactionReceipt: async () => {
            stats.receipts++;
            return paymentReceipt(signature, hash(), 42n);
        },
    } as unknown as Runtime["chain"];
    const rt: Runtime = {
        db,
        repo,
        vault: key,
        chain,
        now: () => stats.time,
        ai: {
            run: async (_, input) => {
                stats.prompts.push(JSON.stringify(input));
                return {response: "Summary"};
            },
        },
        service: {
            db,
            defer: (job) => stats.background.push(job),
            base: SELLER_ORIGIN,
            fetcher: async (target, init) => {
                if (target === MARKETPLACE_FACILITATOR_URL + "/supported")
                    return Response.json(buildErc7710SupportedPayload({facilitatorAddresses: [signer]}));
                if (target === SELLER_ORIGIN + "/s/news")
                    return Response.json({
                        version: 1,
                        slug: "news",
                        kind: "external",
                        origin,
                        name: "News",
                        network: GIWA_SEPOLIA_CAIP2,
                        asset,
                        facilitator: MARKETPLACE_FACILITATOR_URL,
                        items: [{...listing, price: mode === "changed" ? "0.90" : "0.75"}],
                    });
                const city = new URL(target).searchParams.get("city")!;
                if (!target.startsWith(url + "?city=") || !cities.includes(city)) throw new Error("unexpected destination");
                stats.inputs.push(city);
                const authorization = new Headers(init?.headers).get(PAYMENT_SIGNATURE_HEADER);
                if (!authorization) return Response.json({x402Version: 2, accepts: [offer], resource: {url: target}}, {status: 402});
                stats.signed++;
                if (mode === "loss") throw new Error("connection lost");
                const {payload} = decodePaymentHeader(authorization);
                if (!("permissionContext" in payload)) throw new Error("no authorization");
                signature = decodeDelegations(payload.permissionContext)[0]!.signature;
                const data = prices ? {price: prices[Math.floor((stats.time - start) / 3_600_000)]} : undefined;
                return Response.json(
                    {data, report: mode === "sensitive" ? generatePrivateKey() : city + " report"},
                    {
                        headers: {
                            [PAYMENT_RESPONSE_HEADER]: encodePaymentResponseHeader({
                                success: true,
                                transaction: hash(),
                                payer,
                                network: GIWA_SEPOLIA_CAIP2,
                            }),
                        },
                    },
                );
            },
        },
    };
    return {
        rt,
        stats,
        id: plan.id,
        run: () => runTask(rt, plan.id),
        read: async () => (await taskPage(db, key, buyer.address, 0)).tasks[0]!,
        output: (pos: number) => readResult(db, key, buyer.address, plan.id, pos),
    };
}

test("the scheduler binds each query to both legs and stores the combined analysis only with the result", async () => {
    using state = marketTestDb();
    const s = await scenario(state, "ok");
    await s.run();
    await tick(s.rt);
    expect(s.stats.inputs).toEqual(["서울", "서울", "부산", "부산"]);
    expect(s.stats.signed).toBe(2);
    expect(s.stats.prompts).toHaveLength(1);
    expect(s.stats.prompts[0]).toContain("서울 report");
    expect(s.stats.prompts[0]).toContain("부산 report");
    expect((await s.output(1))?.analysis).toBe("Summary");
    expect((await s.read()).state).toBe("done");
    expect(JSON.stringify(state.sqlite.query("SELECT result FROM market_steps").all())).not.toContain("report");
});

test("after an uncertain handoff no other step is submitted, including after an empty recovery scan", async () => {
    using state = marketTestDb();
    const s = await scenario(state, "loss");
    await tick(s.rt);
    expect((await s.read()).steps.map((step) => step.state)).toEqual(["sent", "failed"]);
    s.stats.time += WINDOW + 90_000;
    await tick(s.rt);
    await tick(s.rt);
    expect(s.stats.signed).toBe(1);
    expect((await s.read()).steps[0]?.reason).toBe("expired");
    expect((await s.read()).state).toBe("done");
});

/** The seller delivered, but the settlement cannot be proven yet: its receipt is not on this
 * node, or the seller named no transaction. `find` lets the next scan see the redemption. */
async function unproven(state: ReturnType<typeof marketTestDb>, missing: "receipt" | "hash") {
    const s = await scenario(state, "ok", undefined, ["서울"]);
    const {chain, service} = s.rt;
    const {getTransactionReceipt} = chain;
    if (missing === "receipt")
        chain.getTransactionReceipt = async () => {
            throw new Error("receipt not found");
        };
    else {
        const {fetcher} = service;
        service.fetcher = async (target, init) => {
            const response = await fetcher(target, init);
            return response.headers.has(PAYMENT_RESPONSE_HEADER) ? Response.json(await response.json()) : response;
        };
    }
    await tick(s.rt);
    return {
        ...s,
        find: async () => {
            chain.getTransactionReceipt = getTransactionReceipt;
            const {logs, transactionHash} = await getTransactionReceipt({hash: toHex(1, {size: 32})});
            const events = parseEventLogs({abi: [REDEEMED_DELEGATION_EVENT], logs}).map((log) => ({...log, transactionHash}));
            chain.getLogs = (async () => events) as unknown as typeof chain.getLogs;
        },
    };
}

test("content delivered before its settlement can be proven is kept and opens once the payment is found", async () => {
    for (const missing of ["receipt", "hash"] as const) {
        using state = marketTestDb();
        const s = await unproven(state, missing);
        // Not proven, so not shown: the step is still in doubt and holds later work.
        expect((await s.read()).steps[0], missing).toMatchObject({state: "sent", available: false});
        expect(await s.output(0)).toBeNull();
        expect(JSON.stringify(state.sqlite.query("SELECT result FROM market_steps").all())).not.toContain("report");

        await s.find();
        s.stats.time += 120_000;
        await tick(s.rt);
        expect((await s.read()).steps[0], missing).toMatchObject({state: "paid", reason: null, available: true});
        // The run ended without its summary, and the result says so rather than leaving it out.
        expect(await s.output(0)).toEqual({text: '{"report":"서울 report"}', truncated: false, analysisUnavailable: true});
        expect(s.stats.signed).toBe(1);
        expect((await s.read()).state).toBe("done");
    }
});

test("a scan that proves the payment while its slow seller is still answering does not cost the content", async () => {
    using state = marketTestDb();
    const s = await scenario(state, "ok", undefined, ["서울"]);
    const {chain} = s.rt;
    const {getTransactionReceipt} = chain;
    chain.getTransactionReceipt = async (args) => {
        chain.getTransactionReceipt = getTransactionReceipt;
        const {logs, transactionHash} = await getTransactionReceipt(args);
        const events = parseEventLogs({abi: [REDEEMED_DELEGATION_EVENT], logs}).map((log) => ({...log, transactionHash}));
        chain.getLogs = (async () => events) as unknown as typeof chain.getLogs;
        s.stats.time += 95_000;
        await tick(s.rt);
        expect((await s.read()).steps[0]).toMatchObject({state: "paid", reason: "delivery"});
        return getTransactionReceipt(args);
    };
    await tick(s.rt);
    expect((await s.read()).steps[0]).toMatchObject({state: "paid", reason: null, available: true});
    expect((await s.output(0))?.text).toContain("서울 report");
});

test("content whose payment never settled is dropped with the step", async () => {
    using state = marketTestDb();
    const s = await unproven(state, "receipt");
    s.stats.time += WINDOW + 90_000;
    await tick(s.rt);
    expect((await s.read()).steps[0]).toMatchObject({state: "failed", reason: "expired", available: false});
    expect(state.sqlite.query("SELECT result FROM market_steps").all()).toEqual([{result: null}]);
});

test("changed prices, revoked permissions and a balance drop before the next leg prevent further payments", async () => {
    for (const mode of ["changed", "revoked", "balance"] as const) {
        using state = marketTestDb();
        const s = await scenario(state, mode);
        await tick(s.rt);
        expect(s.stats.signed).toBe(mode === "balance" ? 1 : 0);
        expect((await s.read()).steps.at(-1)?.state).toBe("failed");
    }
});

test("a sensitive seller response stays outside the model and the original remains owner-readable", async () => {
    using state = marketTestDb();
    const s = await scenario(state, "sensitive");
    await tick(s.rt);
    expect(s.stats.prompts).toHaveLength(0);
    expect((await s.read()).steps.every((row) => row.state === "paid")).toBe(true);
    const result = await s.output(1);
    expect(result?.analysisUnavailable).toBe(true);
    expect(result?.text).toContain("report");
});

test("a monitored API charges downstream products and runs AI only on confirmed changes", async () => {
    using state = marketTestDb();
    const s = await scenario(state, "ok", ["9.500", 8, "8.00", null, 7.5, 8.25]);
    for (let i = 0; i < 6; i++) {
        await tick(s.rt);
        s.stats.time += 3_600_000;
    }
    const task = await s.read();
    expect(task.steps.filter((_, i) => i % 2 === 1).map((step) => step.reason ?? step.state)).toEqual([
        "unchanged",
        "paid",
        "unchanged",
        "unknown",
        "unknown",
        "paid",
    ]);
    expect(s.stats.signed).toBe(8);
    expect(s.stats.prompts).toHaveLength(2);
    expect(task.state).toBe("done");
});

test("watch accepts exact, bounded numeric fields and rejects partial, missing and nonnumeric responses", () => {
    const w = parseWatch({path: "product.price", initial: "0.00100"})!;
    expect(w.initial).toBe("0.001");
    const res = {text: '{"product":{"price":"0.001000"}}'};
    expect(checkWatch(w, res, undefined)).toBe("unchanged");
    expect(checkWatch(w, res, null)).toBe("unknown");
    for (const r of [null, {...res, truncated: true}, {text: "{}"}, {text: "not JSON"}, {text: '{"product":{"price":false}}'}])
        expect(checkWatch(w, r, undefined)).toBe("unknown");
    for (const path of ["", "__proto__.price", "a.b.c.d.e", "data[2]", "x..y", "x".repeat(65)])
        expect(parseWatch({path, initial: "3"})).toBeNull();
    for (const initial of ["1e3", "", "-2", "0.0000009", ".2", "1,000"]) expect(parseWatch({path: "sale.price", initial})).toBeNull();
});

test("a temporary listing outage delays only unsent work without consuming the current entitlement", async () => {
    using state = marketTestDb();
    const s = await scenario(state, "ok");
    const fetcher = s.rt.service.fetcher;
    s.rt.service.fetcher = async () => {
        throw new Error("down");
    };
    await expect(tick(s.rt)).rejects.toThrow("task_processing_failed");
    expect((await s.read()).next).toBe(s.stats.time + 60_000);
    s.rt.service.fetcher = fetcher;
    await tick(s.rt);
    expect(s.stats.signed).toBe(0);
    s.stats.time += 60_000;
    await tick(s.rt);
    expect(s.stats.signed).toBe(2);
    expect((await s.read()).state).toBe("done");
});

/** What each scan sent, without delivering any of it. */
function outbox(rt: Runtime) {
    const sent: string[] = [];
    return {sent, scan: async () => (await dispatchDue(rt, async (id) => sent.push(id)), sent.splice(0))};
}

test("a scan publishes only task IDs, once while a message is on its way, and overlapping deliveries cannot pay twice", async () => {
    using state = marketTestDb();
    const s = await scenario(state, "ok");
    const {scan} = outbox(s.rt);
    expect(await scan()).toEqual([s.id]);
    s.stats.time += 60_000;
    expect(await scan()).toEqual([]);
    expect(s.stats.signed).toBe(0);
    await Promise.all([s.run(), s.run()]);
    await s.run();
    await Promise.all(s.stats.background);
    expect(s.stats.signed).toBe(2);
    expect(s.stats.receipts).toBe(2);
    expect(state.sqlite.query("SELECT count(confirmed) n, sum(delivered) ok FROM market_sales").get()).toEqual({n: 2, ok: 2});
    expect(await scan()).toEqual([]);
});

test("a lost message is sent again once its mark runs out, and the late one arriving after all still pays once", async () => {
    using state = marketTestDb();
    const s = await scenario(state, "ok");
    const {scan} = outbox(s.rt);
    expect(await scan()).toEqual([s.id]);
    s.stats.time += 3 * 60_000 - 1;
    expect(await scan()).toEqual([]);
    s.stats.time += 1;
    expect(await scan()).toEqual([s.id]);
    const release = Promise.withResolvers<void>();
    const {fetcher} = s.rt.service;
    s.rt.service.fetcher = async (target, init) => (await release.promise, fetcher(target, init));
    const running = s.run();
    await s.run();
    // A run holds its task past the mark it took over: neither a scan nor a message starts another.
    s.stats.time += 4 * 60_000;
    expect(await scan()).toEqual([]);
    await s.run();
    release.resolve();
    await running;
    await s.run();
    expect(s.stats.signed).toBe(2);
    expect((await s.read()).state).toBe("done");
});

test("a failed enqueue leaves work due once its mark runs out and cancellation wins against a late message", async () => {
    using state = marketTestDb();
    const s = await scenario(state, "ok");
    const {scan} = outbox(s.rt);
    await expect(
        dispatchDue(s.rt, async () => {
            throw new Error("offline");
        }),
    ).rejects.toThrow("task_processing_failed");
    s.stats.time += 3 * 60_000;
    expect(await scan()).toEqual([s.id]);
    await controlTask(s.rt.db, buyer.address, "cancel", s.id, s.rt.now());
    await s.run();
    expect(s.stats.signed).toBe(0);
    expect((await s.read()).state).toBe("cancelled");
});

test("two due tasks of one wallet run one at a time, in order, and neither is lost", async () => {
    using state = marketTestDb();
    const first = await scenario(state, "ok"),
        second = await scenario(state, "ok");
    // The same seller, chain and clock serve both, so every payment is counted in one place.
    const {rt, stats} = first;
    const {scan} = outbox(rt);
    const states = () =>
        [first, second].map(
            ({id}) => state.sqlite.query<{state: string}, string>("SELECT state FROM market_tasks WHERE id = ?").get(id)!.state,
        );
    const [head, other] = [first.id, second.id].sort() as [string, string];
    expect(await scan()).toEqual([head]);
    // Registration sends the second task's own message. It finds the first one's turn taken and changes nothing.
    await runTask(rt, other);
    expect(stats.signed).toBe(0);
    const gate = Promise.withResolvers<void>();
    const {fetcher} = rt.service;
    rt.service.fetcher = async (target, init) => (await gate.promise, fetcher(target, init));
    const running = runTask(rt, head);
    await runTask(rt, other);
    expect(await scan()).toEqual([]);
    gate.resolve();
    await running;
    expect(stats.signed).toBe(2);
    expect(await scan()).toEqual([other]);
    await runTask(rt, other);
    expect(stats.signed).toBe(4);
    expect(states()).toEqual(["done", "done"]);
});

test("pausing or cancelling a queued task drops its message and frees the wallet for its next task", async () => {
    for (const action of ["pause", "cancel", "stop-all"] as const) {
        using state = marketTestDb();
        const first = await scenario(state, "ok"),
            second = await scenario(state, "ok");
        const {rt, stats} = first;
        const {scan} = outbox(rt);
        const [head, other] = [first.id, second.id].sort() as [string, string];
        expect(await scan()).toEqual([head]);
        await controlTask(rt.db, buyer.address, action, head, rt.now());
        await runTask(rt, head);
        expect(stats.signed, action).toBe(0);
        expect(await scan(), action).toEqual(action === "stop-all" ? [] : [other]);
        if (action !== "pause") continue;
        await runTask(rt, other);
        await controlTask(rt.db, buyer.address, "resume", head, rt.now());
        expect(await scan()).toEqual([head]);
        await runTask(rt, head);
        expect(stats.signed).toBe(4);
    }
});

test("one scan queues fifty wallets, the longest waiting first, and one wallet's backlog takes a single place", async () => {
    using state = marketTestDb();
    const add = state.sqlite.prepare(
        `INSERT INTO market_tasks(id,owner,payer,plan,created,expires,budget,state,next_at) VALUES (?,?,?,'sealed',1,?,1,'active',?)`,
    );
    for (let i = 0; i < 70; i++) {
        const owner = i < 10 ? "busy" : "wallet-" + i;
        add.run("task-" + String(i).padStart(2, "0"), owner, payer, start + WINDOW, start + i);
    }
    const {scan} = outbox({...(await scenario(state, "ok")).rt, now: () => start + 100});
    const names = (from: number, to: number) => Array.from({length: to - from}, (_, i) => "task-" + String(from + i).padStart(2, "0"));
    const [round, rest] = [await scan(), await scan()];
    // The scenario's own wallet is due from the start, beside the busy one.
    expect(round.filter((id) => id.startsWith("task-")).sort()).toEqual(["task-00", ...names(10, 58)]);
    expect(round).toHaveLength(50);
    expect(rest.sort()).toEqual(names(58, 70));
    expect(await scan()).toEqual([]);
});

test("a scan settles six payments in doubt at once within one Worker invocation's D1 queries", async () => {
    using state = marketTestDb();
    const {rt} = await scenario(state, "ok");
    const {sqlite} = state;
    sqlite.run("UPDATE market_tasks SET state = 'paused'");
    const signatures = Array.from({length: 7}, (_, i) => toHex(i + 1, {size: 65}));
    for (const [i, signature] of signatures.entries()) {
        const leaf = keccak256(signature);
        sqlite.run(
            `INSERT INTO market_tasks(id,owner,payer,plan,created,expires,budget,state,next_at) VALUES (?,?,?,'sealed',1,?,750000,'active',NULL)`,
            ["doubt-" + i, "wallet-" + i, payer, start + WINDOW],
        );
        sqlite.run(
            `INSERT INTO market_steps(task,pos,agent,leaf,pay_to,price,due,expires,state,started,block_start,checked)
            VALUES (?,0,?,?,?,750000,?,?,'sent',?,'40',?)`,
            ["doubt-" + i, signer, leaf, payTo, start, start + WINDOW, start, start + i],
        );
        sqlite.run("INSERT INTO market_sales(leaf,slug,item,price,pay_to,payer,created) VALUES (?,'news','api',750000,?,?,?)", [
            leaf,
            payTo,
            payer,
            start,
        ]);
    }
    const receipts = signatures.map((signature, i) => paymentReceipt(signature, toHex(i + 1, {size: 32}), 41n));
    let queries = 0;
    const {prepare} = state.db;
    const db = {...state.db, prepare: (sql: string) => (queries++, prepare(sql))};
    const chain = {
        ...rt.chain,
        getLogs: async () =>
            receipts.flatMap(({logs, transactionHash}) =>
                parseEventLogs({abi: [REDEEMED_DELEGATION_EVENT], logs: logs as never}).map((log) => ({...log, transactionHash})),
            ),
        getTransactionReceipt: async ({hash}: {hash: string}) => receipts.find((r) => r.transactionHash === hash),
    } as unknown as Runtime["chain"];
    const clock = {now: start + 120_000};
    const {scan} = outbox({...rt, db, chain, now: () => clock.now});
    const settled = () =>
        sqlite
            .query(
                "SELECT sum(s.state = 'paid') paid, sum(t.state = 'done') done FROM market_steps s JOIN market_tasks t ON t.id = s.task WHERE t.id LIKE 'doubt-%'",
            )
            .get();
    expect(await scan()).toEqual([]);
    expect(settled()).toEqual({paid: 6, done: 6});
    expect(sqlite.query("SELECT count(confirmed) n FROM market_sales").get()).toEqual({n: 6});
    // The tools and briefing scans share the same invocation and its fifty queries.
    expect(queries).toBeLessThanOrEqual(27);
    await scan();
    expect(settled()).toEqual({paid: 7, done: 7});
});

test("a four-API job including delivery, settlement and analysis stays within one D1 invocation", async () => {
    using state = marketTestDb();
    const s = await scenario(state, "ok", undefined, ["서울", "부산", "인천", "제주"]);
    let queries = 0;
    const {prepare} = state.db;
    const db = {
        ...state.db,
        prepare(sql: string) {
            queries++;
            return prepare(sql);
        },
    };
    const rt = {...s.rt, db, repo: profileRepository(db), service: {...s.rt.service, db}};
    await runTask(rt, (await s.read()).plan.id);
    await Promise.all(s.stats.background);
    expect(queries).toBeLessThanOrEqual(50);
    expect(s.stats.receipts).toBe(4);
    expect(s.stats.prompts).toHaveLength(1);
    expect((await s.read()).steps.map((step) => step.state)).toEqual(["paid", "paid", "paid", "paid"]);
});

const handoffs = [
    ["valid", 200, '{"report":"서울 report"}', "application/json", "complete"],
    ["blank", 200, "", "text/plain", "missing"],
    ["whitespace", 200, "  ", "text/plain", "empty"],
    ["empty object", 200, "{}", "application/json", "empty"],
    ["error envelope", 200, '{"error":"busy"}', "application/json", "error"],
    ["malformed", 200, '{"report":', "application/json", "invalid"],
    ["no content", 204, null, "text/plain", "missing"],
    ["partial response with a valid JSON prefix", 206, '{"report":"partial"}', "application/json", "partial"],
    ["long but complete", 200, JSON.stringify({report: "한".repeat(17000)}), "application/json", "complete"],
    ["server error", 500, "busy", "text/plain", "missing"],
    ["over limit", 200, JSON.stringify({report: "한".repeat(23000)}), "application/json", "partial"],
    ["missing output field", 200, '{"status":"ok"}', "application/json", "fields"],
    ["false success", 200, '{"report":1,"success":false}', "application/json", "error"],
    ["bad UTF-8", 200, new Uint8Array([0xff]), "text/plain", "invalid"],
    [
        "body claims another amount",
        200,
        JSON.stringify({
            report: "news",
            network: giwaSepolia.id,
            tx: toHex(1, {size: 32}),
            block: "42",
            status: "success",
            token: MOCK_USDC.address,
            transfers: 1,
            amountBaseUnits: "99",
        }),
        "application/json",
        "mismatch",
    ],
] as const;
for (const [name, status, body, media, check] of handoffs)
    test("one signed purchase through buyer recovery · " + name, async () => {
        using local = marketTestDb();
        const s = await scenario(local, "ok", undefined, ["서울"], ["report"]);
        const {service, chain} = s.rt;
        const fetcher = service.fetcher;
        service.fetcher = async (...args) => {
            const res = await fetcher(...args);
            const header = res.headers.get(PAYMENT_RESPONSE_HEADER);
            return header ? new Response(body, {status, headers: {[PAYMENT_RESPONSE_HEADER]: header, "Content-Type": media}}) : res;
        };
        await s.run();
        await Promise.all(s.stats.background);
        await tick(s.rt);
        const step = (await s.read()).steps[0]!;
        expect(step.state).toBe("paid");
        expect(s.stats.prompts.length).toBe(check === "complete" ? 1 : 0);
        const tx = step.tx!;
        const act = (action: string, revision?: number) =>
            buyerOrders(
                new Request("https://marketplace.mapae.io/api/marketplace/orders", {
                    method: "POST",
                    headers: {"Content-Type": "application/json"},
                    body: JSON.stringify({action, tx, revision}),
                }),
                {db: local.db, taskKey: "bc".repeat(32), chain, service, now: start},
                buyer.address,
            );
        const view = parseChecked(await (await act("read")).json(), tx);
        expect(view).toMatchObject({
            source: "task",
            proof: "matched",
            check,
            required: ["report"],
            received: null,
            responded: status < 300,
        });
        if (check === "complete") {
            expect(view.result?.text).toEqual(body);
            expect((await act("receive", view.revision)).ok).toBe(true);
        } else {
            expect(view.result).toBeUndefined();
            expect((await act("receive", view.revision)).status).toBe(409);
            expect((await act("request", view.revision)).ok).toBe(true);
        }
        expect(s.stats.signed).toBe(1);
        expect(s.stats.inputs).toEqual(["서울", "서울"]);
        expect(local.sqlite.query("SELECT count(*) n FROM market_sales").get()).toEqual({n: 1});
    });

test("a changed watch value missing a contracted field cannot trigger follow-on purchases or an AI job", async () => {
    using local = marketTestDb();
    const s = await scenario(local, "ok", [10], ["서울", "부산"], ["data.price", "report.timestamp"]);
    await s.run();
    expect(s.stats.signed).toBe(1);
    expect((await s.read()).steps.map((v) => v.reason)).toEqual(["incomplete", "unknown"]);
    expect(s.stats.prompts).toEqual([]);
});

test("a receipt outside the canonical chain cannot complete a pending purchase or release its output", async () => {
    using local = marketTestDb();
    const s = await unproven(local, "receipt");
    await s.find();
    const {chain} = s.rt,
        {getTransactionReceipt, getChainId} = chain;
    for (const mode of ["chain", "block", "tx", "valid"]) {
        chain.getChainId = mode === "chain" ? async () => 1 : getChainId;
        chain.getTransactionReceipt = async (args) => {
            const receipt = await getTransactionReceipt(args);
            if (mode === "block") return {...receipt, blockHash: toHex(60, {size: 32})};
            if (mode === "tx") return {...receipt, transactionHash: toHex(60, {size: 32})};
            return receipt;
        };
        s.stats.time += 105_000;
        await tick(s.rt);
        expect((await s.read()).steps[0]?.state).toBe(mode === "valid" ? "paid" : "sent");
        if (mode !== "valid") expect(await s.output(0)).toBeNull();
    }
    expect(s.stats.signed).toBe(1);
});

test("a changed price from a stale report cannot release the next purchase or trigger analysis", async () => {
    using local = marketTestDb();
    const s = await scenario(local, "ok", [10], ["서울", "부산"], ["data.price", "asOf"], {field: "asOf", minutes: 15});
    const {service} = s.rt,
        fetcher = service.fetcher;
    service.fetcher = async (...args) => {
        const res = await fetcher(...args),
            header = res.headers.get(PAYMENT_RESPONSE_HEADER);
        return header
            ? Response.json(
                  {data: {price: 10}, asOf: new Date(start - 86_400_000).toISOString()},
                  {headers: {[PAYMENT_RESPONSE_HEADER]: header}},
              )
            : res;
    };
    await s.run();
    expect(s.stats.signed).toBe(1);
    expect((await s.read()).steps.map((v) => v.reason)).toEqual(["incomplete", "unknown"]);
    expect(s.stats.prompts).toEqual([]);
});
