import {getAddress, isAddress, zeroAddress, type Address} from "viem";
import {GIWA_SEPOLIA_CAIP2} from "./chain.js";
import {MOCK_USDC, fromTokenAmount, toTokenAmount} from "./token.js";

/**
 * The rules an external seller's listing is held to, in one place.
 *
 * Three programs judge the same strings — the marketplace Worker that reads a seller's
 * manifest, the seller service that stores the listing, and the buyer's MCP server that
 * decides whether a foreign URL may be paid — and a listing is only as safe as the
 * loosest of them. So this file imports nothing but `viem` address helpers and runs
 * unchanged under Bun, a Cloudflare Worker and Node.
 */

/** Release fixtures belong in local checks, outside the buyer directory and sales. */
export const RELEASE_CHECK_PREFIX = "release-check-";
export const isReleaseCheckShop = (slug: string) => slug.startsWith(RELEASE_CHECK_PREFIX);

/** The only facilitator a listing may name: a buyer trusts that facilitator's signers and no other's. */
export const MARKETPLACE_FACILITATOR_URL = "https://facilitator.mapae.io";

/** Where an external seller's server publishes what it sells. */
export const MARKETPLACE_MANIFEST_PATH = "/.well-known/mapae.json";

export const MARKETPLACE_LIMITS = {
    /** Listable endpoints kept from one manifest. */
    endpoints: 30,
    /** Code points of a shop name. */
    name: 60,
    /** Code points of an endpoint description. */
    description: 200,
    /** Characters of an endpoint path. */
    path: 200,
} as const;

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const ORIGIN = new RegExp(`^https://((?:${LABEL}\\.)+${LABEL})(?::443)?/?$`, "i");
/**
 * An alphabetic or punycode top-level label. This is what rules out every spelling of an
 * IPv4 literal: a URL parser reads a host as IPv4 exactly when its last label is a number
 * (decimal, octal or `0x` hex), and no such label passes here.
 */
const TOP_LEVEL = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
/** Names that resolve inside somebody's network, or nowhere. */
const PRIVATE_SUFFIXES = [".local", ".internal", ".localhost", ".test"];

/**
 * The canonical `https://host` of a public origin, or null.
 *
 * HTTPS only, no credentials, the default port only, no path, query or fragment, and a
 * host that is a DNS name with a dot: no IP literal (v4 in any spelling, v6), no
 * single-label or private-use name, no non-ASCII (an IDN is written in punycode). The
 * input is matched as text first, so nothing a URL parser would quietly repair — a
 * backslash, a tab, a trailing dot, userinfo — gets through; the parser is then asked
 * only to agree, because it is what the eventual `fetch` will use.
 */
export function parsePublicOrigin(value: unknown): string | null {
    if (typeof value !== "string" || value.length > 300) return null;
    const host = ORIGIN.exec(value)?.[1]?.toLowerCase();
    if (host === undefined || host.length > 253) return null;
    const top = host.slice(host.lastIndexOf(".") + 1);
    if (!TOP_LEVEL.test(top) || PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null;
    const origin = `https://${host}`;
    try {
        const url = new URL(origin);
        if (url.hostname !== host || url.origin !== origin) return null;
    } catch {
        return null;
    }
    return origin;
}

const PATH = /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*\/?)?$/;

/**
 * Whether a path names one concrete resource: absolute, at most 200 characters, and made
 * of unreserved characters only — so no `:param`, no `*`, no query or fragment and no
 * percent-escape. Empty and dot segments are refused as well, because a URL parser
 * rewrites them and `origin + path` would then not be the URL that is fetched.
 */
export function isListablePath(value: unknown): value is string {
    return typeof value === "string"
        && value.length <= MARKETPLACE_LIMITS.path
        && PATH.test(value)
        && !value.split("/").some((segment) => segment === "." || segment === "..");
}

/** Whether a manifest endpoint can be listed at all: `GET` exactly, on a listable path. */
export function isListableEndpoint(method: unknown, path: unknown): path is string {
    return method === "GET" && isListablePath(path);
}

const PRICE = /^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/;
const MIN_PRICE_BASE = toTokenAmount("0.01");
const MAX_PRICE_BASE = toTokenAmount("10.00");

/** A listing price in token base units — a decimal string with at most 6 fraction digits, 0.01 to 10.00 — or null. */
export function parseListingPrice(value: unknown): bigint | null {
    if (typeof value !== "string" || value.length > 32 || !PRICE.test(value)) return null;
    const base = toTokenAmount(value);
    return base < MIN_PRICE_BASE || base > MAX_PRICE_BASE ? null : base;
}

/** A checksummed, non-zero address, or null. Any casing is accepted; a mixed-case value must carry a valid checksum. */
export function parseListingAddress(value: unknown): Address | null {
    if (typeof value !== "string" || !isAddress(value)) return null;
    const address = getAddress(value);
    return address === zeroAddress ? null : address;
}

/** The one spelling of a price: at least two fraction digits and no further trailing zero — `10000n` → `"0.01"`, `1500000n` → `"1.50"`. */
export function formatListingPrice(base: bigint): string {
    const [whole, fraction = ""] = fromTokenAmount(base).split(".");
    return `${whole}.${fraction.padEnd(2, "0")}`;
}

/**
 * Characters that change what a reader sees without being seen. The class is the seller
 * service's own (`apps/delegated-seller/marketplace/validation.ts`) — controls, format
 * characters (every bidi control, zero-width and tag character is `Cf`), private-use,
 * lone surrogates, unassigned code points, everything ignorable by default (Hangul
 * fillers, variation selectors) and the braille blank, sparing U+FE0F after a pictograph
 * — plus the line and paragraph separators, which would make a one-line text two.
 */
const INVISIBLE = /(?!(?<=\p{Extended_Pictographic})\uFE0F)[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;
/** More combining marks on one base than any script writes: a stack that draws over its neighbours. */
const MARK_STACK = /\p{M}{5,}/u;

/**
 * One line of visible text, 1..max code points, or null: NFC, runs of spaces collapsed,
 * trimmed, so the result is already what the seller service would store. Listing text is
 * read verbatim by a buyer's model, so a hidden character or an over-long value is refused
 * rather than repaired: a cut sentence is still the seller's sentence, with our length on it.
 */
function parseText(value: unknown, max: number): string | null {
    // The UTF-16 length bounds the work before code points are counted.
    if (typeof value !== "string" || value.length > max * 4) return null;
    const normalized = value.normalize("NFC");
    if (INVISIBLE.test(normalized) || MARK_STACK.test(normalized)) return null;
    const text = normalized.replace(/\s+/gu, " ").trim();
    const length = [...text].length;
    return length < 1 || length > max ? null : text;
}

/** One listed endpoint of an external shop. `price` is canonical ({@link formatListingPrice}), so equal prices are equal strings. */
export interface MarketplaceEndpoint {
    path: string;
    price: string;
    description: string;
    payTo: Address;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * One endpoint of a listing — `{path, price, description, payTo}` — rebuilt field by
 * field, or null when any field breaks its rule. It never throws.
 */
export function parseMarketplaceEndpoint(value: unknown): MarketplaceEndpoint | null {
    try {
        if (!isRecord(value) || !isListablePath(value.path)) return null;
        const price = parseListingPrice(value.price);
        const description = parseText(value.description, MARKETPLACE_LIMITS.description);
        const payTo = parseListingAddress(value.payTo);
        if (price === null || description === null || payTo === null) return null;
        return {path: value.path, price: formatListingPrice(price), description, payTo};
    } catch {
        return null;
    }
}

/** A listed item's URL, taken apart. `url` is `origin + path` and is the canonical spelling to store, compare and fetch. */
export interface ListingUrl {
    origin: string;
    path: string;
    url: string;
}

/**
 * An absolute URL that could be a listed item of an external shop — a public origin
 * followed by a listable path — or null. A URL with no path is the root path.
 */
export function parseListingUrl(value: unknown): ListingUrl | null {
    if (typeof value !== "string" || value.length > 600) return null;
    const match = /^(https:\/\/[^/?#]+)(\/[^?#]*)?$/i.exec(value);
    if (!match) return null;
    const origin = parsePublicOrigin(match[1]);
    const path = match[2] ?? "/";
    if (origin === null || !isListablePath(path)) return null;
    const url = origin + path;
    try {
        if (new URL(url).href !== url) return null;
    } catch {
        return null;
    }
    return {origin, path, url};
}

export type ManifestRefusal =
    | "malformed"
    | "unsupported_version"
    | "unsupported_chain"
    | "unsupported_asset"
    | "unsupported_facilitator"
    | "invalid_owner"
    | "invalid_name"
    | "invalid_endpoints";

/** What the marketplace keeps of a seller's manifest. */
export interface MarketplaceManifest {
    name: string;
    /** The wallet the server's operator declared, or null when the manifest declares none. */
    owner: Address | null;
    /** Listable endpoints in manifest order, one per path, at most {@link MARKETPLACE_LIMITS}.endpoints. */
    endpoints: MarketplaceEndpoint[];
    /** Entries of the manifest's `endpoints` that were not kept, for whatever reason. */
    skipped: number;
}

export type ManifestParseResult = {ok: true; manifest: MarketplaceManifest} | {ok: false; reason: ManifestRefusal};

/**
 * Reads an untrusted `/.well-known/mapae.json` — the value `JSON.parse` returned.
 *
 * The document is refused whole when it is not version 1 on GIWA Sepolia in MockUSDC
 * through {@link MARKETPLACE_FACILITATOR_URL}, when `owner` is present and is not a
 * non-zero address, or when `name` is not one line of 1..60 visible code points. An
 * endpoint is judged alone: one that is not `GET`, whose path is a pattern, whose price is
 * outside the rule, whose `payTo` is not a non-zero address, whose description is missing
 * or over-long, that repeats a path, or that comes after the 30th kept one is counted in
 * `skipped` and dropped. Never throws.
 */
export function parseMarketplaceManifest(value: unknown): ManifestParseResult {
    try {
        return readManifest(value);
    } catch {
        return {ok: false, reason: "malformed"};
    }
}

function readManifest(value: unknown): ManifestParseResult {
    const refuse = (reason: ManifestRefusal): ManifestParseResult => ({ok: false, reason});
    if (!isRecord(value)) return refuse("malformed");
    if (value.version !== 1) return refuse("unsupported_version");
    if (value.chain !== GIWA_SEPOLIA_CAIP2) return refuse("unsupported_chain");
    if (parseListingAddress(value.asset) !== MOCK_USDC.address) return refuse("unsupported_asset");
    if (value.facilitator !== MARKETPLACE_FACILITATOR_URL) return refuse("unsupported_facilitator");

    const declared = value.owner ?? null;
    const owner = declared === null ? null : parseListingAddress(declared);
    if (declared !== null && owner === null) return refuse("invalid_owner");

    const name = parseText(value.name, MARKETPLACE_LIMITS.name);
    if (name === null) return refuse("invalid_name");
    if (!Array.isArray(value.endpoints)) return refuse("invalid_endpoints");

    const endpoints: MarketplaceEndpoint[] = [];
    const paths = new Set<string>();
    for (const entry of value.endpoints as unknown[]) {
        if (endpoints.length === MARKETPLACE_LIMITS.endpoints) break;
        const endpoint = isRecord(entry) && isListableEndpoint(entry.method, entry.path) ? parseMarketplaceEndpoint(entry) : null;
        if (endpoint === null || paths.has(endpoint.path)) continue;
        paths.add(endpoint.path);
        endpoints.push(endpoint);
    }
    return {ok: true, manifest: {name, owner, endpoints, skipped: value.endpoints.length - endpoints.length}};
}
