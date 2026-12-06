import type {SiteSurface} from "./config";
import {localizeUrl} from "./i18n";

/**
 * Which site answers which page, once production splits the one bundle into four.
 *
 * Every route exists in every build, so without this faucet.mapae.io would also render
 * the arcade and the Studio — on the one origin whose policy admits Turnstile's script,
 * beside the arcade's bearer payments in sessionStorage and the Studio's agent key — and
 * mapae.io/faucet would render a faucet whose API refuses every origin but its own. The
 * marketplace is held to the same rule for the same reason: a seller's session lives on
 * its origin alone. Each such address is sent to the site that owns it. A combined (dev)
 * server serves everything, so it is never redirected. The faucet also answers the
 * engagement API, so its own page arrivals and claims are counted under its own browser IDs.
 */
const OWN_DOCUMENT = /^(\/ko)?\/?$/;
/** The single-page sites: the dev path each has on a combined server, and the APIs its own origin answers. */
const SINGLE_PAGE = {
    faucet: {alias: /^(\/ko)?\/faucet\/?$/, api: (path: string) => path.startsWith("/api/faucet/") || path === "/api/arcade/engagement"},
    marketplace: {alias: /^(\/ko)?\/marketplace\/?$/, api: (path: string) => path.startsWith("/api/marketplace/")},
} as const;

export function surfaceRedirect(surface: SiteSurface, url: URL, sites: {landingUrl: string; faucetUrl: string; marketplaceUrl: string}): Response | undefined {
    const path = url.pathname;
    if (surface === "combined") return undefined;
    for (const site of ["faucet", "marketplace"] as const) {
        const alias = SINGLE_PAGE[site].alias.exec(path);
        if (!alias) continue;
        return Response.redirect(surface === site ? new URL(alias[1] ? "/ko" : "/", url.origin).href : localizeUrl(sites[`${site}Url`], alias[1] ? "ko" : "en"), 308);
    }
    if (surface !== "faucet" && surface !== "marketplace") return undefined;
    if (OWN_DOCUMENT.test(path) || SINGLE_PAGE[surface].api(path)) return undefined;
    // An API this site does not serve is absent, not elsewhere: a redirected POST would only fail later.
    if (path.startsWith("/api/")) return new Response(null, {status: 404, headers: {"Cache-Control": "no-store"}});
    // The landing's origin is fixed and only the path and query are carried over. Resolving
    // the path as a reference let `//evil.example/x` name its own host, and this site
    // then redirected its visitors there.
    const target = new URL(sites.landingUrl);
    target.pathname = path.replace(/^[/\\]{2,}/, "/");
    target.search = url.search;
    return Response.redirect(target.href, 308);
}
