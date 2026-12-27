import {Database} from "bun:sqlite";
import {statSync} from "node:fs";
import {isHash, createPublicClient} from "viem";
import {giwaSepolia, giwaServiceHttp} from "../../packages/shared/src/chain";
import {MAX_PENDING_IDENTIFIERS, SCHEMA_VERSION} from "../../packages/store/src/index";
import {isReleaseCheckShop} from "../../packages/shared/src/marketplace";

type Order = {payment_intent_id: string; tx_hash: string | null; payer: string; amount_base: string; seller_slug: string};
type Intent = Omit<Order, "seller_slug" | "tx_hash"> & {
    tx_hash: string; pay_to: string; created_at: number; terminal_event_id: number | null; outcome: string | null;
};
type ShopCounts = {registered: number; listed: number; withMatchedPayment: number};
type Issue = {code: string; intent: string; transaction: string; chain?: string};
const GRACE = 300_000;
const JOURNAL = `SELECT i.payment_intent_id, i.tx_hash, i.payer, i.pay_to, i.amount_base, i.created_at,
    i.terminal_event_id, e.outcome FROM settlement_intents i LEFT JOIN settlement_events e ON e.id=i.terminal_event_id`;
const ORDERS = "SELECT payment_intent_id, tx_hash, payer, amount_base, seller_slug FROM orders";

function agrees(order: Order, intent: Intent | null): boolean {
    return intent?.outcome === "settled" && intent.tx_hash === order.tx_hash
        && intent.payer.toLowerCase() === order.payer.toLowerCase() && intent.amount_base === order.amount_base;
}

/** Registered storefronts and their current endpoints. A payee shared by two
 * shops does not identify either. The journal does not contain a resource URL. */
function directory(seller: Database) {
    const available = seller.query("SELECT 1 FROM sqlite_schema WHERE name='marketplace_shops'").get();
    const registered = new Map<string, {kind: string; owner: string; visible: boolean}>();
    const internal = new Set<string>();
    const hosted = new Set<string>();
    for (const row of seller.query<{pay_to: string; internal: number}, []>("SELECT pay_to, internal FROM sellers WHERE kind='hosted'").iterate()) {
        hosted.add(row.pay_to.toLowerCase());
        if (row.internal) internal.add(row.pay_to.toLowerCase());
    }
    const endpoints = new Map<string, {slug: string; created: number}[]>();
    if (available) {
        type Row = {slug: string; kind: string; owner: string; visible: number; pay_to: string | null; price_base: string; created_at: number};
        const rows = seller.query<Row, []>(`SELECT s.slug, s.kind, m.owner, e.pay_to, i.price_base, i.created_at,
            m.status = 'listed' AND i.key IS NOT NULL AND COALESCE(x.listed, 1) = 1 AND COALESCE(x.suspended, 0) = 0 AS visible
            FROM marketplace_shops m JOIN sellers s ON s.slug = m.slug
            LEFT JOIN items i ON i.seller_slug = m.slug
            LEFT JOIN marketplace_items x ON x.slug = m.slug AND x.key = i.key
            LEFT JOIN marketplace_external_items e ON e.slug = m.slug AND e.key = i.key
            WHERE s.internal = 0`);
        for (const row of rows.iterate()) {
            if (isReleaseCheckShop(row.slug)) continue;
            registered.set(row.slug, {kind: row.kind, owner: row.owner.toLowerCase(),
                visible: !!row.visible || !!registered.get(row.slug)?.visible});
            if (row.kind !== "external" || !row.pay_to) continue;
            const key = `${row.pay_to.toLowerCase()}/${row.price_base}`;
            const items = endpoints.get(key) ?? [];
            items.push({slug: row.slug, created: row.created_at});
            endpoints.set(key, items);
        }
    }
    const paid = new Set<string>();
    function payment(slug: string, intent: Intent) {
        const shop = registered.get(slug), payer = intent.payer.toLowerCase();
        if (shop?.visible && payer !== shop.owner && payer !== intent.pay_to.toLowerCase() && !internal.has(payer)) paid.add(slug);
    }
    const binding = seller.query("SELECT 1 FROM payment_identifiers WHERE payment_intent_id = ? LIMIT 1");
    function classify(intent: Intent) {
        if (binding.get(intent.payment_intent_id)) return "hosted";
        const address = intent.pay_to.toLowerCase();
        const candidates = new Set((endpoints.get(`${address}/${intent.amount_base}`) ?? [])
            .filter(item => item.created <= intent.created_at).map(item => item.slug));
        if (hosted.has(address)) return candidates.size ? "unknown" : "hosted";
        if (candidates.size !== 1) return "unknown";
        payment(candidates.values().next().value!, intent);
        return "externalMatch";
    }
    function funnel(kind: string) {
        const shops = [...registered].filter(([, shop]) => shop.kind === kind);
        return {registered: shops.length, listed: shops.filter(([, shop]) => shop.visible).length,
            withMatchedPayment: shops.filter(([slug]) => paid.has(slug)).length};
    }
    return {classify, payment, totals: () => ({hosted: funnel("hosted"), external: funnel("external")})};
}

/** Read-only. The default is a full audit. An hourly scan always includes
 * open intents and bindings, plus orders and terminal events in its window. */
export async function reconcile(sellerFile: string, facilitatorFile: string, now = Date.now(),
    receipt?: (hash: string) => Promise<string>, profileFile?: string, sinceMs?: number) {
    const a = statSync(sellerFile, {bigint: true}), b = statSync(facilitatorFile, {bigint: true});
    if (a.dev === b.dev && a.ino === b.ino) throw new Error("Reconciliation requires separate seller and facilitator files");
    const seller = new Database(sellerFile, {readonly: true});
    let facilitator: Database | undefined;
    const issues: Issue[] = [];
    const sources = {hosted: 0, externalMatch: 0, unknown: 0};
    const bindings = {count: 0, oldestAt: null as number | null, pending: 0, noJournal: 0, settled: 0, other: 0};
    let orders = 0, intents = 0;
    let shops: {hosted: ShopCounts; external: ShopCounts} | undefined;
    try {
        facilitator = new Database(facilitatorFile, {readonly: true});
        seller.exec("BEGIN");
        facilitator.exec("BEGIN");
        for (const db of [seller, facilitator]) {
            if (db.query<{user_version: number}, []>("PRAGMA user_version").get()?.user_version !== SCHEMA_VERSION) {
                throw new Error("Unexpected service database version");
            }
        }
        if (facilitator.query("SELECT 1 FROM sqlite_schema WHERE name='marketplace_shops'").get()) {
            throw new Error("Check the order of the seller and facilitator files");
        }
        const catalog = directory(seller);
        const byIntent = facilitator.query<Intent, [string]>(`${JOURNAL} WHERE i.payment_intent_id = ?`);
        const byOrder = seller.query<Order, [string]>(`${ORDERS} WHERE payment_intent_id = ?`);
        for (const order of seller.query<Order, [number]>(`${ORDERS} WHERE created_at >= ?`).iterate(sinceMs ?? 0)) {
            orders++;
            const intent = byIntent.get(order.payment_intent_id);
            if (!agrees(order, intent)) issues.push({code: "order_settlement_mismatch", intent: order.payment_intent_id, transaction: order.tx_hash ?? ""});
            else if (intent) catalog.payment(order.seller_slug, intent);
        }
        // An old intent can finalize today. Select by terminal time, never just creation time.
        const journal = sinceMs === undefined ? facilitator.query<Intent, []>(JOURNAL).iterate()
            : facilitator.query<Intent, [number]>(`${JOURNAL} WHERE i.terminal_event_id IS NULL
                UNION ALL ${JOURNAL} WHERE i.terminal_event_id IN (SELECT id FROM settlement_events WHERE at >= ?)`).iterate(sinceMs);
        for (const intent of journal) {
            intents++;
            const id = intent.payment_intent_id;
            if (intent.terminal_event_id === null && now - intent.created_at > GRACE) {
                issues.push({code: "pending_over_5m", intent: id, transaction: intent.tx_hash});
            }
            if (intent.outcome !== "settled") continue;
            const order = byOrder.get(id);
            const source = order ? "hosted" : catalog.classify(intent);
            sources[source]++;
            if (!order && source !== "externalMatch") issues.push({
                code: source === "hosted" ? "settled_without_order" : "settlement_source_unknown",
                intent: id, transaction: intent.tx_hash,
            });
        }
        for (const row of seller.query<{payment_intent_id: string; bound_at: number}, []>(
            "SELECT payment_intent_id, bound_at FROM payment_identifiers WHERE settled_at IS NULL").iterate()) {
            bindings.count++;
            bindings.oldestAt = Math.min(bindings.oldestAt ?? row.bound_at, row.bound_at);
            const intent = byIntent.get(row.payment_intent_id);
            if (!intent) bindings.noJournal++;
            else if (intent.terminal_event_id === null) bindings.pending++;
            else if (intent.outcome === "settled") bindings.settled++;
            else bindings.other++;
        }
        if (profileFile) {
            const profiles = new Database(profileFile, {readonly: true});
            try {
                const checkouts = profiles.query<{intent: string; admitted: number; updated_at: number}, []>("SELECT intent, admitted, updated_at FROM arcade_checkouts");
                for (const checkout of checkouts.iterate()) {
                    const order = byOrder.get(checkout.intent);
                    if (!checkout.admitted && now - checkout.updated_at > GRACE) issues.push({code: order ? "paid_ticket_waiting_admission" : "checkout_unresolved", intent: checkout.intent, transaction: order?.tx_hash ?? ""});
                    if (checkout.admitted && !order) issues.push({code: "admission_without_seller_order", intent: checkout.intent, transaction: ""});
                }
            } finally {profiles.close();}
        }
        if (sinceMs === undefined) shops = catalog.totals();
    } finally {seller.close(); facilitator?.close();}
    // Don't hold a read snapshot open while waiting for the RPC.
    if (receipt) for (const issue of issues) {
        if (!issue.transaction || !["settled_without_order", "settlement_source_unknown", "pending_over_5m"].includes(issue.code)) continue;
        try {issue.chain = await receipt(issue.transaction);} catch {issue.chain = "unresolved";}
    }
    const oldestMs = bindings.oldestAt === null ? 0 : Math.max(0, now - bindings.oldestAt);
    const bindingsOk = bindings.count < MAX_PENDING_IDENTIFIERS && oldestMs <= GRACE;
    return {ok: issues.length === 0 && bindingsOk, profilesChecked: !!profileFile, at: new Date(now).toISOString(),
        sinceMs: sinceMs ?? null, orders, intents, sources, shops, bindings: {...bindings, oldestMs, ok: bindingsOk}, issues};
}

if (import.meta.main) {
    const [seller, facilitator, ...flags] = process.argv.slice(2);
    const chain = flags.includes("--chain"), profileAt = flags.indexOf("--profiles"), profileFile = profileAt < 0 ? undefined : flags[profileAt + 1];
    try {
        if (!seller || !facilitator || (profileAt >= 0 && !profileFile) || flags.some((f, i) => f !== "--chain" && f !== "--profiles" && (profileAt < 0 || i !== profileAt + 1))) throw new Error("usage");
        const client = chain ? createPublicClient({chain: giwaSepolia, transport: giwaServiceHttp(process.env.GIWA_SEPOLIA_RPC_URL, {timeout: 10_000, retryCount: 0})}) : null;
        const receipt = async (hash: string) => {if (!client || !isHash(hash)) throw new Error("Invalid hash"); return (await client.getTransactionReceipt({hash})).status;};
        const result = await reconcile(seller, facilitator, Date.now(), chain ? receipt : undefined, profileFile);
        console.log(JSON.stringify(result, null, 2)); process.exitCode = result.ok ? 0 : 1;
    } catch {console.error("Read-only reconciliation failed. Usage: bun scripts/ops/reconcile.ts SELLER_DB FACILITATOR_DB [--chain] [--profiles D1_EXPORT_SQLITE]"); process.exitCode = 1;}
}
