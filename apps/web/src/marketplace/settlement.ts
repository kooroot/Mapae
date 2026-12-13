import {REDEEMED_DELEGATION_EVENT, ROOT_AUTHORITY} from "@mapae/delegation/delegation-abi";
import {reconcileSettlementReceipt} from "@mapae/delegation/settlement-evidence";
import {MOCK_USDC, toTokenAmount} from "@mapae/shared";
import {getAddress, parseEventLogs, type Hex, type TransactionReceipt} from "viem";
import {deployment, publicClient} from "../lib/chain-client";
import type {Order} from "./purchase-store";

const manager = getAddress(deployment.environment.DelegationManager);

/** A transfer alone could be an older purchase at the same price. Bind it to this one-use delegate too. */
export function confirmsOrder(order: Order, receipt: Pick<TransactionReceipt, "status" | "logs" | "blockNumber">): boolean {
    if (receipt.status !== "success" || receipt.blockNumber < BigInt(order.startBlock)) return false;
    const discrepancies = reconcileSettlementReceipt({logs: receipt.logs, payer: order.payer, payTo: order.payTo,
        asset: MOCK_USDC.address, amount: toTokenAmount(order.price)});
    if (discrepancies.length) return false;
    const events = parseEventLogs({abi: [REDEEMED_DELEGATION_EVENT], logs: receipt.logs, strict: true});
    return events.some(({address, args}) =>
        getAddress(address) === manager && getAddress(args.rootDelegator) === order.payer &&
        args.delegation.authority === ROOT_AUTHORITY && getAddress(args.delegation.delegate) === order.agent &&
        getAddress(args.delegation.delegator) === order.payer);
}

export async function verifyOrder(order: Order, hash: Hex): Promise<boolean> {
    const receipt = await publicClient.getTransactionReceipt({hash});
    return receipt.transactionHash === hash && confirmsOrder(order, receipt);
}

export type Recovery = {kind: "settled"; order: Order} | {kind: "pending" | "expired"};

/** Read-only recovery. Scan just the grant's short lifetime even on a much later visit. */
export async function findSettlement(order: Order): Promise<Recovery> {
    if (order.transaction && await verifyOrder(order, order.transaction).catch(() => false)) return {kind: "settled", order: {...order, state: "settled"}};
    const fromBlock = BigInt(order.startBlock);
    const head = await publicClient.getBlock();
    if (head.number < fromBlock) return {kind: "pending"};
    const toBlock = head.number < fromBlock + 600n ? head.number : fromBlock + 600n;
    const events = await publicClient.getLogs({
        address: manager, event: REDEEMED_DELEGATION_EVENT, args: {rootDelegator: order.payer}, fromBlock, toBlock, strict: true,
    });
    for (const {args, transactionHash} of events) {
        if (args.delegation.authority !== ROOT_AUTHORITY || getAddress(args.delegation.delegate) !== order.agent) continue;
        if (transactionHash && await verifyOrder(order, transactionHash)) return {kind: "settled", order: {...order, state: "settled", transaction: transactionHash}};
        return {kind: "pending"};
    }
    // Absence of a log is conclusive only after the scanned range covers expiry plus a confirmation margin.
    const last = head.number === toBlock ? head : await publicClient.getBlock({blockNumber: toBlock});
    return {kind: last.timestamp > BigInt(order.expires) + 60n ? "expired" : "pending"};
}
