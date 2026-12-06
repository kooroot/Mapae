import {describe, expect, test} from "bun:test";
import {surfaceRedirect} from "./surface-routing";

const SITES = {landingUrl: "https://mapae.io", faucetUrl: "https://faucet.mapae.io", marketplaceUrl: "https://marketplace.mapae.io"};
const at = (href: string) => new URL(href);
const location = (response: Response | undefined) => response?.headers.get("Location");

describe("surfaceRedirect", () => {
    test("the faucet site serves only its own page and API", () => {
        for (const path of ["/", "/ko", "/ko/", "/api/faucet/status", "/api/arcade/engagement"]) expect(surfaceRedirect("faucet", at(`https://faucet.mapae.io${path}`), SITES)).toBeUndefined();
    });

    test("the arcade and the Studio on the faucet site go to mapae.io, query kept", () => {
        const arcade = surfaceRedirect("faucet", at("https://faucet.mapae.io/ko/arcade/wallet?x=1"), SITES);
        expect(arcade?.status).toBe(308);
        expect(location(arcade)).toBe("https://mapae.io/ko/arcade/wallet?x=1");
        expect(location(surfaceRedirect("faucet", at("https://faucet.mapae.io/app"), SITES))).toBe("https://mapae.io/app");
    });

    test("another site's API on the faucet site is a 404, never a redirect", () => {
        const response = surfaceRedirect("faucet", at("https://faucet.mapae.io/api/arcade/profile/session"), SITES);
        expect(response?.status).toBe(404);
        expect(location(response)).toBeNull();
    });

    test("/faucet on the faucet site is its root", () => {
        expect(location(surfaceRedirect("faucet", at("https://faucet.mapae.io/ko/faucet"), SITES))).toBe("https://faucet.mapae.io/ko");
        expect(location(surfaceRedirect("faucet", at("https://faucet.mapae.io/faucet/"), SITES))).toBe("https://faucet.mapae.io/");
    });

    test("/faucet on mapae.io and app.mapae.io goes to faucet.mapae.io in the same language", () => {
        expect(location(surfaceRedirect("landing", at("https://mapae.io/faucet"), SITES))).toBe("https://faucet.mapae.io/");
        expect(location(surfaceRedirect("app", at("https://app.mapae.io/ko/faucet"), SITES))).toBe("https://faucet.mapae.io/ko");
        expect(surfaceRedirect("landing", at("https://mapae.io/ko/arcade"), SITES)).toBeUndefined();
    });

    test("a path that names another host still lands on the landing site", () => {
        for (const path of ["//evil.example/claim", "/\\evil.example/claim", "///evil.example", "//evil.example/%2e%2e/x?next=//evil.example"]) {
            const target = location(surfaceRedirect("faucet", at(`https://faucet.mapae.io${path}`), SITES));
            expect(target, path).not.toBeNull();
            expect(new URL(target ?? "").origin, path).toBe("https://mapae.io");
        }
    });

    test("the marketplace site serves only its own page and API", () => {
        for (const path of ["/", "/ko", "/ko/", "/api/marketplace/shops", "/api/marketplace/shops/demo-cafe/items/latte"]) expect(surfaceRedirect("marketplace", at(`https://marketplace.mapae.io${path}`), SITES)).toBeUndefined();
    });

    test("every other page on the marketplace site goes to mapae.io, query kept", () => {
        const arcade = surfaceRedirect("marketplace", at("https://marketplace.mapae.io/ko/arcade/wallet?x=1"), SITES);
        expect(arcade?.status).toBe(308);
        expect(location(arcade)).toBe("https://mapae.io/ko/arcade/wallet?x=1");
        expect(location(surfaceRedirect("marketplace", at("https://marketplace.mapae.io/app"), SITES))).toBe("https://mapae.io/app");
        expect(location(surfaceRedirect("marketplace", at("https://marketplace.mapae.io/s/demo-cafe"), SITES))).toBe("https://mapae.io/s/demo-cafe");
    });

    test("another site's API on the marketplace site is a 404, never a redirect", () => {
        for (const path of ["/api/faucet/status", "/api/arcade/profile/session", "/api/arcade/engagement", "/api/marketplace"]) {
            const response = surfaceRedirect("marketplace", at(`https://marketplace.mapae.io${path}`), SITES);
            expect(response?.status, path).toBe(404);
            expect(location(response), path).toBeNull();
        }
        expect(surfaceRedirect("faucet", at("https://faucet.mapae.io/api/marketplace/shops"), SITES)?.status).toBe(404);
    });

    test("/marketplace is the marketplace site's root, and every other site sends it there in the same language", () => {
        expect(location(surfaceRedirect("marketplace", at("https://marketplace.mapae.io/ko/marketplace"), SITES))).toBe("https://marketplace.mapae.io/ko");
        expect(location(surfaceRedirect("marketplace", at("https://marketplace.mapae.io/marketplace/"), SITES))).toBe("https://marketplace.mapae.io/");
        expect(location(surfaceRedirect("landing", at("https://mapae.io/marketplace"), SITES))).toBe("https://marketplace.mapae.io/");
        expect(location(surfaceRedirect("app", at("https://app.mapae.io/ko/marketplace"), SITES))).toBe("https://marketplace.mapae.io/ko");
        expect(location(surfaceRedirect("faucet", at("https://faucet.mapae.io/ko/marketplace"), SITES))).toBe("https://marketplace.mapae.io/ko");
        expect(location(surfaceRedirect("marketplace", at("https://marketplace.mapae.io/faucet"), SITES))).toBe("https://faucet.mapae.io/");
    });

    test("a path that names another host still lands on the landing site from the marketplace", () => {
        for (const path of ["//evil.example/shops", "/\\evil.example/shops", "///evil.example", "//evil.example/%2e%2e/x?next=//evil.example", "/marketplace//evil.example", "//marketplace.mapae.io.evil.example/"]) {
            const target = location(surfaceRedirect("marketplace", at(`https://marketplace.mapae.io${path}`), SITES));
            expect(target, path).not.toBeNull();
            expect(new URL(target ?? "").origin, path).toBe("https://mapae.io");
        }
    });

    test("a combined dev server serves every page", () => {
        for (const path of ["/faucet", "/marketplace", "/ko/marketplace", "/ko/arcade", "/app"]) expect(surfaceRedirect("combined", at(`http://127.0.0.1:5173${path}`), SITES)).toBeUndefined();
    });
});
