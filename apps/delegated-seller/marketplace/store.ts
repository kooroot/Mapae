import {Database} from "bun:sqlite";
import {RELEASE_CHECK_PREFIX} from "@mapae/shared/marketplace";
import type {Address} from "viem";
import {LIMITS, MarketplaceError, type ExternalEndpoint} from "./validation";

/**
 * What the main schema lacks for a marketplace: who registered a shop and whether it is
 * listed, per-item state, and the operator's two switches.
 *
 * Side tables in the shop's own sqlite file, on a connection of their own, created with
 * IF NOT EXISTS — the way `outings/store.ts` does it. `@mapae/store` refuses a file of
 * another schema version and does not migrate, so a column added there would cost the
 * live shop its orders and tickets. A shop's and an item's content stays in `sellers`
 * and `items`, where the shop routes read it through `@mapae/store` as before.
 *
 * Marketplace writes to those two tables are made here rather than through
 * `store.sellers.upsert` / `store.items.upsert`, for two reasons. `sellers.upsert`
 * overwrites `pay_to` on conflict, so a registration built on it could redirect a
 * seeded shop's payee; the INSERT below has no conflict clause and cannot touch a row
 * that exists. And each write has to land with its ownership check, quota count and
 * side-table row in one transaction, which two connections cannot give.
 *
 * Every read is a query against the file, so what the operator CLI commits from another
 * process is what the next request sees — no restart, no cache to invalidate.
 */

export type ShopStatus = "listed" | "pending" | "suspended";
export type ItemState = "listed" | "delisted" | "suspended";
export type Registration = "open" | "closed";
export type Review = "off" | "on";
export type ShopKind = "hosted" | "external";
export interface Settings {
    registration: Registration;
    review: Review;
}

export interface ShopRecord {
    slug: string;
    name: string;
    /** A hosted shop's payee. An external shop is paid per item; this is its first endpoint's payee. */
    payTo: string;
    kind: ShopKind;
    /** The seller's own server, for an external shop; null for a hosted one. */
    origin: string | null;
    status: ShopStatus;
    createdAt: number;
}
export interface ItemRecord {
    key: string;
    name: string;
    description: string;
    priceBase: bigint;
    state: ItemState;
    /** An external item's resource and payee; both null for a hosted item. */
    url: string | null;
    payTo: string | null;
}
export interface ListedShop {
    slug: string;
    name: string;
    kind: ShopKind;
    official: boolean;
    items: number;
}
/** A listed item of a listed external shop: what a buyer checks before paying another origin. */
export interface ExternalListing {
    shop: {slug: string; name: string};
    item: {key: string; name: string};
    priceBase: bigint;
    payTo: string;
    url: string;
}
export interface PendingShop extends ShopRecord {
    owner: string;
}
export interface RegisteredShop {
    slug: string;
    kind: ShopKind;
    origin: string | null;
    status: ShopStatus;
    owner: string;
    items: number;
    orders: number;
}

type ShopRow = {slug: string; name: string; pay_to: string; kind: ShopKind; base_url: string | null; status: ShopStatus; created_at: number};
type ItemRow = {key: string; name: string; description: string; price_base: string; state: ItemState; url: string | null; pay_to: string | null};

const toShop = (row: ShopRow): ShopRecord =>
    ({slug: row.slug, name: row.name, payTo: row.pay_to, kind: row.kind, origin: row.base_url, status: row.status, createdAt: row.created_at});
const toItem = (row: ItemRow): ItemRecord =>
    ({key: row.key, name: row.name, description: row.description, priceBase: BigInt(row.price_base), state: row.state, url: row.url, payTo: row.pay_to});

const SHOP_COLUMNS = "s.slug, s.name, s.pay_to, s.kind, s.base_url, m.status, s.created_at";
/**
 * An item's state is two facts kept apart: whether its owner lists it, and whether the
 * operator suspended it. One column would have a suspension overwrite the owner's choice,
 * and a restore put an item its owner had withdrawn back on sale.
 */
const ITEM_STATE = "CASE WHEN x.suspended THEN 'suspended' WHEN x.listed = 0 THEN 'delisted' ELSE 'listed' END";
const ITEM_HIDDEN = "(x.listed = 0 OR x.suspended = 1)";
const ITEM_SELECT = `SELECT i.key, i.name, i.description, i.price_base, ${ITEM_STATE} AS state, e.url, e.pay_to
    FROM items i LEFT JOIN marketplace_items x ON x.slug = i.seller_slug AND x.key = i.key
    LEFT JOIN marketplace_external_items e ON e.slug = i.seller_slug AND e.key = i.key`;

/**
 * What the public list sorts on. A shop with no marketplace row is one the operator
 * seeded: listed, and official. `rank` puts official shops in seed order and registered
 * ones newest first under one ascending sort, which is what lets the cursor be a single
 * row-value comparison.
 */
const SORT_KEY = "m.slug IS NOT NULL, CASE WHEN m.slug IS NULL THEN s.created_at ELSE -s.created_at END, s.slug";
const listedItems = (slug: string) => `FROM items i WHERE i.seller_slug = ${slug} AND NOT EXISTS (
    SELECT 1 FROM marketplace_items x WHERE x.slug = i.seller_slug AND x.key = i.key AND ${ITEM_HIDDEN})`;

export class MarketplaceStore {
    readonly db: Database;

    /** `path` is the file `openStore` already created; this never creates one. */
    constructor(path: string) {
        this.db = new Database(path, {readwrite: true, strict: true});
        this.db.exec(`PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;
            CREATE TABLE IF NOT EXISTS marketplace_shops(
                slug TEXT PRIMARY KEY REFERENCES sellers(slug),
                owner TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('listed','pending','suspended')),
                created_at INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS marketplace_shops_owner ON marketplace_shops(owner);
            CREATE TABLE IF NOT EXISTS marketplace_items(
                slug TEXT NOT NULL, key TEXT NOT NULL,
                listed INTEGER NOT NULL CHECK (listed IN (0, 1)),
                suspended INTEGER NOT NULL CHECK (suspended IN (0, 1)),
                PRIMARY KEY (slug, key));
            CREATE TABLE IF NOT EXISTS marketplace_external_items(
                slug TEXT NOT NULL, key TEXT NOT NULL,
                url TEXT NOT NULL, pay_to TEXT NOT NULL,
                PRIMARY KEY (slug, key));
            CREATE INDEX IF NOT EXISTS marketplace_external_items_url ON marketplace_external_items(url);
            CREATE INDEX IF NOT EXISTS marketplace_paid_ticket ON orders(tx_hash COLLATE NOCASE) WHERE tx_hash IS NOT NULL;
            CREATE TABLE IF NOT EXISTS marketplace_settings(
                name TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    }

    close(): void {
        this.db.close();
    }

    /** A public hash does not grant access. Match exactly one original order of the
     * authenticated owner's smart account, even if today's listing or price has changed. */
    purchasedTicket(payer: Address, tx: string) {
        type Row = {slug: string; item: string; ticket: string; amount: string; payer: string; created: number; status: string};
        const rows = this.db.query<Row, [string]>(
            `SELECT seller_slug AS slug, item_key AS item, ticket, amount_base AS amount, payer, created_at AS created, status
             FROM orders WHERE tx_hash = ? COLLATE NOCASE LIMIT 2`,
        ).all(tx);
        const row = rows[0];
        if (rows.length !== 1 || !row || row.status !== "paid" || row.slug === "mapae-arcade" || row.payer.toLowerCase() !== payer.toLowerCase())
            throw new MarketplaceError("not_found");
        return row;
    }

    // ── Settings ────────────────────────────────────────────────────────────────────

    /** Both switches ship off: an absent row is open registration and no review. */
    settings(): Settings {
        const rows = this.db.query<{name: string; value: string}, []>("SELECT name, value FROM marketplace_settings").all();
        const value = (name: string) => rows.find((row) => row.name === name)?.value;
        return {
            registration: value("registration") === "closed" ? "closed" : "open",
            review: value("review") === "on" ? "on" : "off",
        };
    }

    set(name: "registration", value: Registration): void;
    set(name: "review", value: Review): void;
    set(name: string, value: string): void {
        this.db.query("INSERT INTO marketplace_settings VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value").run(name, value);
    }

    // ── What the shop routes ask ────────────────────────────────────────────────────

    /** `null` is a shop nobody registered here — a seeded one, or none at all. */
    shopStatus(slug: string): ShopStatus | null {
        return this.db.query<{status: ShopStatus}, [string]>("SELECT status FROM marketplace_shops WHERE slug = ?").get(slug)?.status ?? null;
    }

    itemState(slug: string, key: string): ItemState {
        return this.db.query<{state: ItemState}, [string, string]>(`SELECT ${ITEM_STATE} AS state FROM marketplace_items x WHERE slug = ? AND key = ?`).get(slug, key)?.state ?? "listed";
    }

    /** Keys of the shop's items that are delisted or suspended. */
    hiddenItems(slug: string): Set<string> {
        return new Set(this.db.query<{key: string}, [string]>(`SELECT key FROM marketplace_items x WHERE slug = ? AND ${ITEM_HIDDEN}`).all(slug).map((row) => row.key));
    }

    /** A listed external shop's listed items, in the order its server published them first. */
    externalItems(slug: string): ItemRecord[] {
        return this.db.query<ItemRow, [string]>(`${ITEM_SELECT} WHERE i.seller_slug = ? AND e.key IS NOT NULL AND NOT COALESCE(${ITEM_HIDDEN}, 0) ORDER BY i.id`).all(slug).map(toItem);
    }

    /**
     * The listed item of a listed external shop whose URL is exactly `url`, or null. An
     * indexed lookup, because anyone may ask and a buyer asks before every payment.
     */
    listing(url: string): ExternalListing | null {
        const row = this.db.query<{slug: string; shop: string; key: string; name: string; price_base: string; pay_to: string; url: string}, [string]>(
            `SELECT s.slug, s.name AS shop, i.key, i.name, i.price_base, e.pay_to, e.url
             FROM marketplace_external_items e
                JOIN sellers s ON s.slug = e.slug
                JOIN marketplace_shops m ON m.slug = e.slug AND m.status = 'listed'
                JOIN items i ON i.seller_slug = e.slug AND i.key = e.key
                JOIN marketplace_items x ON x.slug = e.slug AND x.key = e.key AND NOT ${ITEM_HIDDEN}
             WHERE e.url = ?`).get(url);
        return row && {shop: {slug: row.slug, name: row.shop}, item: {key: row.key, name: row.name}, priceBase: BigInt(row.price_base), payTo: row.pay_to, url: row.url};
    }

    // ── Public list ─────────────────────────────────────────────────────────────────

    /**
     * A cursor naming a slug that is no seller compares against nothing and ends the list.
     *
     * Anyone may call this, on the event loop that also settles payments, so it is kept
     * to what a page needs: the filter stops at a shop's first listed item, and items are
     * counted for the hundred shops answered rather than for every shop in the registry.
     */
    list(after: string | null, limit: number): {shops: ListedShop[]; next: string | null} {
        return this.db.transaction(() => {
            // An external seller is listed only when it registered here: one written by a
            // seed has no owner on record and no payee per item to answer a buyer with.
            const rows = this.db.query<{slug: string; name: string; kind: ShopKind; official: number}, [string | null, number, string]>(
                `SELECT s.slug, s.name, s.kind, m.slug IS NULL AS official FROM sellers s LEFT JOIN marketplace_shops m ON m.slug = s.slug
                 WHERE (s.kind = 'hosted' OR m.slug IS NOT NULL) AND s.slug <> 'mapae-arcade' AND s.slug NOT GLOB ?3
                    AND COALESCE(m.status, 'listed') = 'listed'
                    AND EXISTS (SELECT 1 ${listedItems("s.slug")})
                    AND (?1 IS NULL OR (${SORT_KEY}) > (SELECT ${SORT_KEY} FROM sellers s LEFT JOIN marketplace_shops m ON m.slug = s.slug WHERE s.slug = ?1))
                 ORDER BY ${SORT_KEY} LIMIT ?2`).all(after, limit + 1, `${RELEASE_CHECK_PREFIX}*`);
            const page = rows.slice(0, limit);
            const count = this.db.query<{n: number}, [string]>(`SELECT COUNT(*) n ${listedItems("?1")}`);
            return {
                shops: page.map((row) => ({slug: row.slug, name: row.name, kind: row.kind, official: row.official === 1, items: count.get(row.slug)!.n})),
                next: rows.length > limit ? page[page.length - 1]!.slug : null,
            };
        })();
    }

    // ── Owner ───────────────────────────────────────────────────────────────────────

    private shop(slug: string): ShopRecord {
        const row = this.db.query<ShopRow, [string]>(
            `SELECT ${SHOP_COLUMNS} FROM marketplace_shops m JOIN sellers s ON s.slug = m.slug WHERE m.slug = ?`).get(slug);
        if (!row) throw new MarketplaceError("not_found");
        return toShop(row);
    }

    private item(slug: string, key: string): ItemRecord {
        const row = this.db.query<ItemRow, [string, string]>(`${ITEM_SELECT} WHERE i.seller_slug = ? AND i.key = ?`).get(slug, key);
        if (!row) throw new MarketplaceError("not_found");
        return toItem(row);
    }

    /**
     * May `owner` edit this shop as one of `kind`. A seeded shop has no owner here, so it
     * is forbidden to everyone; a suspended one is the operator's until restored. The kind
     * is part of the question: a hosted shop's name, payee and items are typed by its
     * owner, an external shop's are read from its server, and neither route may write the
     * other's — a hosted shop that became external would strand its tickets.
     */
    assertEditable(owner: Address, slug: string, kind: ShopKind = "hosted"): void {
        const row = this.db.query<{owner: string | null; status: ShopStatus | null; kind: ShopKind}, [string]>(
            "SELECT m.owner, m.status, s.kind FROM sellers s LEFT JOIN marketplace_shops m ON m.slug = s.slug WHERE s.slug = ?").get(slug);
        if (!row) throw new MarketplaceError("not_found");
        if (row.owner !== owner.toLowerCase() || row.kind !== kind) throw new MarketplaceError("forbidden");
        if (row.status === "suspended") throw new MarketplaceError("suspended");
    }

    exists(slug: string): boolean {
        return this.db.query("SELECT 1 FROM sellers WHERE slug = ?").get(slug) !== null;
    }

    mine(owner: Address): Array<ShopRecord & {items: ItemRecord[]}> {
        const shops = this.db.query<ShopRow, [string]>(
            `SELECT ${SHOP_COLUMNS} FROM marketplace_shops m JOIN sellers s ON s.slug = m.slug WHERE m.owner = ? ORDER BY s.created_at, s.slug`).all(owner.toLowerCase());
        const items = this.db.query<ItemRow, [string]>(`${ITEM_SELECT} WHERE i.seller_slug = ? ORDER BY i.id`);
        return shops.map((row) => ({...toShop(row), items: items.all(row.slug).map(toItem)}));
    }

    /** The gate every new shop passes, of either kind, inside its own transaction: the status it starts with. */
    private admit(owner: Address): ShopStatus {
        const settings = this.settings();
        if (settings.registration === "closed") throw new MarketplaceError("registration_closed");
        const count = (sql: string, ...args: string[]) => this.db.query<{n: number}, string[]>(sql).get(...args)!.n;
        // Suspended shops count: a suspension must not hand its owner a fresh slot. The
        // operator's `remove` is what gives a slot, and a slug, back.
        if (count("SELECT COUNT(*) n FROM marketplace_shops WHERE owner = ?", owner.toLowerCase()) >= LIMITS.shops ||
            count("SELECT COUNT(*) n FROM marketplace_shops") >= LIMITS.registeredShops) throw new MarketplaceError("quota");
        return settings.review === "on" ? "pending" : "listed";
    }

    createShop(owner: Address, input: {slug: string; name: string; payTo: Address}, now: number): ShopRecord {
        return this.db.transaction(() => {
            const status = this.admit(owner);
            if (this.exists(input.slug)) throw new MarketplaceError("slug_taken");
            // No conflict clause, on purpose: an existing seller row makes this throw, never change.
            this.db.query("INSERT INTO sellers (slug, kind, name, pay_to, internal, created_at) VALUES (?, 'hosted', ?, ?, 0, ?)")
                .run(input.slug, input.name, input.payTo, now);
            this.db.query("INSERT INTO marketplace_shops VALUES (?, ?, ?, ?)").run(input.slug, owner.toLowerCase(), status, now);
            return this.shop(input.slug);
        }).immediate();
    }

    /**
     * Register an external shop, or replace the listing of one the caller owns, from what
     * its server publishes. Endpoints present become listed items; items no longer
     * published are withdrawn exactly as an owner's delisting is, so an operator's
     * suspension of an item survives its leaving and its coming back.
     */
    putExternal(owner: Address, slug: string, input: {name: string; origin: string; endpoints: ExternalEndpoint[]}, now: number): {created: boolean; shop: ShopRecord} {
        return this.db.transaction(() => {
            const created = !this.exists(slug);
            const status = created ? this.admit(owner) : null;
            if (!created) this.assertEditable(owner, slug, "external");
            // One origin, one shop: a second listing of the same server would let its
            // owner outlive a suspension, and give two shops one item URL.
            if (this.db.query("SELECT 1 FROM sellers WHERE kind = 'external' AND base_url = ? AND slug <> ?").get(input.origin, slug)) {
                throw new MarketplaceError("origin_taken");
            }
            const payTo = input.endpoints[0]!.payTo;
            if (status !== null) {
                // No conflict clause, as in `createShop`: an existing seller row makes this throw.
                this.db.query("INSERT INTO sellers (slug, kind, name, pay_to, base_url, internal, created_at) VALUES (?, 'external', ?, ?, ?, 0, ?)")
                    .run(slug, input.name, payTo, input.origin, now);
                this.db.query("INSERT INTO marketplace_shops VALUES (?, ?, ?, ?)").run(slug, owner.toLowerCase(), status, now);
            } else {
                this.db.query("UPDATE sellers SET name = ?, pay_to = ?, base_url = ? WHERE slug = ?").run(input.name, payTo, input.origin, slug);
                this.db.query("UPDATE marketplace_items SET listed = 0 WHERE slug = ?").run(slug);
            }
            const item = this.db.query(`INSERT INTO items (seller_slug, key, name, description, price_base, resource_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (seller_slug, key) DO UPDATE SET name = excluded.name, description = excluded.description, price_base = excluded.price_base, resource_url = excluded.resource_url`);
            const listing = this.db.query("INSERT INTO marketplace_items VALUES (?, ?, 1, 0) ON CONFLICT(slug, key) DO UPDATE SET listed = 1");
            const payee = this.db.query("INSERT INTO marketplace_external_items VALUES (?, ?, ?, ?) ON CONFLICT(slug, key) DO UPDATE SET url = excluded.url, pay_to = excluded.pay_to");
            for (const endpoint of input.endpoints) {
                const url = input.origin + endpoint.path;
                item.run(slug, endpoint.key, endpoint.description, `GET ${endpoint.path}`, endpoint.priceBase.toString(), url, now);
                listing.run(slug, endpoint.key);
                payee.run(slug, endpoint.key, url, endpoint.payTo);
            }
            // A server that renames its routes on every refresh would otherwise grow the
            // file without bound. Past twice a full listing, withdrawn items go; one the
            // operator suspended stays, so a suspension is never shed by unpublishing.
            // Nothing references these rows: the paywall, and so an order, is hosted-only.
            if (this.db.query<{n: number}, [string]>("SELECT COUNT(*) n FROM items WHERE seller_slug = ?").get(slug)!.n > LIMITS.items * 2) {
                const withdrawn = "(SELECT key FROM marketplace_items WHERE slug = ?1 AND listed = 0 AND suspended = 0)";
                this.db.query(`DELETE FROM marketplace_external_items WHERE slug = ?1 AND key IN ${withdrawn}`).run(slug);
                this.db.query(`DELETE FROM items WHERE seller_slug = ?1 AND key IN ${withdrawn}`).run(slug);
                this.db.query("DELETE FROM marketplace_items WHERE slug = ?1 AND listed = 0 AND suspended = 0").run(slug);
            }
            return {created, shop: this.shop(slug)};
        }).immediate();
    }

    /** Name and payee only. The status is the operator's and no owner edit moves it. */
    updateShop(owner: Address, slug: string, input: {name: string; payTo: Address}): ShopRecord {
        return this.db.transaction(() => {
            this.assertEditable(owner, slug);
            this.db.query("UPDATE sellers SET name = ?, pay_to = ? WHERE slug = ?").run(input.name, input.payTo, slug);
            return this.shop(slug);
        }).immediate();
    }

    putItem(owner: Address, slug: string, input: {key: string; name: string; description: string; priceBase: bigint; listed: boolean}, now: number): ItemRecord {
        return this.db.transaction(() => {
            this.assertEditable(owner, slug);
            const exists = this.db.query("SELECT 1 FROM items WHERE seller_slug = ? AND key = ?").get(slug, input.key);
            // Items are never deleted (orders reference them), so the count is of every key ever made.
            if (!exists && this.db.query<{n: number}, [string]>("SELECT COUNT(*) n FROM items WHERE seller_slug = ?").get(slug)!.n >= LIMITS.items) {
                throw new MarketplaceError("quota");
            }
            this.db.query(`INSERT INTO items (seller_slug, key, name, description, price_base, created_at) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT (seller_slug, key) DO UPDATE SET name = excluded.name, description = excluded.description, price_base = excluded.price_base`)
                .run(slug, input.key, input.name, input.description, input.priceBase.toString(), now);
            // An operator's suspension outlives the owner's edits: the content and the owner's
            // own choice change, the suspension does not.
            this.db.query("INSERT INTO marketplace_items VALUES (?, ?, ?, 0) ON CONFLICT(slug, key) DO UPDATE SET listed = excluded.listed")
                .run(slug, input.key, input.listed ? 1 : 0);
            return this.item(slug, input.key);
        }).immediate();
    }

    // ── Operator ────────────────────────────────────────────────────────────────────

    setShopStatus(slug: string, status: ShopStatus): void {
        this.db.query("UPDATE marketplace_shops SET status = ? WHERE slug = ?").run(status, slug);
    }

    itemExists(slug: string, key: string): boolean {
        return this.db.query("SELECT 1 FROM items WHERE seller_slug = ? AND key = ?").get(slug, key) !== null;
    }

    /** Restoring gives the item back as its owner left it: one they had delisted stays delisted. */
    suspendItem(slug: string, key: string, suspended: boolean): void {
        this.db.query("INSERT INTO marketplace_items VALUES (?, ?, 1, ?) ON CONFLICT(slug, key) DO UPDATE SET suspended = excluded.suspended").run(slug, key, suspended ? 1 : 0);
    }

    /**
     * Delete a registered shop outright, freeing its slug and its place under both
     * quotas. False, and nothing changes, when the shop has sold something: an order
     * and its ticket outlive the shop, so that one can only be suspended.
     */
    removeShop(slug: string): boolean {
        return this.db.transaction(() => {
            if (this.db.query("SELECT 1 FROM orders WHERE seller_slug = ?").get(slug)) return false;
            // Only a registered shop: a seeded seller has no row here, and stops at this line.
            if (this.db.query("DELETE FROM marketplace_shops WHERE slug = ?").run(slug).changes === 0) return false;
            this.db.query("DELETE FROM marketplace_items WHERE slug = ?").run(slug);
            this.db.query("DELETE FROM marketplace_external_items WHERE slug = ?").run(slug);
            this.db.query("DELETE FROM items WHERE seller_slug = ?").run(slug);
            this.db.query("DELETE FROM sellers WHERE slug = ?").run(slug);
            return true;
        }).immediate();
    }

    /** Every registered shop, oldest first — what the operator reads to find what to remove. */
    registered(): RegisteredShop[] {
        return this.db.query<RegisteredShop, []>(
            `SELECT m.slug, s.kind, s.base_url AS origin, m.status, m.owner,
                (SELECT COUNT(*) FROM items i WHERE i.seller_slug = m.slug) AS items,
                (SELECT COUNT(*) FROM orders o WHERE o.seller_slug = m.slug) AS orders
             FROM marketplace_shops m JOIN sellers s ON s.slug = m.slug ORDER BY m.created_at, m.slug`).all();
    }

    counts(): {shops: Record<ShopStatus, number>; items: Record<Exclude<ItemState, "listed">, number>} {
        const shops = {listed: 0, pending: 0, suspended: 0}, items = {delisted: 0, suspended: 0};
        for (const row of this.db.query<{status: ShopStatus; n: number}, []>("SELECT status, COUNT(*) n FROM marketplace_shops GROUP BY status").all()) shops[row.status] = row.n;
        for (const row of this.db.query<{state: "delisted" | "suspended"; n: number}, []>(`SELECT ${ITEM_STATE} AS state, COUNT(*) n FROM marketplace_items x WHERE ${ITEM_HIDDEN} GROUP BY 1`).all()) items[row.state] = row.n;
        return {shops, items};
    }

    pending(): PendingShop[] {
        return this.db.query<ShopRow & {owner: string}, []>(
            `SELECT ${SHOP_COLUMNS}, m.owner FROM marketplace_shops m JOIN sellers s ON s.slug = m.slug WHERE m.status = 'pending' ORDER BY s.created_at, s.slug`)
            .all().map((row) => ({...toShop(row), owner: row.owner}));
    }
}
