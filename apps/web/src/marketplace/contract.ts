import {getAddress, isAddress, parseUnits, zeroAddress, type Address} from "viem";
import {MOCK_USDC} from "@mapae/shared";
import {RELEASE_CHECK_PREFIX, isReleaseCheckShop, parseListingUrl, parsePublicOrigin} from "@mapae/shared/marketplace";

/**
 * The marketplace contract as the web holds it: the shapes the shop service answers
 * with, and the same input rules it enforces.
 *
 * A shop is one of two kinds. A hosted shop lives on the shop service and settles to its
 * own `payTo`; an external shop is a seller's own server, named by its `origin`, whose
 * items are that server's paid URLs, each with the address it settles to.
 *
 * The service is the trust boundary. The rules are repeated here only so the form can
 * say what is wrong before a request is spent; the parsers are the opposite direction —
 * nothing the service (or the Worker in front of it) answers reaches React without
 * passing one. Both the Worker and the page import this file, so it stays free of
 * anything that needs a browser or a Worker.
 */

export type ShopStatus = "listed" | "pending" | "suspended";
export type ItemState = "listed" | "delisted" | "suspended";

export type ShopKind = "hosted" | "external";

interface ShopBase {slug: string; name: string; status: ShopStatus; createdAt: number}
export type HostedShop = ShopBase & {kind: "hosted"; payTo: Address};
export type ExternalShop = ShopBase & {kind: "external"; origin: string};
export type Shop = HostedShop | ExternalShop;
/** `url` and `payTo` are an external item's alone: where it is paid, and to whom. */
export interface Item {key: string; name: string; description: string; price: string; state: ItemState; url?: string; payTo?: Address}
export type OwnedShop = Shop & {items: Item[]};
/** What connecting or refreshing a server did: the shop, and how many of its manifest's entries were kept and passed over. */
export interface ServerImport {shop: ExternalShop; imported: number; skipped: number}
export interface Mine {
    shops: OwnedShop[];
    settings: {registration: "open" | "closed"; review: "off" | "on"};
    limits: {shops: number; items: number};
}
/** A row of the public directory. */
export interface ListedShop {slug: string; name: string; kind: ShopKind; official: boolean; items: number}
export interface ShopPage {shops: ListedShop[]; next: string | null}
/** What a buyer needs of one item: the service only ever lists purchasable ones. */
export interface ShelfItem {key: string; name: string; description: string; price: string; url?: string}
/** `origin`, and each item's `url`, are an external shop's alone. */
export interface Shelf {slug: string; name: string; kind: ShopKind; origin?: string; items: ShelfItem[]}

/** What a new shop or item may be called. */
export const SLUG = /^[a-z0-9][a-z0-9-]{2,39}$/;
export const ITEM_KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** What an existing one may be called: operator-seeded shops predate the registration rules. */
export const STORED_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** The arcade's shop has its own storefront and is never browsed here. */
export const browsableShop = (slug: string) => slug !== "mapae-arcade" && !isReleaseCheckShop(slug);

// These lists and the name rules below repeat apps/delegated-seller/marketplace/validation.ts.
const RESERVED_PREFIXES = [RELEASE_CHECK_PREFIX, "mapae", "demo-", "giwa", "upbit", "dunamu"];
const RESERVED_SLUGS = new Set([
    "admin", "api", "marketplace", "official", "support", "tickets", "settlements", "www", "static", "health", "metrics", "live", "s",
    "arcade", "app", "docs", "seller", "facilitator", "studio", "faucet",
]);
/** Words a name may not carry, so that no stranger's shop reads as the operator's. */
const OPERATOR_WORDS = ["mapae", "마패", "official", "공식", "giwa", "upbit", "업비트", "dunamu", "두나무"];
const RESERVED_KEYS = new Set(["tickets", "settlements"]);
const PRICE = /^(?:0|[1-9]\d?)(?:\.\d{1,6})?$/;
const MIN_PRICE = parseUnits("0.01", MOCK_USDC.decimals), MAX_PRICE = parseUnits("10", MOCK_USDC.decimals);

export const isSlug = (value: string): boolean => SLUG.test(value) && !RESERVED_SLUGS.has(value) && !RESERVED_PREFIXES.some((prefix) => value.startsWith(prefix));
export const isItemKey = (value: string): boolean => ITEM_KEY.test(value) && !RESERVED_KEYS.has(value);

/** `value` as the service will store it (NFC, trimmed, runs of whitespace collapsed), or null when it is outside `min..max` characters or carries an unprintable one. */
export function cleanText(value: string, min: number, max: number): string | null {
    const text = value.normalize("NFC").replace(/\s+/gu, " ").trim(), length = [...text].length;
    // Format characters (bidi controls, zero-width marks) are judged on the raw value: the byte-order mark counts as
    // whitespace and would otherwise be collapsed away. Control characters are judged after ordinary line breaks have gone.
    return length < min || length > max || /\p{Cf}/u.test(value) || /\p{Cc}/u.test(text) ? null : text;
}
/** What the service asks of any text shown as a name: a letter or digit, and none of the operator's words in any styled spelling. */
export function isNameable(text: string): boolean {
    const folded = text.normalize("NFKC").toLowerCase();
    return /[\p{L}\p{N}]/u.test(text) && !OPERATOR_WORDS.some((word) => folded.includes(word));
}
export function cleanName(value: string): string | null {
    const name = cleanText(value, 2, 60);
    return name !== null && isNameable(name) ? name : null;
}
export const cleanDescription = (value: string) => cleanText(value, 0, 200);

/** A token amount between 0.01 and 10.00 with at most six decimals. */
export function isPrice(value: string): boolean {
    if (!PRICE.test(value)) return false;
    const base = parseUnits(value, MOCK_USDC.decimals);
    return base >= MIN_PRICE && base <= MAX_PRICE;
}

/** A receiving address: 20 bytes and not zero. A private key is 32 bytes and fails the first test, so it is never sent anywhere. */
export const isPayTo = (value: string): boolean => /^0x[0-9a-fA-F]{40}$/.test(value) && isAddress(value) && getAddress(value) !== zeroAddress;

export type FieldError = "invalid_slug" | "invalid_key" | "invalid_name" | "invalid_description" | "invalid_price" | "invalid_pay_to" | "invalid_origin" | "slug_taken";

export interface ShopDraft {slug: string; name: string; payTo: string}
export interface ItemDraft {key: string; name: string; description: string; price: string}

/** The first rule a shop form breaks, or the body to send. `slug` is checked only when the shop is new. */
export function checkShopDraft(draft: ShopDraft, isNew: boolean): {error: FieldError} | {value: {slug: string; name: string; payTo: string}} {
    const slug = draft.slug.trim(), name = cleanName(draft.name), payTo = draft.payTo.trim();
    if (isNew && !isSlug(slug)) return {error: "invalid_slug"};
    if (name === null) return {error: "invalid_name"};
    if (!isPayTo(payTo)) return {error: "invalid_pay_to"};
    return {value: {slug, name, payTo}};
}

/** The first rule an item form breaks, or the body to send. `key` is checked only when the item is new. */
export function checkItemDraft(draft: ItemDraft, isNew: boolean): {error: FieldError} | {value: {key: string; name: string; description: string; price: string}} {
    const key = draft.key.trim(), name = cleanName(draft.name), description = cleanDescription(draft.description), price = draft.price.trim();
    if (isNew && !isItemKey(key)) return {error: "invalid_key"};
    if (name === null) return {error: "invalid_name"};
    if (description === null) return {error: "invalid_description"};
    if (!isPrice(price)) return {error: "invalid_price"};
    return {value: {key, name, description, price}};
}

/**
 * The first rule the form for a new server breaks, or the path and body to send. `taken`
 * is the wallet's own shops: the route behind this form also re-reads an existing server,
 * so one of the seller's own slugs typed here would either repoint that server or be
 * refused as someone else's shop. Neither is what "connect a new server" asked for.
 */
export function checkServerDraft(draft: {slug: string; origin: string}, taken: readonly string[]): {error: FieldError} | {value: {slug: string; origin: string}} {
    const slug = draft.slug.trim(), origin = parsePublicOrigin(draft.origin.trim());
    if (!isSlug(slug)) return {error: "invalid_slug"};
    if (taken.includes(slug)) return {error: "slug_taken"};
    if (origin === null) return {error: "invalid_origin"};
    return {value: {slug, origin}};
}

/**
 * A refusal of a new server, as the form should say it. The service answers `forbidden`
 * for a slug that is already a shop this wallet cannot write as a server; from a form
 * that only ever names a new shop, that is a taken address.
 */
export const newServerRefusal = (code: MarketPageError): MarketPageError => code === "forbidden" ? "slug_taken" : code;

/** The line a seller adds to their server, with the wallet that must be signed in here already in it. */
export const manifestSnippet = (owner: Address, name: string) => `app.get(MAPAE_MANIFEST_PATH, mapae.manifest({name: ${JSON.stringify(name)}, app, owner: "${getAddress(owner)}"}));`;

/** The path a buyer's agent pays at, on the hosted shop service. */
export const resourcePath = (slug: string, key: string) => `/s/${slug}/${key}`;

// ── Parsers: every answer is rebuilt field by field, so an unexpected key never travels on. ──

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function fail(what: string): never {throw new Error(`marketplace reply: ${what}`);}
const text = (v: unknown, what: string, max: number): string => typeof v === "string" && v.length <= max ? v : fail(what);
const stored = (v: unknown, what: string): string => typeof v === "string" && STORED_NAME.test(v) ? v : fail(what);
const oneOf = <T extends string>(v: unknown, options: readonly T[], what: string): T => options.includes(v as T) ? v as T : fail(what);
const count = (v: unknown, what: string): number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : fail(what);
const list = (v: unknown, what: string, max: number): unknown[] => Array.isArray(v) && v.length <= max ? v : fail(what);
const address = (v: unknown, what: string): Address => typeof v === "string" && isAddress(v) ? getAddress(v) : fail(what);
const kindOf = (v: unknown): ShopKind => oneOf(v, ["hosted", "external"], "kind");
/** An external shop's origin, in the one spelling the shared rule gives it. */
const publicOrigin = (v: unknown): string => typeof v === "string" && parsePublicOrigin(v) === v ? v : fail("origin");
/** An external item's URL: canonical, and on its shop's own origin — an item can never point a buyer anywhere else. */
function itemUrl(v: unknown, origin: string): string {
    const parsed = parseListingUrl(v);
    return parsed && parsed.url === v && parsed.origin === origin ? parsed.url : fail("url");
}
const amount = (v: unknown): string => typeof v === "string" && /^\d{1,12}(\.\d{1,6})?$/.test(v) ? v : fail("price");

/** Generous bounds: seeded shops were named before any rule existed, and the response size cap is the real limit. */
const NAME_MAX = 400, DESCRIPTION_MAX = 2000, ITEMS_MAX = 500;

export function parseShop(value: unknown): Shop {
    if (!object(value)) fail("shop");
    const base = {slug: stored(value.slug, "slug"), name: text(value.name, "name", NAME_MAX), status: oneOf(value.status, ["listed", "pending", "suspended"], "status"), createdAt: count(value.createdAt, "createdAt")};
    return kindOf(value.kind) === "external" ? {...base, kind: "external", origin: publicOrigin(value.origin)} : {...base, kind: "hosted", payTo: address(value.payTo, "payTo")};
}

/** An item of a hosted shop, or — when `origin` is given — of the external shop at that origin. */
export function parseItem(value: unknown, origin?: string): Item {
    if (!object(value)) fail("item");
    const item = {key: stored(value.key, "key"), name: text(value.name, "name", NAME_MAX), description: text(value.description, "description", DESCRIPTION_MAX), price: amount(value.price), state: oneOf(value.state, ["listed", "delisted", "suspended"], "state")};
    return origin === undefined ? item : {...item, url: itemUrl(value.url, origin), payTo: address(value.payTo, "payTo")};
}

export function parseMine(value: unknown): Mine {
    if (!object(value) || !object(value.settings) || !object(value.limits)) fail("mine");
    return {
        shops: list(value.shops, "shops", 100).map((entry) => {
            const shop = parseShop(entry), origin = shop.kind === "external" ? shop.origin : undefined;
            return {...shop, items: list(object(entry) ? entry.items : undefined, "items", ITEMS_MAX).map((item) => parseItem(item, origin))};
        }),
        settings: {registration: oneOf(value.settings.registration, ["open", "closed"], "registration"), review: oneOf(value.settings.review, ["off", "on"], "review")},
        limits: {shops: count(value.limits.shops, "limits"), items: count(value.limits.items, "limits")},
    };
}

/** The Worker's answer to connecting a server. */
export function parseServerImport(value: unknown): ServerImport {
    if (!object(value)) fail("import");
    const shop = parseShop(value.shop);
    if (shop.kind !== "external") fail("kind");
    return {shop, imported: count(value.imported, "imported"), skipped: count(value.skipped, "skipped")};
}

export function parseShopPage(value: unknown): ShopPage {
    if (!object(value)) fail("page");
    const shops = list(value.shops, "shops", 100).map((shop): ListedShop => {
        if (!object(shop) || typeof shop.official !== "boolean") fail("listing");
        return {slug: stored(shop.slug, "slug"), name: text(shop.name, "name", NAME_MAX), kind: kindOf(shop.kind), official: shop.official, items: count(shop.items, "items")};
    });
    return {shops: shops.filter(shop => browsableShop(shop.slug)), next: value.next === null ? null : stored(value.next, "next")};
}

/**
 * A shop's manifest, or the Worker's projection of it, reduced to what a buyer reads.
 * A hosted shop's manifest carries no `kind`; an external one says so and names its origin.
 */
export function parseShelf(value: unknown): Shelf {
    if (!object(value)) fail("shelf");
    const kind = value.kind === undefined ? "hosted" : kindOf(value.kind), origin = kind === "external" ? publicOrigin(value.origin) : undefined;
    return {
        slug: stored(value.slug, "slug"), name: text(value.name, "name", NAME_MAX), kind, ...(origin === undefined ? {} : {origin}),
        items: list(value.items, "items", ITEMS_MAX).map((item): ShelfItem => {
            if (!object(item)) fail("item");
            const shelved = {key: stored(item.key, "key"), name: text(item.name, "name", NAME_MAX), description: text(item.description, "description", DESCRIPTION_MAX), price: amount(item.price)};
            return origin === undefined ? shelved : {...shelved, url: itemUrl(item.url, origin)};
        }),
    };
}

// ── Refusals ──

/** The service's refusals a seller can act on, each with the one status it may arrive under. */
export const SERVICE_REFUSALS = {
    invalid_request: 400, invalid_slug: 400, invalid_name: 400, invalid_description: 400, invalid_price: 400, invalid_pay_to: 400,
    invalid_origin: 400, invalid_endpoints: 400, slug_taken: 409, origin_taken: 409, registration_closed: 403, quota: 429, not_found: 404, forbidden: 403, suspended: 403,
} as const;
export type ServiceRefusal = keyof typeof SERVICE_REFUSALS;

/** Why the Worker would not list a seller's server, each under the one status it answers with. */
export const IMPORT_REFUSALS = {
    manifest_unreachable: 502, manifest_invalid: 422, facilitator_unsupported: 422, owner_missing: 422, owner_mismatch: 403, no_listable_endpoints: 422,
} as const;
export type ImportRefusal = keyof typeof IMPORT_REFUSALS;

/** Everything the page may show for a failure: the service's set, the Worker's own, and the page's own. */
export const MARKET_PAGE_ERRORS = [
    ...Object.keys(SERVICE_REFUSALS) as ServiceRefusal[],
    ...Object.keys(IMPORT_REFUSALS) as ImportRefusal[],
    "marketplace_off", "login_required", "rate_limited", "unavailable",
    "invalid_key", "signature_cancelled", "network", "invalid_response", "watch_changed", "usd_alerts_unavailable",
    "ticket_unavailable", "invalid_result", "order_changed",
] as const;
export type MarketPageError = (typeof MARKET_PAGE_ERRORS)[number];
