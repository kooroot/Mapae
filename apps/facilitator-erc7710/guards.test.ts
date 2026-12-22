/**
 * The guards, proven without booting the facilitator: a Hono app around the limiter, an
 * in-memory store under the payer budgets, hand-built errors for the classifier, and a
 * clock the test moves by hand wherever a window matters.
 */
import {afterEach, describe, expect, test} from "bun:test";
import {
    CLIENT_IP_HEADER,
    DELEGATION_REJECTED,
    FACILITATOR_NOT_READY,
    FixedWindowLimiter,
    PaymentValidationError,
    SETTLEMENT_PENDING,
    assertFrameworkAdminActive,
} from "@mapae/delegation";
import {GIWA_SEPOLIA_CAIP2, redactForLog} from "@mapae/shared";
import {SettlementBudgetExceeded, IN_MEMORY, openStore, type MapaeStore} from "@mapae/store";
import {Hono} from "hono";
import {
    BaseError,
    ContractFunctionExecutionError,
    ContractFunctionRevertedError,
    ExecutionRevertedError,
    HttpRequestError,
    InvalidAddressError,
    RpcRequestError,
    TimeoutError,
    type Address,
    type Hex,
} from "viem";
import {
    CachedProbe,
    CallerGasShare,
    InFlightLimit,
    PreparationsBusy,
    RATE_WINDOW_MS,
    RedemptionRejected,
    RpcUnreachableBeforeBroadcast,
    SETTLE_NOT_READY,
    SETTLE_RATE_LIMITED,
    SWEEP_EVERY,
    SettlementPending,
    SettlementStorageUnavailable,
    VERIFY_NOT_READY,
    VERIFY_RATE_LIMITED,
    beforeBroadcast,
    callerOf,
    classifyFrameworkError,
    describeFailure,
    limitRejection,
    isRpcUnreachable,
    frameworkPausedFrom,
    rateLimitByIp,
    requireReadiness,
} from "./guards.js";

const ALICE = "0x1111111111111111111111111111111111111111" as Address;
const SHOP = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
// A UTC midnight, so a clock moved by a whole day lands exactly on the next window.
const NOW = 20 * 86_400_000;

const BOB = "0x2222222222222222222222222222222222222222" as Address;
const stores: MapaeStore[] = [];
function memoryStore(): MapaeStore {const store = openStore(IN_MEMORY); stores.push(store); return store;}
afterEach(() => {for (const store of stores.splice(0)) store.close();});

/** A settable clock for the guards that take one. */
function clock(start: number) {
    let now = start;
    return {
        read: () => now,
        set(value: number) {
            now = value;
        },
    };
}

const RPC = "https://rpc.example/very-secret-key";

/** Enough ABI for viem to format a failure of the redemption's entry point. */
const REDEEM_ABI = [
    {type: "function", name: "redeemDelegations", inputs: [], outputs: [], stateMutability: "nonpayable"},
] as const;

/** A simulation failure as viem raises it: its own wrapper over whatever the call died of. */
function simulationFailed(cause: BaseError): ContractFunctionExecutionError {
    return new ContractFunctionExecutionError(cause, {abi: REDEEM_ABI, functionName: "redeemDelegations"});
}

/** A revert with the reason the contract chose — a caveat enforcer's, so the caller's. */
function reverted(reason: string): ContractFunctionExecutionError {
    return simulationFailed(
        new ContractFunctionRevertedError({
            abi: REDEEM_ABI,
            functionName: "redeemDelegations",
            message: `execution reverted: ${reason}`,
        }),
    );
}

/** The two shapes of a rate limit that outlived the throttled transport's retries. */
const RATE_LIMITED_BY_HTTP = () => new HttpRequestError({url: RPC, status: 429, details: "over rate limit"});
const RATE_LIMITED_BY_RPC = () =>
    new RpcRequestError({body: {}, error: {code: -32016, message: "over rate limit"}, url: RPC});

describe("rateLimitByIp", () => {
    const PUBLIC = {"cf-connecting-ip": "203.0.113.5", "content-type": "application/json"};

    /** `/settle` behind the limiter, answering `success: true` for anything that reaches it. */
    function settleApp(limit: number, now: () => number) {
        const limiter = new FixedWindowLimiter(limit, RATE_WINDOW_MS);
        const app = new Hono();
        app.use("/settle", rateLimitByIp(limiter, SETTLE_RATE_LIMITED, now));
        app.post("/settle", (c) => c.json({success: true}));
        return {app, limiter};
    }

    async function settle(app: Hono, headers: Record<string, string>) {
        const response = await app.request("/settle", {method: "POST", headers, body: "{}"});
        return {status: response.status, body: (await response.json()) as {success: boolean}};
    }

    test("a request without CF-Connecting-IP came over loopback and is never limited", async () => {
        const {app} = settleApp(1, () => NOW);
        for (let i = 0; i < 5; i += 1) {
            expect(await settle(app, {"content-type": "application/json"})).toEqual({
                status: 200,
                body: {success: true},
            });
        }
    });

    test("a loopback caller naming the buyer in X-Mapae-Client-IP is counted as that buyer", async () => {
        const {app} = settleApp(1, () => NOW);
        const buyer = {"content-type": "application/json", [CLIENT_IP_HEADER]: "203.0.113.9"};
        expect((await settle(app, buyer)).body).toEqual({success: true});
        expect((await settle(app, buyer)).body).toEqual(SETTLE_RATE_LIMITED);
        const other = {...buyer, [CLIENT_IP_HEADER]: "198.51.100.7"};
        expect((await settle(app, other)).body).toEqual({success: true});
    });

    test("through the tunnel CF-Connecting-IP is the client; a forwarded name beside it is ignored", async () => {
        const {app} = settleApp(1, () => NOW);
        const both = {...PUBLIC, [CLIENT_IP_HEADER]: "198.51.100.7"};
        expect((await settle(app, both)).body).toEqual({success: true});
        expect((await settle(app, PUBLIC)).body).toEqual(SETTLE_RATE_LIMITED);
        const forwardedOnly = {"content-type": "application/json", [CLIENT_IP_HEADER]: "198.51.100.7"};
        expect((await settle(app, forwardedOnly)).body).toEqual({success: true});
    });

    test("IPv6 clients inside one /64 share a window", async () => {
        const {app} = settleApp(1, () => NOW);
        const first = {...PUBLIC, "cf-connecting-ip": "2001:db8:1:2::1"};
        const rotated = {...PUBLIC, "cf-connecting-ip": "2001:db8:1:2:ffff:ffff:ffff:ffff"};
        const elsewhere = {...PUBLIC, "cf-connecting-ip": "2001:db8:1:3::1"};
        expect((await settle(app, first)).body).toEqual({success: true});
        expect((await settle(app, rotated)).body).toEqual(SETTLE_RATE_LIMITED);
        expect((await settle(app, elsewhere)).body).toEqual({success: true});
    });

    test("the (limit + 1)th request inside the window is refused as a 200 with a body", async () => {
        const {app} = settleApp(2, () => NOW);
        expect((await settle(app, PUBLIC)).body).toEqual({success: true});
        expect((await settle(app, PUBLIC)).body).toEqual({success: true});
        const refused = await settle(app, PUBLIC);
        // A 4xx here would reach the seller as "the answer was lost" — payment unknown —
        // for a request that was never read. The body is the claim; 200 is transport.
        expect(refused.status).toBe(200);
        expect(refused.body).toEqual(SETTLE_RATE_LIMITED);
        expect(SETTLE_RATE_LIMITED.errorReason).toBe("rate_limited");
    });

    test("/verify refuses with the verify shape", async () => {
        const limiter = new FixedWindowLimiter(1, RATE_WINDOW_MS);
        const app = new Hono();
        app.use("/verify", rateLimitByIp(limiter, VERIFY_RATE_LIMITED, () => NOW));
        app.post("/verify", (c) => c.json({isValid: true, payer: ALICE}));
        await app.request("/verify", {method: "POST", headers: PUBLIC, body: "{}"});
        const refused = await app.request("/verify", {method: "POST", headers: PUBLIC, body: "{}"});
        expect(refused.status).toBe(200);
        expect(await refused.json()).toEqual({isValid: false, invalidReason: "rate_limited"});
    });

    test("addresses are counted independently", async () => {
        const {app} = settleApp(1, () => NOW);
        expect((await settle(app, PUBLIC)).body).toEqual({success: true});
        expect((await settle(app, PUBLIC)).body).toEqual(SETTLE_RATE_LIMITED);
        const other = {...PUBLIC, "cf-connecting-ip": "198.51.100.7"};
        expect((await settle(app, other)).body).toEqual({success: true});
    });

    test("the window resets", async () => {
        const time = clock(NOW);
        const {app} = settleApp(1, time.read);
        expect((await settle(app, PUBLIC)).body).toEqual({success: true});
        time.set(NOW + RATE_WINDOW_MS - 1);
        expect((await settle(app, PUBLIC)).body).toEqual(SETTLE_RATE_LIMITED);
        time.set(NOW + RATE_WINDOW_MS);
        expect((await settle(app, PUBLIC)).body).toEqual({success: true});
    });

    test("expired windows are swept every SWEEP_EVERY requests, so distinct addresses cannot grow the map", async () => {
        const time = clock(NOW);
        const {app, limiter} = settleApp(1, time.read);
        for (let i = 0; i < 40; i += 1) {
            await settle(app, {...PUBLIC, "cf-connecting-ip": `203.0.113.${i}`});
        }
        expect(limiter.size).toBe(40);
        time.set(NOW + RATE_WINDOW_MS);
        // PUBLIC is 203.0.113.5, one of the forty; its next request re-opens its own
        // window and leaves the other 39 expired until the sweep lands.
        for (let counted = 40; counted < SWEEP_EVERY - 1; counted += 1) await settle(app, PUBLIC);
        expect(limiter.size).toBe(40);
        await settle(app, PUBLIC);
        expect(limiter.size).toBe(1);
    });

    test("a refused request never reaches the handler, so it reads no body and writes no ledger row", async () => {
        const store = memoryStore();
        const limiter = new FixedWindowLimiter(1, RATE_WINDOW_MS);
        const app = new Hono();
        app.use("/settle", rateLimitByIp(limiter, SETTLE_RATE_LIMITED, () => NOW));
        // What the coordinator does for every attempt that reaches it, refused or not:
        // read the body, record the attempt. The handler is the only reader of the body.
        let reached = 0;
        app.post("/settle", async (c) => {
            reached += 1;
            await c.req.text();
            store.ledger.record({
                kind: "settle",
                at: NOW,
                payer: ALICE,
                payTo: SHOP,
                amountBase: 1n,
                outcome: "rejected",
                errorCode: "delegation_rejected",
            });
            return c.json({success: false});
        });

        await settle(app, PUBLIC);
        expect(reached).toBe(1);
        expect(store.ledger.summary({sinceMs: 0}).total).toBe(1);

        expect((await settle(app, PUBLIC)).body).toEqual(SETTLE_RATE_LIMITED);
        expect(reached).toBe(1);
        expect(store.ledger.summary({sinceMs: 0}).total).toBe(1);
    });
});

describe("callerOf", () => {
    async function callerWith(headers: Record<string, string>): Promise<unknown> {
        let caller: unknown;
        const app = new Hono();
        app.get("/", (c) => {caller = callerOf(c); return c.body(null);});
        await app.request("/", {headers});
        return caller;
    }

    test("the tunnel's address first, then the shop's buyer, else nobody; only the tunnel's own header makes it tunnelled", async () => {
        // Through the tunnel the shop's header is anyone's to write, and changes neither answer.
        expect(await callerWith({"cf-connecting-ip": "2001:db8:1:2::1", [CLIENT_IP_HEADER]: "198.51.100.7"}))
            .toEqual({address: "2001:db8:1:2::/64", tunnelled: true});
        expect(await callerWith({[CLIENT_IP_HEADER]: "198.51.100.7"})).toEqual({address: "198.51.100.7", tunnelled: false});
        expect(await callerWith({})).toEqual({address: undefined, tunnelled: false});
    });
});

describe("InFlightLimit", () => {
    /** Steps that stay open until the test closes them, in the order they were started. */
    function held(limit: InFlightLimit) {
        const open: {resolve: () => void; reject: (error: unknown) => void}[] = [];
        const start = (caller: string | undefined) =>
            limit.run(caller, () => new Promise<void>((resolve, reject) => {open.push({resolve, reject});}));
        /** What a start answers at once; a step that got in is still running. */
        const answer = (caller: string | undefined) => Promise.race([
            start(caller).then(() => "answered", (error: unknown) => error),
            Bun.sleep(1).then(() => "running"),
        ]);
        return {open, start, answer};
    }

    test("one caller holds no more than its share, and another caller still gets in", async () => {
        const {open, start, answer} = held(new InFlightLimit(4, 2));
        const running = [start("a"), start("a")];
        expect(await answer("a")).toBeInstanceOf(PreparationsBusy);
        // The refused step never started: no RPC was asked anything for it.
        expect(open).toHaveLength(2);
        running.push(start("b"));
        expect(open).toHaveLength(3);
        for (const step of open) step.resolve();
        await Promise.all(running);
    });

    test("a caller with no known address counts towards the total alone, and the total holds for everyone", async () => {
        const {open, start, answer} = held(new InFlightLimit(4, 2));
        const running = [start(undefined), start(undefined), start(undefined), start("a")];
        for (const caller of [undefined, "a", "b"]) expect(await answer(caller)).toBeInstanceOf(PreparationsBusy);
        expect(open).toHaveLength(4);
        for (const step of open) step.resolve();
        await Promise.all(running);
    });

    test("a step gives its place back whether it answers, rejects or throws, and leaves no caller behind", async () => {
        const limit = new InFlightLimit(1, 1);
        const {open, start, answer} = held(limit);
        const refused = start("a");
        open[0]!.reject(new RedemptionRejected("refused"));
        await expect(refused).rejects.toBeInstanceOf(RedemptionRejected);
        await expect(limit.run("a", () => {throw new Error("thrown before the first await");})).rejects.toThrow("thrown before");
        expect(await limit.run("a", async () => 7)).toBe(7);
        // A refusal must not give back a place it never took.
        const last = start("a");
        expect(await answer("b")).toBeInstanceOf(PreparationsBusy);
        expect(await answer("b")).toBeInstanceOf(PreparationsBusy);
        open[1]!.resolve();
        await last;
        expect(limit.callers).toBe(0);
    });

    test("a full facilitator is not a verdict: not-ready, so nothing is recorded and the seller tries again", () => {
        expect(describeFailure(new PreparationsBusy(), "verify")).toEqual({outcome: "not_ready"});
    });
});

describe("CallerGasShare", () => {
    const intent = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
    /** What a reservation was refused with, or `undefined` when it was taken. */
    function refusal(share: CallerGasShare, n: number, caller: string, wei: bigint, now = NOW): unknown {
        try {share.reserve(intent(n), caller, wei, now);} catch (error) {return error;}
        return undefined;
    }

    test("an address that spent its share is refused in the payer share's word; other addresses are not", () => {
        const share = new CallerGasShare(1000n);
        expect(refusal(share, 1, "a", 600n)).toBeUndefined();
        const refused = refusal(share, 2, "a", 401n);
        expect(refused).toBeInstanceOf(SettlementBudgetExceeded);
        expect(describeFailure(refused, "settle")).toEqual({outcome: "rejected", errorCode: "payer_budget_exhausted", transaction: ""});
        // The log line cannot name the address, only that it was the address's share.
        expect((refused as Error).message).toBe("payer_budget_exhausted (address share)");
        expect(refusal(share, 2, "a", 400n)).toBeUndefined();
        expect(refusal(share, 3, "b", 1000n)).toBeUndefined();
    });

    test("closing a claim replaces its reservation by what it cost, once", () => {
        const share = new CallerGasShare(1000n);
        share.reserve(intent(1), "a", 1000n, NOW);
        share.settle(intent(1), 100n);
        share.settle(intent(1), 0n);
        share.settle(intent(9), 500n);
        expect(refusal(share, 2, "a", 901n)).toBeDefined();
        expect(refusal(share, 2, "a", 900n)).toBeUndefined();
    });

    test("a caller that cost nothing is forgotten, and a new day forgets everyone, so the map cannot grow", () => {
        const share = new CallerGasShare(1000n);
        for (let n = 0; n < 50; n += 1) share.reserve(intent(n), `caller-${n}`, 10n, NOW);
        for (let n = 0; n < 40; n += 1) share.settle(intent(n), 0n);
        expect(share.callers).toBe(10);
        // A refused reservation leaves nothing behind either.
        expect(refusal(share, 60, "stranger", 1001n)).toBeDefined();
        expect(share.callers).toBe(10);
        const tomorrow = NOW + 86_400_000;
        share.reserve(intent(70), "caller-45", 1000n, tomorrow);
        expect(share.callers).toBe(1);
        // Yesterday's claim closing today is yesterday's cost.
        share.settle(intent(45), 10n);
        expect(refusal(share, 71, "caller-45", 1n, tomorrow)).toBeDefined();
        share.settle(intent(70), 0n);
        expect(share.callers).toBe(0);
    });
});

describe("requireReadiness", () => {
    const HEADERS = {"cf-connecting-ip": "203.0.113.5", "content-type": "application/json"};

    /** Both routes behind the gate, over a probe the test can make fail or pass. */
    function gated(outcome: () => Promise<unknown>) {
        const readiness = new CachedProbe(outcome, {ttlMs: 5_000, cacheFailures: false});
        const app = new Hono();
        let reached = 0;
        app.use("/verify", requireReadiness(readiness, VERIFY_NOT_READY));
        app.use("/settle", requireReadiness(readiness, SETTLE_NOT_READY));
        app.post("/verify", async (c) => {
            reached += 1;
            await c.req.text();
            return c.json({isValid: true, payer: ALICE});
        });
        app.post("/settle", async (c) => {
            reached += 1;
            await c.req.text();
            return c.json({success: true});
        });
        const post = async (path: "/verify" | "/settle") => {
            const response = await app.request(path, {method: "POST", headers: HEADERS, body: "{}"});
            return {status: response.status, body: (await response.json()) as unknown};
        };
        return {post, reached: () => reached};
    }

    test("/verify answers a failed probe with a 503, which the seller reads as unavailable", async () => {
        const gate = gated(async () => {
            throw new Error("fetch failed");
        });
        expect(await gate.post("/verify")).toEqual({
            status: 503,
            body: {isValid: false, invalidReason: "facilitator_not_ready"},
        });
        expect(gate.reached()).toBe(0);
    });

    test("/settle answers a failed probe with a 200 body, since a non-2xx there is a payment in doubt", async () => {
        const gate = gated(async () => {
            throw new Error("fetch failed");
        });
        const refused = await gate.post("/settle");
        expect(refused.status).toBe(200);
        expect(refused.body).toEqual(SETTLE_NOT_READY.body);
        expect(SETTLE_NOT_READY.body.errorReason).toBe(FACILITATOR_NOT_READY);
        expect(gate.reached()).toBe(0);
    });

    test("neither answer is the rejection a formed verdict would carry", () => {
        expect(VERIFY_NOT_READY.body.invalidReason).not.toBe("delegation_rejected");
        expect(SETTLE_NOT_READY.body.errorReason).not.toBe("delegation_rejected");
        expect(FACILITATOR_NOT_READY).toBe("facilitator_not_ready");
    });

    test("a passing probe lets the handler read the body", async () => {
        const gate = gated(async () => ({owner: ALICE, paused: false}));
        expect(await gate.post("/verify")).toEqual({status: 200, body: {isValid: true, payer: ALICE}});
        expect(await gate.post("/settle")).toEqual({status: 200, body: {success: true}});
        expect(gate.reached()).toBe(2);
    });

    test("callers share the window's probe rather than each adding a read", async () => {
        let probes = 0;
        const gate = gated(async () => {
            probes += 1;
            return {};
        });
        await Promise.all([gate.post("/verify"), gate.post("/settle"), gate.post("/verify")]);
        expect(probes).toBe(1);
        expect(gate.reached()).toBe(3);
    });
});

describe("isRpcUnreachable", () => {
    test("a simulation that died on transport is the RPC not answering; a revert is a verdict", () => {
        const transport = new HttpRequestError({url: RPC, details: "fetch failed"});
        expect(isRpcUnreachable(new Error("simulation failed", {cause: transport}))).toBe(true);
        expect(isRpcUnreachable(new Error("execution reverted: caveat"))).toBe(false);
    });

    test("a revert is the RPC having answered, whatever its reason says — the reason is the caller's", () => {
        // A rate limit is recognised by its text, and a delegation names its own caveat
        // enforcers: a revert reading "rate limit exceeded" must not become a non-answer.
        expect(isRpcUnreachable(reverted("rate limit exceeded"))).toBe(false);
        expect(isRpcUnreachable(reverted("too many requests"))).toBe(false);
        // A node that reports the revert under a plain -32000 gives viem no revert data to
        // decode, so the chain carries an `ExecutionRevertedError` instead — still an answer.
        expect(
            isRpcUnreachable(
                simulationFailed(
                    new ExecutionRevertedError({message: "execution reverted: rate limit exceeded"}),
                ),
            ),
        ).toBe(false);
        // The real shapes still are: a 429 on the transport, or proxyd's JSON-RPC error
        // under a 200, both wrapped by the simulation that hit them.
        expect(isRpcUnreachable(simulationFailed(RATE_LIMITED_BY_HTTP()))).toBe(true);
        expect(isRpcUnreachable(simulationFailed(RATE_LIMITED_BY_RPC()))).toBe(true);
    });
});

describe("beforeBroadcast", () => {
    /** What the step's promise rejected with, or `undefined` when it resolved. */
    async function raised(step: () => Promise<unknown>): Promise<unknown> {
        return beforeBroadcast(step).then(
            () => undefined,
            (error: unknown) => error,
        );
    }

    test("a transport death inside the stage is raised as RpcUnreachableBeforeBroadcast, cause kept", async () => {
        const transport = new HttpRequestError({url: RPC, details: "fetch failed"});
        // As viem raises it from a contract simulation: its own error over the transport
        // one, composing the cause's details into its message.
        const simulation = new BaseError("simulation failed", {cause: transport});
        const error = await raised(async () => {
            throw simulation;
        });
        expect(error).toBeInstanceOf(RpcUnreachableBeforeBroadcast);
        // The operator's line is written from the cause, so the cause is what says what
        // died; the wrapper's own message stays a constant and adds nothing to redact.
        expect((error as Error).cause).toBe(simulation);
        expect(redactForLog((error as Error).cause)).toContain("fetch failed");
        expect((error as Error).message).toBe("RPC stopped answering before the redemption was broadcast");
    });

    test("a bare transport error — the fee estimate's shape — keeps the host and drops the key", async () => {
        const error = await raised(async () => {
            throw new HttpRequestError({url: RPC, details: "fetch failed"});
        });
        expect(error).toBeInstanceOf(RpcUnreachableBeforeBroadcast);
        const line = redactForLog((error as Error).cause);
        expect(line).toContain("https://rpc.example/<redacted>");
        expect(line).not.toContain("very-secret-key");
    });

    test("a timeout and a rate limit that outlived the retries are the same non-answer", async () => {
        const timeout = await raised(async () => {
            throw new TimeoutError({body: {}, url: RPC});
        });
        expect(timeout).toBeInstanceOf(RpcUnreachableBeforeBroadcast);
        const limitedByHttp = await raised(async () => {
            throw simulationFailed(RATE_LIMITED_BY_HTTP());
        });
        expect(limitedByHttp).toBeInstanceOf(RpcUnreachableBeforeBroadcast);
        const limitedByRpc = await raised(async () => {
            throw simulationFailed(RATE_LIMITED_BY_RPC());
        });
        expect(limitedByRpc).toBeInstanceOf(RpcUnreachableBeforeBroadcast);
    });

    test("a node that answers with an error of its own is a non-answer too, and so is a step that threw anything else", async () => {
        for (const failure of [new BaseError("header not found"), new TypeError("Cannot convert null to a BigInt")]) {
            const error = await raised(async () => {throw failure;});
            expect(error).toBeInstanceOf(RpcUnreachableBeforeBroadcast);
            expect((error as Error).cause).toBe(failure);
        }
    });

    test("a revert whose reason claims a rate limit is still the verdict: through untouched, a rejected row", async () => {
        // The reason string is the contract's, and the caller chose the contract. A
        // refusal that could talk its way into the not-ready answer would leave no ledger
        // row and send the buyer to retry — the exact pair the not-ready path exists to
        // avoid for a genuine non-answer.
        const revert = reverted("rate limit exceeded");
        await expect(
            beforeBroadcast(async () => {
                throw revert;
            }),
        ).rejects.toBe(revert);
        expect(describeFailure(revert, "settle")).toEqual({
            outcome: "rejected",
            errorCode: "delegation_rejected",
            transaction: "",
        });
    });

    test("a revert or the gas cap from the same stage passes through untouched — it is the verdict", async () => {
        const revert = reverted("ERC20TransferAmountEnforcer:allowance-exceeded");
        await expect(
            beforeBroadcast(async () => {
                throw revert;
            }),
        ).rejects.toBe(revert);
        const capped = new RedemptionRejected("redemption gas 2000000 exceeds configured cap");
        await expect(
            beforeBroadcast(async () => {
                throw capped;
            }),
        ).rejects.toBe(capped);
    });

    test("our own verdict stays a verdict, whatever the text under it says", async () => {
        // The gas cap's refusal carries the node's answer as its cause, and that answer is
        // about a call the buyer wrote.
        const capped = new RedemptionRejected("the redemption does not fit the gas cap", {cause: RATE_LIMITED_BY_RPC()});
        expect(await raised(async () => {throw capped;})).toBe(capped);
        expect(describeFailure(capped, "verify")).toEqual({outcome: "rejected", errorCode: "delegation_rejected", transaction: ""});
    });

    test("a limit is still named when the revert is the cause of our verdict", () => {
        const verdict = new RedemptionRejected("the redemption would fail", {cause: reverted("TimestampEnforcer:expired-delegation")});
        expect(limitRejection(verdict)).toBe("limit_expired");
    });

    test("a step that answers is returned as is", async () => {
        expect(await beforeBroadcast(async () => ({gas: 333_523n}))).toEqual({gas: 333_523n});
    });
});

describe("limitRejection", () => {
    test("each of the delegation's own limits gets its journal word, and the wire word does not change", () => {
        const cases = [
            ["ERC20PeriodTransferEnforcer:transfer-amount-exceeded", "limit_period_cap"],
            ["ERC20TransferAmountEnforcer:allowance-exceeded", "limit_allowance"],
            ["TimestampEnforcer:expired-delegation", "limit_expired"],
        ] as const;
        for (const [reason, code] of cases) {
            const revert = reverted(reason);
            expect(limitRejection(revert)).toBe(code);
            expect(describeFailure(revert, "verify")).toEqual({outcome: "rejected", errorCode: "delegation_rejected", transaction: ""});
        }
    });

    test("a disabled delegation is read from the decoded custom error, or from its selector when the ABI does not name it", () => {
        const abi = [{type: "error", name: "CannotUseADisabledDelegation", inputs: []}] as const;
        const named = new ContractFunctionRevertedError({abi, functionName: "redeemDelegations", data: "0x05baa052"});
        expect(limitRejection(simulationFailed(named))).toBe("limit_revoked");
        const unnamed = new ContractFunctionRevertedError({abi: REDEEM_ABI, functionName: "redeemDelegations", data: "0x05baa052"});
        expect(limitRejection(simulationFailed(unnamed))).toBe("limit_revoked");
    });

    test("a node that reports the revert without data still names the limit, from the text it kept", () => {
        const bare = simulationFailed(new ExecutionRevertedError({message: "execution reverted: ERC20PeriodTransferEnforcer:transfer-amount-exceeded"}));
        expect(limitRejection(bare)).toBe("limit_period_cap");
        expect(limitRejection(simulationFailed(new ExecutionRevertedError({message: "execution reverted"})))).toBeNull();
    });

    test("any other failure is not a limit: another revert, the gas cap, a dead RPC, a validation refusal", () => {
        expect(limitRejection(reverted("rate limit exceeded"))).toBeNull();
        expect(limitRejection(reverted("TimestampEnforcer:early-delegation"))).toBeNull();
        expect(limitRejection(new RedemptionRejected("redemption gas 2000000 exceeds configured cap"))).toBeNull();
        expect(limitRejection(new RpcUnreachableBeforeBroadcast(new HttpRequestError({url: RPC, details: "fetch failed"})))).toBeNull();
        expect(limitRejection(new Error("ERC20PeriodTransferEnforcer:transfer-amount-exceeded"))).toBeNull();
    });
});

describe("describeFailure", () => {
    const HASH = `0x${"c".repeat(64)}` as Hex;

    test("the RPC dying before the broadcast is no verdict: the not-ready answer, and no ledger row", () => {
        const transport = new HttpRequestError({url: RPC, details: "fetch failed"});
        const failure = describeFailure(
            new RpcUnreachableBeforeBroadcast(new Error("simulation failed", {cause: transport})),
            "settle",
        );
        expect(failure).toEqual({outcome: "not_ready"});
        // The route answers exactly what the readiness middleware answers.
        expect(SETTLE_NOT_READY).toEqual({
            status: 200,
            body: {success: false, transaction: "", network: GIWA_SEPOLIA_CAIP2, errorReason: FACILITATOR_NOT_READY},
        });
        // And there is nothing to record: the store refuses a row with that outcome, so
        // the coordinator's skip is the only way it can be honoured.
        expect(() =>
            memoryStore().ledger.record({
                kind: "settle",
                at: NOW,
                payer: ALICE,
                payTo: SHOP,
                amountBase: 1n,
                outcome: failure.outcome as never,
            }),
        ).toThrow(/settlement_events_outcome/);
    });

    test("a revert or the gas cap is the delegation's own verdict, with a rejected row and no hash", () => {
        // A decoded revert is the chain having answered, wherever viem nested it, and the
        // gas cap is the same verdict reached one call later. Both are the Mapae profile's
        // single word outside §9, because the revert text — which caveat fired — is the
        // caller's boundary to probe, not ours to hand over.
        for (const error of [
            reverted("ERC20PeriodTransferEnforcer:transfer-amount-exceeded"),
            simulationFailed(new ExecutionRevertedError({message: "execution reverted"})),
            new RedemptionRejected("redemption gas 2000000 exceeds configured cap"),
        ]) {
            expect(describeFailure(error, "settle")).toEqual({
                outcome: "rejected",
                errorCode: DELEGATION_REJECTED,
                transaction: "",
            });
        }
        expect(DELEGATION_REJECTED).toBe("delegation_rejected");
    });

    test("a §9 refusal carries its own word onto the wire and into the rejected row", () => {
        // One classification for both consumers, so the reason a buyer is given and the
        // code the ledger keeps can never disagree about why the payment was refused.
        for (const reason of [
            "invalid_payload",
            "invalid_payment_requirements",
            "unsupported_scheme",
            "invalid_network",
            "invalid_x402_version",
            "invalid_transaction_state",
        ] as const) {
            expect(describeFailure(new PaymentValidationError(reason, "a message for the log"), "verify")).toEqual({
                outcome: "rejected",
                errorCode: reason,
                transaction: "",
            });
        }
    });

    test("anything else is the route's unexpected_*_error, never a verdict nobody formed", () => {
        // A bug of ours — a bare throw, a viem error that is no revert, a rejection that is
        // not an Error at all — charged nobody either, but calling it `delegation_rejected`
        // would send a buyer to re-sign a grant the chain never refused. §9 has one word
        // per route for exactly this, and which route asked is the only thing that picks it.
        for (const error of [
            new Error("boom"),
            new InvalidAddressError({address: "0xzz"}),
            "not an error",
            undefined,
        ]) {
            expect(describeFailure(error, "verify")).toEqual({
                outcome: "rejected",
                errorCode: "unexpected_verify_error",
                transaction: "",
            });
            expect(describeFailure(error, "settle")).toEqual({
                outcome: "rejected",
                errorCode: "unexpected_settle_error",
                transaction: "",
            });
        }
    });

    test("a claim whose receipt was not seen is settlement_pending, and always carries its hash", () => {
        expect(describeFailure(new SettlementPending(HASH), "settle")).toEqual({
            outcome: "error",
            errorCode: SETTLEMENT_PENDING,
            transaction: HASH,
        });
        expect(SETTLEMENT_PENDING).toBe("settlement_pending");
    });

    test("an unreadable journal is not-ready, never a pending answer without a hash", () => {
        // The journal writes the hash before the broadcast, so the only pending state
        // that ever lacked one was a journal that could not be read — a request that
        // examined nothing and charged nothing, which is what not-ready says.
        expect(describeFailure(new SettlementStorageUnavailable(new Error("database is locked")), "settle")).toEqual({
            outcome: "not_ready",
        });
    });

    test("a budget refusal keeps its own code, as a rejection", () => {
        expect(describeFailure(new SettlementBudgetExceeded("payer_budget_exhausted"), "settle")).toEqual({
            outcome: "rejected",
            errorCode: "payer_budget_exhausted",
            transaction: "",
        });
        expect(describeFailure(new SettlementBudgetExceeded("budget_exhausted"), "settle")).toEqual({
            outcome: "rejected",
            errorCode: "budget_exhausted",
            transaction: "",
        });
    });
});

describe("classifyFrameworkError", () => {

    test("a transport failure anywhere in the cause chain is the RPC being unreachable", () => {
        const transport = new HttpRequestError({url: RPC, details: "fetch failed"});
        expect(classifyFrameworkError(transport)).toBe("rpc_unreachable");
        const wrapped = new Error("contract read failed", {cause: transport});
        expect(classifyFrameworkError(wrapped)).toBe("rpc_unreachable");
        expect(classifyFrameworkError(new TimeoutError({body: {}, url: RPC}))).toBe("rpc_unreachable");
    });

    test("a rate limit that outlived the transport's retries is the RPC refusing to answer", () => {
        expect(classifyFrameworkError(new Error("over rate limit"))).toBe("rpc_unreachable");
    });

    /** What the verifier actually throws for a live admin state, not a hand-written message. */
    function liveFailure(live: Parameters<typeof assertFrameworkAdminActive>[0]): unknown {
        try {
            assertFrameworkAdminActive(live, ALICE);
        } catch (error) {
            return error;
        }
        throw new Error("expected the verifier to refuse");
    }

    test("the artifact's admin disagreeing with the environment is an owner mismatch", () => {
        expect(classifyFrameworkError(new Error("active deployment admin identity mismatch"))).toBe(
            "owner_mismatch",
        );
    });

    test("the live owner, or a pending one, is an owner mismatch — as the verifier throws it", () => {
        expect(classifyFrameworkError(liveFailure({owner: BOB, pendingOwner: null, paused: false}))).toBe(
            "owner_mismatch",
        );
        expect(classifyFrameworkError(liveFailure({owner: ALICE, pendingOwner: BOB, paused: false}))).toBe(
            "owner_mismatch",
        );
    });

    test("the live pause is framework_paused — as the verifier throws it", () => {
        expect(classifyFrameworkError(liveFailure({owner: ALICE, pendingOwner: null, paused: true}))).toBe(
            "framework_paused",
        );
    });

    test("everything the verifier cannot name more precisely is verification_failed", () => {
        // NAME/VERSION disagreement, not an owner: "identity mismatch" alone must not match.
        expect(classifyFrameworkError(new Error("DelegationManager operational identity mismatch"))).toBe(
            "verification_failed",
        );
        expect(classifyFrameworkError(new Error("DelegationManager has no operational runtime"))).toBe(
            "verification_failed",
        );
        expect(classifyFrameworkError("not even an error")).toBe("verification_failed");
    });

    test("the answer is one of four words and never the message", () => {
        const answer = classifyFrameworkError(new HttpRequestError({url: RPC, details: "fetch failed"}));
        expect(["framework_paused", "owner_mismatch", "rpc_unreachable", "verification_failed"]).toContain(
            answer,
        );
        expect(answer).not.toContain("rpc.example");
        expect(answer).not.toContain("viem");
    });
});

describe("frameworkPausedFrom", () => {
    test("a check that passed proves the manager is not paused — the verifier throws on the pause", () => {
        expect(frameworkPausedFrom(null)).toBe(false);
    });

    test("the pause is known through its classification, since the check returned no flag", () => {
        expect(frameworkPausedFrom("framework_paused")).toBe(true);
    });

    test("a failure that says nothing about the pause leaves it unknown", () => {
        for (const error of ["rpc_unreachable", "owner_mismatch", "verification_failed"] as const) {
            expect(frameworkPausedFrom(error)).toBeNull();
        }
    });
});

describe("CachedProbe", () => {
    const TTL = 5_000;

    /** A probe whose completion the test controls, counting how often it was started. */
    function controlled<T>() {
        let calls = 0;
        let resolve!: (value: T) => void;
        let reject!: (error: unknown) => void;
        const probe = () => {
            calls += 1;
            return new Promise<T>((res, rej) => {
                resolve = res;
                reject = rej;
            });
        };
        return {
            probe,
            calls: () => calls,
            resolve: (value: T) => resolve(value),
            reject: (error: unknown) => reject(error),
        };
    }

    test("readers that arrive while a probe is in flight share it", async () => {
        const time = clock(NOW);
        const control = controlled<bigint>();
        const cached = new CachedProbe(control.probe, {ttlMs: TTL, cacheFailures: true, clock: time.read});
        const reads = Array.from({length: 10}, () => cached.read());
        expect(control.calls()).toBe(1);
        control.resolve(7n);
        expect(await Promise.all(reads)).toEqual(Array.from({length: 10}, () => 7n));
    });

    test("a value is served from the cache until the window ends, then probed again", async () => {
        const time = clock(NOW);
        let calls = 0;
        const cached = new CachedProbe(async () => (calls += 1), {ttlMs: TTL, cacheFailures: true, clock: time.read});
        expect(await cached.read()).toBe(1);
        time.set(NOW + TTL - 1);
        expect(await cached.read()).toBe(1);
        time.set(NOW + TTL);
        expect(await cached.read()).toBe(2);
        expect(calls).toBe(2);
    });

    test("with cacheFailures a failure is the window's answer, so a flood under an outage probes once", async () => {
        const time = clock(NOW);
        const outage = new Error("fetch failed");
        let calls = 0;
        const cached = new CachedProbe(async () => {
            calls += 1;
            throw outage;
        }, {ttlMs: TTL, cacheFailures: true, clock: time.read});
        for (let i = 0; i < 5; i += 1) {
            await expect(cached.read()).rejects.toBe(outage);
        }
        expect(calls).toBe(1);
        time.set(NOW + TTL);
        await expect(cached.read()).rejects.toBe(outage);
        expect(calls).toBe(2);
    });

    test("without cacheFailures a failure reaches only the callers that shared the probe, and the next one probes again", async () => {
        const time = clock(NOW);
        const control = controlled<number>();
        const cached = new CachedProbe(control.probe, {ttlMs: TTL, cacheFailures: false, clock: time.read});
        cached.prime(1);
        time.set(NOW + TTL);
        const outage = new Error("fetch failed");
        const sharing = [cached.read(), cached.read()];
        control.reject(outage);
        // `allSettled` attaches both handlers before any microtask runs. Awaiting the
        // reads one at a time drains the queue and leaves the second rejecting unhandled,
        // and `expect(read).rejects` attached beforehand spins the loop until it settles.
        const outcomes = await Promise.allSettled(sharing);
        expect(outcomes).toEqual([
            {status: "rejected", reason: outage},
            {status: "rejected", reason: outage},
        ]);
        expect(control.calls()).toBe(1);
        // The expired value is not resurrected, and the failure is not remembered.
        const retried = cached.read();
        expect(control.calls()).toBe(2);
        control.resolve(2);
        expect(await retried).toBe(2);
        expect(await cached.read()).toBe(2);
        expect(control.calls()).toBe(2);
    });

    test("prime seeds the first window from a reading taken elsewhere", async () => {
        const time = clock(NOW);
        let calls = 0;
        const cached = new CachedProbe(async () => (calls += 1), {ttlMs: TTL, cacheFailures: true, clock: time.read});
        cached.prime(99);
        expect(await cached.read()).toBe(99);
        expect(calls).toBe(0);
        time.set(NOW + TTL);
        expect(await cached.read()).toBe(1);
    });

    test("refuses a window that would cache nothing", () => {
        expect(() => new CachedProbe(async () => 1, {ttlMs: 0, cacheFailures: true})).toThrow("ttlMs");
    });
});
