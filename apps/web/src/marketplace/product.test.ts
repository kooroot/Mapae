import {describe, expect, test} from "bun:test";
import {getAddress} from "viem";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";
import {MOCK_USDC, GIWA_SEPOLIA_CAIP2} from "@mapae/shared";
import {MARKETPLACE_FACILITATOR_URL} from "@mapae/shared/marketplace";
import {marketplaceApi, MARKETPLACE_ORIGIN, MARKET_SITE} from "./api";
import {markTick, recentTick} from "./tasks/scheduler";
import {consumeMarket, scheduledMarket} from "./tasks/api";
import {marketReader} from "./service";
import {marketTestDb} from "./market-test-db";
import {tokenHash} from "../lib/siwe-session";
import {currentListing, marketplaceCheckout} from "./checkout-api";
import {parseFields, parseValues, withValues} from "./inputs";
import {ordersCsv, parseReport} from "./report";
import {sellerReport} from "./report-api";
import type {Mine} from "./contract";

const now = 1_795_567_888_000;
const address = privateKeyToAccount(generatePrivateKey()).address;
const slug = "reports",
    key = "news",
    origin = "https://data.example.com",
    url = origin + "/v1/a";
const item = {key, url, name: "News", state: "listed" as const, description: "News by region", price: "0.50", payTo: address};
const shop = {name: "Reports", items: [item], origin, slug, kind: "external" as const, status: "listed" as const, createdAt: now};
const mine: Mine = {shops: [shop], limits: {shops: 3, items: 30}, settings: {registration: "open", review: "on"}};
const req = (data: unknown, method = "POST") => new Request(MARKETPLACE_ORIGIN, {method, body: JSON.stringify(data)});

describe("typed GET products", () => {
    test("keys are fixed, unique and limited; the seller receives encoded, non-secret fields", () => {
        for (const bad of [null, ["url"], ["__proto__"], ["q", "q"], ["q", "id", "date", "page", "region"]])
            expect(parseFields(bad)).toBeNull();
        expect(parseFields(["q", "region"])).toEqual(["q", "region"]);
        expect(withValues(url, parseValues(["q", "region"], {q: "원두 가격", region: "New York"})!)).toBe(
            url + "?q=%EC%9B%90%EB%91%90+%EA%B0%80%EA%B2%A9&region=New+York",
        );
        for (const q of ["", " secret", "0x" + "ab".repeat(32), "../", "x&admin=1", "phish\n", "a".repeat(81), "https://private"])
            expect(parseValues(["q"], {q})).toBeNull();
        expect(parseValues([], {q: "a"})).toBeNull();
        expect(parseValues(["date"], {date: "2026-02-31"})).toBeNull();
        expect(parseValues(["page"], {page: "0"})).toBeNull();
        expect(parseValues(["lang"], {lang: "en-US"})).toEqual({lang: "en-US"});
    });

    test("only the owned endpoint can be configured and both purchase legs pin its current schema", async () => {
        using state = marketTestDb();
        const {db} = state;
        const change = (fields: string[], override = {}) => sellerReport(req({slug, key, fields, url, ...override}, "PUT"), db, mine, now);
        expect((await change(["q"], {slug: "unknown"})).status).toBe(400);
        expect((await change(["q"], {url: origin + "/admin"})).status).toBe(400);
        expect((await change(["q"], {required:["city.name","city.name"]})).status).toBe(400);
        expect((await change(["q"], {required:["city.name"]})).ok).toBe(true);
        const targets: string[] = [];
        const service = {
            base: "https://seller.mapae.io",
            db,
            fetcher: async (target: string) => {
                if (target.endsWith("/s/reports"))
                    return Response.json({
                        ...shop,
                        version: 1,
                        network: GIWA_SEPOLIA_CAIP2,
                        asset: MOCK_USDC.address,
                        facilitator: MARKETPLACE_FACILITATOR_URL,
                    });
                targets.push(target);
                return new Response("{}", {status: 402});
            },
        };
        const listing = await currentListing(service, {slug, key});
        expect(listing?.fields).toEqual(["q"]);
        expect(listing?.required).toEqual(["city.name"]);
        expect(parseReport(await (await sellerReport(req({days:7}),db,mine,now)).json()).inputs[0]?.required).toEqual(["city.name"]);
        const purchase = (values: unknown) => marketplaceCheckout(req({listing, values, signature: null}), "purchase", service);
        expect((await purchase({q: "Perth", url: "http://example.org"})).status).toBe(400);
        expect((await purchase({q: "Brisbane CBD"})).status).toBe(402);
        expect(targets).toEqual([url + "?q=Brisbane+CBD"]);
        expect((await change(["q"], {required:["city.name"],timing:{field:"report.time",minutes:5}})).status).toBe(400);
        const terms={required:["city.name","report.time"],timing:{field:"report.time",minutes:5}};
        expect((await change(["q"],terms)).ok).toBeTrue();
        const timed=await currentListing(service,{slug,key});
        expect(timed).toMatchObject(terms);
        await change(["q"],{...terms,timing:{field:"report.time",minutes:6}});
        expect((await marketplaceCheckout(req({listing:timed,values:{q:"Perth"},signature:null}),"purchase",service)).status).toBe(409);
        await change(["q"], {required:["city.weather"]});
        expect((await purchase({q: "Perth"})).status).toBe(409);
        await change(["region"]);
        expect((await purchase({q: "Perth"})).status).toBe(409);
        expect(targets).toHaveLength(1);
        await change([]);
        expect((await currentListing(service, {slug, key}))?.fields).toBeUndefined();
        expect((await currentListing(service, {slug, key}))?.required).toBeUndefined();
    });
});
describe("seller reporting", () => {
    test("counts only calls with evidence and confirmed revenue, separates delivery and repeats, excludes other shops and previous windows", async () => {
        using state = marketTestDb();
        const transfer = (n: number, buyer: string, settled: boolean, when = now, shop = slug) =>
            state.sqlite.run(
                "INSERT INTO market_sales(leaf, slug, item, price, pay_to, payer, created, delivered, tx, confirmed) VALUES(?,?,?,?,?,?,?,?,?,?)",
                [
                    String(n),
                    shop,
                    key,
                    500000,
                    address,
                    buyer,
                    when,
                    n % 2,
                    settled ? "0x" + String(n).padStart(64, "0") : null,
                    settled ? when : null,
                ],
            );
        transfer(1, "a", true);
        transfer(2, "a", true);
        transfer(3, "b", true);
        // Neither delivered nor settled: anyone can sign such a request, so the seller is not shown it.
        transfer(4, "b", false);
        // Delivered, with its settlement still unread.
        transfer(7, "c", false);
        transfer(5, "b", true, now - 8 * 86_400_000);
        transfer(6, "a", true, now, "another");
        const report = await sellerReport(req({days: 7}), state.db, mine, now);
        const data = parseReport(await report.json());
        expect(data).toMatchObject({calls: 4, delivered: 3, orders: 3, amount: 1500000, buyers: 2, repeat: 1});
        expect(data.daily).toHaveLength(1);
        expect(data.items).toMatchObject([{calls: 4, orders: 3}]);
        expect(data.recent.filter((r) => !r.tx && !r.delivered)).toEqual([]);
        expect(ordersCsv(data).split("\r\n")).toHaveLength(5);
        expect((await sellerReport(req({days: 7, slug: "another"}), state.db, mine, now)).status).toBe(404);
        expect((await sellerReport(req({days: 300}), state.db, mine, now)).status).toBe(400);
        const empty = await sellerReport(req({days: 7}), state.db, {...mine, shops: [{...shop, slug: "other"}]}, now);
        expect(parseReport(await empty.json())).toMatchObject({calls: 0, orders: 0, repeat: 0, amount: 0});
    });
});
test("passkey sessions allow personal reads only, wallet-only changes and cross-wallet access stay locked", async () => {
    using state = marketTestDb();
    const {db, repo} = state;
    const owner = address.toLowerCase(),
        token = "a".repeat(64);
    await repo.session(await tokenHash(token), {owner, origin: MARKETPLACE_ORIGIN + "/passkey", expires_at: now + 10000});
    const call = (route: string, data?: unknown, wallet = address, from = MARKETPLACE_ORIGIN) =>
        marketplaceApi(
            new Request(MARKETPLACE_ORIGIN + "/api/marketplace/" + route, {
                method: data ? "POST" : "GET",
                body: data ? JSON.stringify(data) : undefined,
                headers: {
                    "X-Mapae-Client": "market",
                    "X-Mapae-Wallet": wallet,
                    Cookie: MARKET_SITE.sessionCookie + "=" + token,
                    "Content-Type": "application/json",
                    Origin: from,
                    "CF-Connecting-IP": "203.0.113.1",
                },
            }),
            {repo, db, now, taskKey:"0a".repeat(32), serviceToken: "z".repeat(35), fetcher: async () => Response.json(mine)},
        );
    expect((await call("account")).status).toBe(200);
    expect(await (await call("orders", {action:"list",page:0})).json()).toEqual({orders:[],pending:false,more:false});
    expect((await call("orders", {action:"list",page:0},getAddress("0x"+"01".repeat(20)))).status).toBe(401);
    expect((await call("orders", {action:"list",page:0},address,"https://example.org")).status).toBe(403);
    expect((await call("redeliver", {})).status).toBe(401);
    expect((await call("report", {days: 30})).status).toBe(200);
    expect((await call("mine", undefined, getAddress("0x" + "01".repeat(20)))).status).toBe(401);
    expect((await call("passkey", {action: "enroll"})).status).toBe(401);
    expect((await call("passkey", {action: "remove"})).status).toBe(401);
    expect((await call("shops", {})).status).toBe(401);
    expect((await call("account", undefined, address, "https://example.org")).status).toBe(403);
    expect((await call("logout", {})).status).toBe(200);
    expect((await call("mine")).status).toBe(401);
});

test("scheduler health exposes one bit and expires after five minutes without a completed tick", async () => {
    using state = marketTestDb();
    const {db, repo, sqlite} = state;
    const health = (now: number) =>
        marketplaceApi(new Request(MARKETPLACE_ORIGIN + "/api/marketplace/health"), {
            repo,
            db,
            now,
            taskKey: "03".repeat(32),
        });
    const at = 1780000000000;
    expect((await health(at)).status).toBe(503);
    await markTick(db, at);
    await markTick(db, at - 60000);
    expect((await health(at - 1)).status).toBe(503);
    const ok = await health(at + 300000);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ok: true});
    sqlite.query("INSERT INTO market_brief_profiles(id,owner,rev,preferences,updated,next_daily) VALUES ('p','owner','r','{}',?,?)")
        .run(at, at - 900_000);
    const delayed = await health(at);
    expect(delayed.status).toBe(503);
    expect(await delayed.json()).toEqual({ok: false});
    sqlite.exec("UPDATE market_brief_profiles SET next_daily=NULL");
    sqlite.query("INSERT INTO market_brief_messages(profile,event,created,content,push_at) VALUES ('p','daily',?,'{}',?)")
        .run(at, at - 899_999);
    expect((await health(at)).status).toBe(200);
    expect((await health(at + 1)).status).toBe(503);
    sqlite.exec("UPDATE market_brief_messages SET push_at=NULL");
    expect((await health(at + 1)).status).toBe(200);
    const stale = await health(at + 300001);
    expect(stale.status).toBe(503);
    expect(await stale.json()).toEqual({ok: false});
    expect(sqlite.query("SELECT count(*) n FROM market_scheduler").get()).toEqual({n: 1});
});

test("the dedicated GIWA reader selects the configured endpoint and refuses insecure remote URLs", () => {
    const privateUrl = "https://test.giwa-sepolia.quiknode.pro/worker-test/";
    expect(marketReader(privateUrl).transport.url).toBe(new URL(privateUrl).origin + "/");
    expect(() => marketReader()).toThrow("GIWA_SEPOLIA_RPC_URL");
    expect(() => marketReader("https://sepolia-rpc.giwa.io")).toThrow();
    expect(() => marketReader("http://rpc.example.com")).toThrow();
    expect(() => marketReader("https://me@rpc.example.com")).toThrow();
});

test("an idle scheduler proves delivery through the consumer without logging each tick", async () => {
    using state = marketTestDb();
    const messages: (number | string)[] = [];
    const deps = {
        repo: state.repo,
        db: state.db,
        taskKey: "cd".repeat(32),
        now,
        jobs: {
            send: async (body: string | number) => {
                messages.push(body);
            },
        },
    };
    await scheduledMarket(deps, now);
    expect(messages).toEqual([now]);
    expect(await recentTick(state.db, now)).toBe(false);
    await consumeMarket(deps, messages[0]);
    expect(await recentTick(state.db, now)).toBe(true);
    await scheduledMarket(deps, now + 60_000);
    await scheduledMarket(deps, now + 120_000);
    expect(messages).toHaveLength(1);
    await scheduledMarket(deps, now + 180_000);
    expect(messages).toEqual([now, now + 180_000]);
    for (const input of [null, {id: "no"}, "bad", now + 1, 0])
        await expect(consumeMarket(deps, input)).rejects.toThrow("invalid_task_message");
    await consumeMarket(deps, crypto.randomUUID());
    expect(await recentTick(state.db, now + 300_001)).toBe(false);
});
