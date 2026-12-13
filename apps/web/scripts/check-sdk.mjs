// Exercise the exact two downloadable modules over HTTP. No call leaves loopback.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {resolve} from "node:path";
import * as sdk from "../public/sdk/mapae.mjs";

const market = "https://marketplace.mapae.io";
const api = "/api/marketplace";
const listing = {slug: "demo-cafe", key: "americano", fields: ["city"]};
const seen = [];
const server = createServer(async (req, res) => {
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.authorization, undefined);
    assert.ok(req.headers["user-agent"] && !req.headers["user-agent"].startsWith("Python-urllib/"));
    const path = req.url.slice(api.length);
    seen.push(path);
    let body = "";
    for await (const chunk of req) body += chunk;
    if (body) {
        assert.equal(req.headers.origin, market);
        assert.equal(req.headers["content-type"], "application/json");
        body = JSON.parse(body);
    }
    const reply = (value) => res.end(JSON.stringify(value));
    res.setHeader("Content-Type", "application/json");
    switch (path) {
        case "/shops?after=cafe":
            return reply({shops: [], next: null});
        case "/shops/demo-cafe":
            return reply({items: [listing]});
        case "/quote":
            assert.deepEqual(body, {slug: listing.slug, key: listing.key});
            return reply({listing});
        case "/diagnose":
            assert.deepEqual(body, {listing, values: {city: "서울"}});
            return reply({ok: true});
        case "/agent":
            assert.deepEqual(body, {locale: "ko", prompt: "내용", candidates: [], previous: "", tool: "actions"});
            return reply({answer: "OK"});
        case "/data":
            if (body.tool === "network") return reply({block: "42"});
            res.writeHead(429, {"Retry-After": "12"});
            return reply({error: {code: "rate_limited"}});
        default:
            throw new Error("Unexpected SDK route");
    }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = "http://127.0.0.1:" + server.address().port;
const send = globalThis.fetch;
try {
    globalThis.fetch = (url, init) => {
        assert.equal(new URL(url).origin, market);
        assert.equal(init.redirect, "error");
        assert.equal(init.credentials, "omit");
        return send(base + url.slice(market.length), init);
    };
    assert.equal((await sdk.shops("cafe")).next, null);
    assert.equal((await sdk.shelf(listing.slug)).items.length, 1);
    const item = (await sdk.quote(listing.slug, listing.key)).listing;
    assert.equal((await sdk.diagnose(item, {city: "서울"})).ok, true);
    assert.equal((await sdk.data("network")).block, "42");
    assert.equal((await sdk.text("actions", "내용", "ko")).answer, "OK");
    assert.equal(sdk.checkoutUrl(listing.slug, listing.key, "ko"), market + "/ko#buy/demo-cafe/americano");
    assert.throws(() => sdk.checkoutUrl("../other", "x"));
    await assert.rejects(sdk.data("receipt"), (e) => e instanceof sdk.MapaeError && e.status === 429 && e.retryAfter === "12");
    const jsRoutes = seen.splice(0);
    await promisify(execFile)(
        "python3",
        [
            "-B",
            "-c",
            String.raw`
import mapae
import sys
mapae._API = sys.argv[1]
assert mapae.shops("cafe")["next"] is None
assert len(mapae.shelf("demo-cafe")["items"]) == 1
item = mapae.quote("demo-cafe","americano")["listing"]
assert mapae.diagnose(item,{"city":"서울"})["ok"]
assert mapae.data("network")["block"] == "42"
assert mapae.text("actions","내용","ko")["answer"] == "OK"
assert mapae.checkout_url("demo-cafe","americano","ko") == "https://marketplace.mapae.io/ko#buy/demo-cafe/americano"
try:
    mapae.shelf("../other")
    raise AssertionError("unvalidated path")
except ValueError:
    pass
try:
    mapae.data("receipt")
    raise AssertionError("rate limit missed")
except mapae.MapaeError as e:
    assert e.status == 429 and e.retry_after == "12"
`,
            base + api,
        ],
        {cwd: resolve(import.meta.dirname, "../public/sdk"), timeout: 15_000},
    );
    assert.deepEqual(seen, jsRoutes);
    console.log("PUBLIC_SDK_OK Python + JavaScript");
} finally {
    globalThis.fetch = send;
    server.closeAllConnections();
    server.close();
}
