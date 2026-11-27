import {
    ERC20PeriodTransferEnforcer,
    ERC20TransferAmountEnforcer,
} from "@metamask/smart-accounts-kit/contracts";
import {hashDelegation} from "@metamask/smart-accounts-kit/utils";
import type {Delegation, SmartAccountsEnvironment} from "@metamask/smart-accounts-kit";
import {getAddress, hexToBigInt, parseAbiItem, size, slice} from "viem";
import type {Address, Hex, PublicClient} from "viem";
import {isDelegationRevoked} from "./revocation.js";

/** `ERC20PeriodTransferEnforcer` terms — the spending cap the console displays. */
export interface PeriodLimit {
    token: Address;
    periodAmount: bigint;
    periodDuration: bigint;
    startDate: bigint;
}

/**
 * `ERC20TransferAmountEnforcer` terms — 이 위임이 평생 내보낼 수 있는 총액.
 *
 * 기간 상한과 다른 층이다. 기간 상한은 **속도**여서 기간이 갱신될 때마다 다시 열리지만,
 * 이 enforcer의 `spentMap(delegationManager, delegationHash)`은 위임 해시 하나당 한 칸이고
 * 되돌아가지 않는다 — 그래서 총액은 시간이 지나도 다시 채워지지 않는다.
 */
export interface LifetimeTotal {
    token: Address;
    maxAmount: bigint;
}

/** `TimestampEnforcer` terms — when the delegation is usable at all. */
export interface ValidityWindow {
    notBefore: bigint;
    notAfter: bigint;
}

/**
 * Terms are packed, not ABI-encoded, so the offsets below are the contract's
 * layout rather than a guess: the round-trip tests build terms with the kit's own
 * caveat builder and assert these decoders recover the inputs.
 */
export function decodePeriodTransferTerms(terms: Hex): PeriodLimit {
    if (size(terms) !== 116) {
        throw new Error(`erc20PeriodTransfer terms must be 116 bytes, got ${size(terms)}`);
    }
    return {
        token: getAddress(slice(terms, 0, 20)),
        periodAmount: hexToBigInt(slice(terms, 20, 52)),
        periodDuration: hexToBigInt(slice(terms, 52, 84)),
        startDate: hexToBigInt(slice(terms, 84, 116)),
    };
}

/** `ERC20TransferAmountEnforcer` terms — packed: 토큰 20바이트 + 금액 32바이트. */
export function decodeTransferAmountTerms(terms: Hex): LifetimeTotal {
    if (size(terms) !== 52) {
        throw new Error(`erc20TransferAmount terms must be 52 bytes, got ${size(terms)}`);
    }
    return {
        token: getAddress(slice(terms, 0, 20)),
        maxAmount: hexToBigInt(slice(terms, 20, 52)),
    };
}

export function decodeTimestampTerms(terms: Hex): ValidityWindow {
    if (size(terms) !== 32) {
        throw new Error(`timestamp terms must be 32 bytes, got ${size(terms)}`);
    }
    return {
        notBefore: hexToBigInt(slice(terms, 0, 16)),
        notAfter: hexToBigInt(slice(terms, 16, 32)),
    };
}

/** First caveat enforced by `enforcer`, or undefined when the policy omits it. */
export function findCaveatTerms(delegation: Delegation, enforcer: Address): Hex | undefined {
    const target = getAddress(enforcer);
    for (const caveat of delegation.caveats) {
        if (getAddress(caveat.enforcer) === target) return caveat.terms;
    }
    return undefined;
}

/**
 * 한 권한 체인이 서명으로 고정한 조건 — 체인을 읽지 않고 permission context만으로 안다.
 *
 * 사용자에게 "이 확장 프로그램은 어떤 권한을 들고 있나"를 답하는 정적인 절반이다. 잔량과
 * 철회 여부처럼 체인에만 있는 절반이 읽히지 않아도 이 절반은 보여 줄 수 있어야 하므로
 * `readDelegationStatus`와 따로 둔다.
 *
 * 링크가 여럿이면 DelegationManager는 모든 링크의 caveat을 강제한다. 그래서 유효 기간은
 * 가장 좁은 창(늦은 시작·이른 만료)이고, 기간 상한과 수취인은 에이전트에 가장 가까운
 * 링크의 것을 쓴다 — 재위임한 쪽이 더 좁히는 것이 보통이고, 실제 잔량은 어차피 체인에서
 * 링크 전부를 읽어 가장 작은 값을 낸다(`tightestRemaining`).
 */
export interface PermissionTerms {
    /** 에이전트에 가장 가까운 링크의 기간 상한. 없으면 caveat이 없는 것이다. */
    limit?: PeriodLimit;
    validity?: ValidityWindow;
    /** `allowedCalldata`로 고정된 `transfer` 수취인. 없으면 아무에게나 보낼 수 있다. */
    recipient?: Address;
}

/**
 * `AllowedCalldataEnforcer` terms가 ERC-20 `transfer`의 수취인 칸(calldata 4바이트째)을
 * 고정하면 그 주소를, 아니면 undefined를 돌려준다. terms는 packed: startIndex 32바이트 + 값.
 */
export function decodeTransferRecipientTerms(terms: Hex): Address | undefined {
    if (size(terms) !== 64) return undefined;
    if (hexToBigInt(slice(terms, 0, 32)) !== 4n) return undefined;
    return getAddress(slice(terms, 44, 64));
}

/** `chain`은 `decodeDelegations`의 순서(에이전트 쪽 링크가 먼저)를 따른다. */
export function summarizePermissionTerms(
    chain: readonly Delegation[],
    environment: SmartAccountsEnvironment,
): PermissionTerms {
    if (chain.length === 0) throw new Error("permission context decodes to no delegations");
    const {ERC20PeriodTransferEnforcer: period, TimestampEnforcer: timestamp, AllowedCalldataEnforcer: calldata} =
        environment.caveatEnforcers;
    const first = <T>(enforcer: string | undefined, decode: (terms: Hex) => T): T | undefined => {
        if (!enforcer) return undefined;
        for (const delegation of chain) {
            const terms = findCaveatTerms(delegation, getAddress(enforcer));
            const decoded = terms === undefined ? undefined : decode(terms);
            if (decoded !== undefined) return decoded;
        }
        return undefined;
    };

    let validity: ValidityWindow | undefined;
    if (timestamp) {
        for (const delegation of chain) {
            const terms = findCaveatTerms(delegation, getAddress(timestamp));
            if (terms === undefined) continue;
            const window = decodeTimestampTerms(terms);
            validity = validity === undefined
                ? window
                : {
                      notBefore: window.notBefore > validity.notBefore ? window.notBefore : validity.notBefore,
                      notAfter:
                          validity.notAfter === 0n || (window.notAfter !== 0n && window.notAfter < validity.notAfter)
                              ? window.notAfter
                              : validity.notAfter,
                  };
        }
    }

    return {
        limit: first(period, decodePeriodTransferTerms),
        validity,
        recipient: first(calldata, decodeTransferRecipientTerms),
    };
}

export interface DelegationStatus {
    delegationHash: Hex;
    delegator: Address;
    delegate: Address;
    /** Absent when the delegation carries no ERC-20 period cap. */
    limit?: PeriodLimit;
    /** Absent when the delegation carries no timestamp caveat. */
    validity?: ValidityWindow;
    /** Absent when the delegation carries no lifetime total caveat. */
    lifetimeTotal?: LifetimeTotal;
    /** Remaining spend in the current period, read from the enforcer. */
    remaining?: bigint;
    /**
     * 평생 총액 중 남은 금액(`maxAmount - spentMap`), enforcer에서 읽는다.
     *
     * `remaining`과 함께 읽어야 한다. 이 칸은 기간이 갱신돼도 늘지 않으므로, 총액을 든
     * 위임에서 기간 잔량만 보면 체인이 `allowance-exceeded`로 되돌릴 결제를 "한도 안"으로
     * 읽게 된다.
     */
    lifetimeRemaining?: bigint;
    /** True when the period rolled over and the cap is fresh. */
    isNewPeriod?: boolean;
    currentPeriod?: bigint;
    revoked: boolean;
    expired: boolean;
    notYetActive: boolean;
}

/**
 * Everything the console's delegation screen shows, read from chain.
 *
 * The remaining balance comes from the enforcer itself rather than from a local
 * tally: the cap is enforced on-chain, so anything the UI computes off-chain would
 * be a second source of truth that can disagree with the one that matters.
 *
 * 지출 caveat이 둘이면 둘 다 읽는다. 기간 잔량만 읽고 평생 총액을 빼면, 총액이 가득 찬
 * 위임이 기간 갱신 직후에 "쓸 수 있는 잔량 있음"으로 보고되고 그 위에서 내려진 GO는
 * 체인이 `allowance-exceeded`로 되돌린다.
 */
export async function readDelegationStatus(params: {
    publicClient: PublicClient;
    environment: SmartAccountsEnvironment;
    delegation: Delegation;
    /** Unix seconds used for expiry display; defaults to the client's clock. */
    now?: bigint;
}): Promise<DelegationStatus> {
    const {publicClient, environment, delegation} = params;
    const delegationHash = hashDelegation(delegation);
    const delegationManager = getAddress(environment.DelegationManager);
    const periodEnforcer = environment.caveatEnforcers.ERC20PeriodTransferEnforcer;
    const totalEnforcer = environment.caveatEnforcers.ERC20TransferAmountEnforcer;
    const timestampEnforcer = environment.caveatEnforcers.TimestampEnforcer;

    const periodTerms = periodEnforcer
        ? findCaveatTerms(delegation, getAddress(periodEnforcer))
        : undefined;
    const totalTerms = totalEnforcer
        ? findCaveatTerms(delegation, getAddress(totalEnforcer))
        : undefined;
    const timestampTerms = timestampEnforcer
        ? findCaveatTerms(delegation, getAddress(timestampEnforcer))
        : undefined;

    const [revoked, available, spent, now] = await Promise.all([
        isDelegationRevoked({publicClient, delegationManager, delegation}),
        periodTerms && periodEnforcer
            ? ERC20PeriodTransferEnforcer.read.getAvailableAmount({
                  client: publicClient,
                  contractAddress: getAddress(periodEnforcer),
                  delegationHash,
                  delegationManager,
                  terms: periodTerms,
              })
            : Promise.resolve(undefined),
        // `getSpentAmount`는 `spentMap(delegationManager, delegationHash)` 한 칸을 읽는다.
        // 기간 잔량과 같은 이유로 체인에서 읽는다 — 오프체인 집계는 실제로 강제하는 쪽과
        // 어긋날 수 있는 두 번째 진실이 된다.
        totalTerms && totalEnforcer
            ? ERC20TransferAmountEnforcer.read.getSpentAmount({
                  client: publicClient,
                  contractAddress: getAddress(totalEnforcer),
                  delegationHash,
                  delegationManager,
              })
            : Promise.resolve(undefined),
        resolveChainTime(publicClient, params.now),
    ]);

    const validity = timestampTerms ? decodeTimestampTerms(timestampTerms) : undefined;
    const {expired, notYetActive} = judgeValidity(validity, now);
    const lifetimeTotal = totalTerms ? decodeTransferAmountTerms(totalTerms) : undefined;

    return {
        delegationHash,
        delegator: getAddress(delegation.delegator),
        delegate: getAddress(delegation.delegate),
        limit: periodTerms ? decodePeriodTransferTerms(periodTerms) : undefined,
        lifetimeTotal,
        validity,
        remaining: available?.availableAmount,
        lifetimeRemaining:
            lifetimeTotal === undefined || spent === undefined
                ? undefined
                : lifetimeTotal.maxAmount > spent
                  ? lifetimeTotal.maxAmount - spent
                  : 0n,
        isNewPeriod: available?.isNewPeriod,
        currentPeriod: available?.currentPeriod,
        revoked,
        expired,
        notYetActive,
    };
}

export const TRANSFERRED_IN_PERIOD_EVENT = parseAbiItem(
    "event TransferredInPeriod(address indexed sender, address indexed redeemer, bytes32 indexed delegationHash, address token, uint256 periodAmount, uint256 periodDuration, uint256 startDate, uint256 transferredInCurrentPeriod, uint256 transferTimestamp)",
);

export interface SettlementReceipt {
    delegationHash: Hex;
    redeemer: Address;
    token: Address;
    /** Running total spent in that period — deltas give the per-payment amount. */
    transferredInCurrentPeriod: bigint;
    /**
     * What this settlement actually moved, derived from the running total.
     *
     * `undefined` for the first receipt in the window: an earlier payment in the
     * same period may sit outside `fromBlock`, and presenting a cumulative figure
     * as a payment amount would invent a payment that never happened.
     */
    amount: bigint | undefined;
    /** Which cap period this settlement fell in, counted from the enforcer's start. */
    period: bigint;
    transferTimestamp: bigint;
    transactionHash: Hex;
    blockNumber: bigint;
}

/**
 * The moment a caveat check will actually be evaluated against.
 *
 * `TimestampEnforcer` compares with `block.timestamp`, so judging validity by the
 * caller's clock would report a permission as live that the next block refuses —
 * and on a fork the two can sit far apart. Wall clock is only the fallback for a
 * node that will not serve a head block.
 */
export async function resolveChainTime(
    publicClient: PublicClient,
    override?: bigint,
): Promise<bigint> {
    if (override !== undefined) return override;
    const head = await publicClient.getBlock().catch(() => undefined);
    return head?.timestamp ?? BigInt(Math.floor(Date.now() / 1000));
}

/**
 * Whether a validity window is open, mirroring `TimestampEnforcer` exactly.
 *
 * The enforcer uses strict comparisons in both directions and treats a zero
 * threshold as unbounded, so at exactly `notBefore` a redemption still reverts
 * `early-delegation`. Reporting that second as live would promise a payment the
 * chain refuses.
 */
export function judgeValidity(
    validity: ValidityWindow | undefined,
    now: bigint,
): {expired: boolean; notYetActive: boolean} {
    if (!validity) return {expired: false, notYetActive: false};
    return {
        expired: validity.notAfter > 0n && now >= validity.notAfter,
        notYetActive: validity.notBefore > 0n && now <= validity.notBefore,
    };
}

/** Which cap window a settlement fell in, counted from the enforcer's start date. */
function periodIndexOf(args: {
    startDate?: unknown;
    periodDuration?: unknown;
    transferTimestamp?: unknown;
}): bigint {
    const startDate = args.startDate as bigint;
    const periodDuration = args.periodDuration as bigint;
    const transferTimestamp = args.transferTimestamp as bigint;
    if (periodDuration <= 0n || transferTimestamp < startDate) return 0n;
    return (transferTimestamp - startDate) / periodDuration;
}

/**
 * Most blocks one `eth_getLogs` call may cover, both ends included. The public GIWA
 * endpoint answers `block range greater than 10000 max` past this (measured 2026-11-28;
 * it used to allow 100k), and Studio reads through that endpoint from the browser.
 */
export const LOG_SPAN_BLOCKS = 10_000n;

/**
 * The inclusive block ranges that cover `fromBlock..toBlock` in spans the RPC accepts.
 *
 * A wider window is read as several calls rather than narrowed: a shorter history would
 * read exactly like a complete one, which is the failure `fromBlock` exists to prevent.
 */
export async function logSpans(
    publicClient: PublicClient,
    fromBlock: bigint,
    toBlock: bigint | "latest" = "latest",
): Promise<{fromBlock: bigint; toBlock: bigint}[]> {
    const last = toBlock === "latest" ? await publicClient.getBlockNumber() : toBlock;
    const spans: {fromBlock: bigint; toBlock: bigint}[] = [];
    for (let start = fromBlock; start <= last; start += LOG_SPAN_BLOCKS) {
        const end = start + LOG_SPAN_BLOCKS - 1n;
        spans.push({fromBlock: start, toBlock: end < last ? end : last});
    }
    return spans;
}

/**
 * Settlement history for one delegation, taken from the enforcer's own events.
 *
 * The receipts screen needs no database and no accounts: every settlement that
 * consumed the cap necessarily emitted this event, so the chain is the ledger.
 *
 * `fromBlock` is required on purpose. Public RPCs cap `eth_getLogs` ranges (see
 * `LOG_SPAN_BLOCKS`), so a convenient "earliest" default would either
 * fail outright or silently return a truncated history that reads like a complete
 * one. The caller knows which window it means — the delegation's start block, or a
 * recent page — and has to say so.
 */
export async function readSettlementReceipts(params: {
    publicClient: PublicClient;
    environment: SmartAccountsEnvironment;
    delegationHash: Hex;
    fromBlock: bigint;
    toBlock?: bigint | "latest";
}): Promise<SettlementReceipt[]> {
    const enforcer = params.environment.caveatEnforcers.ERC20PeriodTransferEnforcer;
    if (!enforcer) return [];
    const spans = await logSpans(params.publicClient, params.fromBlock, params.toBlock);
    const logs = (
        await Promise.all(
            spans.map((span) =>
                params.publicClient.getLogs({
                    address: getAddress(enforcer),
                    event: TRANSFERRED_IN_PERIOD_EVENT,
                    args: {delegationHash: params.delegationHash},
                    ...span,
                }),
            ),
        )
    ).flat();
    if (logs.length === 0) return [];

    // Sorted rather than assumed: the delta below is only meaningful in chain order,
    // and an RPC that returned logs unordered would silently produce negative
    // "payments" instead of failing.
    const ordered = [...logs].sort((a, b) =>
        a.blockNumber === b.blockNumber
            ? (a.logIndex ?? 0) - (b.logIndex ?? 0)
            : a.blockNumber < b.blockNumber
              ? -1
              : 1,
    );

    // The first row has no predecessor to subtract, but it is still derivable when
    // the window provably opens before its period does: no earlier payment in that
    // period can be hiding outside the range. Without this the oldest row would
    // always fall back to a cumulative figure, even on a window that covers days.
    const first = ordered[0]!;
    const firstPeriod = periodIndexOf(first.args);
    const firstPeriodStart =
        (first.args.startDate as bigint) + firstPeriod * (first.args.periodDuration as bigint);
    let windowOpensBeforePeriod = false;
    try {
        const {timestamp} = await params.publicClient.getBlock({blockNumber: params.fromBlock});
        windowOpensBeforePeriod = timestamp <= firstPeriodStart;
    } catch {
        // A pruned or unavailable block only costs us the first row's precision.
    }

    let previous: {period: bigint; cumulative: bigint} | undefined;
    return ordered.map((log) => {
        const transferTimestamp = log.args.transferTimestamp as bigint;
        const cumulative = log.args.transferredInCurrentPeriod as bigint;

        // The enforcer zeroes the counter when a period rolls over, so within one
        // period the payment is the delta and the first payment of a period is the
        // counter itself.
        const period = periodIndexOf(log.args);
        const amount =
            previous === undefined
                ? windowOpensBeforePeriod
                    ? cumulative
                    : undefined
                : previous.period !== period
                  ? cumulative
                  : cumulative >= previous.cumulative
                    ? cumulative - previous.cumulative
                    : undefined; // contradictory ordering — say nothing rather than a negative
        previous = {period, cumulative};

        return {
            delegationHash: log.args.delegationHash as Hex,
            redeemer: getAddress(log.args.redeemer as Address),
            token: getAddress(log.args.token as Address),
            transferredInCurrentPeriod: cumulative,
            amount,
            period,
            transferTimestamp,
            transactionHash: log.transactionHash,
            blockNumber: log.blockNumber,
        };
    });
}

/**
 * The delegation the `DelegationManager` publishes when a payment settles.
 *
 * Emitted once per link, so a single payment writes both the leaf and the root, and the
 * struct is complete — delegate, delegator, authority, caveats, salt *and signature*. That
 * completeness is what makes recovery possible rather than approximate: `permissionContext`
 * is nothing but the ABI encoding of this same tuple array, so a context rebuilt from these
 * logs is byte-identical to the one the browser lost.
 */
export const REDEEMED_DELEGATION_EVENT = parseAbiItem([
    "event RedeemedDelegation(address indexed rootDelegator, address indexed redeemer, Delegation delegation)",
    "struct Delegation { address delegate; address delegator; bytes32 authority; Caveat[] caveats; uint256 salt; bytes signature; }",
    "struct Caveat { address enforcer; bytes terms; bytes args; }",
]);

/** `DelegationManager.ROOT_AUTHORITY` — the sentinel marking a link as a root. */
export const ROOT_AUTHORITY: Hex = `0x${"f".repeat(64)}`;

/**
 * Reduce a stream of redeemed links to the distinct roots among them.
 *
 * Two reductions, both load-bearing. Leaves are dropped because they are minted per payment
 * and bound to one settlement — restoring them as "agents" would list a user's payment
 * history as their grant library. And a root is deduped because every settlement re-emits
 * it, so a busy agent would otherwise return one card per payment.
 */
export function selectRootDelegations<T extends {authority: Hex; delegate: Address}>(
    links: readonly T[],
): T[] {
    const seen = new Set<string>();
    const roots: T[] = [];
    for (const link of links) {
        if (link.authority.toLowerCase() !== ROOT_AUTHORITY) continue;
        const key = hashDelegation(link as unknown as Delegation);
        if (seen.has(key)) continue;
        seen.add(key);
        roots.push(link);
    }
    return roots;
}

/**
 * Rebuild a payer account's grants from the chain.
 *
 * This exists because a grant's *only* copy used to be the browser's: a root delegation is
 * signed offline and the manager stores nothing per delegation until it is disabled. The
 * chain does hold it from the first settlement onward, indexed by `rootDelegator`, and that
 * index is free — the payer account is re-derived from the connected wallet on every load.
 *
 * **Scope, stated because the gap is the point.** This recovers grants that have settled at
 * least once. A grant created and never used has no on-chain footprint at all and cannot
 * appear here; that case is what local persistence covers. The two are complementary, not
 * alternatives.
 *
 * `fromBlock` is required for the same reason `readSettlementReceipts` requires it: an
 * unbounded range either fails outright or silently truncates, and a truncated grant list
 * reads exactly like a complete one.
 */
export async function readGrantsFromChain(params: {
    publicClient: PublicClient;
    environment: SmartAccountsEnvironment;
    rootDelegator: Address;
    fromBlock: bigint;
    toBlock?: bigint | "latest";
}): Promise<Delegation[]> {
    const spans = await logSpans(params.publicClient, params.fromBlock, params.toBlock);
    const logs = (
        await Promise.all(
            spans.map((span) =>
                params.publicClient.getLogs({
                    address: getAddress(params.environment.DelegationManager),
                    event: REDEEMED_DELEGATION_EVENT,
                    args: {rootDelegator: getAddress(params.rootDelegator)},
                    ...span,
                }),
            ),
        )
    ).flat();
    const links = logs
        .map((log) => (log.args as {delegation?: Delegation}).delegation)
        .filter((delegation): delegation is Delegation => delegation !== undefined);
    return selectRootDelegations(links);
}
