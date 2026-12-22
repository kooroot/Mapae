/**
 * The limits as a caller meets them: real routes, journal, signing and viem, over a node
 * faked at its HTTP edge. The parts are proved elsewhere; what is proved here is that the
 * service puts them in the path of a payment.
 */
import {afterEach, expect, test} from "bun:test";
import {CLIENT_IP_HEADER, throttledHttp, type ValidatedDelegatedPayment} from "@mapae/delegation";
import {openStore, type MapaeStore} from "@mapae/store";
import {encodeAbiParameters, encodeErrorResult, encodeEventTopics, erc20Abi, keccak256, parseAbi, parseTransaction, type Address, type Hex} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {SettlementCoordinator, VERIFY_IN_FLIGHT, VERIFY_IN_FLIGHT_PER_ADDRESS, createSettlementClients} from "./coordinator.js";
import type {RelayerLimits} from "./limits.js";
import {createPaymentRoutes} from "./routes.js";

const address = (digit: string) => `0x${digit.repeat(40)}` as Address;
const relayer = privateKeyToAccount(`0x${"1".repeat(64)}`);
const MANAGER = address("2"), TOKEN = address("3"), SHOP = address("5"), STALL = address("6");
const GAS = 300_000n, CAP = 1_500_000n, PRICE = 10n;
/** What one settlement holds while it is open, and what it costs once it is mined. */
const RESERVED = GAS * PRICE, COST = 200_000n * PRICE;
const quantity = (value: bigint | number) => `0x${value.toString(16)}`;
const HASH = `0x${"7".repeat(64)}`;
const today = () => new Date().toISOString().slice(0, 10);
const stores: MapaeStore[] = [];
afterEach(() => {for (const store of stores.splice(0)) store.close();});

/** The n-th payment, from its own payer, so that only the limit under test is in the way. */
function payment(n: number, payTo = SHOP): ValidatedDelegatedPayment {
    return {payer: `0x${n.toString(16).padStart(40, "0")}`, amount: 25n, paymentIntentId: `0x${n.toString(16).padStart(64, "0")}`,
        paymentRequirements: {asset: TOKEN, payTo}, paymentPayload: {payload: {permissionContext: keccak256(`0x${n.toString(16).padStart(4, "0")}`)}}} as unknown as ValidatedDelegatedPayment;
}
function transfer({payer, amount, paymentRequirements: {payTo}}: ValidatedDelegatedPayment) {
    return {address: TOKEN, topics: encodeEventTopics({abi: erc20Abi, eventName: "Transfer", args: {from: payer, to: payTo}}),
        data: encodeAbiParameters([{type: "uint256"}], [amount]), blockHash: HASH, blockNumber: "0x64", transactionHash: HASH, transactionIndex: "0x0", logIndex: "0x0", removed: false};
}

function facilitator(over: Partial<RelayerLimits> = {}) {
    const store = openStore(":memory:");
    stores.push(store);
    const payments = new Map<Hex, ValidatedDelegatedPayment>(), mined = new Map<Hex, ValidatedDelegatedPayment>(), sent: Hex[] = [];
    let posts = 0;
    const node = {
        /** Whether a simulated redemption moves the money. */
        pays: true,
        /** Set to hold every simulation open. */
        gate: undefined as Promise<void> | undefined,
        refusesBroadcast: false,
        /** What a gateway in front of the node loses the first time: the node's answer, or the post before it got there. */
        losesFirst: undefined as "answer" | "post" | undefined,
        /** The reason a simulated redemption reverts with, when it does. */
        reverts: undefined as string | undefined,
        /** The one method the node answers with an error of its own. */
        failing: undefined as string | undefined,
        balance: async () => 10n ** 18n,
    };
    // The one payment a call is about is recognised by its permission context.
    const about = (data: Hex) => [...payments.values()].find((p) => data.includes(p.paymentPayload.payload.permissionContext.slice(2)))!;
    const answers: Record<string, (params: any[]) => unknown> = {
        eth_chainId: () => quantity(91342),
        eth_getTransactionCount: () => quantity(mined.size),
        eth_blockNumber: () => "0x64",
        eth_getBlockByNumber: () => ({number: "0x64", timestamp: "0x6b2a0000", baseFeePerGas: "0x5", transactions: []}),
        eth_maxPriorityFeePerGas: () => quantity(PRICE - 6n),
        eth_simulateV1: async ([{blockStateCalls: [{calls: [call]}]}]) => {
            await node.gate;
            const data = node.reverts && encodeErrorResult({abi: parseAbi(["error Error(string)"]), errorName: "Error", args: [node.reverts]});
            if (data) return [{number: "0x65", timestamp: "0x6b2a0001", transactions: [],
                calls: [{status: "0x0", returnData: "0x", gasUsed: quantity(GAS), logs: [], error: {code: 3, message: "execution reverted", data}}]}];
            return [{number: "0x65", timestamp: "0x6b2a0001", transactions: [],
                calls: [{status: "0x1", returnData: "0x", gasUsed: quantity(GAS), logs: node.pays ? [transfer(about(call.data))] : []}]}];
        },
        eth_estimateGas: () => quantity(GAS),
        eth_sendRawTransaction: ([raw]) => {
            posts += 1;
            if (posts === 1 && node.losesFirst === "post") return undefined;
            if (mined.has(keccak256(raw))) throw {code: -32000, message: "nonce too low: next nonce 1, tx nonce 0"};
            if (node.refusesBroadcast) throw {code: -32000, message: "insufficient funds for gas * price + value"};
            sent.push(raw);
            mined.set(keccak256(raw), about(parseTransaction(raw).data!));
            return keccak256(raw);
        },
        eth_getTransactionReceipt: ([hash]) => {
            const paid = mined.get(hash);
            return paid ? {transactionHash: hash, blockHash: HASH, blockNumber: "0x64", transactionIndex: "0x0", status: "0x1", from: relayer.address, to: MANAGER,
                contractAddress: null, cumulativeGasUsed: "0x0", gasUsed: quantity(200_000n), effectiveGasPrice: quantity(PRICE), type: "0x2", logsBloom: "0x", logs: [transfer(paid)]} : null;
        },
    };
    const fetchFn = async (_url: unknown, init?: {body?: unknown}) => {
        const {id, method, params} = JSON.parse(String(init?.body)) as {id: number; method: string; params: any[]};
        try {
            if (method === node.failing) throw {code: -32000, message: "header not found"};
            if (!answers[method]) throw {code: -32601, message: "the method does not exist/is not available"};
            const result = await answers[method](params);
            if (method === "eth_sendRawTransaction" && posts === 1 && node.losesFirst) return new Response("bad gateway", {status: 502});
            return Response.json({jsonrpc: "2.0", id, result});
        } catch (error) {return Response.json({jsonrpc: "2.0", id, error});}
    };
    const coordinator = new SettlementCoordinator({store, relayer: relayer.address, manager: MANAGER, maxRedemptionGas: CAP, receiptTimeoutMs: 1000,
        relayerBalance: () => node.balance(), limits: {dailyWei: 100n * RESERVED, payerDailyWei: 100n * RESERVED, ipDailyWei: 100n * RESERVED, open: undefined, ...over},
        clients: createSettlementClients(relayer, () => throttledHttp("https://rpc.example", {}, {fetchFn: fetchFn as typeof fetch}))});
    const app = createPaymentRoutes({validate: (body) => payments.get((body as {id: Hex}).id)!,
        simulate: (p, caller) => coordinator.simulate(p, caller), settle: (p, caller) => coordinator.settle(p, caller)});
    /** With an address, through the tunnel; under {@link CLIENT_IP_HEADER}, from the hosted shop for that buyer. */
    const post = async (path: "/verify" | "/settle", p: ValidatedDelegatedPayment, ip?: string, header = "cf-connecting-ip") => {
        payments.set(p.paymentIntentId, p);
        const response = await app.request(path, {method: "POST", body: JSON.stringify({id: p.paymentIntentId}),
            headers: {"content-type": "application/json", ...(ip ? {[header]: ip} : {})}});
        const body = await response.json() as {isValid?: boolean; invalidReason?: string; success?: boolean; errorReason?: string};
        return body.isValid || body.success ? "ok" : (body.invalidReason ?? body.errorReason);
    };
    return {store, node, sent, post, posts: () => posts};
}

test("one address's share of the gas stops that address, whatever payer it brings, and nobody else", async () => {
    // Room for one open settlement beside one finished one, and not for a third.
    const f = facilitator({ipDailyWei: COST + RESERVED});
    expect(await f.post("/settle", payment(1), "203.0.113.1")).toBe("ok");
    expect(await f.post("/settle", payment(2), "203.0.113.1")).toBe("ok");
    expect(await f.post("/settle", payment(3), "203.0.113.1")).toBe("payer_budget_exhausted");
    expect(f.sent).toHaveLength(2);
    expect(await f.post("/settle", payment(4), "203.0.113.2")).toBe("ok");
    for (const n of [5, 6, 7]) expect(await f.post("/settle", payment(n))).toBe("ok");
});

test("a broadcast the node refused gives the address its share back", async () => {
    const f = facilitator({ipDailyWei: RESERVED});
    f.node.refusesBroadcast = true;
    expect(await f.post("/settle", payment(1), "203.0.113.1")).toBe("facilitator_not_ready");
    f.node.refusesBroadcast = false;
    expect(await f.post("/settle", payment(1), "203.0.113.1")).toBe("ok");
});

test("sellers off the list are refused once their pool is spent; a listed seller still settles", async () => {
    const f = facilitator({open: {wei: RESERVED, reserved: new Set([SHOP])}});
    expect(await f.post("/settle", payment(1, STALL))).toBe("ok");
    expect(await f.post("/settle", payment(2, STALL))).toBe("budget_exhausted");
    expect(await f.post("/settle", payment(3, SHOP))).toBe("ok");
});

test("naming a listed seller through the tunnel spends the open pool alone; that seller's buyers over loopback are still served", async () => {
    const f = facilitator({payerDailyWei: 10n * RESERVED, ipDailyWei: 50n * RESERVED, open: {wei: 50n * RESERVED, reserved: new Set([SHOP])}});
    // One base unit really does pay the shop, so nothing about the payment itself gives it away.
    let n = 0, answer: string | undefined;
    for (let payer = 1; payer <= 12; payer += 1) {
        do answer = await f.post("/settle", {...payment(n += 1), payer: payment(payer).payer, amount: 1n}, `203.0.113.${payer % 3}`);
        while (answer === "ok");
    }
    expect(await f.post("/settle", payment(1000), "198.51.100.7", CLIENT_IP_HEADER)).toBe("ok");
    expect(await f.post("/settle", payment(1001))).toBe("ok");
    // What ran out is the pool, which the shop's own public callers and sellers off the list share.
    expect(answer).toBe("budget_exhausted");
    expect(await f.post("/settle", payment(1002), "198.51.100.8")).toBe("budget_exhausted");
    expect(await f.post("/settle", payment(1003, STALL), "198.51.100.7", CLIENT_IP_HEADER)).toBe("budget_exhausted");
});

test("a redemption that would not pay the seller is refused on both routes, never signed and never charged for", async () => {
    const f = facilitator();
    f.node.pays = false;
    expect(await f.post("/verify", payment(1), "203.0.113.1")).toBe("delegation_rejected");
    expect(await f.post("/settle", payment(1), "203.0.113.1")).toBe("delegation_rejected");
    expect(f.sent).toEqual([]);
    expect(f.store.budget.load(today())).toBe(0n);
    expect(f.store.ledger.list()).toMatchObject([{kind: "settle", outcome: "rejected", errorCode: "delegation_rejected"}]);
});

test("verifications past either limit are turned away, and a settlement does not wait behind those running", async () => {
    const f = facilitator();
    let open = () => {};
    f.node.gate = new Promise((resolve) => {open = resolve;});
    const flood = Array.from({length: VERIFY_IN_FLIGHT_PER_ADDRESS}, (_, n) => f.post("/verify", payment(n + 1), "203.0.113.1"));
    await Bun.sleep(20);
    expect(await f.post("/verify", payment(100), "203.0.113.1")).toBe("facilitator_not_ready");
    const others = Array.from({length: VERIFY_IN_FLIGHT - VERIFY_IN_FLIGHT_PER_ADDRESS}, (_, n) => f.post("/verify", payment(n + 101)));
    await Bun.sleep(20);
    expect(await f.post("/verify", payment(200), "203.0.113.2")).toBe("facilitator_not_ready");
    // Not one of them has been answered: their queue stands still, and the settlement has its own.
    const held = f.node.gate;
    f.node.gate = undefined;
    expect(await f.post("/settle", payment(300), "203.0.113.1")).toBe("ok");
    f.node.gate = held;
    open();
    expect(new Set(await Promise.all([...flood, ...others]))).toEqual(new Set(["ok"]));
    expect(await f.post("/verify", payment(100), "203.0.113.1")).toBe("ok");
});

test("one address cannot line up more settlements than its places, and another address is not turned away", async () => {
    const f = facilitator();
    expect(await f.post("/settle", payment(200), "203.0.113.1")).toBe("ok");
    let open = () => {};
    f.node.gate = new Promise((resolve) => {open = resolve;});
    f.node.pays = false;
    const flood = Array.from({length: 40}, (_, n) => f.post("/settle", payment(n + 1), "203.0.113.1"));
    await Bun.sleep(20);
    const other = f.post("/settle", payment(100), "203.0.113.2"), service = f.post("/settle", payment(101));
    // Settled already: "not ready" would say it was never charged, so it neither waits nor needs a place.
    expect(await Promise.race([f.post("/settle", payment(200), "203.0.113.1"), Bun.sleep(200).then(() => "still waiting")])).toBe("ok");
    open();
    const answers = await Promise.all(flood);
    expect(answers.filter((word) => word === "delegation_rejected")).toHaveLength(8);
    expect(answers.filter((word) => word === "facilitator_not_ready")).toHaveLength(32);
    expect(await Promise.all([other, service])).toEqual(["delegation_rejected", "delegation_rejected"]);
});

test("the line for settlements has an end: past it everyone is turned away at once, except a payment already in the journal", async () => {
    const f = facilitator();
    expect(await f.post("/settle", payment(200), "203.0.113.1")).toBe("ok");
    let open = () => {};
    f.node.gate = new Promise((resolve) => {open = resolve;});
    f.node.pays = false;
    const line = Array.from({length: 64}, (_, n) => f.post("/settle", payment(n + 1), `203.0.113.${Math.floor(n / 8) + 1}`));
    await Bun.sleep(20);
    const atOnce = (answer: Promise<string | undefined>) => Promise.race([answer, Bun.sleep(200).then(() => "still waiting")]);
    expect(await atOnce(f.post("/settle", payment(100), "203.0.113.9"))).toBe("facilitator_not_ready");
    expect(await atOnce(f.post("/settle", payment(101)))).toBe("facilitator_not_ready");
    expect(await atOnce(f.post("/settle", payment(200), "203.0.113.9"))).toBe("ok");
    open();
    expect(new Set(await Promise.all(line))).toEqual(new Set(["delegation_rejected"]));
    expect(await f.post("/settle", payment(100), "203.0.113.9")).toBe("delegation_rejected");
});

test("a node that errs on any request before the broadcast leaves the payment not-ready: nothing signed, held or recorded", async () => {
    for (const method of ["eth_getTransactionCount", "eth_getBlockByNumber", "eth_simulateV1", "eth_estimateGas", "eth_maxPriorityFeePerGas", "eth_chainId"]) {
        const f = facilitator();
        f.node.failing = method;
        expect({method, answer: await f.post("/settle", payment(1), "203.0.113.1")}).toEqual({method, answer: "facilitator_not_ready"});
        expect([f.posts(), f.store.ledger.list().length, f.store.budget.load(today())]).toEqual([0, 0, 0n]);
        f.node.failing = undefined;
        expect({method, answer: await f.post("/settle", payment(1), "203.0.113.1")}).toEqual({method, answer: "ok"});
    }
});

test.each(["answer", "post"] as const)("a broadcast whose %s was lost is posted once more, and the receipt decides", async (losesFirst) => {
    const f = facilitator();
    f.node.losesFirst = losesFirst;
    expect(await f.post("/settle", payment(1), "203.0.113.1")).toBe("ok");
    // Of a transaction the node had, the second post was answered `nonce too low`: no verdict.
    expect([f.posts(), f.sent.length]).toEqual([2, 1]);
});

test("a relayer that cannot cover the transaction is not-ready before anything is claimed; a balance that cannot be read decides nothing", async () => {
    const f = facilitator();
    f.node.balance = async () => RESERVED - 1n;
    expect(await f.post("/settle", payment(1), "203.0.113.1")).toBe("facilitator_not_ready");
    // Refused by the node after the claim, it would have left an error row and a released nonce.
    expect([f.posts(), f.store.ledger.list().length, f.store.budget.load(today())]).toEqual([0, 0, 0n]);
    f.node.balance = async () => RESERVED;
    expect(await f.post("/settle", payment(1), "203.0.113.1")).toBe("ok");
    f.node.balance = async () => {throw new Error("fetch failed");};
    expect(await f.post("/settle", payment(2), "203.0.113.1")).toBe("ok");
});

test("a payment the delegation's own limit refuses leaves a row saying which one, on either route, and the wire does not say", async () => {
    const f = facilitator();
    f.node.reverts = "ERC20PeriodTransferEnforcer:transfer-amount-exceeded";
    for (const path of ["/verify", "/settle"] as const) expect(await f.post(path, payment(1), "203.0.113.1")).toBe("delegation_rejected");
    const row = {outcome: "rejected", errorCode: "limit_period_cap", payer: payment(1).payer, payTo: SHOP, amountBase: 25n, txHash: null};
    expect(f.store.ledger.list().map((event) => event.kind).sort()).toEqual(["settle", "verify"]);
    for (const event of f.store.ledger.list()) expect(event).toMatchObject(row);
    // Any other refusal of /verify is not recorded.
    f.node.reverts = "TimestampEnforcer:early-delegation";
    expect(await f.post("/verify", payment(2), "203.0.113.1")).toBe("delegation_rejected");
    expect(f.store.ledger.list()).toHaveLength(2);
});
