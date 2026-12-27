import {afterAll, beforeAll, beforeEach, expect, mock, spyOn, test} from "bun:test";
import type {SiteSurface} from "./lib/config";
import {surfaceRedirect} from "./lib/surface-routing";
import {siteLimiters, wranglerConfig} from "./lib/test-rate-limits";

/** The routes whose cache misses reach the seller or the RPC, and how many of them a minute may: from one network, and from all. */
const ROUTES = [
    {path: "/api/arcade/ranking/season", limiter: "RANKING", network: 120, all: 600},
    {path: "/share/s/407", limiter: "RANKING", network: 120, all: 600},
    {path: "/api/arcade/share/s/407/card.png", limiter: "CARD", network: 20, all: 120},
    {path: "/api/arcade/guardians/407/image.svg", limiter: "GUARDIAN_ART", network: 60, all: 300},
];
let queries = 0;
const env: Record<string, unknown> = {
    ARCADE_RECEIPT_TOKEN: "r".repeat(40), ARCADE_GUARDIAN_ADDRESS: `0x${"11".repeat(20)}`, GIWA_SEPOLIA_RPC_URL: "https://test.giwa-sepolia.quiknode.pro/fake-token/", ASSETS: {fetch: async () => new Response(null, {status: 404})},
    ARCADE_DB: {prepare() {queries++; return {bind: () => ({first: async () => ({count: 1})})};}, batch: async () => {queries++; return [];}},
};
mock.module("cloudflare:workers", () => ({env, waitUntil() {}}));
mock.module("@tanstack/react-start/server-entry", () => ({createServerEntry: (entry: unknown) => entry}));
/** Nobody has a card, a board or a guardian to give, and nothing is ever at the edge: every request that may is a call out. */
const upstream = spyOn(globalThis, "fetch");
let site: {fetch(request: Request): Promise<Response>};
beforeAll(async () => {
    Object.assign(globalThis, {caches: {open: async () => ({match: async () => undefined, put: async () => undefined})}});
    upstream.mockImplementation((async (url: string | URL | Request) => String(url).startsWith("https://test.giwa-sepolia.quiknode.pro/")
        ? Response.json({jsonrpc: "2.0", id: 1, error: {code: 3, message: "execution reverted", data: "0x"}}) : new Response(null, {status: 404})) as typeof fetch);
    site = (await import("./server")).default as unknown as typeof site;
});
beforeEach(() => {upstream.mockClear(); queries = 0; Object.assign(env, siteLimiters());});
afterAll(() => {upstream.mockRestore(); Reflect.deleteProperty(globalThis, "caches");});

for (const {path, network, all} of ROUTES) test(`${path}: ${network} misses a minute from one network and ${all} from all, counted without a single D1 query`, async () => {
    const from = (address: string) => site.fetch(new Request(`https://mapae.io${path}`, {headers: {"CF-Connecting-IP": address}}));
    for (let i = 0; i < network; i++) expect((await from("198.51.100.4")).status).not.toBe(429);
    const limited = await from("198.51.100.4");
    expect(queries).toBe(0);
    expect(limited.status).toBe(429); expect(limited.headers.get("Retry-After")).toBe("60"); expect(upstream).toHaveBeenCalledTimes(network);
    for (let i = network; i < all; i++) await from(`203.0.113.${i % 200}`);
    expect(upstream).toHaveBeenCalledTimes(all);
    const full = await from("192.0.2.1");
    expect(full.status).toBe(503); expect(full.headers.get("Retry-After")).toBe("60"); expect(upstream).toHaveBeenCalledTimes(all);
    expect(queries).toBe(0);
});

test("all four sites share the RPC budget, only landing and app have the six arcade limiters", () => {
    const sites = {landingUrl: "https://mapae.io", faucetUrl: "https://faucet.mapae.io", marketplaceUrl: "https://marketplace.mapae.io"};
    // Each site is deployed from the environment of its own name (package.json).
    const answers = Object.keys(wranglerConfig.env).filter(name => ROUTES.some(({path}) => !surfaceRedirect(name as SiteSurface, new URL(path, "https://site.example"), sites)));
    expect(answers).toEqual(["landing", "app"]);
    const limits = ROUTES.flatMap(({limiter, network, all}) => [[`${limiter}_NETWORK_MISSES`, network], [`${limiter}_ALL_MISSES`, all]] as [string, number][]);
    const given = wranglerConfig.ratelimits ?? [];
    limits.push(["GIWA_RPC_NETWORK_MISSES", 120], ["GIWA_RPC_ALL_MISSES", 600]);
    expect(given).toHaveLength(8);
    expect(Object.fromEntries(given.map(({name, simple}) => [name, simple]))).toEqual(Object.fromEntries(limits.map(([name, limit]) => [name, {limit, period: 60}])));
    expect(new Set(given.map(({namespace_id}) => namespace_id)).size).toBe(8);
    for (const {namespace_id} of given) expect(namespace_id).toMatch(/^[1-9]\d*$/);
    // The same ids on both sites: they stand before one seller and one RPC, so they share one count.
    for (const [name, environment] of Object.entries(wranglerConfig.env)) expect(environment.ratelimits, name).toEqual(answers.includes(name) ? given : given.filter(item => item.name.startsWith("GIWA_RPC_")));
});

test("queued work never brings more than eight scheduled purchases to the facilitator at once", () => {
    expect(wranglerConfig.env.marketplace?.queues?.consumers.map(({max_concurrency}) => max_concurrency)).toEqual([8]);
});
