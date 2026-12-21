import {expect, test} from "bun:test";
import {healthyBriefing, healthyResponse, ticket} from "./probe-fixture";
import {metricsHealthy, PROBE_TARGETS, runProbes, validProbe, type Fetcher} from "./probes";
import {BRIEFING, checkLevel, overallLevel} from "./alerts";
import {briefingChecks} from "./briefing";

test("every public target and both metrics endpoints pass on a healthy fleet", async () => {
    const seen: RequestInit[] = [];
    const fetcher: Fetcher = async (url, init) => {seen.push(init ?? {}); return healthyResponse(url);};
    const checks = await runProbes(fetcher, {seller: "s".repeat(16), facilitator: "f".repeat(16)});
    const names = checks.map(c => c.name);
    expect(names.filter(name => !name.startsWith(BRIEFING + "/"))).toEqual([...PROBE_TARGETS.map(t => t.name), "seller-metrics", "facilitator-metrics"]);
    expect(new Set(names).size).toBe(names.length);
    expect(seen).toHaveLength(PROBE_TARGETS.length + 2);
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

test("incomplete coverage remains visible as a failure or warning, including UTC rollover", () => {
    const fullyHealthy = (body: unknown, time: number) => overallLevel(briefingChecks(body, time)) === "OK";
    const now = Date.parse("2026-12-21T10:00:00Z");
    const ok = healthyBriefing(now);
    const stale = now - 22 * 60_000;
    expect(fullyHealthy(ok, now)).toBe(true);
    for (const patch of [
        {status: null}, {status: {...ok.status, checked: stale}}, {giwaWeek: null},
        {giwaWeek: {...ok.giwaWeek, value: {days: ok.giwaWeek.value.days.slice(1)}}},
        {giwaWeek: {...healthyBriefing(now - 86_400_000).giwaWeek, checked: now}},
        {mapae: {...ok.mapae, at: stale}}, {mapae: {...ok.mapae, breadth: null}},
        {mapae: {...ok.mapae, coins: {...ok.mapae.coins, ETH: {...ok.mapae.coins.ETH, at: stale}}}},
        {comparison: {...ok.comparison, perps: ok.comparison.perps.slice(1)}},
        {comparison: {...ok.comparison, unavailable: ["coinbase"]}},
        {comparison: {...ok.comparison, checked: stale}}, {comparison: undefined},
    ]) expect(fullyHealthy({...ok, ...patch}, now)).toBe(false);
    for (const metric of [{active: -1}, {active: 1}, {system: 1}, {system: null}, {payments: null}, {payments: 1.5}]) {
        const days = ok.giwaWeek.value.days.map((row, i) => i === 13 ? {...row, ...metric} : row);
        expect(fullyHealthy({...ok, giwaWeek: {...ok.giwaWeek, value: {days}}}, now)).toBe(false);
    }
    const at = Date.parse("2026-12-21T00:59:59Z");
    expect(fullyHealthy({...healthyBriefing(at), giwaWeek: null}, at)).toBe(true);
    expect(fullyHealthy({...healthyBriefing(at), giwaWeek: null}, at + 1000)).toBe(false);
});

test("a rate limited comparison remains a warning on a successful response and uses one request", async () => {
    const now = Date.parse("2026-12-21T21:30:27Z");
    const data = healthyBriefing(now);
    const comparison = {checked: null, sources: [], unavailable: [{venue: "hyperliquid", limited: true}], perps: []};
    let reads = 0;
    const checks = await runProbes(async () => {
        reads++;
        return Response.json({...data, comparison});
    }, undefined, PROBE_TARGETS.filter(t => t.kind === "briefing"), () => now);
    expect(reads).toBe(1);
    expect(checks[0]).toMatchObject({name: "market-briefing", ok: true, status: 200});
    expect(overallLevel(checks)).toBe("WARN");
    const warnings = checks.filter(c => checkLevel(c) === "WARN");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({name: "market-briefing/Hyperliquid", ok: false, status: 200,
        detail: "HTTP 429 rate limited, BTC/ETH perpetuals and funding unavailable"});
    expect(overallLevel(briefingChecks({...data, comparison, mapae: null}, now))).toBe("FAIL");
});

test("clock eligibility distinguishes feed age at the block, delayed slots and expired collection", () => {
    const now = Date.parse("2026-12-21T21:30:27Z");
    const {mapae, ...rest} = healthyBriefing(now);
    const minute = 60_000;
    const check = (lag: number, age: number, delayed = false) => {
        const at = mapae.at - lag * minute;
        const quote = {...mapae.coins.ETH, at: at - age};
        return briefingChecks({...rest, mapae: {...mapae, at, delayed, coins: {BTC: quote, ETH: quote}}}, now);
    };
    for (const age of [1_220_000, 21 * minute]) expect(overallLevel(check(0, age))).toBe("OK");
    for (const age of [-1, 21 * minute + 1]) expect(overallLevel(check(0, age))).toBe("FAIL");
    for (const checks of [check(5, 0), check(0, 0, true)]) {
        expect(overallLevel(checks)).toBe("WARN");
        expect(checks.filter(c => !c.ok).map(c => c.name)).toEqual(["market-briefing/freshness"]);
    }
    expect(overallLevel(check(15, 0))).toBe("FAIL");
    expect(overallLevel(check(-5, 0))).toBe("FAIL");
});

test("failed core pricing cannot be masked by healthy exchanges or status feeds", () => {
    const now = Date.parse("2026-12-21T21:30:27Z");
    const data = healthyBriefing(now);
    for (const value of [null, [], {}, {...data, mapae: null}, {...data, mapae: {...data.mapae, coins: {}}}]) {
        const checks = briefingChecks(value, now);
        expect(overallLevel(checks)).toBe("FAIL");
        expect(checks[0]?.detail).toBeTruthy();
    }
    const partial = {...data.mapae, coins: {BTC: data.mapae.coins.BTC}, breadth: null};
    const checks = briefingChecks({...data, mapae: partial}, now);
    expect(overallLevel(checks)).toBe("WARN");
    expect(checks.find(c => !c.ok)?.detail).toContain("ETH");
    expect(overallLevel(briefingChecks({...data, mapae: {...data.mapae, breadth: {score: 101}}}, now))).toBe("WARN");
});

test("comparison issues are bounded, named and checked against the same five-minute source window", () => {
    const now = Date.parse("2026-12-21T21:30:27Z");
    const data = healthyBriefing(now);
    const compare = (patch: object) => briefingChecks({...data, comparison: {...data.comparison, ...patch}}, now);
    const venue = (name: string, limited = false) => ({venue: name, limited});
    const partial = compare({unavailable: [venue("kraken"), venue("binance", true)]});
    expect(partial.filter(c => !c.ok).map(c => c.name)).toEqual(["market-briefing/Kraken", "market-briefing/Binance"]);
    expect(partial.find(c => c.name.endsWith("/Kraken"))?.detail).not.toContain("429");
    expect(partial.find(c => c.name.endsWith("/Binance"))?.detail).toContain("429");
    expect(overallLevel(compare({checked: now - 300_000}))).toBe("OK");
    expect(overallLevel(compare({checked: now - 300_001}))).toBe("WARN");
    for (const patch of [{at: now - 600_001}, {at: now + 60_001}, {funding: null}, {mark: 0}, {basis: null}, {interest: -1}]) {
        const [btc, eth] = data.comparison.perps;
        const failed = compare({perps: [btc, {...eth, ...patch}]}).filter(c => !c.ok);
        expect(failed).toHaveLength(1);
        expect(failed[0]?.detail).toContain("ETH");
    }
    for (const invalid of [venue("https://untrusted.secret"), venue("constructor"), venue("__proto__"), venue("hyperliquid"), null]) {
        const issues = compare({unavailable: [invalid]});
        expect(overallLevel(issues)).toBe("WARN");
        expect(JSON.stringify(issues)).not.toContain("secret");
    }
});

test("invalid JSON, redirects, a timeout and HTTP errors fail the endpoint without speculative recovery", async () => {
    for (const response of [new Response("secret"), new Response("secret", {status: 302}), Response.json({message: "secret"}, {status: 503}), null]) {
        const [issue, ...other] = await runProbes(async () => {
            if (!response) throw Error("secret");
            return response;
        }, undefined, PROBE_TARGETS.filter(t => t.kind === "briefing"));
        expect(other).toHaveLength(0);
        expect(issue?.ok).toBe(false);
        expect(issue?.detail).not.toContain("secret");
        expect(issue?.detail).not.toBe("HTTP 200");
        expect(issue?.status).toBe(response?.status ?? 0);
    }
});
