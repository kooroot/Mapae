import {expect, test} from "bun:test";
import {parseListingUrl} from "@mapae/shared";
import {getAddress} from "viem";
import {lookupExternalListing} from "./marketplace-listing.js";

const MARKETPLACE = new URL("https://seller.mapae.io");
const PAYEE = getAddress("0x2000000000000000000000000000000000000001");
const listing = parseListingUrl("https://shop.example.com/reports/daily")!;
const record = {shop: {slug: "acme", name: "Acme"}, item: {key: "reports-daily", name: "Daily report"}, price: "1.50", payTo: PAYEE, url: listing.url};

function answering(response: () => Response) {
    const calls: {url: string; init?: RequestInit}[] = [];
    const impl = (async (url: URL, init?: RequestInit) => {
        calls.push({url: String(url), init});
        return response();
    }) as unknown as typeof fetch;
    return {impl, calls};
}

test("a listed URL yields the recipient and the price ceiling, from one redirect-refusing request to the marketplace", async () => {
    const {impl, calls} = answering(() => Response.json(record));
    const result = await lookupExternalListing(MARKETPLACE, listing, impl);
    expect(result).toEqual({ok: true, expected: {payTo: PAYEE, maxAmount: 1_500_000n}});
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://seller.mapae.io/marketplace/listing?url=https%3A%2F%2Fshop.example.com%2Freports%2Fdaily");
    expect(calls[0]!.init?.redirect).toBe("error");
});

test("404 is NOT_LISTED; any other status or a transport failure is SELLER_UNAVAILABLE", async () => {
    const missing = await lookupExternalListing(MARKETPLACE, listing, answering(() => Response.json({error: {code: "not_found"}}, {status: 404})).impl);
    expect(missing).toMatchObject({ok: false, code: "NOT_LISTED"});
    const down = await lookupExternalListing(MARKETPLACE, listing, answering(() => new Response("down", {status: 503})).impl);
    expect(down).toMatchObject({ok: false, code: "SELLER_UNAVAILABLE", status: 503});
    const dead = await lookupExternalListing(MARKETPLACE, listing, (async () => {
        throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch);
    expect(dead).toMatchObject({ok: false, code: "SELLER_UNAVAILABLE"});
});

test("a 200 that is not this URL's well-formed listing is refused, never read as permission", async () => {
    const zero = "0x0000000000000000000000000000000000000000";
    for (const body of [
        {...record, url: "https://shop.example.com/reports/weekly"},
        {...record, url: `${listing.url}/`},
        {...record, payTo: zero},
        {...record, payTo: "not-an-address"},
        {...record, price: "10.01"},
        {...record, price: 1.5},
        {...record, price: undefined},
        null,
        [],
        "ok",
    ]) {
        const result = await lookupExternalListing(MARKETPLACE, listing, answering(() => Response.json(body)).impl);
        expect(result).toMatchObject({ok: false, code: "SELLER_UNAVAILABLE"});
    }
    const notJson = await lookupExternalListing(MARKETPLACE, listing, answering(() => new Response("<html>", {status: 200})).impl);
    expect(notJson).toMatchObject({ok: false, code: "SELLER_UNAVAILABLE"});
});
