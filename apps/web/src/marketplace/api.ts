import {isReleaseCheckShop, MARKETPLACE_MANIFEST_PATH, parseMarketplaceManifest, parsePublicOrigin, type MarketplaceManifest} from "@mapae/shared/marketplace";
import {ipBucket} from "@mapae/shared/net";
import type {ProfileRepository} from "../arcade/profile/repository";
import {fromEdgeCache} from "../lib/edge-cache";
import {
    body, error, json, limited, object, siweChallenge, siweLogin, siweLogout, siweWalletOwner, tokenHash, type SiweSite, type SiweVerifier,
} from "../lib/siwe-session";
import {
    browsableShop, IMPORT_REFUSALS, isNameable, ITEM_KEY, parseItem, parseMine, parseServerImport, parseShelf, parseShop, parseShopPage, SERVICE_REFUSALS, SLUG, STORED_NAME,
    type ImportRefusal, type ServiceRefusal,
} from "./contract";

/**
 * marketplace.mapae.io's API: SIWE on its own origin, a read-only window onto the hosted
 * shops, and the one writer of the shop service's `/marketplace` routes.
 *
 * The service cannot tell who is asking; this Worker can. It proves the wallet (a session
 * bound to this origin) and then names that wallet to the service in `X-Mapae-Owner`
 * beside a bearer only the two of them hold. The owner is always the session's — no
 * header, body or path a browser sends can choose it. The service then decides everything
 * else: names, prices, quotas and whether registration is open.
 *
 * One route reaches past the service: listing a seller's own server reads that server's
 * manifest from here. It is the only request in this Worker to an address a visitor chose,
 * so it is held to a public HTTPS origin, follows no redirect, carries no credential, and
 * is bounded in time and size; only what the shared parser keeps of the answer travels on.
 */

export const MARKETPLACE_ORIGIN = "https://marketplace.mapae.io";
const UPSTREAM = "https://seller.mapae.io";
/** The largest honest public answer is a hundred directory rows, or one shelf of thirty items in three-byte script. */
const MAX_RESPONSE_BYTES = 256 * 1024;
/**
 * A seller's own shops are larger than anything public when each is a server: the service
 * keeps up to sixty rows per server (thirty listed, thirty withdrawn), and a row carries a
 * 200-character name in four-byte script, a URL of up to 461 bytes and its payee — about
 * 1.7 kB, some 300 kB over three shops. Too low a cap here locks that seller out of the
 * dashboard, the only place those rows can be refreshed away.
 */
const MAX_MINE_BYTES = 512 * 1024;
/** The directory names no wallet; a short shared cache absorbs a crowd on the page. */
const BROWSE_MAX_AGE = 30;
const TEN_MINUTES = 600_000;
const READS_PER_MINUTE = 120, WRITES_PER_IP = 60, WRITES_PER_OWNER = 30;
/** Listing a server makes this Worker fetch a stranger's address, so it is rationed harder than any other write. */
const IMPORTS_PER_IP = 20, IMPORTS_PER_OWNER = 10;
const MANIFEST_TIMEOUT_MS = 5_000, MANIFEST_MAX_BYTES = 64 * 1024;

export const MARKET_SITE: SiweSite = {
    sessionCookie: "__Host-mapae-market-session",
    challengeCookie: "__Host-mapae-market-challenge",
    sessionSeconds: 24 * 60 * 60,
    uriPath: "/",
    limitPrefix: "market-",
    statement: "Sign in to Mapae Marketplace to manage your shops. This does not authorize payments or spending.",
};

export type MarketplaceApiDependencies = {
    repo: ProfileRepository;
    serviceToken?: string;
    fetcher?: (url: string, init?: RequestInit) => Promise<Response>;
    cache?: Promise<Cache>;
    development?: boolean;
    /** A local shop service to use in place of the public one. Honoured only on a loopback dev server, and only for a loopback target. */
    devUpstream?: string;
    verify?: SiweVerifier;
    now?: number;
};

type Service = {base: string; fetcher: (url: string, init?: RequestInit) => Promise<Response>};
type Route =
    | {name: "challenge" | "login" | "logout" | "session" | "mine" | "shops"}
    | {name: "shop" | "external"; slug: string}
    | {name: "item"; slug: string; key: string};

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
const PREFIX = "/api/marketplace";
const refusal = (code: string, status: number) => json({error: {code}}, status);

function route(path: string): Route | undefined {
    if (!path.startsWith(`${PREFIX}/`)) return undefined;
    const rest = path.slice(PREFIX.length);
    const fixed = (["challenge", "login", "logout", "session", "mine", "shops"] as const).find((name) => rest === `/${name}`);
    if (fixed) return {name: fixed};
    const parts = rest.split("/");
    if (parts.length === 3 && parts[1] === "external" && parts[2]) return {name: "external", slug: parts[2]};
    if (parts[1] !== "shops" || parts[2] === undefined) return undefined;
    if (parts.length === 3) return {name: "shop", slug: parts[2]};
    if (parts.length === 5 && parts[3] === "items" && parts[4] !== undefined) return {name: "item", slug: parts[2], key: parts[4]};
    return undefined;
}

/** The methods a route answers, read first. */
const METHODS: Record<Route["name"], readonly string[]> = {
    challenge: ["POST"], login: ["POST"], logout: ["POST"], session: ["GET"], mine: ["GET"], shops: ["GET", "POST"], shop: ["GET", "PUT"], item: ["PUT"], external: ["PUT"],
};

function upstreamBase(deps: MarketplaceApiDependencies, local: boolean): string {
    if (!local || !deps.devUpstream) return UPSTREAM;
    try {
        const url = new URL(deps.devUpstream);
        if (url.protocol === "http:" && LOOPBACK.includes(url.hostname) && url.pathname === "/" && !url.search) return url.origin;
    } catch { /* An unreadable override is ignored, never guessed at. */ }
    return UPSTREAM;
}

export async function marketplaceApi(request: Request, deps: MarketplaceApiDependencies): Promise<Response> {
    const url = new URL(request.url), now = deps.now ?? Date.now(), method = request.method;
    const local = deps.development === true && LOOPBACK.includes(url.hostname);
    if (url.origin !== MARKETPLACE_ORIGIN && !local) return error("origin_denied", 403);
    if (request.headers.get("Sec-Fetch-Site") === "cross-site" || (request.headers.has("Origin") && request.headers.get("Origin") !== url.origin)) return error("origin_denied", 403);
    const target = route(url.pathname);
    if (!target) return error("not_found", 404);
    if (!METHODS[target.name].includes(method)) return error("method_not_allowed", 405);
    const slug = target.name === "shop" || target.name === "item" || target.name === "external" ? target.slug : undefined, key = target.name === "item" ? target.key : undefined;
    const write = method !== "GET";
    if (write && (request.headers.get("Origin") !== url.origin || request.headers.get("Content-Type")?.split(";")[0] !== "application/json")) return error("origin_denied", 403);
    // The directory's page cursor is the only query any route reads.
    const after = target.name === "shops" && !write ? /^\?after=([a-z0-9][a-z0-9-]{0,63})$/.exec(url.search)?.[1] : undefined;
    if (url.search && after === undefined) return error("origin_denied", 403);
    // Native Workers fetch must not receive the service object as its `this`.
    const service: Service = {base: upstreamBase(deps, local), fetcher: deps.fetcher ?? ((url: string, init?: RequestInit) => fetch(url, init))};
    // Only Cloudflare's own header is trusted. Without it the request did not cross the edge,
    // which only a local development server legitimately does.
    const ip = request.headers.get("CF-Connecting-IP") ?? (local ? "127.0.0.1" : null);
    try {
        if (!write && (target.name === "shops" || target.name === "shop")) {
            if (slug !== undefined && (!STORED_NAME.test(slug) || !browsableShop(slug))) return refusal("not_found", 404);
            const minute = Math.floor(now / 60_000), until = (minute + 1) * 60_000;
            if (ip && !await deps.repo.rateLimit(`market-read-ip:${await tokenHash(ipBucket(ip))}:${minute}`, until, READS_PER_MINUTE)) return limited(until, now, refusal("rate_limited", 429));
            return await browse(url, slug !== undefined ? `/s/${slug}` : `/marketplace/shops${after ? `?after=${after}` : ""}`, target.name, service, deps.cache);
        }
        if (target.name === "challenge") return await siweChallenge(request, deps.repo, MARKET_SITE, now);
        if (target.name === "login") return await siweLogin(request, deps.repo, MARKET_SITE, now, {verify: deps.verify});
        const owner = await siweWalletOwner(request, deps.repo, MARKET_SITE, now);
        if (!owner) return refusal("login_required", 401);
        if (target.name === "logout") return await siweLogout(request, deps.repo, MARKET_SITE);
        if (target.name === "session") return json({owner});
        const {serviceToken} = deps;
        if (!serviceToken || serviceToken.length < 32) return refusal("marketplace_off", 503);
        const seller = {...service, token: serviceToken, owner};
        if (target.name === "mine") {
            const minute = Math.floor(now / 60_000), until = (minute + 1) * 60_000;
            if (!await deps.repo.rateLimit(`market-mine:${owner}:${minute}`, until, 60)) return limited(until, now, refusal("rate_limited", 429));
            return await forward(seller, "GET", "/mine", undefined, parseMine, MAX_MINE_BYTES);
        }
        // Path names are checked before anything is counted or sent: they become part of the service's URL.
        if (slug !== undefined && (!STORED_NAME.test(slug) || isReleaseCheckShop(slug))) return refusal("invalid_slug", 400);
        if (key !== undefined && !ITEM_KEY.test(key)) return refusal("invalid_request", 400);
        if (!ip) return refusal("unavailable", 503);
        const window = Math.floor(now / TEN_MINUTES), until = (window + 1) * TEN_MINUTES;
        if (target.name === "external") {
            if (!await deps.repo.rateLimit(`market-import-ip:${await tokenHash(ipBucket(ip))}:${window}`, until, IMPORTS_PER_IP) || !await deps.repo.rateLimit(`market-import-owner:${owner}:${window}`, until, IMPORTS_PER_OWNER)) {
                return limited(until, now, refusal("rate_limited", 429));
            }
            const server = fields(await body(request, 4096), {origin: "string"});
            if (!server) return refusal("invalid_request", 400);
            const origin = parsePublicOrigin(server.origin);
            if (origin === null) return refusal("invalid_origin", 400);
            const read = await readManifest(service.fetcher, origin, owner);
            if ("refusal" in read) return refusal(read.refusal, IMPORT_REFUSALS[read.refusal]);
            const {name, endpoints, skipped} = read.manifest;
            return await forward(seller, "PUT", `/external/${slug}`, {name, origin, endpoints}, (shop) => parseServerImport({shop, imported: endpoints.length, skipped}));
        }
        if (!await deps.repo.rateLimit(`market-write-ip:${await tokenHash(ipBucket(ip))}:${window}`, until, WRITES_PER_IP) || !await deps.repo.rateLimit(`market-write-owner:${owner}:${window}`, until, WRITES_PER_OWNER)) {
            return limited(until, now, refusal("rate_limited", 429));
        }
        const input = await body(request, 4096);
        if (slug === undefined) {
            const shop = fields(input, {slug: "string", name: "string", payTo: "string"});
            if (!shop) return refusal("invalid_request", 400);
            if (!SLUG.test(shop.slug as string) || isReleaseCheckShop(shop.slug as string)) return refusal("invalid_slug", 400);
            if (!ADDRESS.test(shop.payTo as string)) return refusal("invalid_pay_to", 400);
            return await forward(seller, "POST", "/shops", shop, parseShop);
        }
        if (key === undefined) {
            const shop = fields(input, {name: "string", payTo: "string"});
            if (!shop) return refusal("invalid_request", 400);
            if (!ADDRESS.test(shop.payTo as string)) return refusal("invalid_pay_to", 400);
            return await forward(seller, "PUT", `/shops/${slug}`, shop, parseShop);
        }
        const item = fields(input, {name: "string", description: "string", price: "string", listed: "boolean"});
        if (!item) return refusal("invalid_request", 400);
        return await forward(seller, "PUT", `/shops/${slug}/items/${key}`, item, parseItem);
    } catch (e) {
        if (e instanceof Error && e.message === "body_too_large") return error("body_too_large", 413);
        if (e instanceof SyntaxError) return error("invalid_json", 400);
        // A write with no body at all is the client's mistake, not an outage.
        if (e instanceof Error && e.message === "invalid_body") return refusal("invalid_request", 400);
        return refusal("unavailable", 503);
    }
}

/**
 * The shape of a receiving address. Anything else — a 32-byte private key pasted into the
 * wrong field above all — is refused here, so it is never forwarded, logged or echoed.
 */
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** `input` rebuilt with exactly the named keys of the named types, or null. Nothing else a browser sent travels on. */
function fields(input: unknown, shape: Record<string, "string" | "boolean">): Record<string, string | boolean> | null {
    if (!object(input) || Object.keys(input).length !== Object.keys(shape).length) return null;
    const out: Record<string, string | boolean> = {};
    for (const [key, type] of Object.entries(shape)) {
        const value = input[key];
        if (typeof value !== type || (typeof value === "string" && value.length > 1000)) return null;
        out[key] = value as string | boolean;
    }
    return out;
}

/**
 * A seller's own manifest, read from the server it describes, or why that server cannot be
 * listed. `origin` has already passed the public-origin rule. A redirect is refused, not
 * followed: the origin was judged, the place it points to was not. The manifest's `owner`
 * must be the signed-in wallet — only someone who can change the server's code can put it
 * there, which is the whole proof that the registrant runs the server.
 */
async function readManifest(fetcher: Service["fetcher"], origin: string, owner: string): Promise<{manifest: MarketplaceManifest} | {refusal: ImportRefusal}> {
    let value: unknown;
    try {
        const response = await fetcher(`${origin}${MARKETPLACE_MANIFEST_PATH}`, {method: "GET", headers: {Accept: "application/json"}, redirect: "manual", signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS)});
        if (response.status !== 200) {await response.body?.cancel(); return {refusal: "manifest_unreachable"};}
        if (response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {await response.body?.cancel(); return {refusal: "manifest_invalid"};}
        value = await boundedJson(response, MANIFEST_MAX_BYTES);
    } catch (e) {
        // What the server sent was read and found wanting; anything else is the server not answering in time, or at all.
        return {refusal: e instanceof Error && ["too_large", "empty", "upstream_json"].includes(e.message) ? "manifest_invalid" : "manifest_unreachable"};
    }
    const parsed = parseMarketplaceManifest(value);
    if (!parsed.ok) return {refusal: parsed.reason === "unsupported_facilitator" ? "facilitator_unsupported" : "manifest_invalid"};
    const {manifest} = parsed;
    if (manifest.owner === null) return {refusal: "owner_missing"};
    if (manifest.owner.toLowerCase() !== owner) return {refusal: "owner_mismatch"};
    // An endpoint's description becomes its item name. The service refuses the whole listing over one it will not show,
    // so such an endpoint is left out here and counted with the other routes the marketplace does not list.
    const endpoints = manifest.endpoints.filter((endpoint) => isNameable(endpoint.description));
    if (endpoints.length === 0) return {refusal: "no_listable_endpoints"};
    return {manifest: {...manifest, endpoints, skipped: manifest.skipped + manifest.endpoints.length - endpoints.length}};
}

/** A public read: the directory, or one shop's shelf from its manifest. Only a validated projection leaves, cached briefly at the edge. */
async function browse(url: URL, path: string, kind: "shops" | "shop", service: Service, cachePromise?: Promise<Cache>): Promise<Response> {
    const key = new Request(url.href), cache = cachePromise ? await cachePromise.catch(() => undefined) : undefined;
    const hit = await cache?.match(key);
    if (hit) return fromEdgeCache(hit, `public, max-age=${BROWSE_MAX_AGE}`);
    const upstream = await service.fetcher(`${service.base}${path}`, {method: "GET", headers: {Accept: "application/json"}, redirect: "manual", signal: AbortSignal.timeout(8_000)});
    // The service answers an unlisted shop exactly as an unknown one.
    if (upstream.status === 404 && kind === "shop") {await upstream.body?.cancel(); return refusal("not_found", 404);}
    if (!upstream.ok) {await upstream.body?.cancel(); return refusal("unavailable", 503);}
    const value = await boundedJson(upstream);
    const response = json(kind === "shop" ? parseShelf(value) : parseShopPage(value));
    response.headers.set("Cache-Control", `public, max-age=${BROWSE_MAX_AGE}`);
    await cache?.put(key, response.clone()).catch(() => {/* A cold cache costs the next visitor one service call. */});
    return response;
}

/**
 * One seller call to the service. A success is re-read through `parse` and answered with
 * the service's status; a refusal is relayed only when it is one of the closed set under
 * the status that set gives it. Everything else is plain unavailability.
 */
async function forward(seller: Service & {token: string; owner: string}, method: "GET" | "POST" | "PUT", path: string, payload: unknown, parse: (value: unknown) => unknown, max = MAX_RESPONSE_BYTES): Promise<Response> {
    const response = await seller.fetcher(`${seller.base}/marketplace${path}`, {
        method,
        headers: {Authorization: `Bearer ${seller.token}`, "X-Mapae-Owner": seller.owner, Accept: "application/json", ...(payload === undefined ? {} : {"Content-Type": "application/json"})},
        ...(payload === undefined ? {} : {body: JSON.stringify(payload)}),
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
    });
    const value = await boundedJson(response, max);
    if (response.ok) return json(parse(value), response.status === 201 ? 201 : 200);
    const code = object(value) && object(value.error) ? value.error.code : undefined;
    if (code === "disabled" && response.status === 503) return refusal("marketplace_off", 503);
    if (typeof code !== "string" || !Object.hasOwn(SERVICE_REFUSALS, code) || SERVICE_REFUSALS[code as ServiceRefusal] !== response.status) return refusal("unavailable", 503);
    return refusal(code, response.status);
}

async function boundedJson(response: Response, max = MAX_RESPONSE_BYTES): Promise<unknown> {
    const advertised = response.headers.get("Content-Length");
    if (advertised && Number(advertised) > max) {await response.body?.cancel(); throw new Error("too_large");}
    const reader = response.body?.getReader(); if (!reader) throw new Error("empty");
    const decoder = new TextDecoder(); let size = 0, text = "";
    for (;;) {
        const next = await reader.read(); if (next.done) break;
        size += next.value.byteLength;
        if (size > max) {await reader.cancel(); throw new Error("too_large");}
        text += decoder.decode(next.value, {stream: true});
    }
    // A parse failure here is the service's, not the browser's: never answer it as invalid_json.
    try {return JSON.parse(text + decoder.decode());} catch {throw new Error("upstream_json");}
}
