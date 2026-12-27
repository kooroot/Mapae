import {getAddress, type Hex} from "viem";
import {toTokenAmount} from "@mapae/shared";
import {parseListing} from "../checkout";
import {decodeTerms, type OutputTerms} from "@mapae/shared/delivery";
import type {Mine} from "../contract";
import type {MarketDb} from "../passkey-api";
import type {SaleProof} from "./evidence";
import {openResult, tag} from "../tasks/store";
import type {Plan} from "../tasks/plan";
import type {Result} from "../tasks/model";
import type {Vault} from "../tasks/vault";
import {label} from "./archive";
import type {ListedOrder, OrderItem, OpenRequest} from "./model";

type DeliveryRow = {
    endpoint: string | null;
    terms: string;
    revision: number;
    http_status: number | null;
    http_at: number | null;
    requested: number | null;
    received: number | null;
    replied: number | null;
    original: string | null;
    reply: string | null;
};
export type StoredOrder = OrderItem &
    SaleProof &
    DeliveryRow & {
        delivered: number;
        tracked: number;
        task: string | null;
        pos: number | null;
        result: string | null;
        block_start: string | null;
        state: "paid";
    };

// The paid step is authoritative for scheduled purchases. Its settlement may have
// committed even when the separate sales report write was interrupted.
const ownStep = `FROM market_tasks t JOIN market_steps s ON s.task=t.id
    LEFT JOIN market_sales a ON a.leaf=s.leaf
    WHERE t.owner=? AND t.payer=? AND s.state='paid' AND s.tx IS NOT NULL
      AND (a.leaf IS NULL OR (a.payer=t.payer AND a.pay_to=s.pay_to AND a.price=s.price AND (a.tx IS NULL OR a.tx=s.tx)))`;
type HistoryRow = Omit<ListedOrder, "slug" | "key"> & {
    slug: string | null;
    key: string | null;
    task: string | null;
    pos: number | null;
};

const pendingCheckout = `FROM market_sales a JOIN market_deliveries d ON d.leaf=a.leaf
    WHERE a.payer=? AND a.tx IS NULL AND d.source='checkout' AND d.reported_tx IS NOT NULL`;

export async function pendingOrders(db: MarketDb, payer: Hex) {
    return (
        await db
            .prepare(
                `SELECT a.leaf,a.pay_to,a.price,a.payer,d.reported_tx AS tx
        ${pendingCheckout} ORDER BY d.checked_at, a.created DESC LIMIT 3`,
            )
            .bind(payer)
            .all<SaleProof & {tx: Hex}>()
    ).results;
}

export async function listOrders(db: MarketDb, key: Vault, owner: string, payer: Hex, page: number) {
    const {results} = await db
        .prepare(
            `WITH page AS (
        SELECT a.slug, a.item AS key, a.price, a.created, a.tx, 'checkout' AS source, a.leaf,
            NULL AS task, NULL AS pos FROM market_sales a
        WHERE a.payer=? AND a.tx IS NOT NULL AND a.confirmed IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM market_steps s WHERE s.leaf=a.leaf OR s.tx=a.tx)
        UNION ALL SELECT a.slug, a.item AS key, s.price, coalesce(a.created,s.started,s.due) AS created, s.tx,
            'task' AS source, s.leaf, s.task, s.pos ${ownStep}
        ORDER BY created DESC, tx DESC LIMIT 13 OFFSET ?)
        SELECT p.*, d.shop_name AS shop, d.item_name AS name,
            CASE WHEN d.received IS NOT NULL THEN 'received' WHEN d.requested IS NOT NULL THEN 'requested'
                WHEN d.replied IS NOT NULL THEN 'replied' ELSE 'open' END AS progress
        FROM page p LEFT JOIN market_deliveries d ON d.leaf=p.leaf ORDER BY created DESC, tx DESC`,
        )
        .bind(payer, owner, payer, page * 12)
        .all<HistoryRow>();
    const orders: ListedOrder[] = [];
    for (const row of results.slice(0, 12)) {
        const {price, created, tx, source, shop, name, progress} = row;
        const ref = row.slug && row.key ? {slug: row.slug, key: row.key} : await taskContract(db, key, owner, row).catch(() => null);
        if (ref) orders.push({slug: ref.slug, key: ref.key, price, created, tx, source, shop, name, progress});
    }
    const pending = page === 0 && !!(await db.prepare(`SELECT 1 ${pendingCheckout} LIMIT 1`).bind(payer).first());
    return {orders, pending, more: results.length > 12};
}

/** All keys and the payer are server-derived. A task additionally belongs to a single signed-in owner. */
export async function loadOrder(db: MarketDb, owner: string, payer: Hex, tx: Hex) {
    return db
        .prepare(
            `SELECT a.slug, a.item AS key, a.price, a.created, a.tx,
        CASE WHEN s.task IS NULL THEN 'checkout' ELSE 'task' END AS source,
        a.leaf, a.pay_to, a.payer, a.delivered, 'paid' AS state,
        d.leaf IS NOT NULL AS tracked, d.endpoint, coalesce(d.terms,'{"required":[]}') AS terms, coalesce(d.revision,0) AS revision,
        d.http_status, d.http_at, d.requested, d.received, d.replied, d.original, d.reply,
        s.task, s.pos, s.result, s.block_start
        FROM market_sales a LEFT JOIN market_steps s ON s.leaf=a.leaf
        LEFT JOIN market_deliveries d ON a.leaf=d.leaf
        WHERE a.tx=? AND a.payer=? AND a.confirmed IS NOT NULL AND
          ((s.task IS NULL AND NOT EXISTS (SELECT 1 FROM market_steps WHERE tx=a.tx)) OR
          (s.tx=a.tx AND s.state='paid' AND s.pay_to=a.pay_to AND s.price=a.price AND
          EXISTS (SELECT 1 FROM market_tasks t WHERE t.id=s.task AND t.owner=? AND t.payer=a.payer)))`,
        )
        .bind(tx, payer, owner)
        .first<StoredOrder>();
}

export async function unreportedStep(db: MarketDb, owner: string, payer: Hex, tx: Hex) {
    return db
        .prepare(
            `SELECT s.task, s.pos, s.result, s.block_start, s.tx, s.leaf, t.payer, s.pay_to,
            s.price, coalesce(s.started,s.due) AS created, s.state, a.slug, a.item AS key
        ${ownStep} AND s.tx=? AND a.tx IS NULL AND NOT EXISTS (SELECT 1 FROM market_sales WHERE tx=s.tx)`,
        )
        .bind(owner, payer, tx)
        .first<
            Pick<HistoryRow, "slug" | "key" | "created" | "tx" | "task" | "pos"> &
                SaleProof &
                Pick<StoredOrder, "state" | "result" | "block_start">
        >();
}

export async function storedResult(
    key: Vault,
    row: Pick<StoredOrder, "reply" | "original" | "task" | "pos" | "result" | "payer" | "leaf">,
    owner: string,
): Promise<Result | null> {
    if (row.reply) return key.open<Result>(label(row.payer, row.leaf, "reply"), row.reply);
    if (row.original) return key.open<Result>(label(row.payer, row.leaf, "original"), row.original);
    if (row.task && row.pos !== null && row.result) return openResult(key, owner, row.task, row.pos, row.result);
    return null;
}

// Signed task plans remain the authority if the relay did not finish its write.
export async function taskContract(
    db: MarketDb,
    vault: Vault,
    owner: string,
    row: Pick<HistoryRow, "task" | "pos" | "slug" | "key" | "price"> & {pay_to?: Hex},
) {
    if (!row.task || row.pos === null) return null;
    const task = await db.prepare("SELECT plan FROM market_tasks WHERE id=? AND owner=?").bind(row.task, owner).first<{plan: string}>();
    if (!task) return null;
    const plan = await vault.open<Plan>(tag(owner, row.task), task.plan);
    const item = parseListing(plan.items[row.pos % plan.items.length]?.listing);
    if (
        !item ||
        plan.id !== row.task ||
        row.pos >= plan.items.length * plan.runs ||
        (row.slug && item.slug !== row.slug) ||
        (row.key && item.key !== row.key) ||
        (row.pay_to && item.payTo !== getAddress(row.pay_to)) ||
        toTokenAmount(item.price) !== BigInt(row.price)
    )
        return null;
    return item;
}

type RequestRow = Omit<OpenRequest, keyof OutputTerms> & SaleProof & Pick<DeliveryRow, "endpoint" | "terms">;

/** The seller inbox is independent of the date window and latest-100 sales preview.
 * Apply ownership before LIMIT so a moved endpoint cannot crowd out valid requests. */
export async function requests(db: MarketDb, mine: Mine, selected?: string, tx?: Hex) {
    const endpoints = mine.shops
        .filter((s) => s.kind === "external" && s.status !== "suspended" && (!selected || s.slug === selected))
        .flatMap((s) =>
            s.items.filter((i) => i.state !== "suspended" && i.payTo && i.url).map((i) => [s.slug, i.key, getAddress(i.payTo!), i.url]),
        );
    if (!endpoints.length) return [];
    const {results} = await db
        .prepare(
            `SELECT a.slug, a.item AS key, a.price, a.created, a.tx, a.leaf, a.pay_to, a.payer,
        d.source, d.endpoint, d.terms, d.requested, d.revision,
        (SELECT reason FROM market_delivery_events e WHERE e.leaf=d.leaf AND e.action='request' ORDER BY e.revision DESC LIMIT 1) AS reason
        FROM market_deliveries d JOIN market_sales a ON a.leaf=d.leaf
        WHERE d.requested IS NOT NULL AND d.received IS NULL AND a.confirmed IS NOT NULL AND a.tx IS NOT NULL
        AND EXISTS (SELECT 1 FROM json_each(?) e WHERE json_extract(e.value,'$[0]')=a.slug AND json_extract(e.value,'$[1]')=a.item
          AND json_extract(e.value,'$[2]')=a.pay_to COLLATE NOCASE AND json_extract(e.value,'$[3]')=d.endpoint)
        ${tx ? "AND a.tx=?" : ""} ORDER BY d.requested LIMIT 100`,
        )
        .bind(JSON.stringify(endpoints), ...(tx ? [tx] : []))
        .all<RequestRow>();
    return results;
}

export async function sellerRequests(db: MarketDb, mine: Mine, selected?: string): Promise<OpenRequest[]> {
    return (await requests(db, mine, selected)).map(({slug, key, price, created, tx, requested, revision, source, terms, reason}) => ({
        slug,
        key,
        price,
        created,
        tx,
        requested,
        revision,
        source,
        reason,
        ...decodeTerms(terms),
    }));
}
