/**
 * What this service does with a validated revocation, and what it refuses before spending.
 *
 * `index.ts` reads the environment, opens the store and answers HTTP; every decision that
 * leads to a broadcast is here, over an injected client, budget store and clock.
 */
import {
    EIP1967_IMPLEMENTATION_SLOT,
    FixedWindowLimiter,
    OWNER_ACCOUNT_PROXY_RUNTIME_CODE_HASH,
    SpendBudget,
    broadcastAndWait,
    buildPrefundDepositCall,
    costOfReceipt,
    isDelegationRevoked,
    judgeSubmissionReadiness,
    readRevocationNonce,
    readRevocationPrefundState,
    verifyRevocationSignature,
    type BroadcastObserver,
    type BudgetStore,
    type SentTransaction,
    type ValidatedRevocationSubmission,
} from "@mapae/delegation";
import {GIWA_SEPOLIA_CAIP2, redactForLog} from "@mapae/shared";
import {EntryPoint as EntryPointAbi} from "@metamask/delegation-abis";
import {
    TransactionReceiptNotFoundError,
    encodeFunctionData,
    isAddressEqual,
    keccak256,
    type Address,
    type Hex,
    type PublicClient,
    type TransactionReceipt,
} from "viem";
import type {PrivateKeyAccount} from "viem/accounts";
import {
    L1_DATA_FEE_ALLOWANCE_WEI,
    MAX_HANDLE_OPS_GAS,
    SenderHolds,
    handleOpsGas,
    operationOutcome,
    relayerCost,
} from "./guards.js";

/**
 * How long an account waits after its `handleOps` reverted: the rate limiter's own window.
 *
 * A revert after a clean simulation means the account's state moved in between. Its owner can
 * arrange that every time, and it also happens to one who did nothing wrong: an operation sent
 * earlier, by this service or another relayer, lands first. Nobody pays the relayer back either
 * way, and the daily budget is what bounds that, not this wait. At GIWA's 1,000,267 wei per gas
 * a revert that burns the whole 773,999 costs 7.7e11 wei, 8.3e11 with a 6e10 L1 fee, so an
 * account that reverts every hour takes 2.0e13 a day, under 3% of the default 7e14.
 */
const REVERT_COOLDOWN_MS = 3_600_000;
/**
 * The longest an account waits for a transaction nobody can find on the chain. GIWA makes a
 * block every second, so one still missing after this is not about to land. If it does, the
 * operation sent behind it reverts, and that costs what any other revert costs.
 */
const UNRESOLVED_HOLD_MS = 600_000;
const MAX_HELD_SENDERS = 10_000;

/**
 * Every refusal this service can emit, as a closed set.
 *
 * In sponsored mode the body is one of these and the caller's own numbers, nothing else —
 * no `error.message`, no viem string. That mode answers the public internet through the
 * tunnel, `check:logging` covers `console.*` but not response bodies, and viem embeds the
 * whole transport URL (path key included) in its errors. The pinned loopback mode keeps a
 * verbose `detail.message` because it answers the account's own owner about their own kill
 * switch on the same machine — the split `apps/account-bootstrap` documents.
 */
export type RevokeRefusal =
    | "origin_refused"
    | "invalid_submission"
    | "rate_limited"
    | "already_revoked"
    | "invalid_account_signature"
    | "unsupported_account"
    | "stale_nonce"
    | "sender_busy"
    | "sender_cooldown"
    | "budget_exhausted"
    | "sponsor_unfunded"
    | "prefund_short"
    | "base_fee_unreadable"
    | "fee_below_basefee"
    | "relayer_unfunded"
    | "submission_failed";

export interface RevokeResponse {
    success: boolean;
    transaction?: Hex;
    delegationHash?: Hex;
    network: typeof GIWA_SEPOLIA_CAIP2;
    /** Present only on refusals the owner can act on; opaque otherwise. */
    reason?: RevokeRefusal;
    detail?: Record<string, string>;
}

/**
 * Raised for a refusal the owner can fix — an unarmed deposit above all.
 *
 * Deliberately not folded into the opaque rejection the facilitator uses. That service
 * answers an untrusted seller; this one answers an account's own owner about their own
 * kill switch. Telling them "rejected" when the answer is "you are 0.0007 ETH short"
 * would make the safety mechanism unusable. In sponsored mode the detail carries numbers
 * from the caller's own submission and public chain state, never an error string.
 */
export class SubmissionRefused extends Error {
    constructor(
        readonly reason: RevokeRefusal,
        readonly detail: Record<string, string>,
        readonly httpStatus: number = 409,
    ) {
        super(reason);
        this.name = "SubmissionRefused";
    }
}

/** What carrying an operation needs, in either mode. */
export interface CarrierConfig {
    publicClient: PublicClient;
    entryPoint: Address;
    relayer: PrivateKeyAccount;
    relayerPriorityFeePerGas: bigint;
    receiptTimeoutMs: number;
}

export interface SponsoredConfig extends CarrierConfig {
    delegationManager: Address;
    /** The artifact's `HybridDeleGator` — the only account code the relayer carries for. */
    accountImplementation: Address;
    sponsor: {
        account: PrivateKeyAccount;
        depositGas: bigint;
        maxFeePerGas: bigint;
        priorityFeePerGas: bigint;
        minBalance: bigint;
        dailyBudget: bigint;
    };
    relayerDailyBudget: bigint;
    /** `store.budget`: both daily totals live there, so a restart does not reopen the day. */
    budgets: {scoped(name: string): BudgetStore};
    limiter: FixedWindowLimiter;
    now: () => number;
}

function refusalDetail(refusal: Record<string, unknown>): Record<string, string> {
    return Object.fromEntries(
        Object.entries(refusal)
            .filter(([key]) => key !== "reason")
            .map(([key, value]) => [key, String(value)]),
    );
}

interface HandleOpsPlan {
    gas: bigint;
    /** The most the broadcast can take from the relayer before the EntryPoint pays it back. */
    reservation: bigint;
}

/** Pure arithmetic over the signed limits, so an oversized operation costs no chain read. */
function planHandleOps(submission: ValidatedRevocationSubmission): HandleOpsPlan {
    const gas = handleOpsGas(submission.gas);
    if (gas > MAX_HANDLE_OPS_GAS) {
        throw new SubmissionRefused(
            "invalid_submission",
            {gas: String(gas), maxGas: String(MAX_HANDLE_OPS_GAS)},
            400,
        );
    }
    return {gas, reservation: gas * submission.gas.maxFeePerGas + L1_DATA_FEE_ALLOWANCE_WEI};
}

async function readChainState(
    {publicClient, entryPoint, relayer}: CarrierConfig,
    submission: ValidatedRevocationSubmission,
) {
    const [prefund, block, relayerBalance] = await Promise.all([
        readRevocationPrefundState({
            publicClient,
            entryPoint,
            sender: submission.sender,
            requiredPrefund: submission.requiredPrefund,
        }),
        publicClient.getBlock({blockTag: "latest"}),
        publicClient.getBalance({address: relayer.address}),
    ]);
    // Not `?? 0n`: a base fee we could not read must reach the judge as unknown.
    // Substituting zero makes `maxFeePerGas < baseFeePerGas` false for every input and
    // turns the guard that protects the relayer into a no-op.
    return {prefund, baseFeePerGas: block.baseFeePerGas ?? undefined, relayerBalance};
}

function refuseUnlessCarriable(
    submission: ValidatedRevocationSubmission,
    plan: HandleOpsPlan,
    state: {deposit: bigint; baseFeePerGas: bigint | undefined; relayerBalance: bigint},
): void {
    const readiness = judgeSubmissionReadiness({
        ...state,
        requiredPrefund: submission.requiredPrefund,
        maxFeePerGas: submission.gas.maxFeePerGas,
    });
    if (!readiness.ok) {
        const {refusal} = readiness;
        throw new SubmissionRefused(refusal.reason, refusalDetail(refusal));
    }
    // The node wants gas limit x fee up front, which is more than the prefund the judge
    // compares with. Falling short of it here is a refusal; at the node it is a failed send.
    if (state.relayerBalance < plan.reservation) {
        throw new SubmissionRefused("relayer_unfunded", {
            relayerBalance: String(state.relayerBalance),
            needed: String(plan.reservation),
        });
    }
}

/**
 * The original single-payer flow: the account's own deposit pays, nobody sponsors.
 *
 * It has the gas bound and none of the spend guards below. The one account it serves
 * belongs to the operator who runs it, and a budget or a cooldown there could only lock
 * that owner out of their own kill switch.
 */
export function createPinnedSubmitter(config: CarrierConfig) {
    return async (submission: ValidatedRevocationSubmission): Promise<RevokeResponse> => {
        const plan = planHandleOps(submission);
        const {prefund, ...state} = await readChainState(config, submission);
        refuseUnlessCarriable(submission, plan, {...state, deposit: prefund.deposit});
        return carry(config, submission, plan.gas);
    };
}

/**
 * The sponsored flow: anyone's account, so everything that can cost this service money is
 * bounded by something the caller does not control.
 */
export function createSponsoredSubmitter(config: SponsoredConfig) {
    const {publicClient, entryPoint, sponsor, limiter, now} = config;
    const sponsorBudget = new SpendBudget(
        sponsor.dailyBudget,
        now(),
        config.budgets.scoped("revocation-sponsor"),
    );
    // Its own series: the two wallets are funded apart, and what one has left says nothing
    // about the other.
    const relayerBudget = new SpendBudget(
        config.relayerDailyBudget,
        now(),
        config.budgets.scoped("revocation-relayer"),
    );
    const cooldown = new SenderHolds<true>(REVERT_COOLDOWN_MS, MAX_HELD_SENDERS);
    /** The last transaction sent for an account, of either wallet, while its fate is unknown. */
    const unresolved = new SenderHolds<SentTransaction>(UNRESOLVED_HOLD_MS, MAX_HELD_SENDERS);

    /**
     * The route coalesces identical operations, but two *different* signed ops for the
     * same account would each pass it and race the deposit leg — two sponsor deposits for one
     * revocation. One account revokes one grant at a time; the second caller is told so.
     */
    const inFlightSenders = new Set<Address>();

    /** A receipt is the end of the wait for `sent`, whether it came in time or was looked up later. */
    function recordReceipt(sender: Address, sent: SentTransaction, receipt: TransactionReceipt): void {
        unresolved.end(sender);
        // `handleOps` only: the account has no part in a deposit that reverted.
        if (sent.from === config.relayer.address && receipt.status !== "success") {
            cooldown.start(sender, true, now());
        }
    }

    /**
     * Refuse while the account's last transaction may still be mined.
     *
     * Until it is, the chain shows the account as it was before, so a retry passes every check
     * below: a second deposit gets paid, or a second `handleOps` goes out and reverts behind the
     * first. One look per submission. Only a receipt ends the hold early. That the wallet's nonce
     * has moved past the transaction would not do: through a load-balanced RPC the receipt may
     * come from a node one block behind the one that gave the nonce.
     */
    async function refuseWhileUnresolved(sender: Address): Promise<void> {
        const sent = unresolved.current(sender, now());
        if (sent === undefined) return;
        const receipt = await publicClient
            .getTransactionReceipt({hash: sent.hash})
            .catch((error: unknown) => {
                if (error instanceof TransactionReceiptNotFoundError) return undefined;
                throw error;
            });
        if (!receipt) throw new SubmissionRefused("sender_busy", {sender});
        recordReceipt(sender, sent, receipt);
    }

    /**
     * Run one broadcast against its wallet's daily budget, and hold the account for it.
     *
     * The charge follows what is known when `run` ends: nothing when the transaction never left
     * or the node refused it, what the receipt says when there is one, and otherwise the whole
     * reservation. A receipt that `refuseWhileUnresolved` finds later does not correct it, so a
     * day of slow receipts counts too much and never too little.
     */
    async function withinBudget<T>(
        budget: SpendBudget,
        sender: Address,
        reservation: bigint,
        costOf: (receipt: TransactionReceipt) => bigint,
        run: (observer: BroadcastObserver) => Promise<T>,
    ): Promise<T> {
        const hold = budget.reserve(reservation, now());
        if (!hold) throw new SubmissionRefused("budget_exhausted", {}, 503);
        let charged = 0n;
        try {
            return await run({
                onSend(sent) {
                    charged = reservation;
                    unresolved.start(sender, sent, now());
                },
                onRefused() {
                    charged = 0n;
                    unresolved.end(sender);
                },
                onReceipt(sent, receipt) {
                    charged = costOf(receipt);
                    recordReceipt(sender, sent, receipt);
                },
            });
        } finally {
            try {
                budget.settle(hold, charged, now());
            } catch (error) {
                // A disk that is full does not undo what the chain did, so the caller still gets
                // that. The running total took the charge before the write that failed.
                console.error(`[budget] charge not stored — ${redactForLog(error)}`);
            }
        }
    }

    /**
     * The ordering is the design:
     *
     * 1. `already_revoked` — the cheapest refusal, and what makes a replay of a successful
     *    revocation spend nothing. Before the cooldown, so that an owner whose permission is
     *    already off hears that instead of being told to wait.
     * 2. Judge the *non-deposit* conditions as if the deposit were already made. A fee below
     *    the base fee or an unfunded relayer refuses the operation regardless, so finding out
     *    after the deposit would gift the prefund for nothing.
     * 3. The account: its own ERC-1271 answer, the code it runs, then its rate limit. On
     *    every submission, because a deposit already in place spares the sponsor and not the
     *    relayer. The EntryPoint checks the prefund before the signature (`AA21` precedes
     *    `AA24`), so simulation can never give a signature verdict on an unfunded account —
     *    these reads are how the chain stays the authority without anyone paying to find out.
     * 4. Hold the relayer's gas against its daily budget. Before the deposit, so that a day
     *    with no room left refuses while nothing has been broadcast.
     * 5. If the deposit is short, the sponsor makes up exactly the shortfall.
     * 6. Carry the operation, and charge the relayer's budget what it was left short of.
     */
    async function submitSponsored(
        submission: ValidatedRevocationSubmission,
        plan: HandleOpsPlan,
    ): Promise<RevokeResponse> {
        const {sender} = submission;
        if (
            await isDelegationRevoked({
                publicClient,
                delegationManager: config.delegationManager,
                delegation: submission.delegation,
            })
        ) {
            throw new SubmissionRefused("already_revoked", {delegationHash: submission.delegationHash});
        }
        if (cooldown.current(sender, now())) throw new SubmissionRefused("sender_cooldown", {}, 429);

        // EntryPoint's AA25 check otherwise runs only after the sponsor has deposited.
        // Studio signs key 0; a stale or different-key operation must not buy a fresh gift.
        const currentNonce = await readRevocationNonce({publicClient, entryPoint, sender});
        if (submission.packed.nonce !== currentNonce) {
            throw new SubmissionRefused("stale_nonce", {}, 409);
        }

        const {prefund, ...state} = await readChainState(config, submission);
        refuseUnlessCarriable(submission, plan, {...state, deposit: submission.requiredPrefund});

        const [vouchedFor, supported] = await Promise.all([
            verifyRevocationSignature({publicClient, packed: submission.packed}),
            runsHybridDeleGator(publicClient, sender, config.accountImplementation),
        ]);
        if (!vouchedFor) throw new SubmissionRefused("invalid_account_signature", {sender}, 403);
        if (!supported) throw new SubmissionRefused("unsupported_account", {sender}, 403);
        /**
         * Consumed *after* the signature check, not before.
         *
         * The root delegation's own signature is never verified on this path — it does not
         * need to be, because `disableDelegation` on a hash that was never granted is
         * harmless. But it means anyone who knows a victim's payer address can post a
         * forged delegation naming them as delegator with 65 random signature bytes: the
         * byte-equality callData check passes, and only the account's ERC-1271 refuses.
         * Consuming the victim's token before that refusal would let an attacker lock a
         * specific kill switch out of the sponsored path for a full window at the cost of
         * their own IP tokens. The check above is a free `eth_call`, and the per-IP limit
         * at the route already bounds volume, so the token belongs here.
         */
        if (!limiter.tryConsume(`sender:${sender}`, now())) {
            throw new SubmissionRefused("rate_limited", {}, 429);
        }

        return withinBudget(
            relayerBudget,
            sender,
            plan.reservation,
            (receipt) => relayerCost(receipt, entryPoint, plan.reservation),
            async (observer) => {
                if (prefund.shortfall > 0n) await armDeposit(sender, prefund.shortfall);
                return carry(config, submission, plan.gas, observer);
            },
        );
    }

    /** Deposit exactly the shortfall, on the sponsor's own daily budget. */
    async function armDeposit(sender: Address, shortfall: bigint): Promise<void> {
        const gasReservation = sponsor.depositGas * sponsor.maxFeePerGas;
        const reservation = shortfall + gasReservation;
        const sponsorBalance = await publicClient.getBalance({address: sponsor.account.address});
        // The node's own upfront rule is `balance >= value + gasLimit * maxFeePerGas`;
        // checking only a floor leaves a band where every broadcast fails with an opaque
        // error instead of the refusal that tells the operator to top up.
        if (sponsorBalance < sponsor.minBalance + reservation) {
            throw new SubmissionRefused("sponsor_unfunded", {}, 503);
        }
        const receipt = await withinBudget(
            sponsorBudget,
            sender,
            reservation,
            // A reverted depositTo returned the value but still burned gas.
            (mined) =>
                (mined.status === "success" ? shortfall : 0n) + costOfReceipt(mined, gasReservation),
            (observer) =>
                broadcastAndWait(
                    {client: publicClient, account: sponsor.account, receiptTimeoutMs: config.receiptTimeoutMs},
                    {
                        ...buildPrefundDepositCall({entryPoint, sender, amount: shortfall}),
                        gas: sponsor.depositGas,
                        maxFeePerGas: sponsor.maxFeePerGas,
                        maxPriorityFeePerGas: sponsor.priorityFeePerGas,
                    },
                    observer,
                ),
        );
        if (receipt.status !== "success") throw new Error("sponsor depositTo reverted");
    }

    return {
        async submit(submission: ValidatedRevocationSubmission): Promise<RevokeResponse> {
            const {sender} = submission;
            const plan = planHandleOps(submission);
            if (inFlightSenders.has(sender)) throw new SubmissionRefused("sender_busy", {sender});
            inFlightSenders.add(sender);
            try {
                await refuseWhileUnresolved(sender);
                return await submitSponsored(submission, plan);
            } finally {
                inFlightSenders.delete(sender);
            }
        },
        /** Both wallets' day, for the operator's `/health`. */
        spend() {
            const at = now();
            return {
                budgetRemainingWei: String(sponsorBudget.remaining(at)),
                spentTodayWei: String(sponsorBudget.spentToday(at)),
                relayerBudgetLimitWei: String(config.relayerDailyBudget),
                relayerBudgetRemainingWei: String(relayerBudget.remaining(at)),
                relayerSpentTodayWei: String(relayerBudget.spentToday(at)),
            };
        },
    };
}

/**
 * Whether `account` is the proxy this repo deploys, running the `HybridDeleGator` it pins.
 *
 * Any contract can answer the signature check and then behave differently once the relayer
 * is paying. Both reads are needed: any code can write the slot, and the genuine proxy can
 * be pointed at any implementation.
 */
async function runsHybridDeleGator(
    publicClient: PublicClient,
    account: Address,
    implementation: Address,
): Promise<boolean> {
    const [code, slot] = await Promise.all([
        publicClient.getCode({address: account}),
        publicClient.getStorageAt({address: account, slot: EIP1967_IMPLEMENTATION_SLOT}),
    ]);
    if (code === undefined || keccak256(code) !== OWNER_ACCOUNT_PROXY_RUNTIME_CODE_HASH) return false;
    return slot !== undefined && isAddressEqual(`0x${slot.slice(-40)}`, implementation);
}

/** Simulate, broadcast, and prove the revocation actually executed. */
async function carry(
    config: CarrierConfig,
    submission: ValidatedRevocationSubmission,
    gas: bigint,
    observer?: BroadcastObserver,
): Promise<RevokeResponse> {
    const {publicClient, entryPoint, relayer, receiptTimeoutMs} = config;
    const call = {
        abi: EntryPointAbi,
        functionName: "handleOps",
        args: [[submission.packed], relayer.address],
    } as const;
    // Simulate before broadcasting, under the same gas limit. In the pinned mode this is
    // where an `AA24 signature error` surfaces; in the sponsored one the signature was
    // already answered by the account itself, and this still catches nonce reuse (`AA25`).
    await publicClient.simulateContract({...call, address: entryPoint, account: relayer.address, gas});

    /**
     * Price the relayer's own transaction against the operation it is carrying.
     *
     * Left to viem this is `baseFee + eth_maxPriorityFeePerGas`, and GIWA suggests a
     * 1,000,000 wei tip over a 267 wei base fee — so the relayer routinely pays far more
     * per gas than the EntryPoint reimburses, which is `min(maxFeePerGas, tip + baseFee)`
     * of the *signed* operation. Capping our own fee at the operation's own
     * `maxFeePerGas` makes the reimbursement an upper bound on the spend rather than an
     * unrelated number. Safe because `judgeSubmissionReadiness` already refused anything
     * signed below the current base fee, so this cap is never under it.
     */
    const relayerPriority =
        config.relayerPriorityFeePerGas < submission.gas.maxFeePerGas
            ? config.relayerPriorityFeePerGas
            : submission.gas.maxFeePerGas;
    const receipt = await broadcastAndWait(
        {client: publicClient, account: relayer, receiptTimeoutMs},
        {
            to: entryPoint,
            data: encodeFunctionData(call),
            value: 0n,
            gas,
            maxFeePerGas: submission.gas.maxFeePerGas,
            maxPriorityFeePerGas: relayerPriority,
        },
        observer,
    );
    if (receipt.status !== "success") throw new Error("handleOps transaction reverted");

    // A successful receipt is NOT proof the revocation happened. `EntryPoint.sol` catches
    // an inner-call revert, emits `UserOperationRevertReason`, and lets the transaction
    // succeed. `UserOperationEvent.success` is the only field that answers the question.
    const outcome = operationOutcome(receipt, entryPoint);
    if (!outcome) throw new Error("no UserOperationEvent — the operation never executed");
    if (!outcome.success) {
        throw new Error("UserOperationEvent.success is false — disableDelegation reverted inside");
    }

    return {
        success: true,
        transaction: receipt.transactionHash,
        delegationHash: submission.delegationHash,
        network: GIWA_SEPOLIA_CAIP2,
    };
}
