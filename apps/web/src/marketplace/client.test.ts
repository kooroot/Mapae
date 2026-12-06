import {afterEach, describe, expect, test} from "bun:test";
import {createSiweMessage} from "viem/siwe";
import {checkMarketSiweMessage, connectServer, createShop, MarketError, readMarketSession, readMine, readShelf, readShops, saveItem, updateShop} from "./client";

const OWNER = "0x00000000000000000000000000000000000000a1";
const PAY_TO = "0x00000000000000000000000000000000000000b2";
const SHOP = {slug: "tea-house", name: "Tea House", kind: "hosted", payTo: PAY_TO, status: "listed", createdAt: 1_790_000_000_000};
const SERVER = {slug: "report-api", name: "Report API", kind: "external", origin: "https://api.example.com", status: "listed", createdAt: 1_790_000_000_000};
const ITEM = {key: "oolong", name: "Oolong", description: "A pot", price: "1.50", state: "listed"};
const realFetch = globalThis.fetch;
afterEach(() => {globalThis.fetch = realFetch;});

function answer(status: number, body: unknown, seen: Request[] = []) {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        seen.push(new Request(new URL(String(input), "https://marketplace.mapae.io"), init));
        return Response.json(body, {status});
    }) as typeof fetch;
    return seen;
}

async function refusal(promise: Promise<unknown>): Promise<MarketError> {
    try {await promise;} catch (e) {if (e instanceof MarketError) return e;}
    throw new Error("expected a MarketError");
}

const message = (over: Partial<Parameters<typeof createSiweMessage>[0]> = {}) => createSiweMessage({
    address: OWNER, chainId: 91342, domain: "marketplace.mapae.io", uri: "https://marketplace.mapae.io/", version: "1", nonce: "abcdefgh12345678", ...over,
});
const expected = {owner: OWNER, host: "marketplace.mapae.io", origin: "https://marketplace.mapae.io"} as const;

describe("the SIWE message the page agrees to sign", () => {
    test("names this host, this origin's root, GIWA Sepolia and the connected wallet", () => {
        expect(checkMarketSiweMessage(message(), expected)).toBe(true);
    });

    test.each([
        ["another host", {domain: "faucet.mapae.io"}],
        ["another path", {uri: "https://marketplace.mapae.io/ko/arcade"}],
        ["another chain", {chainId: 1}],
        ["another wallet", {address: "0x00000000000000000000000000000000000000c3"}],
    ] as const)("refuses %s", (_name, over) => {
        expect(checkMarketSiweMessage(message(over), expected)).toBe(false);
    });

    test("refuses text that is not a SIWE message", () => {
        expect(checkMarketSiweMessage("sign this to list your shop", expected)).toBe(false);
    });
});

describe("marketplace requests", () => {
    test("browsing is a plain same-origin GET with no wallet named, and the cursor rides the query", async () => {
        const seen = answer(200, {shops: [{slug: "tea-house", name: "Tea House", kind: "hosted", official: false, items: 1}], next: "tea-house"});
        const page = await readShops();
        expect(page.next).toBe("tea-house");
        await readShops("tea-house");
        expect(seen.map((r) => [r.method, new URL(r.url).pathname + new URL(r.url).search])).toEqual([["GET", "/api/marketplace/shops"], ["GET", "/api/marketplace/shops?after=tea-house"]]);
        expect(seen[0]!.headers.get("X-Mapae-Wallet")).toBeNull();
        expect(seen[0]!.headers.get("Content-Type")).toBeNull();
    });

    test("a shelf answered for another shop is refused", async () => {
        answer(200, {slug: "tea-house", name: "Tea House", items: []});
        expect((await readShelf("tea-house")).items).toEqual([]);
        answer(200, {slug: "other-shop", name: "Other", items: []});
        expect((await refusal(readShelf("tea-house"))).code).toBe("invalid_response");
    });

    test("seller requests name the wallet, send JSON and return only validated values", async () => {
        const seen = answer(201, SHOP);
        expect((await createShop(OWNER, {slug: "tea-house", name: "Tea House", payTo: PAY_TO})).slug).toBe("tea-house");
        answer(200, SHOP, seen);
        await updateShop(OWNER, "tea-house", {name: "Tea House", payTo: PAY_TO});
        answer(200, ITEM, seen);
        expect((await saveItem(OWNER, "tea-house", "oolong", {name: "Oolong", description: "A pot", price: "1.50", listed: true})).state).toBe("listed");
        expect(seen.map((r) => [r.method, new URL(r.url).pathname])).toEqual([["POST", "/api/marketplace/shops"], ["PUT", "/api/marketplace/shops/tea-house"], ["PUT", "/api/marketplace/shops/tea-house/items/oolong"]]);
        for (const r of seen) {
            expect(r.headers.get("X-Mapae-Wallet")).toBe(OWNER);
            expect(r.headers.get("Content-Type")).toBe("application/json");
        }
        expect(await seen[0]!.json() as unknown).toEqual({slug: "tea-house", name: "Tea House", payTo: PAY_TO});
        expect(await seen[2]!.json() as unknown).toEqual({name: "Oolong", description: "A pot", price: "1.50", listed: true});
    });

    test("connecting a server sends its origin and nothing else, and returns what was imported", async () => {
        const seen = answer(201, {shop: SERVER, imported: 2, skipped: 1});
        expect(await connectServer(OWNER, "report-api", "https://api.example.com")).toEqual({shop: SERVER, imported: 2, skipped: 1} as never);
        expect([seen[0]!.method, new URL(seen[0]!.url).pathname]).toEqual(["PUT", "/api/marketplace/external/report-api"]);
        expect(seen[0]!.headers.get("X-Mapae-Wallet")).toBe(OWNER);
        expect(await seen[0]!.json() as unknown).toEqual({origin: "https://api.example.com"});
    });

    test("an import answered for another shop, another server or a hosted shop is refused", async () => {
        for (const body of [{shop: {...SERVER, slug: "other-api"}, imported: 1, skipped: 0}, {shop: {...SERVER, origin: "https://evil.example.com"}, imported: 1, skipped: 0}, {shop: SHOP, imported: 1, skipped: 0}, SERVER]) {
            answer(200, body);
            expect((await refusal(connectServer(OWNER, "report-api", "https://api.example.com"))).code).toBe("invalid_response");
        }
    });

    test("each reason a server cannot be listed reaches the page as its own code", async () => {
        const codes = [["invalid_origin", 400], ["manifest_unreachable", 502], ["manifest_invalid", 422], ["facilitator_unsupported", 422], ["owner_missing", 422], ["owner_mismatch", 403], ["no_listable_endpoints", 422], ["origin_taken", 409], ["invalid_endpoints", 400]] as const;
        for (const [code, status] of codes) {
            answer(status, {error: {code}});
            expect((await refusal(connectServer(OWNER, "report-api", "https://api.example.com"))).code).toBe(code);
        }
    });

    test("a reply outside the contract is an invalid response, never shown", async () => {
        answer(200, {...SHOP, status: "hidden"});
        expect((await refusal(createShop(OWNER, {slug: "tea-house", name: "Tea House", payTo: PAY_TO}))).code).toBe("invalid_response");
        answer(200, {shops: [], settings: {registration: "open"}, limits: {shops: 3, items: 30}});
        expect((await refusal(readMine(OWNER))).code).toBe("invalid_response");
        answer(200, {owner: "0x00000000000000000000000000000000000000c3"});
        expect((await refusal(readMarketSession(OWNER))).code).toBe("invalid_response");
    });

    test("401 always asks for a fresh sign-in; known codes pass through and unknown ones read as unavailable", async () => {
        answer(401, {error: {code: "anything"}});
        expect((await refusal(readMine(OWNER))).code).toBe("login_required");
        answer(409, {error: {code: "slug_taken"}});
        expect((await refusal(createShop(OWNER, {slug: "tea-house", name: "Tea House", payTo: PAY_TO}))).code).toBe("slug_taken");
        answer(503, {error: {code: "marketplace_off"}});
        expect((await refusal(readMine(OWNER))).code).toBe("marketplace_off");
        answer(403, {error: {code: "origin_denied"}});
        expect((await refusal(readMine(OWNER))).code).toBe("unavailable");
        answer(500, "oops");
        expect((await refusal(readShops())).code).toBe("unavailable");
    });

    test("a failed fetch is a network error", async () => {
        globalThis.fetch = (async () => {throw new TypeError("Failed to fetch");}) as unknown as typeof fetch;
        expect((await refusal(readShops())).code).toBe("network");
    });
});
