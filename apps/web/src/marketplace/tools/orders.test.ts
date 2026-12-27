import {expect, test} from "bun:test";
import {encodeAbiParameters, encodeEventTopics, erc20Abi, keccak256, toHex, type Hex, type TransactionReceipt} from "viem";
import {REDEEMED_DELEGATION_EVENT} from "@mapae/delegation/delegation-abi";
import {giwaSepolia, MOCK_USDC} from "@mapae/shared";
import {deployment} from "../../lib/chain-client";
import {marketTestDb} from "../market-test-db";
import {vault} from "../tasks/vault";
import {tag} from "../tasks/store";
import {confirmation, safeHeight, settlement, type ChainReader, type OrderProof} from "../orders/evidence";
import {label as deliveryLabel} from "../orders/archive";
import {reviewOrders} from "./orders";
import {createPlan} from "./templates";
import {execute} from "./execute";
import {planSchema} from "./model";

const now = Date.parse("2026-12-20T01:00:00Z");
const owner = toHex(1, {size: 20}),
    payer = toHex(2, {size: 20}),
    payTo = toHex(3, {size: 20}),
    signer = toHex(4, {size: 20});
const hash = (n: number) => toHex(n, {size: 32});
const signature = hash(12),
    tx = hash(13),
    blockHash = hash(14),
    taskKey = "59".repeat(32);
const order: OrderProof = {tx, payer, pay_to: payTo, price: 750000, leaf: keccak256(signature), state: "paid", block_start: "40"};
const base = {transactionHash: tx, blockHash, blockNumber: 42n, transactionIndex: 2, removed: false};
const transfer = {
    ...base,
    address: MOCK_USDC.address,
    data: toHex(750000, {size: 32}),
    topics: encodeEventTopics({abi: erc20Abi, eventName: "Transfer", args: {from: payer, to: payTo}}),
};
const delegated = {
    ...base,
    address: deployment.environment.DelegationManager,
    topics: encodeEventTopics({
        abi: [REDEEMED_DELEGATION_EVENT],
        eventName: "RedeemedDelegation",
        args: {rootDelegator: payer, redeemer: signer},
    }),
    data: encodeAbiParameters(
        [REDEEMED_DELEGATION_EVENT.inputs[2]],
        [
            {
                authority: hash(10),
                delegate: signer,
                delegator: owner,
                caveats: [],
                signature,
                salt: 1n,
            },
        ],
    ),
};
const receipt = {...base, status: "success", logs: [transfer, delegated]} as unknown as TransactionReceipt;
const claim = {
    network: giwaSepolia.id,
    tx,
    block: "42",
    status: "success",
    token: MOCK_USDC.address,
    transfers: 1,
    amountBaseUnits: "750000",
};
const response = (data: unknown) => ({text: JSON.stringify(data)});
function chain(value: unknown = receipt, canonical = blockHash, network: number = giwaSepolia.id) {
    return {
        getChainId: async () => network,
        getBlock: async () => ({number: 42n, hash: canonical}),
        getTransactionReceipt: async () => value,
    } as unknown as ChainReader;
}

test("the 12 confirmation cases distinguish seven mismatches, incomplete content and correct evidence", () => {
    const review = (data: unknown) => confirmation(response(data), receipt, order.price);
    expect(review(claim).state).toBe("matched");
    expect(review(Object.fromEntries(Object.entries(claim).reverse())).state).toBe("matched");
    const errors = {
        network: 1,
        tx: hash(99),
        block: "43",
        status: "reverted",
        token: "ETH",
        transfers: 2,
        amountBaseUnits: "750010",
    };
    for (const field of Object.keys(errors) as (keyof typeof errors)[]) {
        expect(review({...claim, [field]: errors[field]})).toEqual({state: "mismatch", field});
    }
    expect(review({...claim, amountBaseUnits: undefined}).state).toBe("incomplete");
    expect(review({summary: "payment successful"}).state).toBe("incomplete");
    expect(confirmation({...response(claim), truncated: true}, receipt, order.price).state).toBe("incomplete");
    expect(confirmation({text: "No data"}, receipt, order.price).state).toBe("unverified");
    expect(review({...claim, amountBaseUnits: 750000}).state).toBe("mismatch");
});

test("only an exact safe canonical transfer with the ordered delegation passes", async () => {
    const check = async (data: unknown, changes: Partial<OrderProof> = {}) =>
        (await settlement({...order, ...changes}, chain(data), 42n)).state;
    expect(await check(receipt)).toBe("matched");
    for (const patch of [{leaf: hash(60)}, {price: 2}, {payer: owner}, {pay_to: signer}])
        expect(await check(receipt, patch)).toBe("mismatch");
    expect(await check({...receipt, logs: [transfer]})).toBe("mismatch");
    expect(await check({...receipt, status: "reverted"})).toBe("mismatch");
    expect(await check({...receipt, logs: [delegated, {...transfer, address: signer}]})).toBe("mismatch");
    expect(await check({...receipt, logs: [transfer, transfer, delegated]})).toBe("ambiguous");
    expect(await check({...receipt, transactionHash: hash(4)})).toBe("unconfirmed");
    expect(await check({...receipt, logs: [{...transfer, removed: true}, delegated]})).toBe("unconfirmed");
    expect(await check({...receipt, logs: [{...transfer, blockNumber: 41n}, delegated]})).toBe("unconfirmed");
    expect(await check({...receipt, logs: [transfer, {...delegated, transactionIndex: 1}]})).toBe("unconfirmed");
    expect(await check({...receipt, logs: [transfer, {...delegated, transactionHash: hash(88)}]})).toBe("unconfirmed");
    expect(await check(receipt, {block_start: "43"})).toBe("unconfirmed");
    expect((await settlement(order, chain(receipt, hash(55)), 42n)).state).toBe("unconfirmed");
    expect((await settlement(order, chain(), 41n)).state).toBe("unconfirmed");
    expect(await safeHeight(chain(receipt, blockHash, 1))).toBeNull();
    expect((await settlement(order, chain(), null)).state).toBe("unavailable");
});

async function fixture() {
    const state = marketTestDb();
    const {db, repo, sqlite} = state;
    const key = await vault(taskKey);
    const ctx = {deps: {db, repo, taskKey}, at: now, owner, actor: "test"};
    async function add(index: number, wallet: Hex, started: number, status = "paid", output?: object) {
        const id = crypto.randomUUID();
        const label = tag(wallet, id);
        sqlite.run(
            `INSERT INTO market_tasks(id,owner,payer,plan,created,expires,budget,state)
            VALUES(?,?,?,?,?,?,1000000,'done')`,
            [id, wallet, payer, await key.seal(label, {name: "Private " + index}), started, now + 10000],
        );
        sqlite.run(
            `INSERT INTO market_steps(task,pos,agent,leaf,pay_to,price,due,expires,state,reason,started,block_start,tx,result)
            VALUES(?,0,?,?,?,750000,?,?,?, ?,?, '40',?,?)`,
            [
                id,
                signer,
                index === 1 ? order.leaf : hash(200 + index),
                payTo,
                started,
                started + 900000,
                status,
                !output && status === "paid" ? "delivery" : null,
                started,
                status === "paid" ? (index === 1 ? tx : hash(100 + index)) : null,
                output ? await key.seal(label + "|result|0", output) : null,
            ],
        );
        return id;
    }
    return {ctx, sqlite, add, key, [Symbol.dispose]: () => state[Symbol.dispose]()};
}

test("order review reads only one owner's started steps, never trusts seller data or changes a payment row", async () => {
    using s = await fixture();
    const {ctx, add, sqlite, key} = s;
    const plan = createPlan("orders", "ko");
    expect(planSchema.safeParse({...plan, inputs: [owner]}).success).toBeFalse();
    expect(planSchema.safeParse({...plan, steps: ["summarize"]}).success).toBeFalse();
    await expect(execute(plan, {...ctx, owner: undefined})).rejects.toThrow("login_required");
    expect((await execute(plan, ctx)).result.outputs[0]?.text).toContain("없어요");
    const id = await add(1, owner, now, "paid", response({...claim, notes: "never disclose this raw seller field"}));
    await add(2, payer, now);
    await add(3, owner, now - 7 * 86400000 - 1);
    const pending = await add(4, owner, now - 20, "sent");
    expect(() => sqlite.run("UPDATE market_steps SET state='paid', tx=? WHERE task=?", [tx, pending])).toThrow(/UNIQUE/);
    await add(5, owner, now + 1000, "sent");
    const before = sqlite.query("SELECT * FROM market_steps").all();
    const r = await reviewOrders(ctx, true, chain());
    expect(r.output.table).toHaveLength(3);
    expect(r.output.table?.[1]).toContain("확인서 일치");
    expect(r.output.table?.[2]).toContain("미확정");
    expect(JSON.stringify(r)).not.toMatch(/Private [235]|never disclose/);
    expect(sqlite.query("SELECT * FROM market_steps").all()).toEqual(before);
    const recorded: string[] = [];
    const otherTx = hash(68);
    sqlite.run("UPDATE market_steps SET result=? WHERE task=?", [
        await key.seal(tag(owner, id) + "|result|0", response({...claim, tx: otherTx})),
        id,
    ]);
    const client = {
        ...chain(),
        getTransactionReceipt: async ({hash}: {hash: string}) => {
            recorded.push(hash);
            return receipt;
        },
    } as ChainReader;
    expect((await reviewOrders(ctx, false, client)).output.table?.[1]).toContain("Transaction hash mismatch");
    expect(recorded).toEqual([tx]);
    sqlite.run("UPDATE market_steps SET result=null, reason='delivery' WHERE task=?", [id]);
    const missing = (await reviewOrders(ctx, false, chain())).output.table![1]!;
    expect(missing[3]).toContain("Matched");
    expect(missing[4]).toBe("Not confirmed");
    expect(missing[5]).toBe("Not verified");
    sqlite.run("UPDATE market_steps SET result='bad',reason=null WHERE task=?", [id]);
    expect((await reviewOrders(ctx, true, chain())).output.table?.[1]).toContain("저장 결과 조회 불가");
});

test("review and order detail use the same reply without copying private content into a report", async () => {
    using s = await fixture();
    await s.add(1, owner, now);
    s.sqlite.run(
        "INSERT INTO market_sales(leaf,slug,item,price,pay_to,payer,created,tx,confirmed) VALUES(?,'daily','report',750000,?,?,?,?,?)",
        [order.leaf, payTo, payer, now, tx, now],
    );
    s.sqlite.run("INSERT INTO market_deliveries(leaf,source,terms,requested) VALUES(?,'task',?,?)", [
        order.leaf,
        JSON.stringify({required: []}),
        now,
    ]);
    const review = () => reviewOrders(s.ctx, true, chain());
    expect((await review()).output.table?.[1]).toContain("재전달 요청 중");
    const raw = await s.key.seal(deliveryLabel(payer, order.leaf, "reply"), response({...claim, notes: "customer private info"}));
    s.sqlite.run("UPDATE market_deliveries SET requested=NULL,replied=?,reply=?", [now, raw]);
    const r = await review();
    expect(r.output.table?.[1]).toContain("확인서 일치");
    expect(r.output.table?.[1]).toContain("재전달 완료 · 수령 미확인");
    expect(JSON.stringify(r)).not.toContain("customer private info");
    s.sqlite.run("UPDATE market_deliveries SET received=?", [now]);
    expect((await review()).output.table?.[1]).toContain("수령 확인");
});

test("a full seven-day window is scoped and capped, RPC failure is not an empty result", async () => {
    using s = await fixture();
    await s.add(1, owner, now - 7 * 86400000);
    const failed = await reviewOrders(s.ctx, false, chain(receipt, blockHash, 1));
    expect(failed.unavailable).toBeTrue();
    expect(failed.output.table?.[1]).toContain("Unavailable");
    for (let i = 2; i <= 12; i++) await s.add(i, owner, now - i, "sent");
    const capped = await reviewOrders(s.ctx, false, chain());
    expect(capped.output.table).toHaveLength(11);
    expect(capped.output.text).toContain("latest 10");
    expect(capped.output.table?.[1]?.[0]).toContain("Private 2");
    expect(capped.output.table?.[10]?.[0]).toContain("Private 11");
});

test("a full paid page uses a single owner-scoped read and bounds receipt lookups to three at once", async () => {
    using s = await fixture();
    for (let i = 1; i <= 11; i++) await s.add(i, owner, now - i, "paid", {...response(claim), truncated: true});
    const {db} = s.ctx.deps;
    const statements: string[] = [];
    const measured = {
        ...db,
        prepare(sql: string) {
            statements.push(sql);
            return db.prepare(sql);
        },
    };
    let active = 0,
        peak = 0;
    const seen: string[] = [];
    const client = {
        ...chain(),
        getTransactionReceipt: async ({hash}: {hash: string}) => {
            seen.push(hash);
            peak = Math.max(peak, ++active);
            await Promise.resolve();
            --active;
            return receipt;
        },
    } as ChainReader;
    const report = await reviewOrders({...s.ctx, deps: {...s.ctx.deps, db: measured}}, false, client);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/WHERE t\.owner=\?/);
    expect(seen).toHaveLength(10);
    expect(seen).not.toContain(hash(111));
    expect(peak).toBeLessThanOrEqual(3);
    expect(report.output.attentionRows).toHaveLength(10);
    expect(report.output.table?.[1]).toContain("Partial response");
    expect(report.output.rowSummary).toHaveLength(10);
    expect(report.output.rowSummary?.[0]).toBe("Partial response");
    expect(JSON.stringify(report)).not.toContain("Receipt matched");
});
