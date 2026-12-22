/**
 * The guards in front of the facilitator's routes — every decision about a request that
 * is taken *before* the chain is touched, or that decides whether it is touched at all —
 * and, once a settlement has failed, the one classification that tells the wire and the
 * ledger what happened.
 *
 * `index.ts` boots against a signer, two artifacts and a live RPC, so no test can import
 * it. The decisions live here, where they are provable with a `Map` and a clock, and
 * `index.ts` only wires them into Hono.
 */
import {
    CLIENT_IP_HEADER,
    DELEGATION_REJECTED,
    FACILITATOR_NOT_READY,
    FixedWindowLimiter,
    PaymentValidationError,
    RATE_LIMITED,
    SETTLEMENT_PENDING,
    UNEXPECTED_SETTLE_ERROR,
    UNEXPECTED_VERIFY_ERROR,
    budgetDay,
    causeChain,
    isRateLimitError,
    type Erc7710SettleResponse,
    type Erc7710VerifyResponse,
} from "@mapae/delegation";
import {GIWA_SEPOLIA_CAIP2, ipBucket} from "@mapae/shared";
import type {LimitRejection} from "@mapae/shared/ops-ingest";
import {SettlementBudgetExceeded} from "@mapae/store";
import type {Context, MiddlewareHandler} from "hono";
import {
    ContractFunctionRevertedError,
    ExecutionRevertedError,
    HttpRequestError,
    TimeoutError,
    type Hex,
} from "viem";

// ── Per-IP rate limit ──────────────────────────────────────────────────────────────

export const RATE_WINDOW_MS = 3_600_000;
/**
 * Expired windows are dropped from the limiter's map every this-many limited requests
 * rather than on each one. `sweep` walks the whole map: measured at 6.1 ms per call with
 * 1,000,000 live keys (Bun 1.4.0), which a flood of distinct addresses would have put in
 * front of every payment for the rest of the hour. Amortised over 256 requests it is
 * 24 µs; the map still cannot outlive its windows by more than 255 requests.
 */
export const SWEEP_EVERY = 256;

/**
 * What a rate-limited request is answered with: a 200 with a refusal body, exactly like
 * every other refusal from these routes. The seller's client reads any non-2xx as "the
 * answer was lost" and tells the buyer the payment is *unknown*; a request that was
 * never read, let alone broadcast, must not be called that. The seller reads
 * `RATE_LIMITED` itself as *unavailable* on both routes — 503, retry later — so the
 * refusal is neither a rejected delegation nor a payment in doubt.
 */
export const VERIFY_RATE_LIMITED: Erc7710VerifyResponse = {
    isValid: false,
    invalidReason: RATE_LIMITED,
};
export const SETTLE_RATE_LIMITED: Erc7710SettleResponse = {
    success: false,
    transaction: "",
    network: GIWA_SEPOLIA_CAIP2,
    errorReason: RATE_LIMITED,
};

/** Who asked, for the limits that depend on it. Held in memory, never logged or stored. */
export interface Caller {
    /**
     * The client's network as `ipBucket` names it — the address for IPv4, the /64 for IPv6 —
     * the same key the sponsored services count on, or `undefined` for one of our own services.
     */
    address: string | undefined;
    /** The request came through the public tunnel, so anyone may have sent it. */
    tunnelled: boolean;
}

/**
 * Cloudflare sets `CF-Connecting-IP` on everything that comes through the tunnel, and the
 * tunnel is the only public path. A request without it came over loopback, and loopback
 * has two kinds of caller: our own services, exempt, and the hosted shop on the same
 * machine (127.0.0.1:8081), whose buyers are the public internet too — it names the
 * buyer in {@link CLIENT_IP_HEADER} and that buyer is counted. Without the forwarded
 * name the shop was an unlimited path to `/verify`'s simulation for anyone who could
 * spell a delegation.
 */
export function callerOf(c: Context): Caller {
    const tunnel = c.req.header("cf-connecting-ip"), ip = tunnel ?? c.req.header(CLIENT_IP_HEADER);
    return {address: ip === undefined ? undefined : ipBucket(ip), tunnelled: tunnel !== undefined};
}

/**
 * Refuse the (limit + 1)th request from one address within the window, before the body
 * is read and before anything is enqueued toward the RPC — so a flood costs a Map lookup
 * and nothing else. Until this existed the only bound on an anonymous caller was the
 * day's gas budget: 1,500 self-paid redemptions with free testnet tUSDC, and every other
 * seller got `budget_exhausted` until UTC midnight. The window is per {@link Caller.address}.
 */
export function rateLimitByIp(
    limiter: FixedWindowLimiter,
    refusal: Erc7710VerifyResponse | Erc7710SettleResponse,
    clock: () => number = Date.now,
): MiddlewareHandler {
    let counted = 0;
    return async (c, next) => {
        const {address} = callerOf(c);
        if (address === undefined) return next();
        const now = clock();
        counted += 1;
        if (counted % SWEEP_EVERY === 0) limiter.sweep(now);
        if (!limiter.tryConsume(`ip:${address}`, now)) return c.json(refusal);
        return next();
    };
}

// ── Readiness ──────────────────────────────────────────────────────────────────────

/** How a route answers a caller whose readiness probe failed: the status and the body. */
export interface NotReadyAnswer<Body extends Erc7710VerifyResponse | Erc7710SettleResponse> {
    status: 200 | 503;
    body: Body;
}

/**
 * What a caller whose readiness probe failed is answered with. No verdict was formed —
 * the delegation was never looked at — and until this existed both routes answered as
 * though one had been (`delegation_rejected`), which sent a buyer to re-sign a grant
 * nothing had refused whenever one RPC read timed out.
 *
 * `/verify` answers a 503: the seller reads any non-2xx there as *unavailable*, and so
 * does anyone else's x402 client. `/settle` cannot — a non-2xx there is "the answer was
 * lost", a payment in doubt — so it answers a 200 whose reason the seller's ladder reads
 * as unavailable, exactly like {@link SETTLE_RATE_LIMITED}.
 */
export const VERIFY_NOT_READY: NotReadyAnswer<Erc7710VerifyResponse> = {
    status: 503,
    body: {isValid: false, invalidReason: FACILITATOR_NOT_READY},
};
export const SETTLE_NOT_READY: NotReadyAnswer<Erc7710SettleResponse> = {
    status: 200,
    body: {success: false, transaction: "", network: GIWA_SEPOLIA_CAIP2, errorReason: FACILITATOR_NOT_READY},
};

/**
 * Refuse the request when the readiness probe fails, before the body is read. The probe
 * is shared per window (see {@link CachedProbe}), so a caller here either reads the
 * window's value or waits on the one probe in flight; it never adds a read of its own.
 * The probe logs its own failure, once; the caller's answer carries the closed reason
 * and nothing about why.
 */
export function requireReadiness(
    readiness: Pick<CachedProbe<unknown>, "read">,
    refusal: NotReadyAnswer<Erc7710VerifyResponse | Erc7710SettleResponse>,
): MiddlewareHandler {
    return async (c, next) => {
        try {
            await readiness.read();
        } catch {
            return c.json(refusal.body, refusal.status);
        }
        return next();
    };
}

// ── Work in flight ─────────────────────────────────────────────────────────────────

/** Every place to prepare a redemption is taken. No RPC was asked, so no verdict exists. */
export class PreparationsBusy extends Error {
    constructor() {
        super("too many preparations in progress");
        this.name = "PreparationsBusy";
    }
}

/**
 * How many steps may run at once, in total and per caller. The hourly rate limit bounds how
 * often an address may ask, not how much of the RPC it may occupy at one moment. A step past
 * either limit is refused rather than queued: a queue is what a flood would fill. A caller
 * with no address is one of our own services, and counts towards the total alone.
 */
export class InFlightLimit {
    #running = 0;
    readonly #byCaller = new Map<string, number>();

    constructor(
        private readonly total: number,
        private readonly perCaller: number,
    ) {}

    /** Callers holding a place now; nobody else is remembered. */
    get callers(): number {
        return this.#byCaller.size;
    }

    async run<T>(caller: string | undefined, step: () => Promise<T>): Promise<T> {
        const own = caller === undefined ? 0 : (this.#byCaller.get(caller) ?? 0);
        if (this.#running >= this.total || own >= this.perCaller) throw new PreparationsBusy();
        this.#running += 1;
        if (caller !== undefined) this.#byCaller.set(caller, own + 1);
        try {
            return await step();
        } finally {
            this.#running -= 1;
            if (caller !== undefined) {
                const left = this.#byCaller.get(caller)! - 1;
                if (left === 0) this.#byCaller.delete(caller);
                else this.#byCaller.set(caller, left);
            }
        }
    }
}

// ── Gas budgets: each address's share of the day ───────────────────────────────────

/**
 * What one address may spend of the relayer's day. The journal holds the day's total, each
 * payer's share and the open pool; this share is kept beside it in memory, because an
 * address is personal data and is written nowhere. A restart therefore forgets it, and the
 * journal's own ceilings are what still hold then.
 *
 * It follows the journal's rule: reserve the most the transaction can cost, then replace
 * that by what it did cost once the claim closes. A claim left open keeps its reservation.
 * Only today is kept, and a caller whose claims cost nothing is dropped, so the map holds no
 * more entries than there were paid-for or open claims today.
 */
export class CallerGasShare {
    #day = "";
    #spent = new Map<string, bigint>();
    #held = new Map<Hex, {caller: string; wei: bigint}>();

    constructor(private readonly dailyWei: bigint) {}

    get callers(): number {
        return this.#spent.size;
    }

    reserve(paymentIntentId: Hex, caller: string, wei: bigint, now: number): void {
        const day = budgetDay(now);
        if (day !== this.#day) {
            this.#day = day;
            this.#spent = new Map();
            this.#held = new Map();
        }
        const total = (this.#spent.get(caller) ?? 0n) + wei;
        if (total > this.dailyWei) throw new SettlementBudgetExceeded("payer_budget_exhausted", "address share");
        this.#spent.set(caller, total);
        this.#held.set(paymentIntentId, {caller, wei});
    }

    /** Does nothing for a claim this process never reserved: an exempt caller's, or an earlier life's. */
    settle(paymentIntentId: Hex, actualCost: bigint): void {
        const hold = this.#held.get(paymentIntentId);
        if (!hold) return;
        this.#held.delete(paymentIntentId);
        const spent = this.#spent.get(hold.caller)! - hold.wei + actualCost;
        if (spent === 0n) this.#spent.delete(hold.caller);
        else this.#spent.set(hold.caller, spent);
    }
}

// ── Settlement failures ─────────────────────────────────────────────────────────────

/**
 * Raised when the RPC stopped answering, or answered with an error of its own, while the
 * redemption was being simulated, priced and signed — before the reservation, before the
 * broadcast. Nothing was charged and no verdict on the delegation was formed: the
 * readiness probe passed up to 5 s earlier, and the transport dying one call later is the
 * same non-answer. Both routes answer it as they answer a failed probe, and `/settle`
 * writes no ledger row for it, exactly as the readiness middleware writes none. Until this
 * existed `/settle` fell through to `delegation_rejected` with a `rejected` row — a verdict
 * nobody had formed, sending the buyer to re-sign a grant nothing had refused.
 *
 * Only {@link beforeBroadcast} raises it, and only around the pre-broadcast stage. From
 * `sendRawTransaction` on, a transport failure is ambiguous — the node may have accepted
 * the transaction — and is {@link SettlementPending}, never this.
 *
 * The message is a constant; what died is the `cause`, and the operator's line is
 * written from that. Composing the cause's text in here spent a third of
 * `redactForLog`'s budget on this wrapper's name and redacted the RPC URL twice.
 */
export class RpcUnreachableBeforeBroadcast extends Error {
    constructor(cause: unknown) {
        super("RPC stopped answering before the redemption was broadcast", {cause});
        this.name = "RpcUnreachableBeforeBroadcast";
    }
}

/**
 * The settlement journal could not be read, or the claim could not be written durably.
 * No new send is allowed, and no verdict exists: the request examined nothing and
 * charged nothing, so both routes answer it as they answer a failed probe. Under the
 * old wire an unreadable journal was called *unconfirmed* without a hash — but the
 * journal records the hash before the broadcast, so a row that cannot be read is not a
 * payment in doubt, it is a facilitator that cannot look. Not-ready says exactly that,
 * and the seller already reads it as "try again later with the same header".
 */
export class SettlementStorageUnavailable extends Error {
    constructor(cause: unknown) {
        super("settlement storage unavailable", {cause});
        this.name = "SettlementStorageUnavailable";
    }
}

/**
 * Run one step of the stage before the broadcast: the nonce, the simulation, the gas and
 * fee estimates, the signing. A refusal of the redemption is a verdict and passes through
 * unchanged. Any other throw is raised as {@link RpcUnreachableBeforeBroadcast}: a node that
 * is down, behind the head, out of quota or without the method has said nothing about the
 * delegation, in whatever words. So what cannot be the node's, like our own encoding, is
 * done outside.
 */
export async function beforeBroadcast<T>(step: () => Promise<T>): Promise<T> {
    try {
        return await step();
    } catch (error) {
        throw isRedemptionRefusal(error) ? error : new RpcUnreachableBeforeBroadcast(error);
    }
}

/**
 * Raised when a redemption's claim is in the journal but its receipt was not seen — the
 * send answer was lost, the wait timed out, or the terminal write failed after mining.
 *
 * Distinct from every other settlement failure because the payer may well have been
 * charged. The caller needs the hash to find out, and must not be told the payment
 * was rejected. The hash is mandatory: x402 v2 binds `settlement_pending` to a
 * non-empty `transaction`, and the journal computes the hash before the broadcast, so
 * every producer has it. The one ambiguity that used to arrive without a hash — an
 * unreadable journal — is {@link SettlementStorageUnavailable}: that request charged
 * nothing and is answered not-ready.
 */
export class SettlementPending extends Error {
    constructor(readonly transaction: Hex) {
        super("redemption broadcast but not confirmed");
        this.name = "SettlementPending";
    }
}

/** Ledger codes for a claim released without a mined transaction; neither reaches the wire. */
export const BROADCAST_REFUSED = "broadcast_refused";
export const BROADCAST_LOST = "broadcast_lost";

/**
 * The node would not take the redemption — in practice a relayer that cannot cover
 * `gas × maxFeePerGas`. No transaction exists, so nobody was charged and the claim is
 * already released: the answer is not-ready, and the same payment can be sent again once
 * the operator has fixed what the node objected to.
 */
export class SettlementBroadcastRefused extends Error {
    constructor() {
        super("the node refused the redemption broadcast");
        this.name = "SettlementBroadcastRefused";
    }
}

/**
 * Our verdict on a redemption that was tried and would not do: it fails, does not fit the
 * gas cap, or succeeds without paying the seller. Raised before anything is reserved; the
 * `cause` is what the node or viem said, when there is one.
 */
export class RedemptionRejected extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "RedemptionRejected";
    }
}

/**
 * True for our own verdict, and when the chain itself answered "no" to the redemption.
 * Deliberately not "any viem error": `BaseError` covers our own encoding mistakes too, and
 * calling one of those a rejected delegation would send a buyer to re-sign a grant the chain
 * never saw. Only a decoded revert counts — with `ExecutionRevertedError` for the node that
 * reports one under a plain `-32000`, leaving viem no revert data to decode. What it says is
 * not read: the caller chose the contract, and the contract chose the reason, so a revert with
 * "rate limit exceeded" must stay a refusal.
 */
function isRedemptionRefusal(error: unknown): boolean {
    if (error instanceof RedemptionRejected) return true;
    for (const link of causeChain(error)) {
        if (link instanceof ContractFunctionRevertedError || link instanceof ExecutionRevertedError) {
            return true;
        }
    }
    return false;
}

/** `CannotUseADisabledDelegation()`, for a node whose answer viem could not decode by name. */
const DISABLED_DELEGATION_SELECTOR = "0x05baa052";

const LIMIT_REVERT_REASONS: readonly [string, LimitRejection][] = [
    ["ERC20PeriodTransferEnforcer:transfer-amount-exceeded", "limit_period_cap"],
    ["ERC20TransferAmountEnforcer:allowance-exceeded", "limit_allowance"],
    ["TimestampEnforcer:expired-delegation", "limit_expired"],
];

/**
 * Which of the delegation's own limits a simulation revert was, or `null` for any other
 * failure. For the ledger only: the wire keeps the one word `delegation_rejected`, because
 * the revert names the caveat that fired and that is the caller's boundary to probe. The
 * answer is a member of a closed set, never the revert's text, so nothing a contract
 * chose to say reaches the journal.
 *
 * It is a count of what was observed, not a proof of what happened: a delegation names
 * its own enforcers, so a caller can deploy one that reverts with these strings. That
 * buys them nothing a genuine over-cap attempt would not, which is free to make.
 */
export function limitRejection(error: unknown): LimitRejection | null {
    for (const link of causeChain(error)) {
        // A node that reports the revert under a plain `-32000` hands viem no data to
        // decode: there is no `ContractFunctionRevertedError`, and the enforcer's string
        // survives only in that error's own text. A custom error leaves nothing to read there, so a
        // revoked delegation on such a node stays a generic rejection.
        const text = link instanceof ContractFunctionRevertedError ? link.reason
            : link instanceof ExecutionRevertedError ? `${link.shortMessage} ${link.details}` : undefined;
        if (link instanceof ContractFunctionRevertedError
            && (link.data?.errorName === "CannotUseADisabledDelegation" || link.signature === DISABLED_DELEGATION_SELECTOR)) return "limit_revoked";
        for (const [reason, code] of LIMIT_REVERT_REASONS) if (text?.includes(reason)) return code;
    }
    return null;
}

/**
 * What a failed attempt on either route says to the wire and to the ledger — one
 * classification for both consumers, so the two can never disagree about what happened.
 *
 * `rejected`: nobody was charged. The code is the §9 word a {@link PaymentValidationError}
 * carries, a budget's own code, {@link DELEGATION_REJECTED} for a simulation that failed,
 * did not fit the gas cap or did not pay the seller, and the route's §9 `unexpected_verify_error` / `unexpected_settle_error`
 * for anything else — a bug of ours, and the only honest thing to call it: every throw
 * that reaches here happened before the broadcast, so the unexpected ones charged nobody
 * either, but nothing about them is a verdict on the delegation. Its `transaction` is the
 * wire's `""`.
 * `error`: the original transaction exists but its final result is unknown; the hash
 * always rides along. Mined failures are classified from the receipt by settlement.ts
 * and committed by the settlement journal, with their gas cost and transaction identity.
 * `not_ready`: no verdict at all ({@link RpcUnreachableBeforeBroadcast},
 * {@link SettlementStorageUnavailable}, {@link PreparationsBusy}) — the answer is the
 * route's not-ready one and there is no row, because a row records a verdict.
 */
export type SettlementFailure =
    | {outcome: "not_ready"}
    | {outcome: "rejected"; errorCode: string; transaction: ""}
    | {outcome: "error"; errorCode: typeof SETTLEMENT_PENDING; transaction: Hex};

export function describeFailure(error: unknown, route: "verify" | "settle"): SettlementFailure {
    if (error instanceof RpcUnreachableBeforeBroadcast || error instanceof SettlementStorageUnavailable
        || error instanceof SettlementBroadcastRefused || error instanceof PreparationsBusy) return {outcome: "not_ready"};
    if (error instanceof SettlementPending) {
        return {outcome: "error", errorCode: SETTLEMENT_PENDING, transaction: error.transaction};
    }
    const rejected = (errorCode: string): SettlementFailure => ({outcome: "rejected", errorCode, transaction: ""});
    if (error instanceof PaymentValidationError) return rejected(error.reason);
    if (error instanceof SettlementBudgetExceeded) return rejected(error.errorCode);
    if (isRedemptionRefusal(error)) return rejected(DELEGATION_REJECTED);
    return rejected(route === "verify" ? UNEXPECTED_VERIFY_ERROR : UNEXPECTED_SETTLE_ERROR);
}

// ── /health ─────────────────────────────────────────────────────────────────────────

/**
 * Why the framework check failed, as a closed set. `/health` is public through the
 * tunnel, and the free text it used to carry (`redactForLog(error, 200)`) kept the RPC
 * hostname and viem's version banner — an oracle for anyone deciding what to attack.
 * The operator gets the redacted text in the log instead.
 */
export type FrameworkHealthError =
    | "framework_paused"
    | "owner_mismatch"
    | "rpc_unreachable"
    | "verification_failed";

/**
 * viem wraps a transport failure in `HttpRequestError` (or `TimeoutError`) and nests it
 * as the `cause` of whatever action was running, so the chain is walked. A rate-limit
 * answer that outlived the throttled transport's retries is the RPC refusing to answer,
 * which is the same thing from here — but that one is read from the error's text, and a
 * revert's text belongs to the contract. A `ContractFunctionRevertedError` anywhere in the
 * chain is the RPC having answered, whatever the reason says, and settles the question
 * before the text is consulted — as does viem's `ExecutionRevertedError`, the shape a revert
 * takes when the node reports it under a plain `-32000` instead of code `3`.
 */
export function isRpcUnreachable(error: unknown): boolean {
    for (const link of causeChain(error)) {
        if (link instanceof ContractFunctionRevertedError || link instanceof ExecutionRevertedError) {
            return false;
        }
        if (link instanceof HttpRequestError || link instanceof TimeoutError) return true;
    }
    return isRateLimitError(error);
}

/**
 * Map a `verifyFrameworkOperationalState` failure onto {@link FrameworkHealthError}.
 *
 * The verifier speaks in messages, not types. "active deployment admin identity
 * mismatch" is the artifact disagreeing with `FRAMEWORK_ADMIN_ADDRESS`; the live admin
 * state arrives as one of the three `assertFrameworkAdminActive` throws — "is paused",
 * "owner mismatch", "pending owner mismatch" — and the two owner cases are one code:
 * either way the manager is not under the admin the artifact names.
 */
export function classifyFrameworkError(error: unknown): FrameworkHealthError {
    if (isRpcUnreachable(error)) return "rpc_unreachable";
    const message = error instanceof Error ? error.message : "";
    if (/\bpaused\b/.test(message)) return "framework_paused";
    if (/owner mismatch|admin identity mismatch/.test(message)) return "owner_mismatch";
    return "verification_failed";
}

/**
 * `/health`'s `frameworkPaused`, from the classified failure rather than a live flag.
 * The verifier throws on the pause, so a check that passed proves `false` and a check
 * that failed returned no flag to read: the pause is known only through
 * {@link classifyFrameworkError}, and every other failure says nothing about it — `null`.
 * Before this the field was `null` for every failure, the pause included, and the one
 * state an operator pulls on purpose was the one the boolean never showed.
 */
export function frameworkPausedFrom(error: FrameworkHealthError | null): boolean | null {
    if (error === null) return false;
    return error === "framework_paused" ? true : null;
}

export interface CachedProbeOptions {
    ttlMs: number;
    /**
     * Whether a failed probe is the window's answer, or only the answer of the callers
     * that shared it. `/health`'s balance read says yes: the route has no rate limit, the
     * read is one `getBalance`, and under an outage a flood without a cached failure is
     * one probe per round trip, each queued ahead of the settlement whose receipt is
     * being awaited. The readiness gate says no: its probe is ten reads whose callers
     * are payments, and one timed-out read must not become five seconds of refusing
     * every seller — the next caller probes again, as the gate did before it was
     * generalised. The flood the gate is then open to is bounded by the rate limit, now
     * that the hosted shop's buyers are counted through it.
     */
    cacheFailures: boolean;
    clock?: () => number;
}

/**
 * One reading per window, shared by every caller that arrives while it is fresh or in
 * flight. The probe is what bounds the RPC work a flood of callers can cause: at most
 * one in flight, and at most one per window once it succeeded.
 */
export class CachedProbe<T> {
    #settled?: {until: number; outcome: {ok: true; value: T} | {ok: false; error: unknown}};
    #pending?: Promise<T>;
    readonly #ttlMs: number;
    readonly #cacheFailures: boolean;
    readonly #clock: () => number;

    constructor(
        private readonly probe: () => Promise<T>,
        options: CachedProbeOptions,
    ) {
        if (!Number.isInteger(options.ttlMs) || options.ttlMs < 1) {
            throw new Error("ttlMs must be a positive integer");
        }
        this.#ttlMs = options.ttlMs;
        this.#cacheFailures = options.cacheFailures;
        this.#clock = options.clock ?? Date.now;
    }

    /** Seed the cache with a reading taken elsewhere, so the first window issues no probe. */
    prime(value: T): void {
        this.#settled = {until: this.#clock() + this.#ttlMs, outcome: {ok: true, value}};
    }

    async read(): Promise<T> {
        const settled = this.#settled;
        if (settled && this.#clock() < settled.until) {
            if (settled.outcome.ok) return settled.outcome.value;
            throw settled.outcome.error;
        }
        this.#pending ??= this.#run();
        return this.#pending;
    }

    async #run(): Promise<T> {
        try {
            const value = await this.probe();
            this.#settled = {until: this.#clock() + this.#ttlMs, outcome: {ok: true, value}};
            return value;
        } catch (error) {
            if (this.#cacheFailures) {
                this.#settled = {until: this.#clock() + this.#ttlMs, outcome: {ok: false, error}};
            }
            throw error;
        } finally {
            this.#pending = undefined;
        }
    }
}
