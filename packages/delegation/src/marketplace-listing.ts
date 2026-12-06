import {parseListingAddress, parseListingPrice, redactForLog, type ListingUrl} from "@mapae/shared";
import type {OfferExpectation} from "./payment-client.js";

const LISTING_TIMEOUT_MS = 10_000;

export type ExternalListingLookup =
    | {ok: true; expected: OfferExpectation}
    | {ok: false; code: "NOT_LISTED" | "SELLER_UNAVAILABLE"; status?: number; detail: string};

/**
 * Ask the marketplace whether a URL on another origin is a listed item, and on what terms.
 *
 * This is the only thing that lets a payment leave the operator's seller origin. The
 * server at that URL writes its own 402, receives the signed leaf and returns text a
 * model will read, so the buyer needs one statement about it that the server did not
 * author: the marketplace's record of who is paid and the most it may cost. Anything
 * short of a well-formed 200 for exactly this URL is a refusal, and the caller then sends
 * the foreign origin nothing at all.
 */
export async function lookupExternalListing(
    marketplaceUrl: URL,
    listing: ListingUrl,
    fetchImpl: typeof fetch = fetch,
): Promise<ExternalListingLookup> {
    const lookup = new URL("/marketplace/listing", marketplaceUrl);
    lookup.searchParams.set("url", listing.url);
    let body: unknown;
    try {
        const response = await fetchImpl(lookup, {
            headers: {Accept: "application/json"},
            redirect: "error",
            signal: AbortSignal.timeout(LISTING_TIMEOUT_MS),
        });
        if (response.status === 404) {
            return {ok: false, code: "NOT_LISTED", status: 404, detail: "this URL is not a listed marketplace item — nothing was sent to it"};
        }
        if (response.status !== 200) {
            return {ok: false, code: "SELLER_UNAVAILABLE", status: response.status, detail: "the marketplace did not answer the listing lookup — nothing was sent to the URL"};
        }
        body = await response.json();
    } catch (error) {
        return {ok: false, code: "SELLER_UNAVAILABLE", detail: `listing lookup failed: ${redactForLog(error)}`};
    }
    const record = (typeof body === "object" && body !== null ? body : {}) as {url?: unknown; payTo?: unknown; price?: unknown};
    const payTo = parseListingAddress(record.payTo);
    const maxAmount = parseListingPrice(record.price);
    if (record.url !== listing.url || payTo === null || maxAmount === null) {
        return {ok: false, code: "SELLER_UNAVAILABLE", detail: "the marketplace returned a malformed listing — nothing was sent to the URL"};
    }
    return {ok: true, expected: {payTo, maxAmount}};
}
