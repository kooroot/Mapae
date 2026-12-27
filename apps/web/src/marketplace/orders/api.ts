import {ownerPayerAccount} from "@mapae/delegation/account-bootstrap";
import {getAddress, isHash, type Hex} from "viem";
import {deployment} from "../../lib/chain-client";
import {body, error, json, object} from "../../lib/siwe-session";
import {ARCHIVE_BYTES, encodeTerms, decodeTerms} from "@mapae/shared/delivery";
import type {Mine} from "../contract";
import type {MarketDb} from "../passkey-api";
import {boundedJson, type Service} from "../service";
import {vault, type Vault} from "../tasks/vault";
import type {Result} from "../tasks/model";
import {
    canonicalReceipt,
    confirmation,
    matchSale,
    paymentLeaf,
    safeHeight,
    settlement,
    type ChainReader,
    type Settlement,
} from "./evidence";
import {confirmSale} from "../sales";
import {label} from "./archive";
import {unsafeReply} from "./reply";
import {accepts, inspectResult, type CheckedOrder, type OrderObservation, type OrderEvent, type Review} from "./model";
import {listOrders, loadOrder, pendingOrders, requests, storedResult, taskContract, unreportedStep, type StoredOrder} from "./store";

export type Orders = {db: MarketDb; taskKey: string; chain: ChainReader; service: Service; token?: string; now: number};
const notFound = () => error("not_found", 404);
const retry = () => error("order_changed", 409);

/** Version check and audit entry commit together. The losing writer leaves no event. */
async function commit(
    rt: Orders,
    row: {leaf: Hex; revision: number},
    action: OrderEvent["action"],
    reason: Review,
    write: ReturnType<MarketDb["prepare"]>,
) {
    const [change] = await rt.db.batch([
        write,
        rt.db
            .prepare(
                `INSERT INTO market_delivery_events(leaf,revision,action,at,reason)
            SELECT ?,?,?,?,? WHERE changes()=1`,
            )
            .bind(row.leaf, row.revision + 1, action, rt.now, reason),
    ]);
    return change?.meta.changes === 1 ? json({ok: true}) : retry();
}

async function ticket(rt: Orders, owner: string, row: StoredOrder): Promise<Result | null> {
    if (!rt.token || rt.token.length < 32) throw new Error("unavailable");
    const response = await rt.service.fetcher(rt.service.base + "/marketplace/ticket", {
        method: "POST",
        headers: {Authorization: "Bearer " + rt.token, "X-Mapae-Owner": owner, "Content-Type": "application/json"},
        body: JSON.stringify({tx: row.tx}),
        credentials: "omit",
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404) return null;
        throw new Error("unavailable");
    }
    const data = await boundedJson(response, 4096);
    if (!object(data) || !object(data.ticket)) return null;
    const result = {text: JSON.stringify({ticket: data.ticket})};
    return inspectResult(result, row, true) === "ticket" ? result : null;
}

async function inspect(key: Vault, owner: string, row: StoredOrder, proof: Settlement): Promise<CheckedOrder> {
    const {slug, price, tx, source, created, requested, replied, received, revision} = row;
    const hosted = row.tracked && !row.endpoint;
    const result: CheckedOrder = {
        slug,
        key: row.key,
        price,
        tx,
        source,
        created,
        requested,
        replied,
        received,
        revision,
        history: [],
        kind: hosted ? "hosted" : row.endpoint ? "external" : "unknown",
        ...decodeTerms(row.terms),
        check: "missing",
        proof: proof.state,
        http: row.http_status,
        responded: !!row.delivered,
        respondedAt: row.http_at,
        storage: "unknown",
        settledAt: proof.state === "matched" ? proof.receipt.settledAt : null,
    };
    if (proof.state !== "matched") return result;
    const payload = await storedResult(key, row, owner).catch(() => undefined);
    if (payload === undefined) return {...result, check: "unreadable", storage: "unreadable"};
    result.storage = payload?.truncated ? "partial" : payload?.text ? "full" : "none";
    result.check = inspectResult(payload, row, !!hosted, result, result.settledAt);
    if (confirmation(payload, proof.receipt, price).state === "mismatch") result.check = "mismatch";
    // Never display the wrong ticket or interpret seller-controlled HTML. A rejected
    // response is described by its reason, not promoted to a buyer's deliverable.
    if (payload?.text && accepts(result.check)) result.result = payload;
    return result;
}

/** The shop sees the same verdict, never a copy of the buyer's result, inputs, analysis or account. */
export async function inspectSale(db: MarketDb, mine: Mine, taskKey: string, chain: ChainReader, tx: Hex) {
    const sale = await db
        .prepare(
            `SELECT a.slug, a.item, a.pay_to, a.payer, d.endpoint, t.owner
        FROM market_sales a JOIN market_deliveries d ON d.leaf=a.leaf
        LEFT JOIN market_steps s ON s.leaf=a.leaf LEFT JOIN market_tasks t ON t.id=s.task
        WHERE a.tx=? AND a.confirmed IS NOT NULL`,
        )
        .bind(tx)
        .first<{slug: string; item: string; pay_to: Hex; payer: Hex; endpoint: string | null; owner: string | null}>();
    if (!sale) return notFound();
    const shop = mine.shops.find((s) => s.slug === sale.slug && s.status !== "suspended");
    const item = shop?.items.find((i) => i.key === sale.item && i.state !== "suspended");
    if (
        !shop ||
        !item ||
        (shop.kind === "external"
            ? item.url !== sale.endpoint || item.payTo !== sale.pay_to
            : sale.endpoint !== null || shop.payTo !== sale.pay_to)
    )
        return notFound();
    const owner = sale.owner ?? "";
    const row = await loadOrder(db, owner, sale.payer, tx);
    if (!row || !row.tracked || row.endpoint !== sale.endpoint) return notFound();
    const evidence = await settlement(row, chain, await safeHeight(chain));
    const {proof, settledAt, http, responded, respondedAt, storage, check, requested, replied, received} = await inspect(
        await vault(taskKey),
        owner,
        row,
        evidence,
    );
    return json({
        tx,
        proof,
        settledAt,
        http,
        responded,
        respondedAt,
        storage,
        check,
        requested,
        replied,
        received,
    } satisfies OrderObservation);
}

async function restoreTicket(rt: Orders, owner: string, key: Vault, row: StoredOrder) {
    const payload = await ticket(rt, owner, row);
    if (!payload) return error("ticket_unavailable", 404);
    const sealed = await key.seal(label(row.payer, row.leaf, "original"), payload);
    // Older orders can have a verified sale but no capture. Only the original shop
    // can establish the binding to an existing hosted ticket.
    const update = rt.db
        .prepare(
            `INSERT INTO market_deliveries(leaf,source,terms,original,revision) VALUES (?,?, '{"required":[]}',?,1)
        ON CONFLICT(leaf) DO UPDATE SET original=excluded.original,revision=revision+1
        WHERE revision=? AND endpoint IS NULL AND received IS NULL`,
        )
        .bind(row.leaf, row.source, sealed, row.revision);
    return commit(rt, row, "restore", "ticket", update);
}

async function paidStep(rt: Orders, key: Vault, owner: string, payer: Hex, tx: Hex): Promise<StoredOrder | null> {
    const step = await unreportedStep(rt.db, owner, payer, tx);
    if (!step) return null;
    const item = await taskContract(rt.db, key, owner, step);
    if (!item) return null;
    return {
        ...step,
        slug: item.slug,
        key: item.key,
        source: "task",
        state: "paid",
        tracked: 0,
        delivered: 0,
        revision: 0,
        http_status: null,
        http_at: null,
        endpoint: item.external ? item.url : null,
        terms: encodeTerms(item),
        received: null,
        requested: null,
        replied: null,
        original: null,
        reply: null,
    };
}

// Only a buyer's explicit action after an independent proof can complete a missing
// sales record. Never touch the task's state, permission, budget or execution.
async function attachStep(rt: Orders, owner: string, row: StoredOrder) {
    const {db} = rt;
    await db.batch([
        db
            .prepare(
                `INSERT OR IGNORE INTO market_sales(leaf,slug,item,price,pay_to,payer,created,tx,confirmed)
            SELECT s.leaf,?,?,s.price,s.pay_to,t.payer,?,s.tx,? FROM market_steps s JOIN market_tasks t ON t.id=s.task
            WHERE s.task=? AND s.pos=? AND s.leaf=? AND s.tx=? AND s.state='paid' AND t.owner=? AND t.payer=?
            ON CONFLICT(leaf) DO UPDATE SET tx=excluded.tx, confirmed=excluded.confirmed
            WHERE market_sales.tx IS NULL AND market_sales.payer=excluded.payer AND market_sales.pay_to=excluded.pay_to
                AND market_sales.price=excluded.price AND market_sales.slug=excluded.slug AND market_sales.item=excluded.item`,
            )
            .bind(row.slug, row.key, row.created, rt.now, row.task, row.pos, row.leaf, row.tx, owner, row.payer),
        db
            .prepare(
                `INSERT OR IGNORE INTO market_deliveries(leaf,source,endpoint,terms)
            SELECT leaf,'task',?,? FROM market_sales WHERE leaf=? AND payer=? AND tx=? AND confirmed IS NOT NULL`,
            )
            .bind(row.endpoint, row.terms, row.leaf, row.payer, row.tx),
    ]);
    return loadOrder(db, owner, row.payer, row.tx);
}

// An interrupted checkout may have closed the tab before the RPC node caught up.
// Only the authenticated payer's pending attempts are checked. Never follow a URL
// provided by the seller, trust a hash as proof or repeat a paid call.
async function reconcile(rt: Orders, payer: Hex) {
    const rows = await pendingOrders(rt.db, payer);
    if (!rows.length) return json({found: 0});
    const safe = await safeHeight(rt.chain);
    if (safe === null) return error("unavailable", 503);
    const results = await Promise.all(
        rows.map(async (sale) => {
            const receipt = await canonicalReceipt(rt.chain, sale.tx, safe).catch(() => null);
            if (receipt && matchSale(sale, receipt) && (await confirmSale(rt.db, receipt, rt.now))) return true;
            await rt.db
                .prepare("UPDATE market_deliveries SET checked_at=? WHERE leaf=? AND reported_tx=?")
                .bind(rt.now, sale.leaf, sale.tx)
                .run();
            return false;
        }),
    );
    return json({found: results.filter(Boolean).length});
}

/** A hash can recover a missing index entry, never create an order from an arbitrary transfer. */
async function locate(rt: Orders, key: Vault, owner: string, payer: Hex, tx: Hex) {
    const height = await safeHeight(rt.chain);
    if (height === null) return error("unavailable", 503);
    const receipt = await canonicalReceipt(rt.chain, tx, height).catch(() => null);
    if (!receipt) return retry();
    if (!paymentLeaf(receipt.logs, payer)) return notFound();
    await confirmSale(rt.db, receipt, rt.now);
    const hash = receipt.transactionHash;
    const row = (await loadOrder(rt.db, owner, payer, hash)) ?? (await paidStep(rt, key, owner, payer, hash));
    if (!row || !matchSale(row, receipt) || receipt.blockNumber < BigInt(row.block_start ?? 0)) return notFound();
    return json({tx: hash});
}

export async function buyerOrders(request: Request, rt: Orders, owner: string): Promise<Response> {
    const input = await body(request, 512);
    if (!object(input)) return error("invalid_request", 400);
    const {action, tx, revision, page} = input;
    const {address: payer} = await ownerPayerAccount(deployment.environment, getAddress(owner));
    if (action === "reconcile" && Object.keys(input).length === 1) return reconcile(rt, payer);
    const key = await vault(rt.taskKey);
    if (
        action === "list" &&
        Object.keys(input).length === 2 &&
        typeof page === "number" &&
        Number.isInteger(page) &&
        page >= 0 &&
        page <= 5000
    )
        return json(await listOrders(rt.db, key, owner, payer, page));
    if (action === "locate" && Object.keys(input).length === 2 && typeof tx === "string" && isHash(tx))
        return locate(rt, key, owner, payer, tx);
    if (
        typeof tx !== "string" ||
        !isHash(tx) ||
        (action !== "read" && action !== "restore" && action !== "request" && action !== "receive") ||
        (action === "read" ? Object.keys(input).length !== 2 : Object.keys(input).length !== 3 || !Number.isSafeInteger(revision))
    )
        return error("invalid_request", 400);

    const indexed = await loadOrder(rt.db, owner, payer, tx);
    let row = indexed ?? (await paidStep(rt, key, owner, payer, tx));
    if (!row) return notFound();
    const proof = await settlement(row, rt.chain, await safeHeight(rt.chain));
    if (proof.state === "matched" && !row.tracked && row.task) {
        if (indexed) {
            const item = await taskContract(rt.db, key, owner, row);
            if (!item) return notFound();
            row.endpoint = item.external ? item.url : null;
            row.terms = encodeTerms(item);
        }
        row.tracked = 1;
        if (action !== "read") {
            if (revision !== 0 || (action === "restore" && row.endpoint) || (action === "request" && !row.endpoint)) return retry();
            const bound = await attachStep(rt, owner, row);
            if (!bound || !bound.tracked || bound.leaf !== row.leaf || bound.endpoint !== row.endpoint || bound.terms !== row.terms)
                return retry();
            row = bound;
        }
    }
    const checked = await inspect(key, owner, row, proof);
    if (action === "read") {
        if (proof.state === "matched" && row.revision > 0)
            checked.history = (
                await rt.db
                    .prepare(
                        "SELECT revision,action,at,reason FROM market_delivery_events WHERE leaf=? AND revision<=? ORDER BY revision DESC LIMIT 12",
                    )
                    .bind(row.leaf, row.revision)
                    .all<OrderEvent>()
            ).results;
        return json(checked);
    }
    if (proof.state !== "matched" || row.revision !== revision || row.received !== null) return retry();
    if (action === "restore") {
        if (row.endpoint || checked.check === "ticket") return retry();
        return restoreTicket(rt, owner, key, row);
    }
    if (action === "request" && (!row.endpoint || row.requested !== null || checked.check === "untimed")) return retry();
    if (action === "receive" && (!row.tracked || !checked.result || !accepts(checked.check))) return retry();
    const change = action === "receive" ? "received=?, requested=NULL" : "requested=?";
    const write = rt.db
        .prepare(
            `UPDATE market_deliveries SET ${change}, revision=revision+1
        WHERE leaf=? AND revision=? AND received IS NULL`,
        )
        .bind(rt.now, row.leaf, revision);
    return commit(rt, row, action, checked.check, write);
}

/** A reply contains only an already prepared result. No external fetch, client-supplied URL,
 * signature, buyer identity or replay of the original handler is accepted. */
export async function replyOrder(request: Request, rt: Orders, mine: Mine): Promise<Response> {
    const input = await body(request, ARCHIVE_BYTES * 2 + 512);
    if (
        !object(input) ||
        Object.keys(input).length !== 3 ||
        typeof input.tx !== "string" ||
        !isHash(input.tx) ||
        !Number.isSafeInteger(input.revision) ||
        typeof input.text !== "string" ||
        new TextEncoder().encode(input.text).length > ARCHIVE_BYTES ||
        unsafeReply(input.text, input.tx)
    )
        return error("invalid_request", 400);
    const row = (await requests(rt.db, mine, undefined, input.tx))[0];
    if (!row) return notFound();
    if (input.revision !== row.revision) return retry();
    const result: Result = {text: input.text, truncated: false};
    const proof = await settlement({...row, state: "paid", block_start: null}, rt.chain, await safeHeight(rt.chain));
    if (proof.state !== "matched") return retry();
    const check = inspectResult(result, row, false, decodeTerms(row.terms), proof.receipt.settledAt);
    if (check === "untimed") return retry();
    if (!accepts(check) || confirmation(result, proof.receipt, row.price).state === "mismatch") return error("invalid_result", 400);
    const sealed = await (await vault(rt.taskKey)).seal(label(row.payer, row.leaf, "reply"), result);
    const write = rt.db
        .prepare(
            `UPDATE market_deliveries SET requested=NULL, reply=?, replied=?, revision=revision+1
        WHERE leaf=? AND requested IS NOT NULL AND received IS NULL AND revision=?`,
        )
        .bind(sealed, rt.now, row.leaf, row.revision);
    return commit(rt, row, "reply", check, write);
}
