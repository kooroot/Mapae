import {getAddress, isHash, keccak256, parseEventLogs, recoverTypedDataAddress, type Hex, type TransactionReceipt} from "viem";
import {decodeDelegations} from "@metamask/smart-accounts-kit/utils";
import {decodePaymentHeader, decodePaymentResponseHeader, MOCK_USDC, toTokenAmount} from "@mapae/shared";
import {reconcileSettlementReceipt} from "@mapae/delegation/settlement-evidence";
import {REDEEMED_DELEGATION_EVENT, ROOT_AUTHORITY} from "@mapae/delegation/delegation-abi";
import {marketReader} from "./service";
import {deployment} from "../lib/chain-client";
import {object} from "../lib/siwe-session";
import type {Listing} from "./checkout";
import type {MarketDb} from "./passkey-api";
import {typed, walletSignature} from "./tasks/authority";

export type SaleProof = {leaf: Hex; payer: Hex; pay_to: Hex; price: number};
const manager = getAddress(deployment.environment.DelegationManager);

export function matchSale(sale: SaleProof, receipt: Pick<TransactionReceipt, "logs" | "status">): boolean {
    if (
        receipt.status !== "success" ||
        reconcileSettlementReceipt({
            logs: receipt.logs,
            payer: sale.payer,
            payTo: sale.pay_to,
            amount: BigInt(sale.price),
            asset: MOCK_USDC.address,
        }).length !== 0
    )
        return false;
    const events = parseEventLogs({abi: [REDEEMED_DELEGATION_EVENT], logs: receipt.logs, strict: true});
    return events.some(
        ({address, args}) =>
            getAddress(address) === manager &&
            getAddress(args.rootDelegator) === sale.payer &&
            args.delegation.authority !== ROOT_AUTHORITY &&
            keccak256(args.delegation.signature) === sale.leaf,
    );
}

export async function confirmSale(db: MarketDb, receipt: TransactionReceipt, now: number) {
    const events = parseEventLogs({abi: [REDEEMED_DELEGATION_EVENT], logs: receipt.logs, strict: true});
    const leaf = events.find((e) => getAddress(e.address) === manager && e.args.delegation.authority !== ROOT_AUTHORITY);
    if (!leaf || receipt.status !== "success") return false;
    const id = keccak256(leaf.args.delegation.signature);
    const sale = await db
        .prepare("SELECT leaf, payer, pay_to, price FROM market_sales WHERE leaf = ? AND confirmed IS NULL")
        .bind(id)
        .first<SaleProof>();
    if (!sale || !matchSale(sale, receipt)) return false;
    const row = await db
        .prepare("UPDATE OR IGNORE market_sales SET tx = ?, confirmed = ? WHERE leaf = ? AND confirmed IS NULL RETURNING leaf")
        .bind(receipt.transactionHash, now, id)
        .first();
    return !!row;
}

/** Count each signed API call once, including uncertain submissions. Never retain the payment header.
 * Only the root's delegate can sign the leaf, so a made-up header leaves no row. Whether that root is
 * the payer's own is for the seller to find out: until it delivers or the payment settles, no report shows the row. */
export async function noteSale(db: MarketDb, listing: Listing, signature: string, now: number) {
    const {payload} = decodePaymentHeader(signature);
    if (!("permissionContext" in payload) || getAddress(payload.delegationManager) !== manager) return null;
    const chain = decodeDelegations(payload.permissionContext);
    const root = chain.at(-1),
        leaf = chain[0];
    if (
        !root ||
        !leaf ||
        chain.length !== 2 ||
        root.authority !== ROOT_AUTHORITY ||
        leaf.authority === ROOT_AUTHORITY ||
        !walletSignature(leaf.signature) ||
        getAddress(payload.delegator) !== getAddress(root.delegator) ||
        (await recoverTypedDataAddress({...typed(leaf), signature: leaf.signature})) !== getAddress(root.delegate)
    )
        return null;
    const id = keccak256(leaf.signature);
    await db
        .prepare(
            `INSERT OR IGNORE INTO market_sales(leaf, slug, item, price, pay_to, payer, created)
        VALUES(?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, listing.slug, listing.key, Number(toTokenAmount(listing.price)), listing.payTo, getAddress(root.delegator), now)
        .run();
    return id;
}

export async function deliveryStatus(db: MarketDb, leaf: Hex, ok: boolean, header: string | null, rpcUrl?: string) {
    if (ok) await db.prepare("UPDATE market_sales SET delivered = 1 WHERE leaf = ?").bind(leaf).run();
    if (!header) return;
    const data = decodePaymentResponseHeader(header);
    if (!object(data) || data.success !== true || typeof data.transaction !== "string" || !isHash(data.transaction)) return;
    await resolveSale(db, data.transaction, rpcUrl);
}

export async function resolveSale(db: MarketDb, hash: Hex, rpcUrl?: string) {
    const receipt = await marketReader(rpcUrl).getTransactionReceipt({hash});
    if (receipt.transactionHash === hash) await confirmSale(db, receipt, Date.now());
}
