import {REDEEMED_DELEGATION_EVENT, ROOT_AUTHORITY} from "@mapae/delegation/delegation-abi";
import {reconcileSettlementReceipt} from "@mapae/delegation/settlement-evidence";
import {MOCK_USDC, toTokenAmount} from "@mapae/shared";
import {getAddress, parseEventLogs, type Hex, type TransactionReceipt} from "viem";
import {deployment, publicClient} from "../lib/chain-client";
import type {Order} from "./purchase-store";
import {canonicalReceipt, paymentLeaf, safeHeight, transferCount} from "./orders/evidence";

const manager = getAddress(deployment.environment.DelegationManager);

/** A transfer alone could be an older purchase at the same price. Bind it to this one-use delegate too. */
export function confirmsOrder(order: Order, receipt: Pick<TransactionReceipt, "status" | "logs" | "blockNumber">): boolean {
    if (receipt.status !== "success" || receipt.blockNumber < BigInt(order.startBlock) ||
        transferCount(receipt.logs) !== 1 || receipt.logs.some(log => log.removed)) return false;
    const discrepancies = reconcileSettlementReceipt({logs: receipt.logs, payer: order.payer, payTo: order.payTo,
        asset: MOCK_USDC.address, amount: toTokenAmount(order.price)});
    if (discrepancies.length) return false;
    const events = parseEventLogs({abi: [REDEEMED_DELEGATION_EVENT], logs: receipt.logs, strict: true});
    const roots = events.filter(({address, args}) => getAddress(address) === manager && args.delegation.authority === ROOT_AUTHORITY);
    const [root] = roots;
    return !!root && roots.length === 1 && getAddress(root.args.rootDelegator) === order.payer &&
        getAddress(root.args.delegation.delegate) === order.agent &&
        getAddress(root.args.delegation.delegator) === order.payer;
}

export async function verifyOrder(order: Order, hash: Hex, safe?: bigint) {
    const height = safe ?? await safeHeight(publicClient);
    if (height === null) return null;
    const receipt = await canonicalReceipt(publicClient, hash, height, BigInt(order.startBlock));
    if (!receipt || !confirmsOrder(order, receipt) || !paymentLeaf(receipt.logs, order.payer)) return null;
    return {transactionHash: receipt.transactionHash, blockNumber: receipt.blockNumber, status: receipt.status, settledAt: receipt.settledAt};
}

export type Evidence = NonNullable<Awaited<ReturnType<typeof verifyOrder>>>;
export type Recovery = {kind: "settled"; order: Order; proof: Evidence} | {kind: "pending" | "expired"};

/** Read-only recovery. Scan just the grant's short lifetime even on a much later visit. */
export async function findSettlement(order: Order): Promise<Recovery> {
    const safe = await safeHeight(publicClient);
    if (safe === null) throw new Error("unavailable");
    if (order.transaction) {
        const proof = await verifyOrder(order, order.transaction, safe).catch(() => null);
        if (proof) return {kind: "settled", order: {...order, state: "settled"}, proof};
    }
    const fromBlock = BigInt(order.startBlock);
    if (safe < fromBlock) return {kind: "pending"};
    const toBlock = safe < fromBlock + 600n ? safe : fromBlock + 600n;
    const events = await publicClient.getLogs({
        address: manager, event: REDEEMED_DELEGATION_EVENT, args: {rootDelegator: order.payer}, fromBlock, toBlock, strict: true,
    });
    for (const {args, transactionHash} of events) {
        if (args.delegation.authority !== ROOT_AUTHORITY || getAddress(args.delegation.delegate) !== order.agent) continue;
        const proof = transactionHash && await verifyOrder(order, transactionHash, safe);
        if (proof) return {kind: "settled", order: {...order, state: "settled", transaction: transactionHash}, proof};
        return {kind: "pending"};
    }
    // Absence of a log is conclusive only after the scanned range covers expiry plus a confirmation margin.
    const last = await publicClient.getBlock({blockNumber: toBlock});
    if (last.number !== toBlock) return {kind: "pending"};
    return {kind: last.timestamp > BigInt(order.expires) + 60n ? "expired" : "pending"};
}
