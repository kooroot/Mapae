import {parseListingAddress, parseListingPrice, parseListingUrl} from "@mapae/shared/marketplace";
import {outputTerms, type OutputTerms} from "@mapae/shared/delivery";
import type {Address} from "viem";
import {parseFields, type InputName, type Values} from "./inputs";
import type {Product} from "./agent";
import {browsableShop, resourcePath, STORED_NAME} from "./contract";

export const SELLER_ORIGIN = "https://seller.mapae.io";
export const RESOURCE_BYTES = 16 * 1024;
export const GRANT_SECONDS = 300;

export type ProductRef = {slug: string; key: string};
export type Listing = ProductRef & Partial<OutputTerms> & {
    shop: string; name: string; description: string; price: string; payTo: Address; url: string; external: boolean; fields?: InputName[];
};
export type Quote = {listing: Listing; facilitators: Address[]; values?: Values};
export const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function productRef(value: unknown): ProductRef | null {
    if (!record(value) || typeof value.slug !== "string" || !STORED_NAME.test(value.slug) || !browsableShop(value.slug) ||
        typeof value.key !== "string" || !STORED_NAME.test(value.key)) return null;
    return {slug: value.slug, key: value.key};
}

export function parseFacilitators(value: unknown): Address[] | null {
    if (!Array.isArray(value) || value.length === 0 || value.length > 16) return null;
    const result = value.map(parseListingAddress);
    return result.every((a): a is Address => a !== null) ? result : null;
}

export function parseListing(value: unknown): Listing | null {
    const ref = productRef(value);
    if (!ref || !record(value) || typeof value.external !== "boolean" || typeof value.shop !== "string" || value.shop.length > 400 ||
        typeof value.name !== "string" || value.name.length > 400 || typeof value.description !== "string" || value.description.length > 2000 ||
        typeof value.price !== "string" || parseListingPrice(value.price) === null || typeof value.url !== "string") return null;
    const payTo = parseListingAddress(value.payTo);
    if (!payTo || (value.external ? parseListingUrl(value.url)?.url !== value.url : value.url !== SELLER_ORIGIN + resourcePath(ref.slug, ref.key))) return null;
    const fields = value.fields === undefined ? [] : parseFields(value.fields);
    const terms = outputTerms(value);
    if (!fields || !terms || ((fields.length || terms.required.length) && !value.external)) return null;
    return {...ref, ...(fields.length ? {fields} : {}), ...(terms.required.length ? terms : {}), shop: value.shop, name: value.name, description: value.description, price: value.price, payTo, url: value.url, external: value.external};
}

/** A new catalogue entry at an old key requires a new decision. */
export function sameListing(a: Listing, b: Listing): boolean {
    return a.slug === b.slug && a.key === b.key && a.shop === b.shop && a.name === b.name && a.description === b.description &&
        a.price === b.price && a.payTo === b.payTo && a.url === b.url && a.external === b.external &&
        (a.fields ?? []).join() === (b.fields ?? []).join() && (a.required ?? []).join() === (b.required ?? []).join() &&
        a.timing?.field === b.timing?.field && a.timing?.minutes === b.timing?.minutes;
}

export function parseQuote(value: unknown, product: Product): Quote {
    const listing = record(value) && parseListing(value.listing);
    const facilitators = record(value) && parseFacilitators(value.facilitators);
    const {shop, item} = product;
    if (!listing || !facilitators || !sameListing(listing, {
        slug: shop.slug, key: item.key, name: item.name, shop: shop.name, description: item.description,
        url: item.url ?? SELLER_ORIGIN + resourcePath(shop.slug, item.key),
        price: item.price, payTo: listing.payTo, fields: listing.fields, required: listing.required, timing: listing.timing, external: shop.kind === "external",
    })) throw new Error("listing_changed");
    return {listing, facilitators};
}

export const checkoutPost = (path: "quote" | "purchase", payload: unknown, signal: AbortSignal) =>
    fetch(`/api/marketplace/${path}`, {
        method: "POST", signal, body: JSON.stringify(payload), headers: {"content-type": "application/json"},
        cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
    });

export async function readQuote(product: Product, signal: AbortSignal): Promise<Quote> {
    const response = await checkoutPost("quote", {slug: product.shop.slug, key: product.item.key}, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
    if (!response.ok) throw new Error("quote_unavailable");
    return parseQuote(await response.json(), product);
}

/** Present a redemption code only when the hosted ticket identifies the same item and settled transaction. */
export function ticketCode(text: string, ref: ProductRef, transaction: string | undefined | null): string | null {
    if (!transaction) return null;
    try {
        const data: unknown = JSON.parse(text);
        if (!record(data) || !record(data.ticket)) return null;
        const {code, shop, item} = data.ticket;
        return record(shop) && shop.slug === ref.slug && record(item) && item.key === ref.key &&
            data.ticket.transaction === transaction && typeof code === "string" && /^[0-9a-hjkmnp-tv-z]{16}$/.test(code) ? code : null;
    } catch {return null;}
}
