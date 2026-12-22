/**
 * What the submitter refuses before it spends, and what it charges for what it spent.
 *
 * Every case runs against `FakeNode`: a refusal is proven by what never reached
 * `eth_sendRawTransaction`, and a charge by what the budget says afterwards.
 */
import {afterEach, describe, expect, spyOn, test} from "bun:test";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {FixedWindowLimiter} from "@mapae/delegation";
import {giwaSepolia} from "@mapae/shared";
import {IN_MEMORY, openStore, type MapaeStore} from "@mapae/store";
import {createPublicClient, custom, numberToHex} from "viem";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";
import {
    SubmissionRefused,
    createPinnedSubmitter,
    createSponsoredSubmitter,
    type SponsoredConfig,
} from "./submission.js";
import {
    ALICE,
    BOB,
    DELEGATION_MANAGER,
    EFFECTIVE_GAS_PRICE,
    ENTRY_POINT,
    FORGED_SIGNATURE,
    FakeNode,
    HYBRID_DELEGATOR,
    address,
    revocation,
    userOperationEvent,
    type Broadcast,
} from "./test-support.js";

const HOUR_MS = 3_600_000;
const START = 20 * 24 * HOUR_MS + 3 * HOUR_MS;
const DAILY = 700_000_000_000_000n;
/** ceil(ceil(750,000 × 64/63) × 64/63), and that much at 0.01 gwei plus 1e12 for the L1 fee. */
const HANDLE_OPS_GAS = 773_999n;
const RESERVATION = 8_739_990_000_000n;
/** What the fake node's `handleOps` costs: 200,000 gas at 1,000,267 wei. */
const HANDLE_OPS_COST = 200_000n * EFFECTIVE_GAS_PRICE;
/** What the sponsor deposits for an account that has none, and the gas of doing so. */
const SHORTFALL = 7_000_000_000_000n;
const DEPOSIT_COST = 44_000n * EFFECTIVE_GAS_PRICE;

const stores: MapaeStore[] = [];
const dirs: string[] = [];

function open(path: string = IN_MEMORY): MapaeStore {
    const store = openStore(path);
    stores.push(store);
    return store;
}

afterEach(() => {
    for (const store of stores.splice(0)) store.close();
    for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});

/** A service over a fresh node, with keys of its own so no nonce outlives its test. */
function service(overrides: Partial<SponsoredConfig> & {store?: MapaeStore; ratePerHour?: number} = {}) {
    const {store = open(), ratePerHour = 2, ...config} = overrides;
    const relayer = privateKeyToAccount(generatePrivateKey());
    const sponsor = privateKeyToAccount(generatePrivateKey());
    const node = new FakeNode(relayer.address, sponsor.address);
    const clock = {now: START};
    const publicClient = createPublicClient({
        chain: giwaSepolia,
        transport: custom(node, {retryCount: 0}),
        pollingInterval: 5,
    });
    const carrier = {
        publicClient,
        entryPoint: ENTRY_POINT,
        relayer,
        relayerPriorityFeePerGas: 1_000_000n,
        receiptTimeoutMs: 60,
    };
    const sponsored = createSponsoredSubmitter({
        ...carrier,
        delegationManager: DELEGATION_MANAGER,
        accountImplementation: HYBRID_DELEGATOR,
        sponsor: {
            account: sponsor,
            depositGas: 60_000n,
            maxFeePerGas: 50_000_000n,
            priorityFeePerGas: 1_000_000n,
            minBalance: 1_000_000_000_000n,
            dailyBudget: DAILY,
        },
        relayerDailyBudget: DAILY,
        budgets: store.budget,
        limiter: new FixedWindowLimiter(ratePerHour, HOUR_MS),
        now: () => clock.now,
        ...config,
    });
    return {
        node,
        clock,
        relayer,
        sponsor,
        submit: sponsored.submit,
        submitPinned: createPinnedSubmitter(carrier),
        spend: () => sponsored.spend() as Record<string, string>,
        relayerSpent: () => BigInt((sponsored.spend() as Record<string, string>).relayerSpentTodayWei ?? -1),
    };
}

async function refusal(pending: Promise<unknown>): Promise<SubmissionRefused> {
    const error = await pending.then(
        () => new Error("the submission was carried"),
        (cause: unknown) => cause as Error,
    );
    if (!(error instanceof SubmissionRefused)) throw error;
    return error;
}

describe("a sponsored submission from an account that pays its own deposit", () => {
    test("is carried by the relayer and never touches the sponsor", async () => {
        const {node, relayer, submit, spend} = service();
        node.fund(ALICE);

        const response = await submit(revocation());

        expect(response.success).toBe(true);
        expect(node.broadcasts.map(({kind, from}) => ({kind, from}))).toEqual([
            {kind: "handleOps", from: relayer.address},
        ]);
        expect(spend().spentTodayWei).toBe("0");
    });

    test("is refused when the account does not vouch for the signature", async () => {
        const {node, submit} = service();
        node.fund(ALICE);

        const refused = await refusal(submit(revocation({signature: FORGED_SIGNATURE})));

        expect(refused.reason).toBe("invalid_account_signature");
        expect(refused.httpStatus).toBe(403);
        expect(node.broadcasts).toEqual([]);
    });

    test("uses up the sender's allowance like any other", async () => {
        const {node, clock, submit} = service();
        node.fund(ALICE);
        node.fund(BOB);
        await submit(revocation());
        await submit(revocation());

        const refused = await refusal(submit(revocation()));

        expect(refused.reason).toBe("rate_limited");
        expect(refused.httpStatus).toBe(429);
        expect(node.sent("handleOps")).toHaveLength(2);
        // One account's allowance is not another's, and it comes back.
        await submit(revocation({sender: BOB}));
        clock.now += HOUR_MS;
        await submit(revocation());
        expect(node.sent("handleOps")).toHaveLength(4);
    });

    test("a forged signature does not use up the allowance of the account it names", async () => {
        const {node, submit} = service({ratePerHour: 1});
        node.fund(ALICE);
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const refused = await refusal(submit(revocation({signature: FORGED_SIGNATURE})));
            expect(refused.reason).toBe("invalid_account_signature");
        }

        expect((await submit(revocation())).success).toBe(true);
    });
});

describe("the account the relayer carries for", () => {
    test("must run the pinned HybridDeleGator", async () => {
        const {node, submit} = service();
        node.deploy(ALICE, address(0xbad));
        node.fund(ALICE);

        const refused = await refusal(submit(revocation()));

        expect(refused.reason as string).toBe("unsupported_account");
        expect(refused.httpStatus).toBe(403);
        expect(node.broadcasts).toEqual([]);
    });

    test("cannot pass by writing the HybridDeleGator into its own slot", async () => {
        const {node, submit} = service();
        node.deploy(ALICE, HYBRID_DELEGATOR, "0x6080604052");
        node.fund(ALICE);

        expect((await refusal(submit(revocation()))).reason as string).toBe("unsupported_account");
        expect(node.broadcasts).toEqual([]);
    });
});

describe("the gas of handleOps", () => {
    test("is the operation's own limits, in the simulation and in the broadcast", async () => {
        const {node, submit} = service();
        node.fund(ALICE);

        await submit(revocation());

        expect(node.simulatedGas).toEqual([HANDLE_OPS_GAS]);
        expect(node.sent("handleOps")[0]!.gas).toBe(HANDLE_OPS_GAS);
    });

    test("over the cap is refused before a single chain read", async () => {
        const {node, submit, submitPinned} = service();
        node.fund(ALICE);
        const oversized = revocation({gas: {callGasLimit: 600_000n}});

        for (const carry of [submit, submitPinned]) {
            const refused = await refusal(carry(oversized));
            expect(refused.reason).toBe("invalid_submission");
            expect(refused.httpStatus).toBe(400);
        }
        expect(node.calls).toEqual([]);
    });

    test("has to be covered by the relayer's balance, L1 fee included", async () => {
        const {node, relayer, submit} = service();
        node.fund(ALICE);
        node.balances.set(relayer.address, RESERVATION - 1n);

        const refused = await refusal(submit(revocation()));

        expect(refused.reason).toBe("relayer_unfunded");
        expect(refused.detail).toEqual({
            relayerBalance: String(RESERVATION - 1n),
            needed: String(RESERVATION),
        });
        expect(node.broadcasts).toEqual([]);

        node.balances.set(relayer.address, RESERVATION);
        expect((await submit(revocation())).success).toBe(true);
    });
});

describe("the relayer's daily budget", () => {
    test("refuses before any broadcast once it has no room, the sponsor's deposit included", async () => {
        const {node, submit, spend} = service({relayerDailyBudget: RESERVATION - 1n});
        node.fund(BOB);

        // ALICE has no deposit, so carrying her would start with the sponsor paying one.
        for (const sender of [ALICE, BOB]) {
            const refused = await refusal(submit(revocation({sender})));
            expect(refused.reason).toBe("budget_exhausted");
            expect(refused.httpStatus).toBe(503);
            expect(refused.detail).toEqual({});
        }
        expect(node.broadcasts).toEqual([]);
        expect(spend().spentTodayWei).toBe("0");
    });

    test("holds the whole reservation while an operation is in flight", async () => {
        const {node, submit} = service({relayerDailyBudget: RESERVATION});
        node.fund(ALICE);
        node.fund(BOB);
        let release = (): void => {};
        node.gate = new Promise((resolve) => (release = resolve));
        const first = submit(revocation());
        while (node.sent("handleOps").length === 0) await Bun.sleep(1);

        expect((await refusal(submit(revocation({sender: BOB})))).reason).toBe("budget_exhausted");

        release();
        expect((await first).success).toBe(true);
        // Fully compensated, so the day is as open as before.
        expect((await submit(revocation({sender: BOB}))).success).toBe(true);
    });

    test("is charged nothing when the EntryPoint paid the relayer back", async () => {
        const {node, submit, relayerSpent} = service();
        node.fund(ALICE);
        node.compensation = HANDLE_OPS_COST + 1n;

        await submit(revocation());

        expect(relayerSpent()).toBe(0n);
    });

    test("is charged what the compensation did not cover, L1 fee included", async () => {
        const {node, submit, relayerSpent} = service();
        node.fund(ALICE);
        node.compensation = HANDLE_OPS_COST - 7n;
        node.handleOpsReceipt = {l1Fee: "0x64"};

        await submit(revocation());

        expect(relayerSpent()).toBe(107n);
    });

    test("counts only the EntryPoint's own word for the compensation", async () => {
        const {node, submit, relayerSpent} = service();
        node.fund(ALICE);
        node.handleOpsReceipt = {
            logs: [
                userOperationEvent({
                    sender: ALICE,
                    nonce: 0n,
                    actualGasCost: HANDLE_OPS_COST,
                    emitter: address(0xbad),
                }),
            ],
        };

        await expect(submit(revocation())).rejects.toThrow("no UserOperationEvent");

        expect(relayerSpent()).toBe(HANDLE_OPS_COST);
    });

    test("is charged the receipt's cost when handleOps reverted", async () => {
        const {node, submit, relayerSpent} = service();
        node.fund(ALICE);
        node.handleOpsReceipt = {status: "0x0", gasUsed: numberToHex(90_000n), l1Fee: "0x64", logs: []};

        await expect(submit(revocation())).rejects.toThrow("handleOps transaction reverted");

        expect(relayerSpent()).toBe(90_000n * EFFECTIVE_GAS_PRICE + 100n);
    });

    test("is charged the whole reservation when a reverted receipt carries no cost", async () => {
        const {node, submit, relayerSpent} = service();
        node.fund(ALICE);
        node.handleOpsReceipt = {
            status: "0x0",
            gasUsed: undefined,
            effectiveGasPrice: undefined,
            logs: [],
        };

        await expect(submit(revocation())).rejects.toThrow("handleOps transaction reverted");

        expect(relayerSpent()).toBe(RESERVATION);
    });

    test("is charged the whole reservation when no receipt arrives", async () => {
        const {node, submit, relayerSpent} = service();
        node.fund(ALICE);
        node.unmined = "handleOps";

        await expect(submit(revocation())).rejects.toThrow("Timed out while waiting for transaction");

        expect(relayerSpent()).toBe(RESERVATION);
    });

    test("is charged nothing when the broadcast failed before it was sent", async () => {
        const {node, submit, relayerSpent} = service();
        node.fund(ALICE);
        node.nonceFailure = "the nonce could not be read";

        await expect(submit(revocation())).rejects.toThrow("the nonce could not be read");

        expect(node.broadcasts).toEqual([]);
        expect(relayerSpent()).toBe(0n);
    });

    test("is charged the whole reservation when no post was answered", async () => {
        const {node, submit, relayerSpent} = service();
        node.fund(ALICE);
        node.sendFailure = "handleOps";

        await expect(submit(revocation())).rejects.toThrow("Timed out while waiting for transaction");

        // The node may have taken it before any of the requests failed, so nothing is released.
        expect(node.sent("handleOps")).toHaveLength(4);
        expect(relayerSpent()).toBe(RESERVATION);
    });

    test.each([
        "insufficient funds for gas * price + value",
        "replacement transaction underpriced",
        "over rate limit",
    ])("is charged nothing when the node refused the transaction with %p", async (sendError) => {
        const {node, submit, relayerSpent} = service();
        node.fund(ALICE);
        node.sendFailure = "handleOps";
        node.sendError = sendError;

        await expect(submit(revocation())).rejects.toThrow(sendError);

        expect(node.sent("handleOps")).toHaveLength(1);
        expect(relayerSpent()).toBe(0n);
        // Nothing is on its way, so nothing keeps the owner waiting either.
        node.sendFailure = undefined;
        expect((await submit(revocation())).success).toBe(true);
    });

    test("survives a restart through the store", async () => {
        const dir = mkdtempSync(join(tmpdir(), "mapae-revocation-"));
        dirs.push(dir);
        const path = join(dir, "data", "revocation.sqlite");
        const relayerDailyBudget = 2n * RESERVATION - 1n;

        const first = open(path);
        const before = service({store: first, relayerDailyBudget});
        before.node.fund(ALICE);
        before.node.unmined = "handleOps";
        await expect(before.submit(revocation())).rejects.toThrow("Timed out");
        first.close();
        stores.length = 0;

        const after = service({store: open(path), relayerDailyBudget});
        after.node.fund(BOB);
        expect(after.relayerSpent()).toBe(RESERVATION);
        expect((await refusal(after.submit(revocation({sender: BOB})))).reason).toBe("budget_exhausted");
        expect(after.node.broadcasts).toEqual([]);

        after.clock.now += 24 * HOUR_MS;
        expect((await after.submit(revocation({sender: BOB}))).success).toBe(true);
    });

    test("is stored apart from the sponsor's", async () => {
        const dir = mkdtempSync(join(tmpdir(), "mapae-revocation-"));
        dirs.push(dir);
        const path = join(dir, "revocation.sqlite");
        const first = open(path);
        const before = service({store: first});
        // No deposit of her own, so both wallets pay for ALICE and each is short of something else.
        before.node.compensation = HANDLE_OPS_COST - 7n;
        await before.submit(revocation());
        first.close();
        stores.length = 0;

        const {spentTodayWei, relayerSpentTodayWei} = service({store: open(path)}).spend();

        expect({spentTodayWei, relayerSpentTodayWei}).toEqual({
            spentTodayWei: String(SHORTFALL + DEPOSIT_COST),
            relayerSpentTodayWei: "7",
        });
    });

    test("is reported beside the sponsor's: limit, spent and remaining", async () => {
        const {node, submit, spend} = service();
        node.fund(ALICE);
        node.unmined = "handleOps";
        await expect(submit(revocation())).rejects.toThrow("Timed out");

        expect(spend()).toEqual({
            budgetRemainingWei: String(DAILY),
            spentTodayWei: "0",
            relayerBudgetLimitWei: String(DAILY),
            relayerBudgetRemainingWei: String(DAILY - RESERVATION),
            relayerSpentTodayWei: String(RESERVATION),
        });
    });
});

describe("a sender whose handleOps reverted", () => {
    async function reverted() {
        const running = service({ratePerHour: 10});
        running.node.fund(ALICE);
        running.node.fund(BOB);
        running.node.handleOpsReceipt = {status: "0x0", logs: []};
        await expect(running.submit(revocation())).rejects.toThrow("handleOps transaction reverted");
        running.node.handleOpsReceipt = {};
        return running;
    }

    test("waits an hour before the relayer carries for it again", async () => {
        const {node, clock, submit} = await reverted();
        // Asking in between does not start the hour over.
        clock.now += 60_000;
        expect((await refusal(submit(revocation()))).reason).toBe("sender_cooldown");
        clock.now += HOUR_MS - 60_000 - 1;

        const refused = await refusal(submit(revocation()));

        expect(refused.reason as string).toBe("sender_cooldown");
        expect(refused.httpStatus).toBe(429);
        expect(node.sent("handleOps")).toHaveLength(1);

        clock.now += 1;
        expect((await submit(revocation())).success).toBe(true);
    });

    test("does not make anyone else wait", async () => {
        const {submit} = await reverted();
        expect((await submit(revocation({sender: BOB}))).success).toBe(true);
    });

    test("still hears that a permission is already off", async () => {
        const {node, submit} = await reverted();
        const submission = revocation();
        node.revoked.add(submission.delegationHash);

        expect((await refusal(submit(submission))).reason).toBe("already_revoked");
    });
});

describe("an account whose last transaction has no receipt yet", () => {
    const TEN_MINUTES_MS = 600_000;

    async function unresolved(kind: Broadcast["kind"], receipts: Partial<Pick<FakeNode, "handleOpsReceipt">> = {}) {
        const running = service();
        const {node, submit} = running;
        Object.assign(node, receipts);
        if (kind === "handleOps") node.fund(ALICE);
        node.unmined = kind;
        await expect(submit(revocation())).rejects.toThrow("Timed out while waiting for transaction");
        node.unmined = undefined;
        return running;
    }

    test("is busy until the receipt is there, then hears that the revocation landed", async () => {
        const {node, submit} = await unresolved("handleOps");
        const submission = revocation();

        const refused = await refusal(submit(submission));
        expect(refused.reason).toBe("sender_busy");
        expect(refused.httpStatus).toBe(409);
        expect(node.sent("handleOps")).toHaveLength(1);

        node.mineWaiting();
        node.revoked.add(submission.delegationHash);
        node.accountNonces.set(ALICE, 1n);
        expect((await refusal(submit(submission))).reason).toBe("already_revoked");
        expect(node.sent("handleOps")).toHaveLength(1);

        // The slow receipt cost the owner nothing: the next permission goes through at once.
        const another = revocation({nonce: 1n, startDate: 2_000_000_001});
        expect((await submit(another)).success).toBe(true);
        expect(node.sent("handleOps")).toHaveLength(2);
    });

    test("cools down like any other when that receipt says it reverted", async () => {
        const {node, clock, submit} = await unresolved("handleOps", {
            handleOpsReceipt: {status: "0x0", logs: []},
        });
        node.mineWaiting();
        node.handleOpsReceipt = {};

        expect((await refusal(submit(revocation()))).reason).toBe("sender_cooldown");
        clock.now += HOUR_MS;
        expect((await submit(revocation())).success).toBe(true);
    });

    test("does not get a second deposit from the sponsor while the first is on its way", async () => {
        const {node, submit} = await unresolved("depositTo");

        expect((await refusal(submit(revocation()))).reason).toBe("sender_busy");
        expect(node.sent("depositTo")).toHaveLength(1);

        node.mineWaiting();
        expect((await submit(revocation())).success).toBe(true);
        expect(node.broadcasts.map(({kind}) => kind)).toEqual(["depositTo", "handleOps"]);
    });

    test("waits ten minutes and no longer", async () => {
        const {node, clock, submit} = await unresolved("handleOps");

        clock.now += TEN_MINUTES_MS - 1;
        expect((await refusal(submit(revocation()))).reason).toBe("sender_busy");
        clock.now += 1;
        expect((await submit(revocation())).success).toBe(true);
        expect(node.sent("handleOps")).toHaveLength(2);
    });

    test("does not keep anyone else waiting", async () => {
        const {node, submit} = await unresolved("handleOps");
        node.fund(BOB);

        expect((await submit(revocation({sender: BOB}))).success).toBe(true);
    });

    test.each([
        ["the request timed out", 4],
        ["already known", 1],
    ] as const)("is one whose posts ended with %p", async (sendError, posts) => {
        const {node, submit} = service();
        node.fund(ALICE);
        node.sendFailure = "handleOps";
        node.sendError = sendError;
        await expect(submit(revocation())).rejects.toThrow("Timed out while waiting for transaction");
        node.sendFailure = undefined;

        expect((await refusal(submit(revocation()))).reason).toBe("sender_busy");
        expect(node.sent("handleOps")).toHaveLength(posts);
    });

    test("stays busy when only a node that is behind is asked for the receipt", async () => {
        const {node, submit} = await unresolved("depositTo");
        node.mineWaiting();
        node.receiptsBehind = true;

        // The sponsor's nonce already says the deposit is mined. A second one is still a gift.
        expect((await refusal(submit(revocation()))).reason).toBe("sender_busy");

        node.receiptsBehind = false;
        expect((await submit(revocation())).success).toBe(true);
        expect(node.sent("depositTo")).toHaveLength(1);
    });

    test("stays busy when the chain cannot be asked about it", async () => {
        const {node, submit} = await unresolved("handleOps");
        node.receiptFailure = "the receipt could not be read";
        await expect(submit(revocation())).rejects.toThrow("the receipt could not be read");
        node.receiptFailure = undefined;

        expect((await refusal(submit(revocation()))).reason).toBe("sender_busy");
        expect(node.sent("handleOps")).toHaveLength(1);
    });
});

describe("a sponsored submission from an account with no deposit", () => {
    test("is armed by the sponsor, then carried, each charged to its own budget", async () => {
        const {node, relayer, sponsor, submit, spend, relayerSpent} = service();
        node.compensation = HANDLE_OPS_COST - 7n;

        expect((await submit(revocation())).success).toBe(true);

        expect(node.broadcasts.map(({kind, from, value}) => ({kind, from, value}))).toEqual([
            {kind: "depositTo", from: sponsor.address, value: SHORTFALL},
            {kind: "handleOps", from: relayer.address, value: 0n},
        ]);
        expect(spend().spentTodayWei).toBe(String(SHORTFALL + DEPOSIT_COST));
        expect(relayerSpent()).toBe(7n);
    });

    test("releases the relayer's hold when the deposit never went out", async () => {
        const {node, submit, spend, relayerSpent} = service();
        node.nonceFailure = "the nonce could not be read";

        await expect(submit(revocation())).rejects.toThrow("the nonce could not be read");

        expect(spend().budgetRemainingWei).toBe(String(DAILY));
        expect(spend().relayerBudgetRemainingWei).toBe(String(DAILY));
        expect(relayerSpent()).toBe(0n);
    });

    test("charges the sponsor only the gas of a deposit that reverted, and the relayer nothing", async () => {
        const {node, submit, spend, relayerSpent} = service();
        node.depositReceipt = {status: "0x0"};

        await expect(submit(revocation())).rejects.toThrow("sponsor depositTo reverted");

        expect(spend().spentTodayWei).toBe(String(DEPOSIT_COST));
        expect(node.sent("handleOps")).toEqual([]);
        expect(relayerSpent()).toBe(0n);
        // The account had no part in it, so it does not wait for it either.
        node.depositReceipt = {};
        expect((await submit(revocation())).success).toBe(true);
    });

    test("charges the sponsor in full when no post of the deposit was answered", async () => {
        const {node, submit, spend, relayerSpent} = service();
        node.sendFailure = "depositTo";

        await expect(submit(revocation())).rejects.toThrow("Timed out while waiting for transaction");

        expect(spend().spentTodayWei).toBe(String(SHORTFALL + 60_000n * 50_000_000n));
        expect(node.sent("handleOps")).toEqual([]);
        expect(relayerSpent()).toBe(0n);
    });

    test("charges the sponsor nothing when the node refused the deposit", async () => {
        const {node, submit, spend} = service();
        node.sendFailure = "depositTo";
        node.sendError = "insufficient funds for gas * price + value";

        await expect(submit(revocation())).rejects.toThrow("insufficient funds");

        expect(spend().spentTodayWei).toBe("0");
        node.sendFailure = undefined;
        expect((await submit(revocation())).success).toBe(true);
    });

    test("is answered with what the chain did when the day's totals cannot be stored", async () => {
        const log = spyOn(console, "error").mockImplementation(() => {});
        try {
            const save = (): never => {
                throw new Error("database or disk is full");
            };
            const {node, submit, spend, relayerSpent} = service({budgets: {scoped: () => ({load: () => 0n, save})}});
            node.compensation = HANDLE_OPS_COST - 7n;

            expect((await submit(revocation())).success).toBe(true);

            expect(spend().spentTodayWei).toBe(String(SHORTFALL + DEPOSIT_COST));
            expect(relayerSpent()).toBe(7n);
            expect(log.mock.calls.flat()).toEqual([
                "[budget] charge not stored — Error: database or disk is full",
                "[budget] charge not stored — Error: database or disk is full",
            ]);
        } finally {
            log.mockRestore();
        }
    });
});

describe("what a sponsored submission is refused for before anything is spent", () => {
    test("a delegation already disabled", async () => {
        const {node, submit} = service();
        const submission = revocation();
        node.revoked.add(submission.delegationHash);
        expect((await refusal(submit(submission))).reason).toBe("already_revoked");
        expect(node.broadcasts).toEqual([]);
    });

    test("a nonce the account has moved past", async () => {
        const {node, submit} = service();
        expect((await refusal(submit(revocation({nonce: 4n})))).reason).toBe("stale_nonce");
        expect(node.broadcasts).toEqual([]);
    });

    test("a second operation for an account that has one in flight", async () => {
        const {node, submit} = service();
        node.fund(ALICE);
        const first = submit(revocation());
        expect((await refusal(submit(revocation()))).reason).toBe("sender_busy");
        expect((await first).success).toBe(true);
        expect(node.sent("handleOps")).toHaveLength(1);
    });
});

describe("two owners revoking at the same moment", () => {
    test("each get a nonce of their own", async () => {
        const {node, submit} = service();
        node.fund(ALICE);
        node.fund(BOB);

        await Promise.all([submit(revocation()), submit(revocation({sender: BOB}))]);

        expect(node.sent("handleOps").map(({nonce}) => nonce).sort()).toEqual([0, 1]);
    });
});

describe("a transaction whose post was lost", () => {
    test.each(["depositTo", "handleOps"] as const)("is posted once more, so one 502 on %s costs the owner nothing", async (kind) => {
        const {node, submit} = service();
        node.sendFailure = kind;
        node.sendFailures = 1;

        expect((await submit(revocation())).success).toBe(true);

        const posts = node.sent(kind);
        expect(posts).toHaveLength(2);
        expect(posts[1]).toEqual(posts[0]!);
    });
});

describe("two owners at the same moment", () => {
    // The node mines what it has. A later nonce that got there first would leave this one's
    // transaction refused by the time its bytes are posted again.
    test("are both carried when the first one's post is lost: the second takes its nonce after that", async () => {
        const {node, submit} = service();
        node.fund(ALICE);
        node.fund(BOB);
        node.sendFailure = "handleOps";
        node.sendFailures = 1;

        const answers = await Promise.all([submit(revocation()), submit(revocation({sender: BOB}))]);

        expect(answers.map(({success}) => success)).toEqual([true, true]);
        expect(node.sent("handleOps").map(({nonce}) => nonce)).toEqual([0, 0, 1]);
    });

    test("do not wait for each other when the node refuses one: the other takes its nonce", async () => {
        const {node, submit} = service();
        node.fund(ALICE);
        node.fund(BOB);
        node.sendFailure = "handleOps";
        node.sendFailures = 1;
        node.sendError = "insufficient funds for gas * price + value";

        const [first, second] = await Promise.allSettled([submit(revocation()), submit(revocation({sender: BOB}))]);

        expect([first.status, second.status]).toEqual(["rejected", "fulfilled"]);
        expect(node.sent("handleOps").map(({nonce}) => nonce)).toEqual([0, 0]);
    });
});

describe("a broadcast behind a transaction no node has", () => {
    // One nonce higher and it would wait for that transaction, and so would every one after it.
    test("takes its nonce while the first is still waiting for a receipt", async () => {
        const {node, submit} = service();
        node.fund(ALICE);
        node.fund(BOB);
        node.sendFailure = "handleOps";
        node.sendFailures = 4;
        const first = submit(revocation());
        while (node.sent("handleOps").length < 4) await Bun.sleep(1);

        expect((await submit(revocation({sender: BOB}))).success).toBe(true);

        expect(node.sent("handleOps").map(({nonce}) => nonce)).toEqual([0, 0, 0, 0, 0]);
        await expect(first).rejects.toThrow("Timed out while waiting for transaction");
    });

    test("takes its nonce when the node had accepted the first and lost it", async () => {
        const {node, submit} = service();
        node.fund(ALICE);
        node.fund(BOB);
        node.unmined = "handleOps";
        await expect(submit(revocation())).rejects.toThrow("Timed out while waiting for transaction");
        node.unmined = undefined;
        node.dropWaiting();

        expect((await submit(revocation({sender: BOB}))).success).toBe(true);

        expect(node.sent("handleOps").map(({nonce}) => nonce)).toEqual([0, 0]);
    });
});

describe("the pinned mode", () => {
    test("still carries an operation its account's deposit pays for, with explicit gas", async () => {
        const {node, submitPinned} = service();
        node.fund(ALICE);

        expect((await submitPinned(revocation())).success).toBe(true);

        expect(node.sent("handleOps").map(({gas}) => gas)).toEqual([HANDLE_OPS_GAS]);
    });

    test("still tells the owner how short the deposit is", async () => {
        const {node, submitPinned} = service();
        node.fund(ALICE, 1n);

        const refused = await refusal(submitPinned(revocation()));

        expect(refused.reason).toBe("prefund_short");
        expect(refused.detail.shortfall).toBe("6999999999999");
        expect(node.broadcasts).toEqual([]);
    });
});
