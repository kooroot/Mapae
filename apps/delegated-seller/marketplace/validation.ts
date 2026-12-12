import {createHash} from "node:crypto";
import {toTokenAmount} from "@mapae/shared";
import {RELEASE_CHECK_PREFIX, MARKETPLACE_LIMITS, parseListingPrice, parseMarketplaceEndpoint, parsePublicOrigin} from "@mapae/shared/marketplace";
import {getAddress, isAddress, zeroAddress, type Address} from "viem";

/**
 * The marketplace's input rules. The service is the trust boundary: the web repeats
 * these for the form's sake only, and nothing here may assume it did.
 */

export type MarketplaceCode =
    | "disabled"
    | "unauthorized"
    | "invalid_request"
    | "invalid_slug"
    | "invalid_name"
    | "invalid_description"
    | "invalid_price"
    | "invalid_pay_to"
    | "invalid_origin"
    | "invalid_endpoints"
    | "slug_taken"
    | "origin_taken"
    | "registration_closed"
    | "quota"
    | "not_found"
    | "forbidden"
    | "suspended"
    | "storage_unavailable";

/** The message is the code and nothing else, so no input can ride an error into a log or a body. */
export class MarketplaceError extends Error {
    constructor(readonly code: MarketplaceCode) {
        super(code);
    }
}

export const LIMITS = {shops: 3, items: 30, registeredShops: 2000} as const;

const REGISTERED_SLUG = /^[a-z0-9][a-z0-9-]{2,39}$/;
const ITEM_KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * Names a registered shop may not take. Route segments and operator words, so that
 * `/s/<slug>` can never read as a part of the service, and the operator's own
 * prefixes, so that no stranger's shop reads as one of ours.
 */
const RESERVED_PREFIXES = [RELEASE_CHECK_PREFIX, "mapae", "demo-", "giwa", "upbit", "dunamu"];
const RESERVED_SLUGS = new Set([
    "admin", "api", "marketplace", "official", "support", "tickets", "settlements", "www",
    "static", "health", "metrics", "live", "s",
    "arcade", "app", "docs", "seller", "facilitator", "studio", "faucet",
]);
/** Segments the ticket and settlement routes own under `/s/<slug>/`. */
const RESERVED_ITEM_KEYS = new Set(["tickets", "settlements"]);

export function parseSlug(value: string): string {
    if (!REGISTERED_SLUG.test(value) || RESERVED_SLUGS.has(value) || RESERVED_PREFIXES.some((prefix) => value.startsWith(prefix))) {
        throw new MarketplaceError("invalid_slug");
    }
    return value;
}

export function isItemKey(value: string): boolean {
    return ITEM_KEY.test(value) && !RESERVED_ITEM_KEYS.has(value);
}

/**
 * Characters that change what a reader sees without being seen: controls, format
 * characters (every bidi control and zero-width character is `Cf`), private-use, lone
 * surrogates and unassigned code points, everything Unicode marks as ignorable by
 * default (the grapheme joiner, the Hangul fillers, variation selectors), and the
 * braille blank. One variation selector is spared where it does its job: U+FE0F right
 * after a pictograph, which is how a phone types a coffee cup.
 * Plain whitespace controls are spared here because they collapse to a space below.
 */
const INVISIBLE = /(?![\t\n\v\f\r])(?!(?<=\p{Extended_Pictographic})\uFE0F)[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]/u;
/** More combining marks on one base than any script writes: a stack that draws over its neighbours. */
const MARK_STACK = /\p{M}{5,}/u;

function parseText(value: string, min: number, max: number, code: MarketplaceCode): string {
    const normalized = value.normalize("NFC");
    if (INVISIBLE.test(normalized) || MARK_STACK.test(normalized)) throw new MarketplaceError(code);
    const text = normalized.replace(/\s+/gu, " ").trim();
    // Code points, not UTF-16 units: a Korean name and an emoji name get the same budget.
    const length = [...text].length;
    if (length < min || length > max) throw new MarketplaceError(code);
    return text;
}

/**
 * Words a name may not carry, so that no stranger's shop or item reads as the
 * operator's. Compared after compatibility folding, which is what catches full-width
 * and other styled spellings; look-alike letters from another script are not caught.
 */
const OPERATOR_WORDS = ["mapae", "마패", "official", "공식", "giwa", "upbit", "업비트", "dunamu", "두나무"];

/** Something a reader can see and say: at least one letter or digit, and none of the operator's words. */
function isNameable(text: string): boolean {
    const folded = text.normalize("NFKC").toLowerCase();
    return /[\p{L}\p{N}]/u.test(text) && !OPERATOR_WORDS.some((word) => folded.includes(word));
}

export function parseName(value: string): string {
    const name = parseText(value, 2, 60, "invalid_name");
    if (!isNameable(name)) throw new MarketplaceError("invalid_name");
    return name;
}
export const parseDescription = (value: string): string => parseText(value, 0, 200, "invalid_description");

const PRICE = /^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/;
const MIN_PRICE_BASE = toTokenAmount("0.01");
const MAX_PRICE_BASE = toTokenAmount("10.00");

export function parsePrice(value: string): bigint {
    if (value.length > 32 || !PRICE.test(value)) throw new MarketplaceError("invalid_price");
    const base = toTokenAmount(value);
    if (base < MIN_PRICE_BASE || base > MAX_PRICE_BASE) throw new MarketplaceError("invalid_price");
    return base;
}

/**
 * A public receiving address. A 66-character value is a private key someone pasted into
 * the wrong field: it is refused by the same rule as any other non-address, and the
 * refusal carries a code only — the value is never stored, logged or answered back.
 */
export function parsePayTo(value: string): Address {
    if (!isAddress(value)) throw new MarketplaceError("invalid_pay_to");
    const address = getAddress(value);
    if (address === zeroAddress) throw new MarketplaceError("invalid_pay_to");
    return address;
}

/** The canonical `https://host` of an external seller's server, by the rule the Worker and the buyer share. */
export function parseOrigin(value: string): string {
    const origin = parsePublicOrigin(value);
    if (origin === null) throw new MarketplaceError("invalid_origin");
    return origin;
}

/**
 * The item key a path is filed under. A path is case-sensitive and up to 200 characters,
 * a key is neither, so the readable part is only a label and the hash is the identity:
 * the same path gives the same key on every refresh, which is what lets an operator's
 * suspension find the item again. The hash also keeps a key clear of the segments the
 * ticket and settlement routes own.
 */
export function externalItemKey(path: string): string {
    const label = path.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "");
    const hash = createHash("sha256").update(path).digest("hex").slice(0, 12);
    return label ? `${label}-${hash}` : hash;
}

/** One endpoint of an external shop, validated, with the item key its path maps to. */
export interface ExternalEndpoint {
    key: string;
    path: string;
    priceBase: bigint;
    description: string;
    payTo: Address;
}

/**
 * An external shop's whole listing: 1 to 30 endpoints, each passing the shared rule, no
 * path twice. Any one failure refuses the list — the Worker sends only what it already
 * filtered, so a bad entry here is a caller that is not the Worker's code.
 */
export function parseEndpoints(value: unknown): ExternalEndpoint[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > MARKETPLACE_LIMITS.endpoints) throw new MarketplaceError("invalid_endpoints");
    const keys = new Set<string>();
    return value.map((entry: unknown) => {
        const endpoint = parseMarketplaceEndpoint(entry);
        const priceBase = endpoint && parseListingPrice(endpoint.price);
        // The description becomes the item's name, so it answers to the rule a hosted item's
        // name does. Only its length differs: the manifest's bound is the description's.
        if (!endpoint || !priceBase || !isNameable(endpoint.description)) throw new MarketplaceError("invalid_endpoints");
        // One key per path, so a repeated key is a repeated path (or a forged hash collision, refused alike).
        const key = externalItemKey(endpoint.path);
        if (keys.has(key)) throw new MarketplaceError("invalid_endpoints");
        keys.add(key);
        return {key, path: endpoint.path, priceBase, description: endpoint.description, payTo: endpoint.payTo};
    });
}
