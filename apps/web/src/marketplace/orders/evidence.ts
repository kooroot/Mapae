import {giwaSepolia, MOCK_USDC} from "@mapae/shared";
import {reconcileSettlementReceipt, TRANSFER_EVENT_TOPIC} from "@mapae/delegation/settlement-evidence";
import {getAddress, isHash, keccak256, parseEventLogs, type Hex, type PublicClient, type TransactionReceipt} from "viem";
import {REDEEMED_DELEGATION_EVENT, ROOT_AUTHORITY} from "@mapae/delegation/delegation-abi";
import {deployment} from "../../lib/chain-client";
import type {Result, StepRow} from "../tasks/model";
import {record} from "../checkout";

export type SaleProof = {leaf: Hex; payer: Hex; pay_to: Hex; price: number};
const manager = getAddress(deployment.environment.DelegationManager);

export function paymentLeaf(logs: TransactionReceipt["logs"], payer?: Hex) {
    const events = parseEventLogs({abi: [REDEEMED_DELEGATION_EVENT], logs, strict: true});
    const leaves = events.filter((e) => getAddress(e.address) === manager && e.args.delegation.authority !== ROOT_AUTHORITY);
    const [leaf] = leaves;
    if (!leaf || leaves.length !== 1 || (payer && getAddress(leaf.args.rootDelegator) !== payer)) return null;
    return keccak256(leaf.args.delegation.signature);
}

export function transferCount(logs: TransactionReceipt["logs"]) {
    return logs.filter(
        (l) => l.address.toLowerCase() === MOCK_USDC.address.toLowerCase() && l.topics[0]?.toLowerCase() === TRANSFER_EVENT_TOPIC,
    ).length;
}

export function matchSale(sale: SaleProof, receipt: Pick<TransactionReceipt, "logs" | "status">) {
    return (
        receipt.status === "success" &&
        Number.isSafeInteger(sale.price) &&
        sale.price > 0 &&
        !receipt.logs.some((l) => l.removed) &&
        transferCount(receipt.logs) === 1 &&
        paymentLeaf(receipt.logs, sale.payer) === sale.leaf &&
        !reconcileSettlementReceipt({
            logs: receipt.logs,
            payer: sale.payer,
            payTo: sale.pay_to,
            amount: BigInt(sale.price),
            asset: MOCK_USDC.address,
        }).length
    );
}

export type ChainReader = Pick<PublicClient, "getChainId" | "getBlock" | "getTransactionReceipt">;
export type OrderProof = SaleProof & Pick<StepRow, "tx" | "state" | "block_start">;

export async function safeHeight(client: ChainReader) {
    try {
        if ((await client.getChainId()) !== giwaSepolia.id) return null;
        const block = await client.getBlock({blockTag: "safe"});
        return typeof block.number === "bigint" && block.number >= 0n && isHash(block.hash) ? block.number : null;
    } catch {
        return null;
    }
}

/** Live execution checks the mined block. Result recovery additionally requires a safe height. */
export async function canonicalReceipt(client: ChainReader, tx: Hex, safe: bigint | null, start = 0n) {
    const receipt = await client.getTransactionReceipt({hash: tx});
    if (
        receipt.transactionHash.toLowerCase() !== tx.toLowerCase() ||
        typeof receipt.blockNumber !== "bigint" ||
        receipt.blockNumber < start ||
        (safe !== null && receipt.blockNumber > safe) ||
        !isHash(receipt.blockHash)
    )
        return null;
    const block = await client.getBlock({blockNumber: receipt.blockNumber});
    if (
        block.number !== receipt.blockNumber ||
        block.hash !== receipt.blockHash ||
        receipt.logs.some(
            (l) =>
                l.removed ||
                l.blockHash !== block.hash ||
                l.blockNumber !== receipt.blockNumber ||
                l.transactionHash !== receipt.transactionHash ||
                l.transactionIndex !== receipt.transactionIndex,
        )
    )
        return null;
    const time = typeof block.timestamp === "bigint" ? Number(block.timestamp) * 1000 : null;
    return {...receipt, settledAt: time !== null && Number.isSafeInteger(time) ? time : null};
}

// Only check the transaction already bound to this order. Seller output can never
// choose a transaction, network, endpoint or payer for the RPC client to look up.
export async function settlement(order: OrderProof, client: ChainReader, safe: bigint | null) {
    if (order.state !== "paid" || !order.tx || !isHash(order.tx)) return {state: "unconfirmed"} as const;
    if (safe === null) return {state: "unavailable"} as const;
    try {
        const receipt = await canonicalReceipt(client, order.tx, safe, BigInt(order.block_start ?? 0));
        if (!receipt) return {state: "unconfirmed"} as const;
        if (transferCount(receipt.logs) > 1) return {state: "ambiguous"} as const;
        if (!matchSale(order, receipt)) return {state: "mismatch"} as const;
        return {state: "matched", receipt} as const;
    } catch {
        return {state: "unavailable"} as const;
    }
}

export type Settlement = Awaited<ReturnType<typeof settlement>>;

// This is a payment confirmation format, not a score for arbitrary seller content.
export function confirmation(
    result: Result | null,
    receipt: Pick<TransactionReceipt, "transactionHash" | "blockNumber" | "status">,
    price: number,
) {
    if (!result?.text || result.truncated) return {state: "incomplete"} as const;
    let data: unknown;
    try {
        data = JSON.parse(result.text);
    } catch {
        return {state: "unverified"} as const;
    }
    const expected = {
        network: giwaSepolia.id,
        tx: receipt.transactionHash,
        block: String(receipt.blockNumber),
        status: receipt.status,
        token: MOCK_USDC.address,
        transfers: 1,
        amountBaseUnits: String(price),
    };
    if (!record(data)) return {state: "unverified"} as const;
    const keys = Object.keys(expected) as (keyof typeof expected)[];
    if (!keys.every((k) => Object.hasOwn(data, k))) return {state: "incomplete"} as const;
    const field = keys.find((k) => {
        const value = data[k];
        if ((k === "token" || k === "tx") && typeof value === "string") return value.toLowerCase() !== expected[k].toLowerCase();
        return value !== expected[k];
    });
    return field ? ({state: "mismatch", field} as const) : ({state: "matched"} as const);
}
