import {createHash, timingSafeEqual} from "node:crypto";
import {Hono} from "hono";
import {MOCK_USDC, redactForLog} from "@mapae/shared";
import {parseListingUrl} from "@mapae/shared/marketplace";
import {getAddress, isAddress, isHash, type Address} from "viem";
import {ownerPayerAccount} from "@mapae/delegation/account-bootstrap";
import {deployment} from "../deployment";
import {displayAmount} from "../app.js";
import type {ItemRecord, MarketplaceStore, ShopRecord} from "./store";
import {
    LIMITS,
    MarketplaceError,
    isItemKey,
    parseDescription,
    parseEndpoints,
    parseName,
    parseOrigin,
    parsePayTo,
    parsePrice,
    parseSlug,
    type MarketplaceCode,
} from "./validation";

/**
 * The marketplace's write API on the hosted shop. Its one writer is the web Worker: the
 * Worker verifies the wallet (SIWE) and this service trusts it for `X-Mapae-Owner`,
 * behind a shared bearer — the arrangement `outings/routes.ts` already runs on. Only the
 * shop list and the listing check a buyer makes before paying another origin are public.
 */

/** A shop or an item is a few short strings; anything near this is not one. */
export const MARKETPLACE_BODY_LIMIT = 4_096;
/**
 * An external listing is up to thirty endpoints, each a path and a description of up to
 * 200 characters: about 35 KiB at the worst UTF-8 widths. Under the server's own 64 KiB.
 */
export const EXTERNAL_BODY_LIMIT = 49_152;
const PAGE_SIZE = 100;
/** The shop routes' own segment rule: a path naming anything else names no shop. */
const SEGMENT = /^[a-z0-9][a-z0-9-]{0,63}$/;

const STATUS: Record<MarketplaceCode, 400 | 401 | 403 | 404 | 409 | 429 | 503> = {
    disabled: 503,
    unauthorized: 401,
    invalid_request: 400,
    invalid_slug: 400,
    invalid_name: 400,
    invalid_description: 400,
    invalid_price: 400,
    invalid_pay_to: 400,
    invalid_origin: 400,
    invalid_endpoints: 400,
    slug_taken: 409,
    origin_taken: 409,
    registration_closed: 403,
    quota: 429,
    not_found: 404,
    forbidden: 403,
    suspended: 403,
    storage_unavailable: 503,
};

export interface MarketplaceAppOptions {
    /** Absent, every authenticated route answers `disabled` rather than opening up. */
    token?: string;
    /** Absent (an in-memory shop has no file to share), the whole surface is `disabled`. */
    store?: MarketplaceStore;
    /** The origin buyers reach the shop at — shop and item URLs are built on it. */
    baseUrl: string;
    now?: () => number;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Exactly these keys, each of the named type: a body with one more or one fewer is not this request. */
function fields<K extends string>(value: unknown, shape: Record<K, "string" | "boolean">): Record<K, string | boolean> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new MarketplaceError("invalid_request");
    const body = value as Record<string, unknown>;
    const keys = Object.keys(shape) as K[];
    if (Object.keys(body).length !== keys.length || keys.some((key) => !Object.hasOwn(body, key) || typeof body[key] !== shape[key])) {
        throw new MarketplaceError("invalid_request");
    }
    return body as Record<K, string | boolean>;
}

async function readJson(request: Request, limit = MARKETPLACE_BODY_LIMIT): Promise<unknown> {
    if (!/^application\/json(?:;|$)/i.test(request.headers.get("Content-Type") ?? "")) throw new MarketplaceError("invalid_request");
    // Streamed against its own cap: Content-Length is the sender's claim, not a bound.
    const reader = request.body?.getReader();
    if (!reader) throw new MarketplaceError("invalid_request");
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) {
            await reader.cancel();
            throw new MarketplaceError("invalid_request");
        }
        chunks.push(value);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
        throw new MarketplaceError("invalid_request");
    }
}

export function createMarketplaceApp(options: MarketplaceAppOptions) {
    const app = new Hono<{Variables: {owner: Address; store: MarketplaceStore}}>();
    const now = options.now ?? Date.now;
    const shopJson = (shop: ShopRecord) => ({
        slug: shop.slug,
        name: shop.name,
        payTo: shop.payTo,
        kind: shop.kind,
        ...(shop.origin === null ? {} : {origin: shop.origin}),
        status: shop.status,
        createdAt: shop.createdAt,
    });
    // A hosted item is sold here; an external one at its seller's own URL, to its own payee.
    const itemJson = (slug: string, item: ItemRecord) => ({
        key: item.key,
        name: item.name,
        description: item.description,
        price: displayAmount(item.priceBase),
        state: item.state,
        url: item.url ?? `${options.baseUrl}/s/${slug}/${item.key}`,
        ...(item.payTo === null ? {} : {payTo: item.payTo}),
    });

    // Registered ahead of the bearer check: the list is the one thing anyone may read.
    app.get("/shops", (c) => {
        if (!options.store) throw new MarketplaceError("disabled");
        const after = c.req.query("after");
        if (after !== undefined && !SEGMENT.test(after)) throw new MarketplaceError("invalid_request");
        const {shops, next} = options.store.list(after ?? null, PAGE_SIZE);
        return c.json({
            version: 1,
            shops: shops.map(({slug, name, kind, official, items}) =>
                ({slug, name, kind, official, items, url: `${options.baseUrl}/s/${slug}`})),
            next,
        });
    });

    // Public for the same reason the list is: it answers what the list and a shop's
    // manifest already show. A URL is matched as the exact string stored, so a spelling
    // the shared rule would have to repair names no listing.
    app.get("/listing", (c) => {
        if (!options.store) throw new MarketplaceError("disabled");
        const url = c.req.query("url");
        if (url === undefined || parseListingUrl(url) === null) throw new MarketplaceError("invalid_request");
        const listing = options.store.listing(url);
        if (!listing) throw new MarketplaceError("not_found");
        return c.json({shop: listing.shop, item: listing.item, price: displayAmount(listing.priceBase), payTo: listing.payTo, url: listing.url});
    });

    app.use("*", async (c, next) => {
        if (!options.token || !options.store) throw new MarketplaceError("disabled");
        // Both sides hashed, so neither the token's length nor a matching prefix shows in timing.
        if (!timingSafeEqual(digest(c.req.header("Authorization") ?? ""), digest(`Bearer ${options.token}`))) throw new MarketplaceError("unauthorized");
        const owner = c.req.header("X-Mapae-Owner");
        if (!owner || !isAddress(owner)) throw new MarketplaceError("unauthorized");
        c.set("owner", getAddress(owner));
        c.set("store", options.store);
        await next();
    });

    // This route has no access to a paywall and can never issue a replacement.
    app.post("/ticket", async (c) => {
        const {tx} = fields(await readJson(c.req.raw), {tx: "string"});
        if (typeof tx !== "string" || !isHash(tx)) throw new MarketplaceError("invalid_request");
        const {address} = await ownerPayerAccount(deployment.environment, c.get("owner"));
        const row = c.get("store").purchasedTicket(address, tx);
        return c.json({
            ticket: {
                code: row.ticket, shop: {slug: row.slug}, item: {key: row.item}, transaction: tx,
                amount: displayAmount(BigInt(row.amount)) + " " + MOCK_USDC.symbol, issuedAt: new Date(row.created).toISOString(), status: row.status,
            },
        }, 200, {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"});
    });

    app.get("/mine", (c) => c.json({
        shops: c.get("store").mine(c.get("owner")).map(({items, ...shop}) => ({...shopJson(shop), items: items.map((item) => itemJson(shop.slug, item))})),
        settings: c.get("store").settings(),
        limits: {shops: LIMITS.shops, items: LIMITS.items},
    }));

    app.post("/shops", async (c) => {
        const body = fields(await readJson(c.req.raw), {slug: "string", name: "string", payTo: "string"});
        const input = {slug: parseSlug(body.slug as string), name: parseName(body.name as string), payTo: parsePayTo(body.payTo as string)};
        return c.json(shopJson(c.get("store").createShop(c.get("owner"), input, now())), 201);
    });

    app.put("/shops/:slug", async (c) => {
        const slug = c.req.param("slug");
        if (!SEGMENT.test(slug)) throw new MarketplaceError("not_found");
        const body = fields(await readJson(c.req.raw), {name: "string", payTo: "string"});
        // Whose shop it is comes before what is wrong with the edit: a stranger learns nothing from the field rules.
        c.get("store").assertEditable(c.get("owner"), slug);
        const input = {name: parseName(body.name as string), payTo: parsePayTo(body.payTo as string)};
        return c.json(shopJson(c.get("store").updateShop(c.get("owner"), slug, input)));
    });

    app.put("/shops/:slug/items/:key", async (c) => {
        const {slug, key} = c.req.param();
        if (!SEGMENT.test(slug)) throw new MarketplaceError("not_found");
        if (!isItemKey(key)) throw new MarketplaceError("invalid_request");
        const body = fields(await readJson(c.req.raw), {name: "string", description: "string", price: "string", listed: "boolean"});
        c.get("store").assertEditable(c.get("owner"), slug);
        const input = {
            key,
            name: parseName(body.name as string),
            description: parseDescription(body.description as string),
            priceBase: parsePrice(body.price as string),
            listed: body.listed as boolean,
        };
        return c.json(itemJson(slug, c.get("store").putItem(c.get("owner"), slug, input, now())));
    });

    app.put("/external/:slug", async (c) => {
        const slug = c.req.param("slug");
        if (!SEGMENT.test(slug)) throw new MarketplaceError("invalid_slug");
        const body = await readJson(c.req.raw, EXTERNAL_BODY_LIMIT);
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new MarketplaceError("invalid_request");
        const {name, origin, endpoints, ...rest} = body as Record<string, unknown>;
        if (Object.keys(rest).length > 0 || typeof name !== "string" || typeof origin !== "string" || !Array.isArray(endpoints)) throw new MarketplaceError("invalid_request");
        const store = c.get("store");
        // A slug that exists is somebody's shop: whose comes before what is wrong with the listing.
        if (store.exists(slug)) store.assertEditable(c.get("owner"), slug, "external");
        else parseSlug(slug);
        const input = {name: parseName(name), origin: parseOrigin(origin), endpoints: parseEndpoints(endpoints)};
        const {created, shop} = store.putExternal(c.get("owner"), slug, input, now());
        return c.json(shopJson(shop), created ? 201 : 200);
    });

    // The parent's 404 is the shop routes' flat shape; under this prefix every answer is this enum.
    app.all("*", () => {
        throw new MarketplaceError("not_found");
    });

    app.onError((error) => {
        const code = error instanceof MarketplaceError ? error.code : "storage_unavailable";
        if (!(error instanceof MarketplaceError)) console.error(`[marketplace] request failed — ${redactForLog(error)}`);
        return Response.json({error: {code}}, {status: STATUS[code], headers: {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}});
    });
    return app;
}
