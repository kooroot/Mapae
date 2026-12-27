import {getAddress, keccak256, recoverTypedDataAddress, type Hex, type TransactionReceipt} from "viem";
import {decodeDelegations} from "@metamask/smart-accounts-kit/utils";
import {decodePaymentHeader, giwaSepolia, toTokenAmount} from "@mapae/shared";
import {readSettlementReceipt} from "@mapae/delegation/payment-client";
import {canonicalReceipt, matchSale, paymentLeaf, type SaleProof} from "./orders/evidence";
import {ROOT_AUTHORITY} from "@mapae/delegation/delegation-abi";
import {encodeTerms} from "@mapae/shared/delivery";
import {marketReader} from "./service";
import {deployment} from "../lib/chain-client";
import type {Listing} from "./checkout";
import type {MarketDb} from "./passkey-api";
import {typed, walletSignature} from "./tasks/authority";

const manager = getAddress(deployment.environment.DelegationManager);

export async function confirmSale(db: MarketDb, receipt: TransactionReceipt, now: number) {
    const id = paymentLeaf(receipt.logs);
    if (!id || receipt.status !== "success") return false;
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
async function saleIdentity(signature: string) {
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
    return {leaf: keccak256(leaf.signature), payer: getAddress(root.delegator)};
}

export async function noteSale(db: MarketDb, listing: Listing, signature: string, now: number, source: "checkout" | "task") {
    const sale = await saleIdentity(signature).catch(() => null);
    if (!sale) return null;
    // One D1 transaction claims the dispatch and freezes the contract. A duplicate
    // cannot fill in a different shop, endpoint or set of output fields.
    const [saved] = await db.batch([
        db
            .prepare(
                `INSERT OR IGNORE INTO market_sales(leaf,slug,item,price,pay_to,payer,created)
            VALUES(?,?,?,?,?,?,?)`,
            )
            .bind(sale.leaf, listing.slug, listing.key, Number(toTokenAmount(listing.price)), listing.payTo, sale.payer, now),
        db
            .prepare(
                `INSERT INTO market_deliveries(leaf,source,shop_name,item_name,endpoint,terms)
            SELECT ?,?,?,?,?,? WHERE changes()=1`,
            )
            .bind(sale.leaf, source, listing.shop, listing.name, listing.external ? listing.url : null, encodeTerms(listing)),
    ]);
    if (!saved || saved.meta.changes !== 1) return "duplicate";
    return sale;
}

// Save only the seller-reported hash. Keep it separate from the unique, verified
// transaction so an unavailable node or dishonest seller cannot claim another order.
export async function noteResponse(
    db: MarketDb,
    sale: Pick<SaleProof, "leaf" | "payer">,
    status: number,
    at: number,
    header: string | null,
) {
    const hash = header && header.length < 32_768 ? readSettlementReceipt(header, sale.payer)?.transaction : undefined;
    await db
        .prepare(
            `UPDATE market_deliveries SET http_status=coalesce(http_status,?), http_at=coalesce(http_at,?), reported_tx=?
        WHERE leaf=? AND reported_tx IS NULL`,
        )
        .bind(status, at, hash ?? null, sale.leaf)
        .run();
    return hash;
}

export async function resolveSale(db: MarketDb, hash: Hex, rpcUrl?: string, leaf?: Hex) {
    const client = marketReader(rpcUrl);
    if ((await client.getChainId()) !== giwaSepolia.id) return;
    const receipt = await canonicalReceipt(client, hash, null);
    if (receipt && (!leaf || paymentLeaf(receipt.logs) === leaf)) await confirmSale(db, receipt, Date.now());
}
