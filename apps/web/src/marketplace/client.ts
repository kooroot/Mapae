import type {Address} from "viem";
import {parseSiweMessage} from "viem/siwe";
import {
    MARKET_PAGE_ERRORS, parseItem, parseMine, parseServerImport, parseShelf, parseShop, parseShopPage,
    type Item, type MarketPageError, type Mine, type ServerImport, type Shelf, type Shop, type ShopPage,
} from "./contract";

/**
 * The marketplace page's side of `/api/marketplace/*` — every reply validated before
 * React sees it.
 *
 * Same-origin only: the browser never talks to the shop service, and the session is an
 * HttpOnly `__Host-` cookie the page never touches. A wallet is named on every
 * session-bound request so a wallet switch reads as `login_required`, never as another
 * wallet's shops.
 */

export class MarketError extends Error {
    constructor(readonly code: MarketPageError) {super(code);}
}

/** A Worker code outside the page's set (an origin or body refusal) reads as plain unavailability. */
function pageCode(value: unknown): MarketPageError {
    return typeof value === "string" && (MARKET_PAGE_ERRORS as readonly string[]).includes(value) ? value as MarketPageError : "unavailable";
}

async function request(path: string, init: {method?: "GET" | "POST" | "PUT"; owner?: Address; body?: unknown} = {}): Promise<unknown> {
    let response: Response;
    try {
        response = await fetch(`/api/marketplace${path}`, {
            method: init.method ?? "GET",
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(20_000),
            headers: {
                ...(init.body === undefined ? {} : {"Content-Type": "application/json"}),
                ...(init.owner ? {"X-Mapae-Wallet": init.owner} : {}),
            },
            ...(init.body === undefined ? {} : {body: JSON.stringify(init.body)}),
        });
    } catch {throw new MarketError("network");}
    let value: unknown;
    try {value = await response.json();} catch {throw new MarketError(response.ok ? "invalid_response" : "unavailable");}
    if (!response.ok) {
        const code = value && typeof value === "object" && "error" in value && value.error && typeof value.error === "object" && "code" in value.error ? value.error.code : undefined;
        throw new MarketError(response.status === 401 ? "login_required" : pageCode(code));
    }
    return value;
}

function validated<T>(parse: () => T): T {
    try {return parse();} catch {throw new MarketError("invalid_response");}
}

/** One page of the public directory; `after` is the previous page's `next`. */
export async function readShops(after?: string): Promise<ShopPage> {
    const value = await request(`/shops${after ? `?after=${encodeURIComponent(after)}` : ""}`);
    return validated(() => parseShopPage(value));
}

/** One shop's purchasable items. */
export async function readShelf(slug: string): Promise<Shelf> {
    const value = await request(`/shops/${encodeURIComponent(slug)}`);
    const shelf = validated(() => parseShelf(value));
    if (shelf.slug !== slug) throw new MarketError("invalid_response");
    return shelf;
}

/** Whether this browser holds a session for `owner`: `login_required` when it does not. */
export async function readMarketSession(owner: Address): Promise<void> {
    const value = await request("/session", {owner});
    if (!value || typeof value !== "object" || !("owner" in value) || typeof value.owner !== "string" || value.owner.toLowerCase() !== owner.toLowerCase()) throw new MarketError("invalid_response");
}

/**
 * Never ask a wallet to sign a message for another site, account or chain: the challenge
 * must name this host, this origin's root, GIWA Sepolia and the connected wallet.
 */
export function checkMarketSiweMessage(message: string, expected: {owner: Address; host: string; origin: string}): boolean {
    try {
        const parsed = parseSiweMessage(message);
        return parsed.address?.toLowerCase() === expected.owner.toLowerCase() && parsed.domain === expected.host &&
            parsed.chainId === 91342 && parsed.uri === `${expected.origin}/`;
    } catch {return false;}
}

export async function loginMarket(owner: Address, sign: (message: string) => Promise<string>): Promise<void> {
    const value = await request("/challenge", {method: "POST", body: {address: owner}});
    const message = value && typeof value === "object" && "message" in value && typeof value.message === "string" ? value.message : "";
    if (!checkMarketSiweMessage(message, {owner, host: location.host, origin: location.origin})) throw new MarketError("invalid_response");
    let signature: string;
    try {signature = await sign(message);} catch {throw new MarketError("signature_cancelled");}
    await request("/login", {method: "POST", body: {signature}});
}

export async function logoutMarket(owner: Address): Promise<void> {
    await request("/logout", {method: "POST", owner, body: {}});
}

/** The signed-in wallet's shops, the operator's settings and the quotas. */
export async function readMine(owner: Address): Promise<Mine> {
    const value = await request("/mine", {owner});
    return validated(() => parseMine(value));
}

export async function createShop(owner: Address, shop: {slug: string; name: string; payTo: string}): Promise<Shop> {
    const value = await request("/shops", {method: "POST", owner, body: shop});
    return validated(() => parseShop(value));
}

export async function updateShop(owner: Address, slug: string, shop: {name: string; payTo: string}): Promise<Shop> {
    const value = await request(`/shops/${encodeURIComponent(slug)}`, {method: "PUT", owner, body: shop});
    return validated(() => parseShop(value));
}

/** Create or update an item; `listed: false` takes it off the shelf. */
export async function saveItem(owner: Address, slug: string, key: string, item: {name: string; description: string; price: string; listed: boolean}): Promise<Item> {
    const value = await request(`/shops/${encodeURIComponent(slug)}/items/${encodeURIComponent(key)}`, {method: "PUT", owner, body: item});
    return validated(() => parseItem(value));
}

/**
 * List the seller's own server as a shop, or re-read one already listed. Only the origin is
 * sent: the Worker reads the server's manifest itself, so the page never names an item.
 */
export async function connectServer(owner: Address, slug: string, origin: string): Promise<ServerImport> {
    const value = await request(`/external/${encodeURIComponent(slug)}`, {method: "PUT", owner, body: {origin}});
    const result = validated(() => parseServerImport(value));
    if (result.shop.slug !== slug || result.shop.origin !== origin) throw new MarketError("invalid_response");
    return result;
}
