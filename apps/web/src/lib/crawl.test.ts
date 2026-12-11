import {describe, expect, test} from "bun:test";
import {crawlFile, type DeployedSurface} from "./crawl";

const SITES = {landing: "https://mapae.io", app: "https://app.mapae.io", faucet: "https://faucet.mapae.io", marketplace: "https://marketplace.mapae.io"};
const get = (href: string, method = "GET") => new Request(href, {method});
const locs = (xml: string) => [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1]);

describe("crawlFile", () => {
    test("mapae.io lists the landing and every arcade section, both languages, at their canonical addresses", async () => {
        const response = crawlFile("landing", get("https://mapae.io/sitemap.xml"), SITES);
        expect(response?.headers.get("Content-Type")).toBe("application/xml; charset=utf-8");
        const xml = await response?.text() ?? "";
        expect(xml.startsWith(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`)).toBe(true);
        expect(locs(xml)).toEqual([
            "https://mapae.io/", "https://mapae.io/ko",
            "https://mapae.io/arcade", "https://mapae.io/ko/arcade",
            "https://mapae.io/arcade/guardians", "https://mapae.io/ko/arcade/guardians",
            "https://mapae.io/arcade/outings", "https://mapae.io/ko/arcade/outings",
            "https://mapae.io/arcade/ranking", "https://mapae.io/ko/arcade/ranking",
            "https://mapae.io/arcade/journal", "https://mapae.io/ko/arcade/journal",
            "https://mapae.io/arcade/wallet", "https://mapae.io/ko/arcade/wallet",
        ]);
    });

    test("each other site lists only its own root, both languages", async () => {
        for (const surface of ["app", "faucet", "marketplace"] as const) {
            const xml = await crawlFile(surface, get(`${SITES[surface]}/sitemap.xml`), SITES)?.text() ?? "";
            expect(locs(xml), surface).toEqual([`${SITES[surface]}/`, `${SITES[surface]}/ko`]);
        }
    });

    test("every site's robots.txt allows crawling and names its own sitemap", async () => {
        for (const surface of Object.keys(SITES) as DeployedSurface[]) {
            const response = crawlFile(surface, get(`${SITES[surface]}/robots.txt`), SITES);
            expect(response?.headers.get("Content-Type"), surface).toBe("text/plain; charset=utf-8");
            expect(await response?.text(), surface).toBe(`User-agent: *\nAllow: /\nSitemap: ${SITES[surface]}/sitemap.xml\n`);
        }
    });

    test("a configured site URL with a trailing slash yields the same addresses", async () => {
        const xml = await crawlFile("faucet", get("https://faucet.mapae.io/sitemap.xml"), {...SITES, faucet: "https://faucet.mapae.io/"})?.text() ?? "";
        expect(locs(xml)).toEqual(["https://faucet.mapae.io/", "https://faucet.mapae.io/ko"]);
    });

    test("HEAD is answered, other methods and other paths fall through", () => {
        expect(crawlFile("landing", get("https://mapae.io/robots.txt", "HEAD"), SITES)?.status).toBe(200);
        expect(crawlFile("landing", get("https://mapae.io/sitemap.xml", "POST"), SITES)).toBeUndefined();
        for (const path of ["/", "/ko", "/arcade", "/ko/sitemap.xml", "/sitemap.xml/", "/robots.txt/x"]) {
            expect(crawlFile("landing", get(`https://mapae.io${path}`), SITES), path).toBeUndefined();
        }
    });

    test("a single-surface dev server with relative site URLs renders its pages and names itself", async () => {
        const dev = {landing: "/", app: "/app", faucet: "/faucet", marketplace: "/marketplace"};
        for (const surface of Object.keys(dev) as DeployedSurface[]) {
            for (const path of ["/", "/ko", "/arcade", "/api/arcade/ranking/daily"]) {
                expect(crawlFile(surface, get(`http://127.0.0.1:5174${path}`), dev), `${surface} ${path}`).toBeUndefined();
            }
        }
        const xml = await crawlFile("faucet", get("http://127.0.0.1:5174/sitemap.xml"), dev)?.text() ?? "";
        expect(locs(xml)).toEqual(["http://127.0.0.1:5174/", "http://127.0.0.1:5174/ko"]);
    });

    test("a combined dev server answers neither file", () => {
        expect(crawlFile("combined", get("http://127.0.0.1:5174/sitemap.xml"), SITES)).toBeUndefined();
        expect(crawlFile("combined", get("http://127.0.0.1:5174/robots.txt"), SITES)).toBeUndefined();
    });
});
