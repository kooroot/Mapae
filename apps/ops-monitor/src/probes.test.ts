import {expect, test} from "bun:test";
import {healthyResponse, ticket} from "./probe-fixture";
import {metricsHealthy, PROBE_TARGETS, runProbes, validProbe, type Fetcher} from "./probes";

test("every public target and both metrics endpoints pass on a healthy fleet", async () => {
    const seen: RequestInit[] = [];
    const fetcher: Fetcher = async (url, init) => {seen.push(init ?? {}); return healthyResponse(url);};
    const checks = await runProbes(fetcher, {seller: "s".repeat(16), facilitator: "f".repeat(16)});
    expect(checks.map(c => c.name)).toEqual([...PROBE_TARGETS.map(t => t.name), "seller-metrics", "facilitator-metrics"]);
    expect(checks.every(c => c.ok)).toBe(true);
    expect(seen.every(init => init.redirect === "manual")).toBe(true);
});

test("a redirect fails the probe and is never followed, so a bearer token cannot leave", async () => {
    const urls: string[] = [];
    const fetcher: Fetcher = async url => {urls.push(url); return url.includes("metrics") || url.endsWith("/health") ? new Response(null, {status: 302, headers: {Location: "https://evil.example/"}}) : healthyResponse(url);};
    const checks = await runProbes(fetcher, {seller: "s".repeat(16), facilitator: "f".repeat(16)});
    for (const name of ["seller", "facilitator", "seller-metrics", "facilitator-metrics"]) expect(checks.find(c => c.name === name)).toMatchObject({ok: false, status: 302});
    expect(urls.some(u => u.includes("evil.example"))).toBe(false);
});

test("network errors and non-JSON bodies fail closed without metrics keys", async () => {
    const checks = await runProbes(async url => {if (url.includes("seller")) throw new Error("boom"); return new Response("not json", {status: 200});});
    expect(checks.find(c => c.name === "seller")).toMatchObject({ok: false, status: 0});
    expect(checks.find(c => c.name === "facilitator")?.ok).toBe(false);
    expect(checks.find(c => c.name === "web")?.ok).toBe(false);
    expect(checks.some(c => c.name.endsWith("-metrics"))).toBe(false);
});

test("ticket probe requires the exact GIWA mUSDC offer", () => {
    expect(validProbe("ticket", new Response(null, {status: 402}), ticket)).toBe(true);
    expect(validProbe("ticket", new Response(null, {status: 402}), {accepts: [{...ticket.accepts[0], amount: "1"}]})).toBe(false);
    expect(validProbe("ticket", new Response(null, {status: 402}), {accepts: [{...ticket.accepts[0], asset: 7}]})).toBe(false);
    expect(validProbe("ticket", new Response(null, {status: 200}), ticket)).toBe(false);
});

test("facilitator metrics are validated, not cast", () => {
    const ok = {budget: {remainingWei: "11", limitWei: "100"}, last24h: {failed: 3, total: 20}};
    expect(metricsHealthy("facilitator", ok)).toBe(true);
    expect(metricsHealthy("facilitator", {...ok, budget: {remainingWei: "10", limitWei: "100"}})).toBe(false);
    expect(metricsHealthy("facilitator", {...ok, last24h: {failed: 4, total: 20}})).toBe(false);
    expect(metricsHealthy("facilitator", {...ok, last24h: {failed: 19, total: 19}})).toBe(true);
    expect(metricsHealthy("facilitator", {...ok, budget: {remainingWei: "1e30", limitWei: "100"}})).toBe(false);
    expect(metricsHealthy("facilitator", {...ok, last24h: {failed: "1", total: 20}})).toBe(false);
    expect(metricsHealthy("seller", {orders: null})).toBe(false);
});

test("stale cleanup, redirects, a foreign sitemap, an empty SSR shell and public QA shops fail independently", async () => {
    const checks = await runProbes(async url => {
        if (url === "https://mapae.io/api/arcade/engagement/health") return Response.json({ok: false}, {status: 503});
        if (url.endsWith("/api/marketplace/shops")) return Response.json({shops: [{slug: "demo-cafe"}, {slug: "release-check-42"}]});
        if (url === "https://app.mapae.io/sitemap.xml") return healthyResponse("https://mapae.io/sitemap.xml");
        if (url === "https://marketplace.mapae.io/robots.txt") return new Response(null, {status: 307});
        if (url === "https://faucet.mapae.io/ko") return new Response("<html><head>fct-workspace</head><body></body></html>");
        return healthyResponse(url);
    });
    expect(checks.filter(c => !c.ok).map(c => c.name).sort()).toEqual(["app-sitemap", "engagement-cleanup", "faucet-page", "marketplace-robots", "public-shops"]);
});

test("a filtered web directory cannot conceal a broken or unfiltered seller directory", async () => {
    for (const shops of [[], [{slug: "demo-cafe"}, {slug: "release-check-42"}]]) {
        const checks = await runProbes(async url => url === "https://seller.mapae.io/marketplace/shops"
            ? Response.json({shops}) : healthyResponse(url));
        expect(checks.find(c => c.name === "public-shops")?.ok).toBe(true);
        expect(checks.filter(c => !c.ok).map(c => c.name)).toEqual(["seller-shops"]);
    }
});
