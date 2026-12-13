import {isSignedRootContext} from "@mapae/delegation/delegation-abi";
import {assertErc7710Offer} from "@mapae/delegation/payment-client";
import {isPermissionContext} from "@mapae/delegation/config";
import {decodePaymentHeader, GIWA_SEPOLIA_CAIP2, MOCK_USDC, PAYMENT_REQUIRED_HEADER, PAYMENT_RESPONSE_HEADER, PAYMENT_SIGNATURE_HEADER, readPaymentIdentifier, X402_VERSION} from "@mapae/shared";
import {MARKETPLACE_FACILITATOR_URL, parseListingAddress, parseListingPrice} from "@mapae/shared/marketplace";
import {getAddress} from "viem";
import {body, error, json, object} from "../lib/siwe-session";
import {parseFacilitators, parseListing, productRef, RESOURCE_BYTES, sameListing, SELLER_ORIGIN, type Listing, type ProductRef} from "./checkout";
import {parseShelf, resourcePath} from "./contract";
import {boundedJson, type Service} from "./service";

const PUBLIC_GET = {method: "GET", redirect: "manual", credentials: "omit", cache: "no-store"} as const;
const PUBLIC_JSON = () => ({...PUBLIC_GET, headers: {Accept: "application/json"}, signal: AbortSignal.timeout(8000)});

/** Resolve again before both legs of x402. Never fetch a URL supplied by the browser or the AI. */
async function currentListing(service: Service, ref: ProductRef): Promise<Listing | null> {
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
    return parseListing({
        ...ref, shop: shelf.name, name: item.name, description: item.description, price: item.price, external,
        url: external ? item.url : canonical, payTo: external ? item.payTo : data.payTo,
    });
}

async function readFacilitators(service: Service) {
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
async function relay(service: Service, listing: Listing, signature: string | null): Promise<Response> {
    const destination = listing.external ? listing.url : service.base + resourcePath(listing.slug, listing.key);
    const upstream = await service.fetcher(destination, {
        ...PUBLIC_GET, headers: signature ? {[PAYMENT_SIGNATURE_HEADER]: signature} : {}, signal: AbortSignal.timeout(signature ? 50_000 : 12_000),
    });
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
    headers.set("Content-Type", media === "application/json" || media?.endsWith("+json") ? "application/json" : "text/plain; charset=utf-8");
    return new Response(await readResource(upstream, RESOURCE_BYTES), {status: 200, headers});
}

export async function marketplaceCheckout(request: Request, route: "quote" | "purchase" | "bootstrap", service: Service): Promise<Response> {
    if (route === "bootstrap") return bootstrap(request, service);
    const input = await body(request, route === "quote" ? 512 : 120 * 1024);
    if (!object(input) || Object.keys(input).length !== 2) return error("invalid_request", 400);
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
    return relay(service, listing, signature);
}
