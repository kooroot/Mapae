/**
 * The redemption's simulation and pricing against a node faked at its HTTP edge, so viem's
 * own encoding, decoding and error mapping are the real ones. Every answer below is the
 * shape GIWA Sepolia's node or anvil 1.7.1 gave for that case.
 */
import {describe, expect, test} from "bun:test";
import type {ValidatedDelegatedPayment} from "@mapae/delegation";
import {giwaSepolia} from "@mapae/shared";
import {createPublicClient, encodeAbiParameters, encodeErrorResult, encodeEventTopics, erc20Abi, http, parseAbi, type Address, type Hex} from "viem";
import {RpcUnreachableBeforeBroadcast, beforeBroadcast, describeFailure, limitRejection} from "./guards.js";
import {estimateRedemption, requireSimulation, simulateRedemption, type RedemptionCall} from "./redemption.js";

const address = (digit: string) => `0x${digit.repeat(40)}` as Address;
const RELAYER = address("1"), MANAGER = address("2"), TOKEN = address("3"), PAYER = address("4"), SHOP = address("5");
const CAP = 1_500_000n, HEAD = {number: 44_563_425n, timestamp: 1_797_908_552n};
const call: RedemptionCall = {from: RELAYER, to: MANAGER, data: "0xcef6d209", gas: CAP};
// Only the fields the credit check reads; validating a payment is not this module's.
const payment = {payer: PAYER, amount: 25n, paymentRequirements: {asset: TOKEN, payTo: SHOP}} as ValidatedDelegatedPayment;
const quantity = (value: bigint) => `0x${value.toString(16)}`;

interface Rpc {method: string; params: any[]}
type Answer = {result: unknown} | {error: {code: number; message: string; data?: Hex}} | "unreachable";

/** What a plain `eth_call` or an uncapped estimate says: this redemption is fine. */
const LOOKS_FINE: Record<string, Answer> = {eth_call: {result: "0x"}, eth_estimateGas: {result: quantity(333_523n)}};

function node(answers: Record<string, Answer>) {
    const seen: Rpc[] = [];
    const all: Record<string, Answer> = {
        eth_getBlockByNumber: {result: {number: quantity(HEAD.number), timestamp: quantity(HEAD.timestamp), transactions: []}},
        ...LOOKS_FINE, ...answers,
    };
    const fetchFn = async (_url: unknown, init?: {body?: unknown}) => {
        const {id, method, params} = JSON.parse(String(init?.body)) as Rpc & {id: number};
        seen.push({method, params});
        const answer = all[method] ?? {error: {code: -32601, message: "the method does not exist/is not available"}};
        if (answer === "unreachable") throw new TypeError("fetch failed");
        return Response.json({jsonrpc: "2.0", id, ...answer});
    };
    const client = createPublicClient({chain: giwaSepolia,
        transport: http("https://rpc.example/very-secret-key", {fetchFn: fetchFn as typeof fetch, retryCount: 0})});
    return {client, seen, sent: (method: string) => seen.filter((request) => request.method === method)};
}

const LOG = {blockHash: `0x${"0".repeat(64)}`, blockNumber: "0x1", transactionHash: `0x${"0".repeat(64)}`,
    transactionIndex: "0x0", logIndex: "0x0", removed: false};
function transferLog(over: {asset?: Address; from?: Address; to?: Address; amount?: bigint} = {}) {
    return {...LOG, address: over.asset ?? TOKEN,
        topics: encodeEventTopics({abi: erc20Abi, eventName: "Transfer", args: {from: over.from ?? PAYER, to: over.to ?? SHOP}}),
        data: encodeAbiParameters([{type: "uint256"}], [over.amount ?? 25n])};
}
/** One simulated block holding the one call, as `eth_simulateV1` answers it. */
function simulated(outcome: object): Record<string, Answer> {
    return {eth_simulateV1: {result: [{number: quantity(HEAD.number + 1n), timestamp: quantity(HEAD.timestamp + 1n), transactions: [],
        calls: [{logs: [], gasUsed: "0x516d3", returnData: "0x", ...outcome}]}]}};
}
const paid = (...logs: object[]) => simulated({status: "0x1", logs});
const revertData = (reason: string) => encodeErrorResult({abi: parseAbi(["error Error(string)"]), errorName: "Error", args: [reason]});

/** What the step was refused with after the stage's own classification, or `undefined` when it passed. */
async function outcome(step: () => Promise<unknown>) {
    const error = await beforeBroadcast(step).then(() => undefined, (thrown: unknown) => thrown);
    return error === undefined ? undefined : {error: error as Error, failure: describeFailure(error, "settle"), limit: limitRejection(error)};
}
const simulate = (answers: Record<string, Answer>) => outcome(() => simulateRedemption(node(answers).client, call, payment));
const REJECTED = {outcome: "rejected", errorCode: "delegation_rejected", transaction: ""} as const;
/** A node that is behind, failing, out of quota or without the method: it says nothing about the call it was asked to run. */
const NODE_ERRORS: Answer[] = [
    {error: {code: -32000, message: "header not found"}},
    {error: {code: -32001, message: "block not found: 0x2a7fbe1"}},
    {error: {code: -32603, message: "internal error"}},
    {error: {code: -32005, message: "daily quota exceeded"}},
    {error: {code: -32000, message: "execution aborted (timeout = 5s)"}},
    {error: {code: -32601, message: "the method does not exist/is not available"}},
];

describe("simulateRedemption", () => {
    test("runs the relayer's own call under the gas cap, dated as the block after the head", async () => {
        const n = node(paid(transferLog()));
        await simulateRedemption(n.client, call, payment);
        const [{params}] = n.sent("eth_simulateV1") as [Rpc];
        expect(params[0].blockStateCalls).toEqual([{
            // GIWA's node dates a simulated block 12 s ahead unless told; its real blocks are 1 s apart.
            blockOverrides: {time: quantity(HEAD.timestamp + 1n)},
            calls: [{from: RELAYER, to: MANAGER, data: call.data, gas: quantity(CAP)}],
        }]);
        // Pinned to the head that was read: another block may land between the two reads.
        expect(params[1]).toBe(quantity(HEAD.number));
    });

    test("a redemption that succeeds without paying the seller exactly the amount is refused before it is mined", async () => {
        const wrong = {
            "no transfer at all": [],
            "another token's transfer": [transferLog({asset: address("9")})],
            "a transfer to someone else": [transferLog({to: address("9")})],
            "someone else's money": [transferLog({from: address("9")})],
            "one unit short": [transferLog({amount: 24n})],
            "the amount twice": [transferLog(), transferLog()],
        };
        for (const [name, logs] of Object.entries(wrong)) {
            const refused = await simulate(paid(...logs));
            expect({name, failure: refused?.failure, limit: refused?.limit}).toEqual({name, failure: REJECTED, limit: null});
        }
        // Other events beside the one transfer are the framework's own.
        expect(await simulate(paid({...LOG, address: MANAGER, topics: [`0x${"7".repeat(64)}`], data: "0x"}, transferLog()))).toBeUndefined();
    });

    test("a revert is a refusal with its reason kept, whether the node puts the data in the error or in the return value", async () => {
        const data = revertData("ERC20PeriodTransferEnforcer:transfer-amount-exceeded");
        for (const answer of [
            {status: "0x0", error: {code: 3, message: "execution reverted", data}},
            {status: "0x0", error: {code: -3200, message: "execution failed"}, returnData: data},
        ]) {
            const refused = await simulate(simulated(answer));
            expect(refused?.failure).toEqual(REJECTED);
            expect(refused?.limit).toBe("limit_period_cap");
            expect(refused?.error.message).toContain("ERC20PeriodTransferEnforcer:transfer-amount-exceeded");
        }
        const revoked = await simulate(simulated({status: "0x0", error: {code: 3, message: "execution reverted", data: "0x05baa052"}}));
        expect(revoked).toMatchObject({failure: REJECTED, limit: "limit_revoked"});
        // The contract chooses its reason; one that sounds like the RPC is still a refusal.
        const posing = await simulate(simulated({status: "0x0", error: {code: 3, message: "execution reverted", data: revertData("over rate limit")}}));
        expect(posing?.failure).toEqual(REJECTED);
    });

    test("running out of the gas cap is a refusal that says so, never not-ready", async () => {
        // A sub-call may take all but a 64th of what is left (EIP-150), so an enforcer that
        // burns everything leaves the redemption itself just under the cap.
        for (const error of [
            {code: -32015, message: "out of gas: gas required exceeds: 1500000"}, // GIWA
            {code: -3200, message: "execution failed"}, // anvil
        ]) {
            const refused = await simulate(simulated({status: "0x0", gasUsed: quantity(1_478_000n), error}));
            expect(refused?.failure).toEqual(REJECTED);
            expect(refused?.error.message).toContain("used 1478000 of 1500000 gas");
        }
    });

    test("calldata that alone costs more than the cap is a refusal, though the node answers no simulation for it", async () => {
        for (const error of [
            {code: -38013, message: "intrinsic gas too low"}, // GIWA
            {code: -32000, message: "intrinsic gas too high -- GasFloorMoreThanGasLimit"}, // anvil
        ]) expect((await simulate({eth_simulateV1: {error}}))?.failure).toEqual(REJECTED);
    });

    test("a node that did not simulate formed no verdict: unreachable, rate limited, failing, or answering without the call", async () => {
        for (const answers of [
            {eth_simulateV1: "unreachable"},
            {eth_getBlockByNumber: "unreachable"},
            {eth_simulateV1: {error: {code: -32016, message: "over rate limit"}}},
            {eth_simulateV1: {result: []}},
            {eth_simulateV1: {result: [{number: quantity(HEAD.number + 1n), timestamp: quantity(HEAD.timestamp + 1n), transactions: [], calls: []}]}},
            ...NODE_ERRORS.map((error) => ({eth_simulateV1: error})),
            ...NODE_ERRORS.map((error) => ({eth_getBlockByNumber: error})),
        ] as Record<string, Answer>[]) {
            const refused = await simulate(answers);
            expect({answers, failure: refused?.failure}).toEqual({answers, failure: {outcome: "not_ready"}});
            expect(refused?.error).toBeInstanceOf(RpcUnreachableBeforeBroadcast);
            // The operator's line is the cause, so it must be the node's answer and not a second wrapper.
            expect(refused?.error.cause).not.toBeInstanceOf(RpcUnreachableBeforeBroadcast);
        }
    });
});

describe("estimateRedemption", () => {
    const estimate = (answers: Record<string, Answer>) => outcome(() => estimateRedemption(node(answers).client, call));

    test("asks for no more than the cap, and answers the node's figure", async () => {
        const n = node({});
        expect(await estimateRedemption(n.client, call)).toBe(333_523n);
        expect(n.sent("eth_estimateGas")[0]!.params[0]).toEqual({from: RELAYER, to: MANAGER, data: call.data, gas: quantity(CAP)});
    });

    test("an estimate that does not fit the cap is a refusal, in every wording a node has for it", async () => {
        for (const answer of [
            {result: quantity(CAP + 1n)}, // anvil ignores the cap when it is asked for less than the floor
            {error: {code: -32000, message: "gas required exceeds allowance (1500000)"}}, // geth
            {error: {code: -32003, message: "Out of gas: gas required exceeds allowance: 30000000"}}, // anvil
            {error: {code: -32015, message: "out of gas: gas required exceeds: 1500000"}}, // GIWA
            {error: {code: -38013, message: "intrinsic gas too low"}},
            {error: {code: 3, message: "execution reverted: TimestampEnforcer:expired-delegation"}},
            {error: {code: -32000, message: "execution reverted: over rate limit"}}, // without the code, and with the contract's own words
        ] as Answer[]) expect({answer, failure: (await estimate({eth_estimateGas: answer}))?.failure}).toEqual({answer, failure: REJECTED});
    });

    test("a node that gave no figure formed no verdict: unreachable, rate limited, failing, or answering nothing", async () => {
        for (const answer of ["unreachable", {error: {code: -32016, message: "over rate limit"}}, {result: null}, ...NODE_ERRORS] as Answer[]) {
            const refused = await estimate({eth_estimateGas: answer});
            expect({answer, failure: refused?.failure}).toEqual({answer, failure: {outcome: "not_ready"}});
            expect(refused?.error).toBeInstanceOf(RpcUnreachableBeforeBroadcast);
            expect(refused?.error.cause).not.toBeInstanceOf(RpcUnreachableBeforeBroadcast);
        }
    });
});

describe("requireSimulation", () => {
    test("asks the node for the same thing a payment will, with a call that costs nothing to refuse", async () => {
        const n = node(simulated({status: "0x1"}));
        await requireSimulation(n.client, RELAYER);
        expect(n.sent("eth_simulateV1")[0]!.params).toEqual([
            expect.objectContaining({blockStateCalls: [{blockOverrides: {time: quantity(HEAD.timestamp + 1n)},
                calls: [{from: RELAYER, to: RELAYER, data: "0x", gas: "0x5208"}]}]}),
            quantity(HEAD.number),
        ]);
    });

    test("an RPC without the method stops the boot, naming the setting and not the key in it", async () => {
        const refused = await requireSimulation(node({}).client, RELAYER).then(() => undefined, (error: unknown) => error as Error);
        expect(refused?.message).toContain("GIWA_SEPOLIA_RPC_URL must serve eth_simulateV1");
        // An uncaught boot error is printed whole, causes included.
        expect(Bun.inspect(refused)).not.toContain("very-secret-key");
    });

    test("an RPC that answers without the call it was asked to run does not serve the method either", async () => {
        const empty = {eth_simulateV1: {result: [{number: quantity(HEAD.number + 1n), timestamp: quantity(HEAD.timestamp + 1n), transactions: [], calls: []}]}};
        await expect(requireSimulation(node(empty).client, RELAYER)).rejects.toThrow("GIWA_SEPOLIA_RPC_URL must serve eth_simulateV1");
    });
});
