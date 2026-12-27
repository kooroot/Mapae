import {afterEach, describe, expect, spyOn, test} from "bun:test";
import {Database} from "bun:sqlite";
import {readFileSync} from "node:fs";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";
import {parseSiweMessage} from "viem/siwe";
import {profileRepository, type ProfileRepository} from "../arcade/profile/repository";
import {d1} from "../arcade/profile/test-db";
import {FAUCET_ORIGIN, faucetApi} from "../faucet/api";
import {MARKETPLACE_ORIGIN, marketplaceApi, type MarketplaceApiDependencies} from "./api";

const now = 1_790_870_000_000;
const TOKEN = "m".repeat(40);
const PAY_TO = "0x00000000000000000000000000000000000000b2";
const SERVICE = "https://seller.mapae.io";
const SHOP = {slug: "tea-house", name: "Tea House", payTo: PAY_TO, kind: "hosted", status: "listed", createdAt: now};
const ITEM = {key: "oolong", name: "Oolong", description: "A pot", price: "1.50", state: "listed", url: `${SERVICE}/s/tea-house/oolong`};
const MINE = {shops: [{...SHOP, items: [ITEM]}], settings: {registration: "open", review: "off"}, limits: {shops: 3, items: 30}};
const PAGE = {version: 1, shops: [{slug: "demo-cafe", name: "Demo Cafe", kind: "hosted", official: true, items: 2, url: `${SERVICE}/s/demo-cafe`}, {slug: "tea-house", name: "Tea House", kind: "hosted", official: false, items: 1, url: `${SERVICE}/s/tea-house`}], next: null};
const MANIFEST = {version: 1, notice: "trial", slug: "tea-house", name: "Tea House", payTo: PAY_TO, network: "eip155:91342", asset: PAY_TO, facilitator: "https://facilitator.mapae.io", items: [{key: "oolong", name: "Oolong", description: "A pot", price: "1.50", url: `${SERVICE}/s/tea-house/oolong`}]};

const dbs: Database[] = [];
afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
});
function repo(): ProfileRepository {
    const db = new Database(":memory:");
    dbs.push(db);
    db.exec(readFileSync(new URL("../../schema/arcade.sql", import.meta.url), "utf8"));
    return profileRepository(d1(db));
}

type Call = {url: string; method: string; headers: Record<string, string>; init?: RequestInit; body?: unknown};
/** A fake shop service: every call recorded, answered by the handler the test sets (the public reads by default). */
function network(handler?: (call: Call) => Response) {
    const calls: Call[] = [];
    const fetcher = async (url: string, init?: RequestInit) => {
        const call: Call = {url, method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, init, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined};
        calls.push(call);
        if (handler) return handler(call);
        if (url === `${SERVICE}/marketplace/shops`) return Response.json(PAGE);
        if (url === `${SERVICE}/s/tea-house`) return Response.json(MANIFEST);
        return Response.json({error: {code: "not_found"}}, {status: 404});
    };
    return {fetcher, calls};
}

function deps(repository: ProfileRepository, fetcher: MarketplaceApiDependencies["fetcher"], extra: Partial<MarketplaceApiDependencies> = {}): MarketplaceApiDependencies {
    return {repo: repository, serviceToken: TOKEN, fetcher, now, ...extra};
}

const request = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}, site = MARKETPLACE_ORIGIN) =>
    new Request(`${site}/api/marketplace${path}`, {method, headers: {Origin: site, "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.7", ...headers}, ...(body === undefined ? {} : {body: JSON.stringify(body)})});
const cookie = (r: Response, name: string) => r.headers.getSetCookie().find((v) => v.startsWith(name + "="))?.split(";")[0] ?? "";
const code = async (r: Response) => (await r.json<{error: {code: string}}>()).error.code;

async function login(repository: ProfileRepository, user = privateKeyToAccount(generatePrivateKey()), ip = "203.0.113.7", site = MARKETPLACE_ORIGIN) {
    const {fetcher} = network();
    const development = site !== MARKETPLACE_ORIGIN;
    const challenge = await marketplaceApi(request("/challenge", "POST", {address: user.address}, {"CF-Connecting-IP": ip}, site), deps(repository, fetcher, {development}));
    expect(challenge.status).toBe(200);
    const {message} = await challenge.json<{message: string}>();
    const response = await marketplaceApi(request("/login", "POST", {signature: await user.signMessage({message})}, {Cookie: cookie(challenge, "__Host-mapae-market-challenge")}, site), deps(repository, fetcher, {development}));
    expect(response.status).toBe(200);
    return {user, owner: user.address.toLowerCase(), message, headers: {Cookie: cookie(response, "__Host-mapae-market-session"), "X-Mapae-Wallet": user.address}};
}

describe("origin and routes", () => {
    test("answers only on marketplace.mapae.io, or a loopback dev server", async () => {
        const {fetcher} = network(), repository = repo();
        for (const site of ["https://mapae.io", "https://app.mapae.io", "https://faucet.mapae.io", "https://seller.mapae.io", "http://127.0.0.1:5174"]) {
            expect((await marketplaceApi(request("/shops", "GET", undefined, {}, site), deps(repository, fetcher))).status, site).toBe(403);
        }
        expect((await marketplaceApi(request("/shops", "GET", undefined, {}, "http://127.0.0.1:5174"), deps(repository, fetcher, {development: true}))).status).toBe(200);
        expect((await marketplaceApi(request("/shops", "GET", undefined, {}, "https://evil.test"), deps(repository, fetcher, {development: true}))).status).toBe(403);
        expect((await marketplaceApi(request("/shops", "GET", undefined, {"Sec-Fetch-Site": "cross-site"}), deps(repository, fetcher))).status).toBe(403);
        expect((await marketplaceApi(request("/shops", "GET", undefined, {Origin: "https://evil.test"}), deps(repository, fetcher))).status).toBe(403);
    });

    test("a write needs this origin and a JSON body, so a cross-site form can never send one", async () => {
        const {fetcher, calls} = network(), repository = repo(), session = await login(repository);
        const body = JSON.stringify({slug: "tea-house", name: "Tea House", payTo: PAY_TO});
        for (const headers of [{"Content-Type": "text/plain"}, {"Content-Type": "application/x-www-form-urlencoded"}]) {
            const response = await marketplaceApi(request("/shops", "POST", undefined, {...session.headers, ...headers}), deps(repository, fetcher));
            expect(response.status).toBe(403);
        }
        const noOrigin = new Request(`${MARKETPLACE_ORIGIN}/api/marketplace/shops`, {method: "POST", headers: {"Content-Type": "application/json", ...session.headers}, body});
        expect((await marketplaceApi(noOrigin, deps(repository, fetcher))).status).toBe(403);
        expect(calls).toHaveLength(0);
    });

    test("unknown paths, methods and queries are refused before anything is read", async () => {
        const {fetcher, calls} = network(), repository = repo();
        for (const path of ["/other", "/external", "/external/", "/external/report-api/items", "/shops/", "/shops/tea-house/items", "/shops/tea-house/items/oolong/extra", "/shops/tea-house/orders/1", "/mine/x"]) {
            expect((await marketplaceApi(request(path), deps(repository, fetcher))).status, path).toBe(404);
        }
        for (const [path, method] of [["/shops", "PUT"], ["/shops", "DELETE"], ["/shops/tea-house", "POST"], ["/shops/tea-house", "DELETE"], ["/shops/tea-house/items/oolong", "GET"], ["/shops/tea-house/items/oolong", "DELETE"], ["/mine", "POST"], ["/session", "POST"], ["/login", "GET"], ["/external/report-api", "GET"], ["/external/report-api", "POST"], ["/external/report-api", "DELETE"]] as const) {
            expect((await marketplaceApi(request(path, method, method === "GET" ? undefined : {}), deps(repository, fetcher))).status, `${method} ${path}`).toBe(405);
        }
        for (const path of ["/shops?after=Tea", "/shops?after=a&x=1", "/shops?owner=x", "/shops/tea-house?x=1", "/mine?owner=0x1", "/session?x"]) {
            expect((await marketplaceApi(request(path), deps(repository, fetcher))).status, path).toBe(403);
        }
        expect(calls).toHaveLength(0);
    });
});

describe("browsing", () => {
    test("operator release fixtures have no directory entry or public shelf", async () => {
        const slug = "release-check-261212";
        const {fetcher, calls} = network(() => Response.json({...PAGE, shops: [
            ...PAGE.shops, {...PAGE.shops[0], official: false, slug},
        ]}));
        const response = await marketplaceApi(request("/shops"), deps(repo(), fetcher));
        expect((await response.json<{shops: {slug: string}[]}>()).shops.map(shop => shop.slug)).toEqual(PAGE.shops.map(shop => shop.slug));
        expect((await marketplaceApi(request(`/shops/${slug}`), deps(repo(), fetcher))).status).toBe(404);
        expect(calls).toHaveLength(1);
    });

    test("the directory is the service's public list, reduced to what a buyer reads, with no credential sent", async () => {
        const {fetcher, calls} = network();
        const response = await marketplaceApi(request("/shops"), deps(repo(), fetcher));
        expect(response.status).toBe(200);
        expect(await response.json<unknown>()).toEqual({shops: [{slug: "demo-cafe", name: "Demo Cafe", kind: "hosted", official: true, items: 2}, {slug: "tea-house", name: "Tea House", kind: "hosted", official: false, items: 1}], next: null});
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({url: `${SERVICE}/marketplace/shops`, method: "GET"});
        expect(calls[0]?.init?.redirect).toBe("manual");
        expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
        expect(calls[0]?.headers).toEqual({Accept: "application/json"});
    });

    test("browsing works with no service token and no session", async () => {
        const {fetcher} = network();
        const bare = new Request(`${MARKETPLACE_ORIGIN}/api/marketplace/shops`);
        expect((await marketplaceApi(bare, deps(repo(), fetcher, {serviceToken: undefined}))).status).toBe(200);
    });

    test("the page cursor is passed on as a slug and nothing else", async () => {
        const {fetcher, calls} = network(() => Response.json({version: 1, shops: [], next: null}));
        expect((await marketplaceApi(request("/shops?after=tea-house"), deps(repo(), fetcher))).status).toBe(200);
        expect(calls[0]?.url).toBe(`${SERVICE}/marketplace/shops?after=tea-house`);
    });

    test("a shop's shelf is its manifest's items, without the manifest's addresses", async () => {
        const {fetcher, calls} = network();
        const response = await marketplaceApi(request("/shops/tea-house"), deps(repo(), fetcher));
        expect(await response.json<unknown>()).toEqual({slug: "tea-house", name: "Tea House", kind: "hosted", items: [{key: "oolong", name: "Oolong", description: "A pot", price: "1.50"}]});
        expect(calls[0]).toMatchObject({url: `${SERVICE}/s/tea-house`, method: "GET", headers: {Accept: "application/json"}});
    });

    test("an unlisted or unknown shop is not found; the arcade's shop and a malformed name never reach the service", async () => {
        const {fetcher, calls} = network(), repository = repo();
        const missing = await marketplaceApi(request("/shops/ghost"), deps(repository, fetcher));
        expect([missing.status, await code(missing)]).toEqual([404, "not_found"]);
        expect(calls).toHaveLength(1);
        for (const slug of ["mapae-arcade", "Tea", "tea_house", "..", "%2e%2e", "tea-house%2Ftickets%2Fx"]) {
            expect((await marketplaceApi(request(`/shops/${slug}`), deps(repository, fetcher))).status, slug).toBe(404);
        }
        expect(calls).toHaveLength(1);
    });

    test("a reply that is not the contract is unavailable, never forwarded", async () => {
        const repository = repo();
        const replies = [
            () => Response.json({version: 1, shops: [{slug: "tea-house", name: "Tea House", items: 1}], next: null}),
            () => new Response("<html>", {status: 200}),
            () => Response.json({}, {status: 502}),
            () => new Response(null, {status: 302, headers: {Location: "https://evil.test/"}}),
            () => new Response("x".repeat(300_000), {status: 200}),
            () => new Response("{}", {status: 200, headers: {"Content-Length": "999999"}}),
        ];
        for (const reply of replies) {
            const {fetcher} = network(reply);
            const response = await marketplaceApi(request("/shops"), deps(repository, fetcher));
            expect([response.status, await code(response)]).toEqual([503, "unavailable"]);
        }
        // Well-formed answers past the size limit: only the bound refuses these, first by the advertised length, then by the bytes read.
        const page = JSON.stringify({version: 1, shops: [], next: null});
        for (const reply of [() => new Response(page, {status: 200, headers: {"Content-Length": "999999"}}), () => new Response(page + " ".repeat(300_000), {status: 200})]) {
            const response = await marketplaceApi(request("/shops"), deps(repository, network(reply).fetcher));
            expect([response.status, await code(response)]).toEqual([503, "unavailable"]);
        }
        expect((await marketplaceApi(request("/shops"), deps(repository, network(() => new Response(page + " ".repeat(1000), {status: 200})).fetcher))).status).toBe(200);
        const {fetcher} = network(() => {throw new Error("connect ECONNREFUSED https://seller.mapae.io/secret");});
        const down = await marketplaceApi(request("/shops/tea-house"), deps(repository, fetcher));
        expect(await down.text()).toBe('{"error":{"code":"unavailable"}}');
    });

    test("a good answer is cached at the edge for a short while, and a hit keeps its max-age", async () => {
        const {fetcher, calls} = network(), repository = repo(), store = new Map<string, Response>();
        // The zone hands an entry back with its Browser Cache TTL in place of the stored life.
        const cache = Promise.resolve({
            match: async (key: Request) => {
                const hit = store.get(key.url)?.clone();
                return hit && new Response(hit.body, {status: hit.status, headers: {...Object.fromEntries(hit.headers), "cache-control": "public, max-age=14400"}});
            },
            put: async (key: Request, value: Response) => {store.set(key.url, value);},
        } as unknown as Cache);
        const first = await marketplaceApi(request("/shops"), deps(repository, fetcher, {cache}));
        expect(first.headers.get("Cache-Control")).toBe("public, max-age=30");
        const hit = await marketplaceApi(request("/shops"), deps(repository, fetcher, {cache}));
        expect(hit.headers.get("Cache-Control")).toBe("public, max-age=30");
        expect((await hit.json<{shops: unknown[]}>()).shops).toHaveLength(2);
        expect(calls).toHaveLength(1);
        // Another page and a shelf are their own entries; a refusal is never stored.
        await marketplaceApi(request("/shops?after=tea-house"), deps(repository, fetcher, {cache}));
        await marketplaceApi(request("/shops/ghost"), deps(repository, fetcher, {cache}));
        expect(calls).toHaveLength(3);
        expect([...store.keys()]).toEqual([`${MARKETPLACE_ORIGIN}/api/marketplace/shops`]);
    });

    test("one network can read the directory 120 times a minute", async () => {
        const {fetcher} = network(), repository = repo();
        for (let i = 0; i < 120; i++) expect((await marketplaceApi(request("/shops"), deps(repository, fetcher))).status).toBe(200);
        const blocked = await marketplaceApi(request("/shops/tea-house"), deps(repository, fetcher));
        expect([blocked.status, await code(blocked)]).toEqual([429, "rate_limited"]);
        expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
        expect((await marketplaceApi(request("/shops", "GET", undefined, {"CF-Connecting-IP": "198.51.100.9"}), deps(repository, fetcher))).status).toBe(200);
        expect((await marketplaceApi(request("/shops"), deps(repository, fetcher, {now: now + 60_000}))).status).toBe(200);
    });

    test("the default network adapter preserves the Workers fetch receiver", async () => {
        const net = network();
        // Workerd rejects native fetch called as service.fetcher(...). An injected arrow-function fake does not.
        const nativeFetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(function(this: unknown, input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) {
            if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
            return net.fetcher(String(input), init);
        }, {preconnect: globalThis.fetch.preconnect}));
        try {
            expect((await marketplaceApi(request("/shops"), deps(repo(), undefined))).status).toBe(200);
        } finally {nativeFetch.mockRestore();}
    });
});

describe("SIWE on the marketplace origin", () => {
    test("the message names marketplace.mapae.io, its root and GIWA Sepolia, and says it authorizes no payment", async () => {
        const signed = await login(repo());
        expect(parseSiweMessage(signed.message)).toMatchObject({domain: "marketplace.mapae.io", uri: "https://marketplace.mapae.io/", chainId: 91342, address: signed.user.address});
        expect(signed.message).toContain("Sign in to Mapae Marketplace to manage your briefings, tasks and shops. This does not authorize payments or spending.");
        expect(signed.headers.Cookie.startsWith("__Host-mapae-market-session=")).toBe(true);
    });

    test("the session lasts a day, is HttpOnly and SameSite=Strict, and names its owner", async () => {
        const repository = repo(), {fetcher} = network(), user = privateKeyToAccount(generatePrivateKey());
        const challenge = await marketplaceApi(request("/challenge", "POST", {address: user.address}), deps(repository, fetcher));
        const {message} = await challenge.json<{message: string}>();
        const response = await marketplaceApi(request("/login", "POST", {signature: await user.signMessage({message})}, {Cookie: cookie(challenge, "__Host-mapae-market-challenge")}), deps(repository, fetcher));
        const set = response.headers.getSetCookie().find((v) => v.startsWith("__Host-mapae-market-session=")) ?? "";
        for (const attribute of ["Path=/", "HttpOnly", "Secure", "SameSite=Strict", "Max-Age=86400"]) expect(set).toContain(attribute);
        const headers = {Cookie: set.split(";")[0]!, "X-Mapae-Wallet": user.address};
        const session = await marketplaceApi(request("/session", "GET", undefined, headers), deps(repository, fetcher));
        expect(await session.json<unknown>()).toEqual({owner: user.address.toLowerCase()});
        expect((await marketplaceApi(request("/session", "GET", undefined, headers), deps(repository, fetcher, {now: now + 86_400_001}))).status).toBe(401);
    });

    test("an expired challenge, a reused one, or another signer cannot log in", async () => {
        const {fetcher} = network(), repository = repo(), user = privateKeyToAccount(generatePrivateKey());
        const ask = async () => {
            const response = await marketplaceApi(request("/challenge", "POST", {address: user.address}), deps(repository, fetcher));
            const {message} = await response.json<{message: string}>();
            return {message, headers: {Cookie: cookie(response, "__Host-mapae-market-challenge")}};
        };
        const expired = await ask();
        expect((await marketplaceApi(request("/login", "POST", {signature: await user.signMessage({message: expired.message})}, expired.headers), deps(repository, fetcher, {now: now + 300_001}))).status).toBe(401);
        const other = await ask(), stranger = privateKeyToAccount(generatePrivateKey());
        expect((await marketplaceApi(request("/login", "POST", {signature: await stranger.signMessage({message: other.message})}, other.headers), deps(repository, fetcher))).status).toBe(401);
        const once = await ask(), signature = await user.signMessage({message: once.message});
        expect((await marketplaceApi(request("/login", "POST", {signature}, once.headers), deps(repository, fetcher))).status).toBe(200);
        expect((await marketplaceApi(request("/login", "POST", {signature}, once.headers), deps(repository, fetcher))).status).toBe(401);
    });

    test("a faucet session is worthless here and a marketplace session is worthless on the faucet", async () => {
        const {fetcher} = network(), repository = repo(), signed = await login(repository);
        const asFaucet = signed.headers.Cookie.replace("__Host-mapae-market-session", "__Host-mapae-faucet-session");
        const faucet = await faucetApi(new Request(`${FAUCET_ORIGIN}/api/faucet/session`, {headers: {Cookie: asFaucet, "X-Mapae-Wallet": signed.user.address}}),
            {repo: repository, serviceToken: TOKEN, ipSalt: "n".repeat(40), turnstileSecret: "secret", siteKey: "site", fetcher, now});
        expect(faucet.status).toBe(401);
        expect((await marketplaceApi(request("/mine", "GET", undefined, {Cookie: asFaucet, "X-Mapae-Wallet": signed.user.address}), deps(repository, fetcher))).status).toBe(401);
    });

    test("every seller route needs the session and the wallet it was made for", async () => {
        const {fetcher, calls} = network(), repository = repo(), signed = await login(repository);
        const other = privateKeyToAccount(generatePrivateKey()).address;
        const routes = [["/mine", "GET", undefined], ["/session", "GET", undefined], ["/logout", "POST", {}], ["/shops", "POST", {slug: "tea-house", name: "Tea House", payTo: PAY_TO}],
            ["/shops/tea-house", "PUT", {name: "Tea House", payTo: PAY_TO}], ["/shops/tea-house/items/oolong", "PUT", {name: "Oolong", description: "", price: "1.50", listed: true}], ["/external/report-api", "PUT", {origin: "https://api.example.com"}]] as const;
        for (const [path, method, body] of routes) {
            const partial: Record<string, string>[] = [{}, {Cookie: signed.headers.Cookie}, {Cookie: signed.headers.Cookie, "X-Mapae-Wallet": other}, {"X-Mapae-Wallet": signed.user.address}];
            for (const headers of partial) {
                const response = await marketplaceApi(request(path, method, body, headers), deps(repository, fetcher));
                expect([response.status, await code(response)], `${method} ${path}`).toEqual([401, "login_required"]);
            }
        }
        expect(calls).toHaveLength(0);
    });

    test("logging out ends the session", async () => {
        const {fetcher} = network(() => Response.json(MINE)), repository = repo(), signed = await login(repository);
        expect((await marketplaceApi(request("/mine", "GET", undefined, signed.headers), deps(repository, fetcher))).status).toBe(200);
        const out = await marketplaceApi(request("/logout", "POST", {}, signed.headers), deps(repository, fetcher));
        expect(out.status).toBe(200);
        expect(cookie(out, "__Host-mapae-market-session")).toBe("__Host-mapae-market-session=");
        expect((await marketplaceApi(request("/mine", "GET", undefined, signed.headers), deps(repository, fetcher))).status).toBe(401);
    });
});

describe("seller routes", () => {
    test("without the service token every seller route is off, and sign-in and browsing still work", async () => {
        const {fetcher, calls} = network(), repository = repo(), signed = await login(repository);
        for (const serviceToken of [undefined, "", "short", "x".repeat(31)]) {
            for (const [path, method, body] of [["/mine", "GET", undefined], ["/shops", "POST", {slug: "tea-house", name: "Tea House", payTo: PAY_TO}], ["/shops/tea-house/items/oolong", "PUT", {name: "Oolong", description: "", price: "1.50", listed: true}], ["/external/report-api", "PUT", {origin: "https://api.example.com"}]] as const) {
                const response = await marketplaceApi(request(path, method, body, signed.headers), deps(repository, fetcher, {serviceToken}));
                expect([response.status, await code(response)]).toEqual([503, "marketplace_off"]);
            }
            expect((await marketplaceApi(request("/session", "GET", undefined, signed.headers), deps(repository, fetcher, {serviceToken}))).status).toBe(200);
        }
        expect(calls).toHaveLength(0);
    });

    test("the owner sent to the service is the session's, whatever the browser says", async () => {
        const {fetcher, calls} = network(() => Response.json(MINE)), repository = repo(), signed = await login(repository);
        const forged = "0x00000000000000000000000000000000000000ff";
        const response = await marketplaceApi(request("/mine", "GET", undefined, {...signed.headers, "X-Mapae-Owner": forged, Authorization: "Bearer browser-supplied"}), deps(repository, fetcher));
        expect(response.status).toBe(200);
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({url: `${SERVICE}/marketplace/mine`, method: "GET"});
        expect(calls[0]?.headers).toEqual({Authorization: `Bearer ${TOKEN}`, "X-Mapae-Owner": signed.owner, Accept: "application/json"});
        expect(calls[0]?.init?.redirect).toBe("manual");
        expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
        const write = await marketplaceApi(request("/shops", "POST", {slug: "tea-house", name: "Tea House", payTo: PAY_TO}, {...signed.headers, "X-Mapae-Owner": forged}), deps(repository, network(() => Response.json(SHOP, {status: 201})).fetcher));
        expect(write.status).toBe(201);
    });

    test("mine is the seller's shops, settings and limits, rebuilt from the service's answer", async () => {
        const {fetcher} = network(() => Response.json({...MINE, internal: "x"})), repository = repo(), signed = await login(repository);
        const response = await marketplaceApi(request("/mine", "GET", undefined, signed.headers), deps(repository, fetcher));
        expect(await response.json<unknown>()).toEqual({
            shops: [{slug: "tea-house", name: "Tea House", kind: "hosted", payTo: "0x00000000000000000000000000000000000000b2", status: "listed", createdAt: now, items: [{key: "oolong", name: "Oolong", description: "A pot", price: "1.50", state: "listed"}]}],
            settings: {registration: "open", review: "off"}, limits: {shops: 3, items: 30},
        });
        expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    });

    test("creating a shop posts exactly slug, name and payTo, and answers 201 with the shop", async () => {
        const {fetcher, calls} = network(() => Response.json({...SHOP, status: "pending"}, {status: 201})), repository = repo(), signed = await login(repository);
        const response = await marketplaceApi(request("/shops", "POST", {slug: "tea-house", name: "Tea House", payTo: PAY_TO}, signed.headers), deps(repository, fetcher));
        expect(response.status).toBe(201);
        expect((await response.json<{status: string}>()).status).toBe("pending");
        expect(calls[0]).toMatchObject({url: `${SERVICE}/marketplace/shops`, method: "POST", body: {slug: "tea-house", name: "Tea House", payTo: PAY_TO}});
        expect(calls[0]?.headers).toEqual({Authorization: `Bearer ${TOKEN}`, "X-Mapae-Owner": signed.owner, Accept: "application/json", "Content-Type": "application/json"});
        expect(calls[0]?.init?.redirect).toBe("manual");
        expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    });

    test("an over-long seller answer is unavailable, however well-formed", async () => {
        const repository = repo(), signed = await login(repository), mine = JSON.stringify(MINE);
        for (const reply of [() => new Response(mine, {status: 200, headers: {"Content-Length": "999999"}}), () => new Response(mine + " ".repeat(600_000), {status: 200})]) {
            const response = await marketplaceApi(request("/mine", "GET", undefined, signed.headers), deps(repository, network(reply).fetcher));
            expect([response.status, await code(response)]).toEqual([503, "unavailable"]);
        }
    });

    test("the largest dashboard the service can hold still reaches its seller: three servers at sixty rows each, every field at its limit", async () => {
        const repository = repo(), signed = await login(repository);
        // A 253-character host, a 200-character path, a 200-code-point name in four-byte script: the bounds the shared rules allow.
        const origin = (n: number) => `https://a${n}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}.${"e".repeat(46)}.example.com`;
        const item = (host: string, n: number) => ({
            key: `${String(n).padStart(2, "0")}${"k".repeat(62)}`, name: "\u{20000}".repeat(200), description: `GET /${String(n).padStart(2, "0")}${"p".repeat(197)}`, price: "10.00",
            state: n < 30 ? "listed" : "delisted", url: `${host}/${String(n).padStart(2, "0")}${"p".repeat(197)}`, payTo: PAY_TO,
        });
        const shops = [1, 2, 3].map((n) => ({slug: `${n}${"s".repeat(39)}`, name: "\u{20000}".repeat(60), kind: "external", origin: origin(n), status: "listed", createdAt: now, items: Array.from({length: 60}, (_, i) => item(origin(n), i))}));
        const reply = JSON.stringify({...MINE, shops});
        expect(origin(1)).toHaveLength(8 + 253);
        // Past the old 256 KiB cap, which answered this seller 503 for good.
        expect(new TextEncoder().encode(reply).byteLength).toBeGreaterThan(290_000);
        const response = await marketplaceApi(request("/mine", "GET", undefined, signed.headers), deps(repository, network(() => new Response(reply, {status: 200})).fetcher));
        expect(response.status).toBe(200);
        const mine = await response.json<{shops: {items: unknown[]}[]}>();
        expect(mine.shops.map((shop) => shop.items.length)).toEqual([60, 60, 60]);
    });

    test("a write with no body is the client's mistake, not an outage", async () => {
        const {fetcher, calls} = network(), repository = repo(), signed = await login(repository);
        for (const [path, method] of [["/shops", "POST"], ["/shops/tea-house", "PUT"], ["/shops/tea-house/items/oolong", "PUT"]] as const) {
            const response = await marketplaceApi(request(path, method, undefined, signed.headers), deps(repository, fetcher));
            expect([response.status, await code(response)], path).toEqual([400, "invalid_request"]);
        }
        expect(calls).toHaveLength(0);
    });

    test("editing a shop and saving an item go to the paths the browser named, with only the contract's keys", async () => {
        const repository = repo(), signed = await login(repository);
        const shop = network(() => Response.json({...SHOP, name: "Tea Room"}));
        const edited = await marketplaceApi(request("/shops/tea-house", "PUT", {name: "Tea Room", payTo: PAY_TO}, signed.headers), deps(repository, shop.fetcher));
        expect([edited.status, (await edited.json<{name: string}>()).name]).toEqual([200, "Tea Room"]);
        expect(shop.calls[0]).toMatchObject({url: `${SERVICE}/marketplace/shops/tea-house`, method: "PUT", body: {name: "Tea Room", payTo: PAY_TO}});
        const item = network(() => Response.json({...ITEM, state: "delisted"}));
        const saved = await marketplaceApi(request("/shops/tea-house/items/oolong", "PUT", {name: "Oolong", description: "A pot", price: "1.50", listed: false}, signed.headers), deps(repository, item.fetcher));
        expect(await saved.json<unknown>()).toEqual({key: "oolong", name: "Oolong", description: "A pot", price: "1.50", state: "delisted"});
        expect(item.calls[0]).toMatchObject({url: `${SERVICE}/marketplace/shops/tea-house/items/oolong`, method: "PUT", body: {name: "Oolong", description: "A pot", price: "1.50", listed: false}});
    });

    test("a body with a missing, extra or mistyped key is refused here", async () => {
        const {fetcher, calls} = network(), repository = repo(), signed = await login(repository);
        const bad: [string, string, unknown][] = [
            ["/shops", "POST", {slug: "tea-house", name: "Tea House"}],
            ["/shops", "POST", {slug: "tea-house", name: "Tea House", payTo: PAY_TO, owner: PAY_TO}],
            ["/shops", "POST", {slug: "tea-house", name: 7, payTo: PAY_TO}],
            ["/shops", "POST", ["tea-house"]],
            ["/shops", "POST", {slug: "tea-house", name: "x".repeat(1001), payTo: PAY_TO}],
            ["/shops/tea-house", "PUT", {slug: "other", name: "Tea House", payTo: PAY_TO}],
            ["/shops/tea-house", "PUT", {name: "Tea House", payTo: PAY_TO, status: "listed"}],
            ["/shops/tea-house/items/oolong", "PUT", {name: "Oolong", description: "", price: "1.50"}],
            ["/shops/tea-house/items/oolong", "PUT", {name: "Oolong", description: "", price: 1.5, listed: true}],
            ["/shops/tea-house/items/oolong", "PUT", {name: "Oolong", description: "", price: "1.50", listed: "true"}],
            ["/shops/tea-house/items/oolong", "PUT", {name: "Oolong", description: "", price: "1.50", listed: true, state: "listed"}],
            ["/shops/tea-house/items/Oolong", "PUT", {name: "Oolong", description: "", price: "1.50", listed: true}],
            ["/shops/tea-house/items/%41bc", "PUT", {name: "Oolong", description: "", price: "1.50", listed: true}],
        ];
        for (const [path, method, body] of bad) {
            const response = await marketplaceApi(request(path, method, body, signed.headers), deps(repository, fetcher));
            expect([response.status, await code(response)], `${method} ${path} ${JSON.stringify(body).slice(0, 60)}`).toEqual([400, "invalid_request"]);
        }
        for (const slug of ["Tea", "ab", "tea_house"]) {
            const response = await marketplaceApi(request("/shops", "POST", {slug, name: "Tea House", payTo: PAY_TO}, signed.headers), deps(repository, fetcher));
            expect(await code(response)).toBe("invalid_slug");
        }
        expect(await code(await marketplaceApi(request("/shops/Tea%2F..", "PUT", {name: "Tea House", payTo: PAY_TO}, signed.headers), deps(repository, fetcher)))).toBe("invalid_slug");
        const malformed = new Request(`${MARKETPLACE_ORIGIN}/api/marketplace/shops`, {method: "POST", headers: {Origin: MARKETPLACE_ORIGIN, "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.7", ...signed.headers}, body: "{"});
        expect((await marketplaceApi(malformed, deps(repository, fetcher))).status).toBe(400);
        const huge = await marketplaceApi(request("/shops", "POST", {slug: "tea-house", name: "x".repeat(5000), payTo: PAY_TO}, signed.headers), deps(repository, fetcher));
        expect(huge.status).toBe(413);
        expect(calls).toHaveLength(0);
    });

    test("a private key in the payTo field is refused here: never forwarded, never echoed", async () => {
        const {fetcher, calls} = network(), repository = repo(), signed = await login(repository), key = generatePrivateKey();
        for (const [path, method, body] of [["/shops", "POST", {slug: "tea-house", name: "Tea House", payTo: key}], ["/shops/tea-house", "PUT", {name: "Tea House", payTo: key}]] as const) {
            const response = await marketplaceApi(request(path, method, body, signed.headers), deps(repository, fetcher)), text = await response.text();
            expect(response.status).toBe(400);
            expect(text).toBe('{"error":{"code":"invalid_pay_to"}}');
            expect(text).not.toContain(key.slice(2, 12));
        }
        expect(calls).toHaveLength(0);
    });

    test("each refusal of the service's closed set is relayed under its own status", async () => {
        const repository = repo(), signed = await login(repository);
        const refusals: [string, number][] = [["invalid_request", 400], ["invalid_slug", 400], ["invalid_name", 400], ["invalid_description", 400], ["invalid_price", 400], ["invalid_pay_to", 400],
            ["slug_taken", 409], ["registration_closed", 403], ["quota", 429], ["not_found", 404], ["forbidden", 403], ["suspended", 403]];
        for (const [name, status] of refusals) {
            const {fetcher} = network(() => Response.json({error: {code: name}}, {status}));
            const response = await marketplaceApi(request("/shops/tea-house", "PUT", {name: "Tea House", payTo: PAY_TO}, signed.headers), deps(repository, fetcher, {now: now + refusals.findIndex(([n]) => n === name) * 600_000}));
            expect([response.status, await code(response)], name).toEqual([status, name]);
        }
    });

    test("a disabled service reads as the marketplace being off; everything else unexpected is unavailable", async () => {
        const repository = repo(), signed = await login(repository);
        const off = await marketplaceApi(request("/mine", "GET", undefined, signed.headers), deps(repository, network(() => Response.json({error: {code: "disabled"}}, {status: 503})).fetcher));
        expect([off.status, await code(off)]).toEqual([503, "marketplace_off"]);
        const replies = [
            () => Response.json({error: {code: "unauthorized"}}, {status: 401}),
            () => Response.json({error: {code: "storage_unavailable"}}, {status: 503}),
            () => Response.json({error: {code: "slug_taken"}}, {status: 400}),
            () => Response.json({error: {code: "constructor"}}, {status: 400}),
            () => Response.json({error: {code: "made_up", message: "SQLITE_BUSY at /Users/x"}}, {status: 400}),
            () => Response.json({reason: "nope"}, {status: 403}),
            () => new Response("<html>bad gateway</html>", {status: 502}),
            () => new Response(null, {status: 302, headers: {Location: "https://evil.test/"}}),
            () => Response.json({...MINE, settings: {registration: "ajar", review: "off"}}),
            () => {throw new Error("timeout");},
        ];
        for (const [index, reply] of replies.entries()) {
            const response = await marketplaceApi(request("/mine", "GET", undefined, signed.headers), deps(repository, network(reply).fetcher)), text = await response.text();
            expect([response.status, text], String(index)).toEqual([503, '{"error":{"code":"unavailable"}}']);
        }
    });

    test("writes are limited per owner and per network, before the body is read or the service called", async () => {
        const {fetcher, calls} = network(() => Response.json(SHOP)), repository = repo(), signed = await login(repository);
        const put = (headers: Record<string, string>, extra: Partial<MarketplaceApiDependencies> = {}) =>
            marketplaceApi(request("/shops/tea-house", "PUT", {name: "Tea House", payTo: PAY_TO}, headers), deps(repository, fetcher, extra));
        for (let i = 0; i < 30; i++) expect((await put({...signed.headers, "CF-Connecting-IP": `198.51.100.${i}`})).status).toBe(200);
        const over = request("/shops/tea-house", "PUT", {name: "Tea House", payTo: PAY_TO}, {...signed.headers, "CF-Connecting-IP": "198.51.100.200"});
        const blocked = await marketplaceApi(over, deps(repository, fetcher));
        expect([blocked.status, await code(blocked)]).toEqual([429, "rate_limited"]);
        expect(over.bodyUsed).toBe(false);
        expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
        expect(calls).toHaveLength(30);
        expect((await put({...signed.headers, "CF-Connecting-IP": "198.51.100.200"}, {now: now + 600_000})).status).toBe(200);

        // One network, many wallets: the per-IP limit holds where the per-owner one does not.
        const shared = "192.0.2.44";
        for (let i = 0; i < 2; i++) {
            const seller = await login(repository, undefined, shared);
            for (let j = 0; j < 30; j++) expect((await put({...seller.headers, "CF-Connecting-IP": shared}, {now: now + 1_200_000})).status).toBe(200);
        }
        const third = await login(repository, undefined, shared);
        expect((await put({...third.headers, "CF-Connecting-IP": shared}, {now: now + 1_200_000})).status).toBe(429);
    });

    test("a write that did not cross Cloudflare's edge is refused, except on a local dev server", async () => {
        const {fetcher, calls} = network(() => Response.json(SHOP)), repository = repo(), signed = await login(repository);
        const bare = (site: string) => new Request(`${site}/api/marketplace/shops/tea-house`, {method: "PUT", headers: {Origin: site, "Content-Type": "application/json", ...signed.headers}, body: JSON.stringify({name: "Tea House", payTo: PAY_TO})});
        const refused = await marketplaceApi(bare(MARKETPLACE_ORIGIN), deps(repository, fetcher));
        expect([refused.status, await code(refused)]).toEqual([503, "unavailable"]);
        expect(calls).toHaveLength(0);
        // A loopback dev server has no edge in front of it: the write goes through, counted as one local network.
        const dev = "http://127.0.0.1:5174", local = await login(repository, undefined, "203.0.113.7", dev);
        const written = await marketplaceApi(new Request(`${dev}/api/marketplace/shops/tea-house`, {method: "PUT", headers: {Origin: dev, "Content-Type": "application/json", ...local.headers}, body: JSON.stringify({name: "Tea House", payTo: PAY_TO})}), deps(repository, fetcher, {development: true}));
        expect(written.status).toBe(200);
        expect(calls).toHaveLength(1);
    });

    test("reading mine is limited per owner each minute", async () => {
        const {fetcher} = network(() => Response.json(MINE)), repository = repo(), signed = await login(repository);
        for (let i = 0; i < 60; i++) expect((await marketplaceApi(request("/mine", "GET", undefined, signed.headers), deps(repository, fetcher))).status).toBe(200);
        expect((await marketplaceApi(request("/mine", "GET", undefined, signed.headers), deps(repository, fetcher))).status).toBe(429);
        expect((await marketplaceApi(request("/mine", "GET", undefined, signed.headers), deps(repository, fetcher, {now: now + 60_000}))).status).toBe(200);
    });
});

describe("the local shop service override", () => {
    const local = (path: string) => request(path, "GET", undefined, {}, "http://127.0.0.1:5174");

    test("a loopback dev server may point at a loopback shop service", async () => {
        const {fetcher, calls} = network(() => Response.json({version: 1, shops: [], next: null}));
        expect((await marketplaceApi(local("/shops"), deps(repo(), fetcher, {development: true, devUpstream: "http://127.0.0.1:3001"}))).status).toBe(200);
        expect(calls[0]?.url).toBe("http://127.0.0.1:3001/marketplace/shops");
    });

    test("production ignores it, and a dev server ignores anything that is not a bare loopback origin", async () => {
        const repository = repo();
        const production = network();
        await marketplaceApi(request("/shops"), deps(repository, production.fetcher, {devUpstream: "http://127.0.0.1:3001"}));
        await marketplaceApi(request("/shops"), deps(repository, production.fetcher, {development: true, devUpstream: "http://127.0.0.1:3001"}));
        expect(production.calls.map((call) => call.url)).toEqual([`${SERVICE}/marketplace/shops`, `${SERVICE}/marketplace/shops`]);
        for (const devUpstream of ["https://evil.test", "http://evil.test", "http://127.0.0.1:3001/path", "http://127.0.0.1:3001/?x=1", "http://169.254.169.254", "not a url", ""]) {
            const {fetcher, calls} = network();
            await marketplaceApi(local("/shops"), deps(repository, fetcher, {development: true, devUpstream}));
            expect(calls[0]?.url, devUpstream).toBe(`${SERVICE}/marketplace/shops`);
        }
    });
});

describe("listing a seller's own server", () => {
    const ORIGIN = "https://api.example.com", MANIFEST_URL = `${ORIGIN}/.well-known/mapae.json`;
    const ASSET = "0xcfeb694719A09caeb80798e2011298F29CDa4e92";
    const SERVER = {slug: "report-api", name: "Report API", kind: "external", origin: ORIGIN, status: "listed", createdAt: now};
    const DAILY = {method: "GET", path: "/reports/daily", price: "0.01", description: "Daily report", payTo: PAY_TO};
    const KEPT = {path: "/reports/daily", price: "0.01", description: "Daily report", payTo: "0x00000000000000000000000000000000000000b2"};
    type Signed = Awaited<ReturnType<typeof login>>;
    /** What a seller's server publishes when it names `owner` — the checksummed wallet, as @mapae/seller writes it. */
    const manifest = (owner: string | undefined, over: Record<string, unknown> = {}) => ({
        version: 1, name: "Report API", ...(owner === undefined ? {} : {owner}), chain: "eip155:91342", asset: ASSET, facilitator: "https://facilitator.mapae.io", endpoints: [DAILY], ...over,
    });
    /** The seller's server answers `reply` at its manifest URL; the shop service accepts whatever it is sent. */
    function world(reply: (call: Call) => Response | Promise<Response>) {
        return network((call) => call.url === MANIFEST_URL ? reply(call) as Response : call.url.startsWith(`${SERVICE}/marketplace/external/`) ? Response.json(SERVER, {status: 201}) : Response.json({error: {code: "not_found"}}, {status: 404}));
    }
    const put = (signed: Signed, repository: ProfileRepository, net: ReturnType<typeof network>, body: unknown = {origin: ORIGIN}, extra: Partial<MarketplaceApiDependencies> = {}, headers: Record<string, string> = {}) =>
        marketplaceApi(request("/external/report-api", "PUT", body, {...signed.headers, ...headers}), deps(repository, net.fetcher, extra));
    const toService = (net: ReturnType<typeof network>) => net.calls.filter((call) => call.url.startsWith(SERVICE));

    test("a route whose description the service would not show as a name is left out and counted, not sent", async () => {
        const repository = repo(), signed = await login(repository);
        const net = world(() => Response.json(manifest(signed.user.address, {endpoints: [DAILY, {...DAILY, path: "/a", description: "Mapae official feed"}, {...DAILY, path: "/b", description: "★★★"}]})));
        const response = await put(signed, repository, net);
        expect(await response.json<unknown>()).toMatchObject({imported: 1, skipped: 2});
        expect(net.calls[1]?.body).toEqual({name: "Report API", origin: ORIGIN, endpoints: [KEPT]});
        // With nothing left to list, the service is not asked at all.
        const none = world(() => Response.json(manifest(signed.user.address, {endpoints: [{...DAILY, description: "마패 시세"}]})));
        const refused = await put(signed, repository, none);
        expect(await refused.json<unknown>()).toEqual({error: {code: "no_listable_endpoints"}});
        expect(toService(none)).toEqual([]);
    });

    test("reads the server's manifest and forwards its name, origin and listable routes under the session's owner", async () => {
        const repository = repo(), signed = await login(repository);
        const net = world(() => Response.json(manifest(signed.user.address, {extra: "x", endpoints: [{...DAILY, extra: "x", price: "0.010000"}, {...DAILY, method: "POST", path: "/submit"}, {...DAILY, path: "/reports/:id"}]})));
        const response = await put(signed, repository, net);
        expect(response.status).toBe(201);
        expect(await response.json<unknown>()).toEqual({shop: {slug: "report-api", name: "Report API", kind: "external", origin: ORIGIN, status: "listed", createdAt: now}, imported: 1, skipped: 2});
        expect(net.calls.map((call) => [call.method, call.url])).toEqual([["GET", MANIFEST_URL], ["PUT", `${SERVICE}/marketplace/external/report-api`]]);
        // Nothing of the manifest travels on except what the shared parser kept: no extra key, no unlistable route, the price in its one spelling.
        expect(net.calls[1]?.body).toEqual({name: "Report API", origin: ORIGIN, endpoints: [KEPT]});
        expect(net.calls[1]?.headers).toEqual({Authorization: `Bearer ${TOKEN}`, "X-Mapae-Owner": signed.owner, Accept: "application/json", "Content-Type": "application/json"});
    });

    test("the request to the seller's server is a bare GET: no credential, no cookie, no redirect followed, five seconds at most", async () => {
        const repository = repo(), signed = await login(repository);
        const timeouts: number[] = [], timeout = spyOn(AbortSignal, "timeout");
        timeout.mockImplementation((ms: number) => {timeouts.push(ms); return new AbortController().signal;});
        try {
            const net = world(() => Response.json(manifest(signed.user.address)));
            expect((await put(signed, repository, net)).status).toBe(201);
            expect(net.calls[0]).toMatchObject({url: MANIFEST_URL, method: "GET"});
            expect(net.calls[0]?.headers).toEqual({Accept: "application/json"});
            expect(net.calls[0]?.init?.redirect).toBe("manual");
            expect(net.calls[0]?.init?.body).toBeUndefined();
            expect(net.calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
            expect(timeouts[0]).toBe(5_000);
        } finally {timeout.mockRestore();}
    });

    test("the origin is canonicalised before it is fetched or forwarded", async () => {
        const repository = repo(), signed = await login(repository);
        const net = world(() => Response.json(manifest(signed.user.address)));
        expect((await put(signed, repository, net, {origin: "HTTPS://API.Example.com:443/"})).status).toBe(201);
        expect(net.calls[0]?.url).toBe(MANIFEST_URL);
        expect((net.calls[1]?.body as {origin: string}).origin).toBe(ORIGIN);
    });

    test("an origin that is not a public HTTPS host is refused before anything is fetched", async () => {
        const repository = repo(), signed = await login(repository), net = world(() => Response.json(manifest(signed.user.address)));
        const origins = [
            "http://api.example.com", "ftp://api.example.com", "//api.example.com", "api.example.com", "",
            "https://user:pass@api.example.com", "https://token@api.example.com",
            "https://api.example.com:8443", "https://api.example.com:80",
            "https://api.example.com/admin", "https://api.example.com/?x=1", "https://api.example.com#x", "https://api.example.com/.well-known/mapae.json",
            "https://127.0.0.1", "https://10.0.0.5", "https://169.254.169.254", "https://192.168.0.1", "https://2130706433", "https://0x7f000001", "https://0177.0.0.1", "https://127.1", "https://0",
            "https://[::1]", "https://[::ffff:127.0.0.1]", "https://[fd00::1]",
            "https://localhost", "https://intranet", "https://db.local", "https://metadata.google.internal", "https://app.localhost", "https://shop.test",
            "https://api.example.com.", "https://api.example.com\\@evil.example", "https://api.exa mple.com", "https://api.example.com\n", "https://예시.example.com",
        ];
        for (const [index, origin] of origins.entries()) {
            const response = await put(signed, repository, net, {origin}, {now: now + (1 + Math.floor(index / 8)) * 600_000});
            expect([response.status, await code(response)], origin).toEqual([400, "invalid_origin"]);
        }
        for (const body of [{}, {origin: 7}, {origin: ORIGIN, name: "Report API"}, {origin: ORIGIN, endpoints: [KEPT]}, [ORIGIN]]) {
            const response = await put(signed, repository, net, body, {now: now + 6_000_000});
            expect([response.status, await code(response)], JSON.stringify(body)).toEqual([400, "invalid_request"]);
        }
        expect(net.calls).toHaveLength(0);
    });

    test("a redirect is refused, never followed, whatever it points at", async () => {
        const repository = repo(), signed = await login(repository);
        for (const [index, status] of [301, 302, 303, 307, 308].entries()) {
            // A server that would hand over a perfectly good manifest to a client that follows redirects.
            const net = world((call) => call.init?.redirect === "manual"
                ? new Response(null, {status, headers: {Location: "https://169.254.169.254/latest/meta-data/"}})
                : Response.json(manifest(signed.user.address)));
            const response = await put(signed, repository, net, undefined, {now: now + index * 600_000});
            expect([response.status, await code(response)], String(status)).toEqual([502, "manifest_unreachable"]);
            expect(net.calls.map((call) => call.url)).toEqual([MANIFEST_URL]);
        }
        // A redirect carrying a manifest in its own body is still a redirect.
        const net = world(() => new Response(JSON.stringify(manifest(signed.user.address)), {status: 302, headers: {Location: "/elsewhere", "Content-Type": "application/json"}}));
        expect(await code(await put(signed, repository, net, undefined, {now: now + 6_000_000}))).toBe("manifest_unreachable");
        expect(toService(net)).toHaveLength(0);
    });

    test("a server that does not answer 200, or does not answer at all, is unreachable, and its error never reaches the page", async () => {
        const repository = repo(), signed = await login(repository);
        const replies: (() => Response)[] = [
            () => Response.json({error: "nope"}, {status: 404}),
            () => Response.json(manifest(signed.user.address), {status: 201}),
            () => Response.json(manifest(signed.user.address), {status: 500}),
            () => new Response(null, {status: 204}),
            () => {throw new Error("getaddrinfo ENOTFOUND api.example.com at 10.1.2.3");},
            () => {throw new DOMException("The operation timed out.", "TimeoutError");},
        ];
        for (const [index, reply] of replies.entries()) {
            const net = world(reply), response = await put(signed, repository, net, undefined, {now: now + index * 600_000});
            expect([response.status, await response.text()], String(index)).toEqual([502, '{"error":{"code":"manifest_unreachable"}}']);
            expect(toService(net)).toHaveLength(0);
        }
    });

    test("the manifest is given five seconds: a server that never answers is unreachable", async () => {
        const repository = repo(), signed = await login(repository);
        const timeout = spyOn(AbortSignal, "timeout");
        // Five seconds pass at once: the signal the Worker asks for is already spent.
        timeout.mockImplementation((ms: number) => ms === 5_000 ? AbortSignal.abort(new DOMException("timed out", "TimeoutError")) : new AbortController().signal);
        try {
            // A server that answers only a client willing to wait for ever.
            const net = world(async (call) => {call.init?.signal?.throwIfAborted(); return Response.json(manifest(signed.user.address));});
            const response = await put(signed, repository, net);
            expect([response.status, await code(response)]).toEqual([502, "manifest_unreachable"]);
            expect(toService(net)).toHaveLength(0);
            // The body is under the same clock as the headers.
            const slow = world((call) => new Response(new ReadableStream({pull(controller) {
                if (call.init?.signal?.aborted) controller.error(call.init.signal.reason); else controller.close();
            }}), {headers: {"Content-Type": "application/json"}}));
            expect(await code(await put(signed, repository, slow, undefined, {now: now + 600_000}))).toBe("manifest_unreachable");
        } finally {timeout.mockRestore();}
    });

    test("a manifest must be served as JSON: the same bytes under another content type are refused", async () => {
        const repository = repo(), signed = await login(repository), good = JSON.stringify(manifest(signed.user.address));
        for (const [index, type] of ["text/html", "text/plain", "application/javascript", "application/jsonp", "text/json", "application/octet-stream", undefined].entries()) {
            const headers = new Headers(type === undefined ? {} : {"Content-Type": type});
            if (type === undefined) headers.delete("Content-Type");
            const net = world(() => {const response = new Response(new TextEncoder().encode(good), {headers}); if (type === undefined) response.headers.delete("Content-Type"); return response;});
            const response = await put(signed, repository, net, undefined, {now: now + index * 600_000});
            expect([response.status, await code(response)], String(type)).toEqual([422, "manifest_invalid"]);
            expect(toService(net)).toHaveLength(0);
        }
        for (const [index, type] of ["application/json", "application/json; charset=utf-8", "Application/JSON;charset=UTF-8"].entries()) {
            const net = world(() => new Response(good, {headers: {"Content-Type": type}}));
            expect((await put(signed, repository, net, undefined, {now: now + (10 + index) * 600_000})).status, type).toBe(201);
        }
    });

    test("a manifest is at most 64 KiB, by the length it advertises and by the bytes it sends", async () => {
        const repository = repo(), signed = await login(repository), good = JSON.stringify(manifest(signed.user.address));
        const json = (text: string, headers: Record<string, string> = {}) => new Response(text, {headers: {"Content-Type": "application/json", ...headers}});
        const replies = [
            () => json(good, {"Content-Length": String(64 * 1024 + 1)}),
            () => json(good + " ".repeat(64 * 1024)),
            // A body that never ends is cut off at the bound, not read to the end.
            () => new Response(new ReadableStream({pull(controller) {controller.enqueue(new TextEncoder().encode(" ".repeat(16 * 1024)));}}), {headers: {"Content-Type": "application/json"}}),
        ];
        for (const [index, reply] of replies.entries()) {
            const net = world(reply), response = await put(signed, repository, net, undefined, {now: now + index * 600_000});
            expect([response.status, await code(response)], String(index)).toEqual([422, "manifest_invalid"]);
            expect(toService(net)).toHaveLength(0);
        }
        // Under the bound, the same padding is harmless.
        expect((await put(signed, repository, world(() => json(good + " ".repeat(32 * 1024))), undefined, {now: now + 6_000_000})).status).toBe(201);
    });

    test("a body that is not JSON, or not a manifest the marketplace lists, is invalid", async () => {
        const repository = repo(), signed = await login(repository), owner = signed.user.address;
        const json = (text: string) => new Response(text, {headers: {"Content-Type": "application/json"}});
        const replies: [string, () => Response][] = [
            ["manifest_invalid", () => json("<html>")],
            ["manifest_invalid", () => json("")],
            ["manifest_invalid", () => json("null")],
            ["manifest_invalid", () => json("[]")],
            ["manifest_invalid", () => Response.json(manifest(owner, {version: 2}))],
            ["manifest_invalid", () => Response.json(manifest(owner, {chain: "eip155:8453"}))],
            ["manifest_invalid", () => Response.json(manifest(owner, {asset: PAY_TO}))],
            ["manifest_invalid", () => Response.json(manifest(owner, {name: "Report‮API"}))],
            ["manifest_invalid", () => Response.json(manifest(owner, {name: "x".repeat(61)}))],
            ["manifest_invalid", () => Response.json(manifest(owner, {endpoints: "all"}))],
            ["manifest_invalid", () => Response.json(manifest(`0x${"ab".repeat(32)}`))],
            ["manifest_invalid", () => Response.json(manifest("0x0000000000000000000000000000000000000000"))],
            ["facilitator_unsupported", () => Response.json(manifest(owner, {facilitator: "https://facilitator.evil.example"}))],
            ["facilitator_unsupported", () => Response.json(manifest(owner, {facilitator: "https://facilitator.mapae.io/"}))],
            ["no_listable_endpoints", () => Response.json(manifest(owner, {endpoints: []}))],
            ["no_listable_endpoints", () => Response.json(manifest(owner, {endpoints: [{...DAILY, method: "POST"}, {...DAILY, path: "/reports/:id"}, {...DAILY, price: "11"}, {...DAILY, payTo: "0x0000000000000000000000000000000000000000"}, {...DAILY, description: "a\nb"}]}))],
        ];
        for (const [index, [expected, reply]] of replies.entries()) {
            const net = world(reply), response = await put(signed, repository, net, undefined, {now: now + Math.floor(index / 8) * 600_000});
            expect([response.status, await code(response)], String(index)).toEqual([422, expected]);
            expect(toService(net)).toHaveLength(0);
        }
    });

    test("only the wallet the server names as its owner can list it", async () => {
        const repository = repo(), signed = await login(repository), stranger = privateKeyToAccount(generatePrivateKey()).address;
        const missing = world(() => Response.json(manifest(undefined)));
        const none = await put(signed, repository, missing);
        expect([none.status, await code(none)]).toEqual([422, "owner_missing"]);
        const nulled = await put(signed, repository, world(() => Response.json(manifest(undefined, {owner: null}))));
        expect(await code(nulled)).toBe("owner_missing");
        const other = world(() => Response.json(manifest(stranger)));
        const mismatch = await put(signed, repository, other);
        expect([mismatch.status, await code(mismatch)]).toEqual([403, "owner_mismatch"]);
        // Naming a wallet in the request changes nothing: the owner compared is the session's.
        const forged = await put(signed, repository, other, undefined, {}, {"X-Mapae-Owner": stranger});
        expect(await code(forged)).toBe("owner_mismatch");
        // The owner is judged before the routes are: a stranger learns nothing about what a server sells.
        expect(await code(await put(signed, repository, world(() => Response.json(manifest(stranger, {endpoints: []})))))).toBe("owner_mismatch");
        expect(toService(missing).length + toService(other).length).toBe(0);
        // Any spelling of the session's own address is that wallet.
        expect((await put(signed, repository, world(() => Response.json(manifest(signed.owner))))).status).toBe(201);
    });

    test("the same route refreshes a listed server: the service's 200 is a 200 here", async () => {
        const repository = repo(), signed = await login(repository);
        const net = network((call) => call.url === MANIFEST_URL ? Response.json(manifest(signed.user.address)) : Response.json({...SERVER, status: "pending"}));
        const response = await put(signed, repository, net);
        expect(response.status).toBe(200);
        expect((await response.json<{shop: {status: string}}>()).shop.status).toBe("pending");
    });

    test("the service's refusals are relayed, and an answer that is not an external shop is unavailable", async () => {
        const repository = repo(), signed = await login(repository);
        const refusals: [string, number][] = [["invalid_origin", 400], ["invalid_endpoints", 400], ["origin_taken", 409], ["slug_taken", 409], ["invalid_slug", 400], ["invalid_name", 400], ["quota", 429], ["registration_closed", 403], ["forbidden", 403], ["suspended", 403]];
        for (const [index, [name, status]] of refusals.entries()) {
            const net = network((call) => call.url === MANIFEST_URL ? Response.json(manifest(signed.user.address)) : Response.json({error: {code: name}}, {status}));
            const response = await put(signed, repository, net, undefined, {now: now + Math.floor(index / 8) * 600_000});
            expect([response.status, await code(response)], name).toEqual([status, name]);
        }
        for (const reply of [SHOP, {...SERVER, origin: "https://10.0.0.1"}, {...SERVER, kind: "mirror"}]) {
            const net = network((call) => call.url === MANIFEST_URL ? Response.json(manifest(signed.user.address)) : Response.json(reply));
            const response = await put(signed, repository, net, undefined, {now: now + 6_000_000});
            expect([response.status, await code(response)]).toEqual([503, "unavailable"]);
        }
    });

    test("the origin rides the body only: a query is refused", async () => {
        const repository = repo(), signed = await login(repository), net = world(() => Response.json(manifest(signed.user.address)));
        const response = await marketplaceApi(request(`/external/report-api?origin=${ORIGIN}`, "PUT", {origin: ORIGIN}, signed.headers), deps(repository, net.fetcher));
        expect(response.status).toBe(403);
        expect(net.calls).toHaveLength(0);
    });

    test("a malformed slug is refused before the server is read", async () => {
        const repository = repo(), signed = await login(repository), net = world(() => Response.json(manifest(signed.user.address)));
        for (const slug of ["Report", "report_api", "Tea%2F..", "report-api%2Fitems"]) {
            const response = await marketplaceApi(request(`/external/${slug}`, "PUT", {origin: ORIGIN}, signed.headers), deps(repository, net.fetcher));
            expect([response.status, await code(response)], slug).toEqual([400, "invalid_slug"]);
        }
        expect(net.calls).toHaveLength(0);
    });

    test("one wallet may ask ten times in ten minutes, before the body is read or any server is fetched", async () => {
        const repository = repo(), signed = await login(repository), net = world(() => Response.json(manifest(signed.user.address)));
        for (let i = 0; i < 10; i++) expect((await put(signed, repository, net, undefined, {}, {"CF-Connecting-IP": `198.51.100.${i}`})).status).toBe(201);
        const over = request("/external/report-api", "PUT", {origin: ORIGIN}, {...signed.headers, "CF-Connecting-IP": "198.51.100.200"});
        const blocked = await marketplaceApi(over, deps(repository, net.fetcher));
        expect([blocked.status, await code(blocked)]).toEqual([429, "rate_limited"]);
        expect(over.bodyUsed).toBe(false);
        expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
        expect(net.calls).toHaveLength(20);
        // A refused attempt still counted: an owner cannot probe addresses for free.
        const prober = await login(repository);
        for (let i = 0; i < 10; i++) expect(await code(await put(prober, repository, net, {origin: "https://127.0.0.1"}, {}, {"CF-Connecting-IP": `198.51.101.${i}`}))).toBe("invalid_origin");
        expect(await code(await put(prober, repository, net, undefined, {}, {"CF-Connecting-IP": "198.51.101.200"}))).toBe("rate_limited");
        // The ration is its own: the other writes are untouched by it, and it returns with the next window.
        const edit = await marketplaceApi(request("/shops/tea-house", "PUT", {name: "Tea House", payTo: PAY_TO}, signed.headers), deps(repository, network(() => Response.json(SHOP)).fetcher));
        expect(edit.status).toBe(200);
        expect((await put(signed, repository, net, undefined, {now: now + 600_000})).status).toBe(201);
    });

    test("one network may ask twenty times in ten minutes, however many wallets it holds", async () => {
        const repository = repo(), shared = "192.0.2.44";
        for (let i = 0; i < 2; i++) {
            const seller = await login(repository, undefined, shared), net = world(() => Response.json(manifest(seller.user.address)));
            for (let j = 0; j < 10; j++) expect((await put(seller, repository, net, undefined, {}, {"CF-Connecting-IP": shared})).status).toBe(201);
        }
        const third = await login(repository, undefined, shared), net = world(() => Response.json(manifest(third.user.address)));
        expect(await code(await put(third, repository, net, undefined, {}, {"CF-Connecting-IP": shared}))).toBe("rate_limited");
        expect(net.calls).toHaveLength(0);
    });

    test("a request that did not cross Cloudflare's edge never makes this Worker fetch anything", async () => {
        const repository = repo(), signed = await login(repository), net = world(() => Response.json(manifest(signed.user.address)));
        const bare = new Request(`${MARKETPLACE_ORIGIN}/api/marketplace/external/report-api`, {method: "PUT", headers: {Origin: MARKETPLACE_ORIGIN, "Content-Type": "application/json", ...signed.headers}, body: JSON.stringify({origin: ORIGIN})});
        const refused = await marketplaceApi(bare, deps(repository, net.fetcher));
        expect([refused.status, await code(refused)]).toEqual([503, "unavailable"]);
        expect(net.calls).toHaveLength(0);
    });
});

describe("public agent and checkout boundaries", () => {
    const ask = {locale: "ko", tool: "ask", prompt: "차를 찾아줘", previous: "", candidates: [{shop: SHOP.name, name: ITEM.name, description: ITEM.description, price: ITEM.price}]};

    test("buyer routes accept same-origin JSON posts with a network bucket only", async () => {
        const {fetcher, calls} = network();
        const d = deps(repo(), fetcher);
        for (const path of ["/agent", "/quote", "/purchase", "/bootstrap"]) {
            expect((await marketplaceApi(request(path), d)).status).toBe(405);
            const invalid: Record<string, string>[] = [{Origin: FAUCET_ORIGIN}, {"Content-Type": "text/plain"}, {"Sec-Fetch-Site": "cross-site"}];
            for (const headers of invalid) {
                expect((await marketplaceApi(request(path, "POST", ask, headers), d)).status).toBe(403);
            }
            const noEdge = request(path, "POST", ask);
            noEdge.headers.delete("CF-Connecting-IP");
            expect((await marketplaceApi(noEdge, d)).status).toBe(503);
            expect((await marketplaceApi(request(path + "?to=elsewhere", "POST", ask), d)).status).toBe(403);
        }
        expect(calls).toHaveLength(0);
    });

    test("checkout stops before quoting or paying without storage and a usable encryption key", async () => {
        const {fetcher, calls} = network();
        const repository = repo();
        const db = d1(dbs.at(-1)!);
        for (const path of ["/quote", "/purchase"]) {
            for (const extra of [{db}, {db, taskKey: "not-a-key"}, {taskKey: "bc".repeat(32)}]) {
                const response = await marketplaceApi(request(path, "POST", {}), deps(repository, fetcher, extra));
                expect(response.status).toBe(503);
            }
        }
        expect(calls).toHaveLength(0);
    });

    test("only the bounded prompt and products reach AI, and only known indexes come back", async () => {
        const {fetcher, calls} = network();
        const inputs: string[] = [];
        const ai = {run: async (_model: string, input: unknown) => {
            inputs.push(JSON.stringify(input));
            return {response: JSON.stringify({action: "search", matches: [0,0], url: "https://other.example", payTo: PAY_TO})};
        }};
        const d = deps(repo(), fetcher, {ai});
        const result = await marketplaceApi(request("/agent", "POST", ask, {Cookie: "secret", "X-Mapae-Wallet": PAY_TO}), d);
        expect(result.headers.get("cache-control")).toContain("no-store");
        expect(await result.json()).toEqual({action: "search", matches: [0]});
        expect(inputs).toHaveLength(1);
        for (const field of [ITEM.name, ask.prompt]) expect(inputs[0]).toContain(field);
        for (const field of [PAY_TO, TOKEN, "secret", "203.0.113.7"]) expect(inputs[0]).not.toContain(field);
        expect(calls).toHaveLength(0);
        for (const extra of [{prompt: PAY_TO}, {wallet: PAY_TO}, {tool: "translate"}, {candidates: [{...ask.candidates[0], origin: SERVICE}]}]) {
            expect((await marketplaceApi(request("/agent", "POST", {...ask, ...extra}), d)).status).toBe(400);
        }
        expect((await marketplaceApi(request("/agent", "POST", {...ask, prompt: "가".repeat(13000)}), d)).status).toBe(413);
        expect(inputs).toHaveLength(1);
    });

    test("unavailable models, unsafe results and upstream errors disclose no provider details", async () => {
        const {fetcher} = network();
        const d = deps(repo(), fetcher);
        const run = () => marketplaceApi(request("/agent", "POST", ask), d);
        expect(await code(await run())).toBe("agent_offline");
        for (const response of ["no json", {action: "purchase"}, {action: "search", matches: [22]}, {action: "translate", answer: PAY_TO}]) {
            d.ai = {run: async () => ({response})};
            expect(await code(await run())).toBe("agent_offline");
        }
        d.ai = {run: async () => {throw new Error(TOKEN);}};
        expect(await (await run()).json()).toEqual({error: {code: "agent_offline"}});
    });

    test("direct tools take plain text and never select products", async () => {
        const {fetcher} = network();
        for (const tool of ["translate","summarize"]) {
            const input = {...ask, tool, candidates: [], prompt: "Welcome to Mapae"};
            const result = await marketplaceApi(request("/agent", "POST", input), deps(repo(), fetcher, {ai: {run: async () => ({response: "마패에 오신 것을 환영합니다."})}}));
            expect(await result.json()).toEqual({action: tool, answer: "마패에 오신 것을 환영합니다."});
        }
    });

    test("a seventh AI call per IP per minute is denied and an independent daily counter resets at UTC midnight", async () => {
        const {fetcher} = network();
        let runs = 0;
        const d = deps(repo(), fetcher, {ai: {run: async () => {runs++; return {response: {action: "help"}};}}});
        const run = (ip: number) => marketplaceApi(request("/agent", "POST", ask, {"CF-Connecting-IP": "203.0.113." + ip}), d);
        for (let i = 0; i < 6; i++) expect((await run(1)).status).toBe(200);
        const ipLimit = await run(1);
        expect(ipLimit.status).toBe(429);
        expect(Number(ipLimit.headers.get("retry-after"))).toBeLessThanOrEqual(60);
        expect(runs).toBe(6);
        d.now = now + 60_000;
        for (let i = 0; i < 174; i++) expect((await run(i + 1)).status).toBe(200);
        const dayLimit = await run(200);
        expect(dayLimit.status).toBe(429);
        expect(Number(dayLimit.headers.get("retry-after"))).toBeGreaterThan(60);
        expect(runs).toBe(180);
        d.now = (Math.floor(now / 86_400_000) + 1) * 86_400_000;
        expect((await run(200)).status).toBe(200);
        expect(runs).toBe(181);
    });

    test("one IP stops at a third of the day's AI budget and leaves the rest to others", async () => {
        const {fetcher} = network();
        const day = Math.floor(now / 86_400_000) * 86_400_000;
        let runs = 0;
        const d = deps(repo(), fetcher, {ai: {run: async () => {runs++; return {response: {action: "help"}};}}});
        const run = (ip: string) => marketplaceApi(request("/agent", "POST", ask, {"CF-Connecting-IP": ip}), d);
        for (let minute = 0; minute < 30; minute++) {
            d.now = day + minute * 60_000;
            for (let i = 0; i < 6; i++) await run("203.0.113.7");
        }
        expect(runs).toBe(60);
        const blocked = await run("203.0.113.7");
        expect([blocked.status, await code(blocked)]).toEqual([429, "rate_limited"]);
        d.now = day + 30 * 60_000;
        // Its own day is over, not everybody's: it is told to come back tomorrow, and others are served.
        expect(Number((await run("203.0.113.7")).headers.get("retry-after"))).toBeGreaterThan(60);
        expect((await run("198.51.100.9")).status).toBe(200);
        expect(runs).toBe(61);
    });
});
