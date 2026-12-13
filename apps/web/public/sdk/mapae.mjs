/** Mapae Marketplace · Node 20+ or Bun. Public data and checkout links, no keys. */
const origin = "https://marketplace.mapae.io";
const api = origin + "/api/marketplace";
const id = (value) => {
    if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(value)) throw new TypeError("invalid_id");
    return value;
};

export class MapaeError extends Error {
    constructor(status, code, retryAfter) {
        super(code);
        this.name = "MapaeError";
        this.status = status;
        this.retryAfter = retryAfter;
    }
}

async function request(path, data) {
    const response = await fetch(api + path, {
        method: data ? "POST" : "GET",
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(35_000),
        headers: data ? {"Content-Type": "application/json", Origin: origin} : {},
        body: data ? JSON.stringify(data) : undefined,
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result)
        throw new MapaeError(response.status, result?.error?.code ?? "invalid_response", response.headers.get("Retry-After"));
    return result;
}

/** Feed next back as after until next is null. */
export const shops = (after = null) => request("/shops" + (after === null ? "" : "?after=" + id(after)));
export const shelf = (slug) => request("/shops/" + id(slug));
export const quote = (slug, key) => request("/quote", {slug: id(slug), key: id(key)});

/** Test a fresh unsigned 402 against the listing returned by quote. No settlement. */
export const diagnose = (listing, values = {}) => request("/diagnose", {listing, values});
export const data = (tool, value) => request("/data", {tool, value});
export const text = (tool, prompt, locale = "en") => request("/agent", {tool, prompt, locale, previous: "", candidates: []});

/** A human reviews current terms and signs in the marketplace. Never put tokens or input data in the URL. */
export const checkoutUrl = (slug, key, locale = "en") => origin + (locale === "ko" ? "/ko" : "/") + "#buy/" + id(slug) + "/" + id(key);
