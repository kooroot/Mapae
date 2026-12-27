import {isSignedRootContext} from "@mapae/delegation/delegation-abi";
import {assertErc7710Offer, inspectDelegatedOffer} from "@mapae/delegation/payment-client";
import {isPermissionContext} from "@mapae/delegation/config";
import {decodePaymentHeader, GIWA_SEPOLIA_CAIP2, MOCK_USDC, PAYMENT_REQUIRED_HEADER, PAYMENT_RESPONSE_HEADER, PAYMENT_SIGNATURE_HEADER, readPaymentIdentifier, X402_VERSION} from "@mapae/shared";
import {MARKETPLACE_FACILITATOR_URL, parseListingAddress, parseListingPrice} from "@mapae/shared/marketplace";
import {getAddress} from "viem";
import {deployment} from "../lib/chain-client";
import {body, error, json, object} from "../lib/siwe-session";
import {parseFacilitators, parseListing, productRef, RESOURCE_BYTES, sameListing, SELLER_ORIGIN, type Listing, type ProductRef} from "./checkout";
import {parseShelf, resourcePath} from "./contract";
import {parseFields, parseValues, withValues, type Values} from "./inputs";
import {noteSale, noteResponse, resolveSale} from "./sales";
import {archivePayload, keepCheckout} from "./orders/archive";
import {ARCHIVE_BYTES, decodeTerms, type Payload} from "@mapae/shared/delivery";
import {boundedJson, type Service} from "./service";

const PUBLIC_GET = {method: "GET", redirect: "manual", credentials: "omit", cache: "no-store"} as const;
const PUBLIC_JSON = () => ({...PUBLIC_GET, headers: {Accept: "application/json"}, signal: AbortSignal.timeout(8000)});

/** Resolve again before both legs of x402. Never fetch a URL supplied by the browser or the AI. */
export async function currentListing(service: Service, ref: ProductRef): Promise<Listing | null> {
    const response = await service.fetcher(`${service.base}/s/${ref.slug}`, PUBLIC_JSON());
    if (response.status !== 200) {await response.body?.cancel(); return null;}
    const data = await boundedJson(response);
    if (!object(data) || data.slug !== ref.slug || !Array.isArray(data.items) || data.network !== GIWA_SEPOLIA_CAIP2 ||
        parseListingAddress(data.asset) !== MOCK_USDC.address || data.facilitator !== MARKETPLACE_FACILITATOR_URL) return null;
    const shelf = parseShelf(data);
    const found = data.items.filter((item: unknown) => object(item) && item.key === ref.key);
    if (found.length !== 1) return null;
    const item = found[0], external = shelf.kind === "external";
    const canonical = SELLER_ORIGIN + resourcePath(ref.slug, ref.key);
    if (!external && item.url !== canonical && item.url !== service.base + resourcePath(ref.slug, ref.key)) return null;
    const configured = external && service.db ? await service.db.prepare(
        `SELECT (SELECT fields FROM market_inputs WHERE slug = ?1 AND item = ?2 AND url = ?3) AS fields,
                (SELECT terms FROM market_outputs WHERE slug = ?1 AND item = ?2 AND url = ?3) AS terms`)
        .bind(ref.slug, ref.key, item.url).first<{fields: string | null; terms: string | null}>() : null;
    const fields = configured?.fields ? parseFields(JSON.parse(configured.fields)) : [];
    if (!fields) return null;
    return parseListing({
        ...(configured?.terms ? decodeTerms(configured.terms) : {}),
        slug: ref.slug, key: ref.key, fields, shop: shelf.name, name: item.name, description: item.description, price: item.price, external,
        url: external ? item.url : canonical, payTo: external ? item.payTo : data.payTo,
    });
}

export async function readFacilitators(service: Service) {
    const response = await service.fetcher(`${MARKETPLACE_FACILITATOR_URL}/supported`, PUBLIC_JSON());
    if (response.status !== 200) {await response.body?.cancel(); return null;}
    const value = await boundedJson(response, 32 * 1024);
    return object(value) && object(value.signers) ? parseFacilitators(value.signers[GIWA_SEPOLIA_CAIP2]) : null;
}

/** The sponsor verifies the owner signature and derives the payer. No wallet, payer, RPC or target may be nominated here. */
async function bootstrap(request: Request, service: Service): Promise<Response> {
    const input = await body(request, 32 * 1024);
    if (!object(input) || Object.keys(input).length !== 1 || !isPermissionContext(input.permissionContext) ||
        input.permissionContext.length < 514 || input.permissionContext.length % 64 !== 2) return error("invalid_request", 400);
    // A leaf is a payment authorization. Only a signed root belongs at the sponsor.
    if (!isSignedRootContext(input.permissionContext)) return error("invalid_request", 400);
    const response = await service.fetcher(`${MARKETPLACE_FACILITATOR_URL}/bootstrap`, {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({permissionContext: input.permissionContext}),
        signal: AbortSignal.timeout(80_000), credentials: "omit", redirect: "manual", cache: "no-store",
    });
    await response.body?.cancel();
    // The browser subsequently verifies deployed code directly on GIWA.
    return response.ok ? json({ok: true}) : error("bootstrap_unavailable", 503);
}

function matchesSignature(signature: unknown, listing: Listing): signature is string {
    if (typeof signature !== "string" || signature.length > 96 * 1024 || !/^[A-Za-z0-9+/]+=*$/.test(signature)) return false;
    try {
        const payment = decodePaymentHeader(signature);
        const offer = assertErc7710Offer(payment.accepted);
        return payment.x402Version === X402_VERSION && readPaymentIdentifier(payment).kind === "present" &&
            getAddress(offer.payTo) === listing.payTo && BigInt(offer.amount) === parseListingPrice(listing.price) &&
            "permissionContext" in payment.payload && isPermissionContext(payment.payload.permissionContext);
    } catch {return false;}
}

/** Keep a single excess byte so the browser's existing x402 reader reports truncation. */
async function readResource(response: Response, max: number): Promise<Uint8Array<ArrayBuffer>> {
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array();
    const data = new Uint8Array(max + 1);
    let offset = 0;
    try {
        while (offset < data.length) {
            const {value, done} = await reader.read();
            if (done) break;
            const bytes = value.subarray(0, data.length - offset);
            data.set(bytes, offset);
            offset += bytes.length;
        }
    } finally {await reader.cancel().catch(() => {});}
    return data.slice(0, offset);
}

/** No Set-Cookie, Location, seller HTML or other active content crosses the origin boundary. */
export async function relay(service: Service, listing: Listing, signature: string | null, values: Values | undefined, source: "checkout" | "task", capture?: (result: Payload) => void): Promise<Response> {
    const destination = listing.external ? withValues(listing.url, values) : service.base + resourcePath(listing.slug, listing.key);
    const {db, defer} = service;
    // Before the send, so a buyer who disconnects cannot lose a paid sale. Null only means "not counted":
    // the seller and its facilitator judge the payment itself, and they refuse a bad one.
    const sale = signature && db ? await noteSale(db, listing, signature, Date.now(), source) : null;
    if (sale === "duplicate") return error("order_changed",409);
    const upstream = await service.fetcher(destination, {
        ...PUBLIC_GET, headers: signature ? {[PAYMENT_SIGNATURE_HEADER]: signature} : {}, signal: AbortSignal.timeout(signature ? 50_000 : 12_000),
    });
    const respondedAt = Date.now();
    if (sale && db && defer) {
        // Scheduled charges reconcile this same receipt in settle(), including lost responses.
        const receipt = source === "checkout" ? upstream.headers.get(PAYMENT_RESPONSE_HEADER) : null;
        defer(noteResponse(db, sale, upstream.status, respondedAt, receipt)
            .then(hash=>hash ? resolveSale(db, hash, service.rpcUrl, sale.leaf) : undefined).catch(() => {}));
    }
    const headers = new Headers(json({}).headers);
    const headerName = signature ? PAYMENT_RESPONSE_HEADER : PAYMENT_REQUIRED_HEADER;
    const header = upstream.headers.get(headerName);
    if (header && header.length < 32_768) headers.set(headerName, header);
    if (signature === null && upstream.status === 402) {
        const raw = await readResource(upstream, 64 * 1024);
        if (raw.length > 64 * 1024) return error("invalid_offer", 502);
        return new Response(raw, {status: 402, headers});
    }
    if (!signature || !upstream.ok) {
        await upstream.body?.cancel();
        const status = upstream.status >= 400 ? upstream.status : 502;
        return new Response(null, {status, headers});
    }
    const media = upstream.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    const isJson = media === "application/json" || !!media?.endsWith("+json");
    headers.set("Content-Type", isJson ? "application/json" : "text/plain; charset=utf-8");
    const keep = capture || (sale && db && service.taskKey);
    // A byte range can itself be a complete, valid JSON object. Neither the browser nor
    // a scheduled task should accept that fragment as a deliverable.
    const partial = upstream.status === 206 || upstream.headers.has("Content-Range");
    if (partial) await upstream.body?.cancel().catch(() => {});
    const raw = partial ? new Uint8Array() : await readResource(upstream, keep ? ARCHIVE_BYTES : RESOURCE_BYTES);
    if (keep) {
        let payload: Payload;
        try { payload = partial ? {truncated: true} : archivePayload(raw, isJson, signature); }
        catch { payload = {invalid: true}; }
        capture?.(payload);
        if (sale && db && service.taskKey && source === "checkout")
            await keepCheckout(db, service.taskKey, sale, upstream.status, payload, respondedAt).catch(() => {});
        if (payload.invalid) return new Response(null, {status: 200, headers});
    }
    return new Response(raw.subarray(0, RESOURCE_BYTES + 1), {status: 200, headers});
}

/** Only anonymous GETs, through the same listing resolution, transport and 402 parser as checkout. */
async function diagnose(request: Request, service: Service): Promise<Response> {
    const raw = await body(request, 12 * 1024);
    if (!object(raw) || Object.keys(raw).length !== 2 || !Object.hasOwn(raw, "values")) return error("invalid_request", 400);
    const expected = parseListing(raw.listing);
    if (!expected) return error("invalid_request", 400);
    const values = parseValues(expected.fields ?? [], raw.values);
    if (!values) return error("invalid_request", 400);
    const listing = await currentListing(service, expected).catch(() => null);
    if (!listing || !sameListing(listing, expected)) return json({ok:false, stage:"listing", code:"LISTING_CHANGED"});
    return json(await inspectListing(service, listing, values));
}

/** Caller must resolve the listing from the registry. This path never accepts a signature. */
export async function inspectListing(service: Service, listing: Listing, values: Values) {
    const facilitators = await readFacilitators(service).catch(() => null);
    if (!facilitators) return {ok:false, stage:"facilitator", code:"NO_SIGNERS"} as const;
    const response = await relay(service, listing, null, values, "checkout").catch(() => null);
    if (!response) return {ok:false, stage:"resource", code:"SELLER_UNAVAILABLE"} as const;
    const status = response.status;
    const maxAmount = parseListingPrice(listing.price)!;
    const result = await inspectDelegatedOffer(response, {
        delegationManager: deployment.environment.DelegationManager, trustedFacilitators: facilitators,
        expected: {payTo: listing.payTo, maxAmount}, maxResourceBytes: RESOURCE_BYTES,
    });
    if (!result.ok) return {ok:false, stage:status === 402 ? "offer" : "resource", code:result.code, status} as const;
    if (BigInt(result.accepted.amount) !== maxAmount) return {ok:false, stage:"offer", code:"OFFER_MISMATCH", status} as const;
    return {ok:true, stage:"offer", status, signers:facilitators.length, network:GIWA_SEPOLIA_CAIP2,
        asset:MOCK_USDC.address, amount:result.accepted.amount, payTo:listing.payTo, scheme:result.accepted.scheme} as const;
}

export async function marketplaceCheckout(request: Request, route: "quote" | "purchase" | "bootstrap" | "diagnose", service: Service): Promise<Response> {
    if (route === "bootstrap") return bootstrap(request, service);
    if (route === "diagnose") return diagnose(request, service);
    const input = await body(request, route === "quote" ? 512 : 120 * 1024);
    if (!object(input) || Object.keys(input).length !== (route === "purchase" && Object.hasOwn(input, "values") ? 3 : 2)) return error("invalid_request", 400);
    if (route === "quote") {
        const ref = productRef(input);
        if (!ref) return error("invalid_request", 400);
        const [listing, facilitators] = await Promise.all([currentListing(service, ref), readFacilitators(service)]);
        if (!listing) return error("listing_changed", 409);
        return facilitators ? json({listing, facilitators}) : error("unavailable", 503);
    }
    const expected = parseListing(input.listing);
    const signature = input.signature;
    if (!expected || (signature !== null && !matchesSignature(signature, expected))) return error("invalid_request", 400);
    const listing = await currentListing(service, expected);
    if (!listing || !sameListing(expected, listing)) return error("listing_changed", 409);
    const values = parseValues(listing.fields ?? [], input.values);
    if (!values) return error("invalid_request", 400);
    const response = relay(service, listing, signature, values, "checkout");
    // Keep the same dispatch alive across a tab close. Never send a second request.
    if (signature && service.defer) service.defer(response.then(() => {}, () => {}));
    return response;
}
