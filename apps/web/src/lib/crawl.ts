import {ARCADE_SECTIONS, arcadeSectionPath} from "../arcade/sections";
import type {SiteSurface} from "./config";
import {LOCALES, localizePath} from "./i18n";

export type DeployedSurface = Exclude<SiteSurface, "combined">;

/**
 * `/robots.txt` and `/sitemap.xml`, answered by each production site for itself.
 *
 * Not files in `public/`: the four sites share one asset directory, and a sitemap may only
 * list addresses on the host that serves it, so a single static file would be wrong on
 * three of them. Each site lists the pages it owns at the address its canonical link names
 * (`__root.tsx`): every one in both languages. The arcade is listed under mapae.io, where
 * the landing sends its visitors. A combined dev server owns no public address and
 * answers neither file.
 */
export function crawlFile(surface: SiteSurface, request: Request, sites: Record<DeployedSurface, string>): Response | undefined {
    if (surface === "combined" || (request.method !== "GET" && request.method !== "HEAD")) return undefined;
    const path = new URL(request.url).pathname;
    if (path !== "/robots.txt" && path !== "/sitemap.xml") return undefined;
    // Only these two paths read the site URL, so a bad value never touches a page. A dev
    // server's site URLs are relative and name the server they run on.
    const origin = new URL(sites[surface], request.url).origin;
    if (path === "/robots.txt") return file(`User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`, "text/plain; charset=utf-8");
    const urls = ownPaths(surface).map((own) => `  <url><loc>${origin}${own}</loc></url>`).join("\n");
    return file(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`, "application/xml; charset=utf-8");
}

function ownPaths(surface: DeployedSurface): string[] {
    const home = LOCALES.map((locale) => localizePath("/", locale));
    if (surface !== "landing") return home;
    return [...home, ...ARCADE_SECTIONS.flatMap((section) => LOCALES.map((locale) => arcadeSectionPath(section, locale)))];
}

function file(body: string, contentType: string): Response {
    return new Response(body, {headers: {"Content-Type": contentType, "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff"}});
}
