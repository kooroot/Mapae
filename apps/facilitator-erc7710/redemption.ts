/**
 * What the chain says about a redemption before anything is signed: whether it would pay the
 * seller, and what it would cost. Nothing in here can broadcast. A {@link RedemptionRejected}
 * and a revert are verdicts and charged nobody. Anything else thrown is the node failing, for
 * `beforeBroadcast` to raise as no verdict.
 */
import {DelegationManager} from "@metamask/smart-accounts-kit/contracts";
import {buildDelegatedTransfer, reconcileSettlementReceipt, type ValidatedDelegatedPayment} from "@mapae/delegation";
import {redactForLog} from "@mapae/shared";
import {
    BaseError,
    ContractFunctionRevertedError,
    IntrinsicGasTooHighError,
    IntrinsicGasTooLowError,
    numberToHex,
    type Address,
    type Client,
    type Hex,
} from "viem";
import {getBlock, simulateBlocks} from "viem/actions";
import {getNodeError} from "viem/utils";
import {RedemptionRejected} from "./guards.js";

/** The transaction the relayer would send, and the most gas it may take. */
export interface RedemptionCall {
    from: Address;
    to: Address;
    data: Hex;
    gas: bigint;
}

export function encodeRedemption(payment: ValidatedDelegatedPayment): Hex {
    const transfer = buildDelegatedTransfer(payment);
    return DelegationManager.encode.redeemDelegations({
        delegations: [...transfer.delegations],
        modes: [...transfer.modes],
        executions: transfer.executions.map((batch) => [...batch]),
    });
}

/**
 * Run the redemption with `eth_simulateV1`, under the gas cap, and require that it pays.
 *
 * The cap is what bounds the node's work: the delegation names its own enforcers, so its
 * code is the caller's, and a call without `gas` runs to the node's own ceiling. The logs
 * are why this is not an `eth_call`: a redemption can succeed and move nothing, and mining
 * it would spend the relayer's gas for no payment. The logs are held to the test the receipt
 * will be held to. Code that behaves differently once it is mined still passes here, and the
 * daily shares are what bound that.
 *
 * The simulated block is dated one second after the head, as GIWA's next block will be. Left
 * alone, GIWA's node dates it twelve seconds ahead: a leaf in its last seconds would be
 * refused, and a grant that opens in a few seconds would pass here and revert when mined.
 */
export async function simulateRedemption(client: Client, call: RedemptionCall, payment: ValidatedDelegatedPayment): Promise<void> {
    const result = await runNextBlock(client, call);
    if (result.status !== "success") {
        const revert = result.error instanceof BaseError
            ? result.error.walk((link) => link instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null
            : null;
        // Without a reason the gas is the clue: close to the cap is an enforcer that burned it.
        const reason = revert?.reason ?? revert?.signature ?? `no reason given, used ${result.gasUsed} of ${call.gas} gas`;
        throw new RedemptionRejected(`the redemption would fail: ${reason}`, {cause: result.error});
    }
    const {asset, payTo} = payment.paymentRequirements;
    const [unpaid] = reconcileSettlementReceipt({logs: result.logs ?? [], asset, payTo, payer: payment.payer, amount: payment.amount});
    if (unpaid) throw new RedemptionRejected(`the redemption would succeed without paying the seller: ${unpaid.detail}`);
}

/**
 * For boot: a node without `eth_simulateV1`, or without the pinned block and date asked of
 * it, would leave every payment not-ready, one log line at a time. The node's answer goes in
 * the message, redacted, and not in a `cause`: an uncaught boot error is printed whole.
 */
export async function requireSimulation(client: Client, from: Address): Promise<void> {
    try {
        await runNextBlock(client, {from, to: from, data: "0x", gas: 21_000n});
    } catch (error) {
        throw new Error(`GIWA_SEPOLIA_RPC_URL must serve eth_simulateV1 — ${redactForLog(error)}`);
    }
}

/**
 * The call's own failure is inside the node's answer. An error in place of the answer, or an
 * answer without the call, means the node did not run it — it has not seen that block yet, or
 * does not serve the method — and says nothing about the delegation, unless the calldata alone
 * is past the gas cap.
 */
async function runNextBlock(client: Client, {from, to, data, gas}: RedemptionCall) {
    try {
        const head = await getBlock(client);
        const [block] = await simulateBlocks(client, {
            blockNumber: head.number,
            blocks: [{blockOverrides: {time: head.timestamp + 1n}, calls: [{account: from, to, data, gas}]}],
        });
        const result = block?.calls[0];
        if (!result) throw new Error("the node answered eth_simulateV1 without the call");
        return result;
    } catch (error) {
        throw exceedsGasCap(error) ? overCap(gas, error) : error;
    }
}

/**
 * The gas limit to sign. Only after {@link simulateRedemption}: this one does not look at
 * what was paid. Asked of the node directly because viem's `estimateGas` accepts a `gas` and
 * leaves it out of the request, which would let the search run to the node's own ceiling.
 */
export async function estimateRedemption(client: Client, {from, to, data, gas}: RedemptionCall): Promise<bigint> {
    let estimate: bigint;
    try {
        estimate = BigInt(await client.request({method: "eth_estimateGas", params: [{from, to, data, gas: numberToHex(gas)}]}));
    } catch (error) {
        const failure = error instanceof BaseError ? getNodeError(error, {}) : error;
        throw exceedsGasCap(failure) ? overCap(gas, failure) : failure;
    }
    // Not every node holds its answer to the `gas` it was given.
    if (estimate > gas) throw overCap(gas);
    return estimate;
}

function overCap(gas: bigint, cause?: unknown): RedemptionRejected {
    return new RedemptionRejected(`the redemption does not fit the gas cap of ${gas}`, {cause});
}

/** GIWA's node says "gas required exceeds: N", which viem does not recognise as its own out-of-gas error. */
function exceedsGasCap(error: unknown): boolean {
    return error instanceof BaseError && error.walk((link) =>
        link instanceof IntrinsicGasTooLowError || link instanceof IntrinsicGasTooHighError
        || (link instanceof BaseError && /out of gas|gas required exceeds/i.test(link.details))) !== null;
}
