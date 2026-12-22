/**
 * The bounds on what one carried operation can cost the relayer, and what it did cost.
 */
import {costOfReceipt, type RevocationGas} from "@mapae/delegation";
import {EntryPoint as EntryPointAbi} from "@metamask/delegation-abis";
import {isAddressEqual, parseEventLogs, type Address, type TransactionReceipt} from "viem";

/**
 * What the EntryPoint spends around an operation, outside the operation's own limits:
 * its bookkeeping, the event, the beneficiary transfer, and the 10,000 gas
 * `innerHandleOp` insists on keeping for itself (`INNER_GAS_OVERHEAD`).
 */
const ENTRY_POINT_OVERHEAD_GAS = 50_000n;

/**
 * The largest `handleOps` the relayer sends. The profile this repo signs needs 773,999, so
 * this is room for an operator who raised one ceiling, not for all of them at once.
 */
export const MAX_HANDLE_OPS_GAS = 1_000_000n;

/**
 * Set aside for the OP-Stack L1 data fee, which no gas limit bounds: about 16 times the
 * 6.04e10 wei measured on a GIWA settlement.
 */
export const L1_DATA_FEE_ALLOWANCE_WEI = 1_000_000_000_000n;

/**
 * The gas limit of `handleOps`, from the limits the account signed.
 *
 * Stated instead of estimated, so the most a broadcast can burn is known before it is
 * signed. Scaled by 64/63 twice, because the call passes through two frames before it
 * reaches the account and each keeps a 64th. There is no paymaster term —
 * `validateRevocationSubmission` refuses an operation that names one.
 */
export function handleOpsGas(gas: RevocationGas): bigint {
    const limits =
        gas.verificationGasLimit + gas.callGasLimit + gas.preVerificationGas + ENTRY_POINT_OVERHEAD_GAS;
    return undoFrameCut(undoFrameCut(limits));
}

/** The smallest `gas` whose 63/64 is at least `inner`. */
function undoFrameCut(inner: bigint): bigint {
    return (inner * 64n + 62n) / 63n;
}

export interface OperationOutcome {
    success: boolean;
    /** What the EntryPoint paid the beneficiary, which is the relayer. */
    actualGasCost: bigint;
}

/**
 * How the EntryPoint says the operation went, or `undefined` when it says nothing.
 *
 * Only a log the EntryPoint itself emitted counts: the account runs inside the same
 * transaction, and any contract can emit an event of this shape.
 */
export function operationOutcome(
    receipt: TransactionReceipt,
    entryPoint: Address,
): OperationOutcome | undefined {
    const event = parseEventLogs({
        abi: EntryPointAbi,
        logs: receipt.logs,
        eventName: "UserOperationEvent",
    }).find((log) => isAddressEqual(log.address, entryPoint));
    return event?.args as OperationOutcome | undefined;
}

/**
 * What a mined `handleOps` left the relayer short of.
 *
 * A reverted one paid nobody back, so all of it. A cost that cannot be read is taken as
 * the whole reservation.
 */
export function relayerCost(
    receipt: TransactionReceipt,
    entryPoint: Address,
    reservation: bigint,
): bigint {
    const compensation = operationOutcome(receipt, entryPoint)?.actualGasCost ?? 0n;
    const net = costOfReceipt(receipt, reservation) - compensation;
    return net > 0n ? net : 0n;
}

/**
 * Accounts the relayer does not carry for yet, each with what it is held for.
 *
 * A hold ends when its reason does, and after `durationMs` whatever happens, so none can lock
 * an owner out for good. In memory only: a restart forgets them all, and the stored daily
 * budgets are what bounds the loss.
 */
export class SenderHolds<T> {
    /** Every hold lasts equally long, so insertion order is also expiry order. */
    readonly #holds = new Map<Address, {reason: T; until: number}>();

    constructor(
        private readonly durationMs: number,
        private readonly maxSenders: number,
    ) {}

    start(sender: Address, reason: T, now: number): void {
        this.#holds.delete(sender);
        this.#holds.set(sender, {reason, until: now + this.durationMs});
        if (this.#holds.size > this.maxSenders) {
            this.#holds.delete(this.#holds.keys().next().value!);
        }
    }

    /** What the account is held for, or `undefined` when it is not. */
    current(sender: Address, now: number): T | undefined {
        const hold = this.#holds.get(sender);
        return hold !== undefined && now < hold.until ? hold.reason : undefined;
    }

    end(sender: Address): void {
        this.#holds.delete(sender);
    }
}
