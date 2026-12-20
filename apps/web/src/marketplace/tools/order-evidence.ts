import {giwaSepolia, MOCK_USDC} from "@mapae/shared";
import {TRANSFER_EVENT_TOPIC} from "@mapae/delegation/settlement-evidence";
import {isHash, type PublicClient, type TransactionReceipt} from "viem";
import {matchSale, type SaleProof} from "../sales";
import type {Result, StepRow} from "../tasks/model";
import {record} from "../checkout";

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

// Only check the transaction already bound to this order. Seller output can never
// choose a transaction, network, endpoint or payer for the RPC client to look up.
export async function settlement(order: OrderProof, client: ChainReader, safe: bigint | null) {
    if (order.state !== "paid" || !order.tx || !isHash(order.tx)) return {state: "unconfirmed"} as const;
    if (safe === null) return {state: "unavailable"} as const;
    try {
        const receipt = await client.getTransactionReceipt({hash: order.tx});
        if (
            receipt.transactionHash.toLowerCase() !== order.tx.toLowerCase() ||
            typeof receipt.blockNumber !== "bigint" ||
            receipt.blockNumber < 0n ||
            receipt.blockNumber > safe ||
            !isHash(receipt.blockHash) ||
            (order.block_start && receipt.blockNumber < BigInt(order.block_start))
        ) {
            return {state: "unconfirmed"} as const;
        }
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
        ) {
            return {state: "unconfirmed"} as const;
        }
        const transfers = receipt.logs.filter(
            (l) =>
                l.address.toLowerCase() === MOCK_USDC.address.toLowerCase() && l.topics[0]?.toLowerCase() === TRANSFER_EVENT_TOPIC,
        );
        if (transfers.length > 1) return {state: "ambiguous"} as const;
        if (!Number.isSafeInteger(order.price) || !matchSale(order, receipt)) return {state: "mismatch"} as const;
        return {state: "matched", receipt} as const;
    } catch {
        return {state: "unavailable"} as const;
    }
}

export type Settlement = Awaited<ReturnType<typeof settlement>>;

// This is a payment confirmation format, not a score for arbitrary seller content.
export function confirmation(result: Result | null, receipt: TransactionReceipt, price: number) {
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
