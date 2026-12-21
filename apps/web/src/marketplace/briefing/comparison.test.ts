import {expect, test} from "bun:test";
import {marketplaceApi, MARKETPLACE_ORIGIN} from "../api";
import {marketTestDb} from "../market-test-db";
import {briefing, type Briefing} from "./api";
import {compareMarkets} from "./comparison";
import {usesMapae} from "./metrics";
import {marketSettings, venues, type Venue} from "./venue-settings";
import {assets, readVenues, type Observation} from "./venues";
import {briefingTopic} from "./topics";
import {MAPAE_INTERVAL} from "./watch";

const now = Date.parse("2026-12-20T15:00:00Z");
const iso = new Date(now).toISOString();
const ticker = {
    status: {timestamp: iso, error_code: 0},
    data: [
        {
            id: 1,
            symbol: "BTC",
            quote: [
                {
                    id: 2781,
                    symbol: "USD",
                    price: 101,
                    percent_change_1h: 0,
                    percent_change_24h: 1,
                    last_updated: iso,
                },
            ],
        },
    ],
};
const btc = {usd: 102, usd_24h_change: 2, last_updated_at: now / 1000};
const btcUsd = {
    pair: "BTC/USD",
    market_type: "SPOT",
    last: "103",
    open: "1",
    open_24: "100",
    timestamp: String(now / 1000),
    volume: "3.5",
};
const btcUsdt = {symbol: "BTCUSDT", openTime: now - 86400000, closeTime: now, lastPrice: "91", openPrice: "100", count: 25};
const context = {funding: "-0.0000125", openInterest: "32.25", markPx: "101", oraclePx: "100"};
const feeds: Record<string, unknown> = {
    "pro-api.coinmarketcap.com": ticker,
    "pro-api.coingecko.com": {bitcoin: btc},
    "api.coingecko.com": {bitcoin: btc},
    "www.bitstamp.net": [btcUsd],
    "data-api.binance.vision": [btcUsdt],
    "api.kraken.com": {error: [], result: {XXBTZUSD: {c: ["100", "0.2"], o: "800"}}},
    "api.hyperliquid.xyz": [{universe: [{name: "ETH"}, {name: "BTC"}]}, [{...context, funding: "0.00001"}, context]],
};

function sample(venue: Venue, day: number, at = now): Observation {
    return {venue, checked: now, coins: Object.fromEntries(assets.map((s) => [s, {day, at, usd: 100}]))};
}

test("the USD board uses common 24h returns, median before rounding, deterministic ranks and no stablecoin, USDT or perp votes", () => {
    const a = sample("coinmarketcap", 2),
        b = sample("coingecko", 1),
        c = sample("bitstamp", 99);
    a.coins.LTC!.day = -4;
    c.coins.LTC!.day = -5;
    a.coins.BTC!.day = 0.002;
    b.coins.BTC!.day = -0.003;
    c.coins.BTC!.day = 0;
    for (const s of [a, b, c]) s.coins.USDT = {day: -90, at: now};
    const d = compareMarkets([...venues], [a, b, c, sample("binance", -70), sample("kraken", -80), sample("hyperliquid", -90)]);
    expect(d.agreement).toMatchObject({total: 19, count: 3, mixed: ["LTC"], board: {up: 17, down: 1, flat: 1}});
    expect(d.agreement?.board?.gainers.map((x) => [x.symbol, x.value])).toEqual([
        ["AAVE", 2],
        ["ADA", 2],
        ["AVAX", 2],
    ]);
    expect(d.agreement?.board?.losers).toEqual([
        {
            symbol: "LTC",
            value: -4,
            evidence: [
                {venue: "coinmarketcap", day: -4},
                {venue: "coingecko", day: 1},
                {venue: "bitstamp", day: -5},
            ],
        },
    ]);
    expect(d.matrix).toHaveLength(19);
    expect(d.matrix.find(r=>r.symbol==="LTC")).toMatchObject({value:-4,usdt:-70});
    expect(d.matrix.find(r=>r.symbol==="BTC")?.evidence).toHaveLength(3);
    const unaligned=compareMarkets([...venues],[a,b,c,sample("binance",70,now-MAPAE_INTERVAL-1)]);
    expect(unaligned.matrix.every(r=>r.usdt===null)).toBeTrue();
    expect(d.btc.day).toBe(0);
    expect(d.eth.day).toBe(2);
    b.coins.BTC!.usd = 100.0002;
    expect(compareMarkets(["coinmarketcap", "coingecko"], [a, b]).btc.range?.gap).toBeCloseTo(0.0002, 7);
    expect(d.changes.find((x) => x.venue === "binance")?.BTC).toBe(-70);
    expect(compareMarkets(["coingecko", "bitstamp"], [sample("coingecko", 0.004), sample("bitstamp", 0.0051)]).btc.day).toBe(0);
});

test("a single feed, 14 common assets, missing ETH and observations over five minutes apart cannot publish a combined board", () => {
    const a = sample("coingecko", 5),
        b = sample("bitstamp", -3);
    const analyze = () => compareMarkets(["coingecko", "bitstamp"], [a, b]);
    expect(analyze().agreement?.board?.up).toBe(19);
    const reference = {
        at: now,
        delayed: false,
        breadth: {up: 18, flat: 0, down: 1, score: 95},
        coins: {SOL: {at: now, usd: 65, hour: null, day: -0.02}, BTC: {at: now, usd: 60000, hour: 1, day: 0.02}},
    };
    const compare = (index: typeof reference) => compareMarkets(["coingecko", "bitstamp"], [a, b], index).agreement?.board;
    expect(compare(reference)).toMatchObject({up: 19, differences: [{symbol: "SOL", mapae: -0.02, spot: 1}]});
    expect(compare({...reference, delayed: true})?.differences).toEqual([]);
    expect(compare({...reference, at: now - MAPAE_INTERVAL - 1})?.differences).toEqual([]);

    const only = compareMarkets(["coingecko", "bitstamp"], [a, null]);
    expect(only.agreement).toBeNull();
    const paired = compareMarkets(["bitstamp", "binance"], [sample("bitstamp", 2), sample("binance", -1)]);
    expect(paired.agreement).toBeNull();
    expect(paired.matrix).toHaveLength(19);
    expect(paired.matrix[0]).toMatchObject({value: null, evidence: [{venue: "bitstamp", day: 2}], usdt: -1});
    const delayed = sample("binance", -1, now - MAPAE_INTERVAL - 1);
    expect(compareMarkets(["bitstamp", "binance"], [sample("bitstamp", 2), delayed]).matrix).toHaveLength(0);
    expect(only.btc).toMatchObject({day: null, range: null, median:null});
    expect(only.unavailable).toEqual([{venue: "bitstamp", limited: false}]);
    b.coins.ETH!.at = now - MAPAE_INTERVAL - 1;
    expect(analyze().agreement?.board).toBeNull();
    expect(analyze().eth).toMatchObject({day: null, range: null, median:null});
    b.coins.ETH!.at = now - MAPAE_INTERVAL;
    expect(analyze().agreement?.total).toBe(19);
    for (const coin of assets.slice(15)) delete b.coins[coin];
    expect(analyze().agreement?.board?.up).toBe(15);
    delete b.coins.SOL;
    expect(analyze().agreement?.board).toBeNull();
    const c = sample("bitstamp", 1);
    delete c.coins.ETH;
    expect(compareMarkets(["coingecko", "bitstamp"], [a, c]).agreement?.board).toBeNull();
});

test("six fixed reads share a lease, keep venue units separate and expose derived values only", async () => {
    using state = marketTestDb();
    const calls: {url: URL; init?: RequestInit}[] = [];
    const access = {sources: [...venues], cmcKey: "CMC-secret", geckoKey: "GECKO-secret"};
    const read = () =>
        readVenues(
            state.db,
            async (target, init) => {
                const url = new URL(target);
                calls.push({url, init});
                return Response.json(feeds[url.host]);
            },
            now,
            access,
            false,
        );
    const samples = await read();
    expect(await read()).toEqual(samples);
    expect(calls).toHaveLength(6);
    for (const {url, init} of calls) {
        const headers = new Headers(init?.headers);
        expect(init?.redirect).toBe("manual");
        expect(headers.get("X-CMC_PRO_API_KEY")).toBe(url.host === "pro-api.coinmarketcap.com" ? "CMC-secret" : null);
        expect(headers.get("x-cg-pro-api-key")).toBe(url.host === "pro-api.coingecko.com" ? "GECKO-secret" : null);
        expect(headers.has("cookie") || headers.has("authorization") || url.search.includes("secret")).toBe(false);
        if (url.host === "api.hyperliquid.xyz") {
            expect(init?.method).toBe("POST");
            expect(JSON.parse(String(init?.body))).toEqual({type: "metaAndAssetCtxs"});
        } else expect(init?.body).toBeUndefined();
    }
    const result = compareMarkets([...venues], samples);
    expect(result.sources).toEqual([...venues]);
    expect(result.btc).toMatchObject({day: 2, range: {gap: 3, low: "kraken", high: "bitstamp", count: 4}});
    expect(result.changes.map((s) => s.BTC)).toEqual([1, 2, 3, -9]);
    expect(result.perps[0]).toMatchObject({coin: "BTC", funding: -0.00125, interest: 3257.25});
    expect(result.perps[0]!.basis).toBeCloseTo(1);
    expect(result.perps[1]?.funding).toBe(0.001);
    expect(JSON.stringify(result)).not.toMatch(/secret|openInterest|markPx|open_24|last_updated|oraclePx/);
    expect(state.sqlite.query("SELECT COUNT(*) AS n FROM market_brief_venues").get()).toEqual({n: 6});
    expect(state.sqlite.query("SELECT COUNT(*) AS n FROM market_brief_baseline").get()).toEqual({n: 0});
});

test("only configured sources run and comparison keys do not change the MAPAE alert basis", () => {
    const disabled = marketSettings({});
    expect(disabled.comparison.sources).toEqual([]);
    expect(usesMapae(disabled)).toBe(true);
    const settings = marketSettings({
        MARKET_COMPARISON_SOURCES: " Kraken,coinmarketcap,coingecko,coinmarketcap,https://example.com",
        CMC_PRO_API_KEY: " a ",
        COINGECKO_PRO_API_KEY: " b ",
    });
    expect(settings.comparison).toEqual({sources: ["coinmarketcap", "coingecko", "kraken"], cmcKey: "a", geckoKey: "b"});
    expect(usesMapae(settings)).toBe(true);
    expect(usesMapae(marketSettings({CMC_PRO_API_KEY: "a"}))).toBe(false);
    const upbit = marketSettings({UPBIT_KRW_DISPLAY: "true", MARKET_COMPARISON_SOURCES: "coinmarketcap", CMC_PRO_API_KEY: "a"});
    expect(upbit.comparison.sources).toEqual([]);
    expect(upbit.cmcKey).toBe("a");
});

test("keyless APIs require both development mode and a loopback request and cannot be selected by headers or query parameters", async () => {
    using state = marketTestDb();
    const calls: URL[] = [];
    const run = async (origin: string, development: boolean, query = "") =>
        marketplaceApi(
            new Request(origin + "/api/marketplace/briefing" + query, {
                headers: {"CF-Connecting-IP": "192.0.2.5", Host: "localhost", Cookie: "session=private"},
            }),
            {
                db: state.db,
                repo: state.repo,
                now,
                development,
                ...marketSettings({MARKET_COMPARISON_SOURCES: "coinmarketcap,coingecko"}),
                fetcher: async (target, init) => {
                    const url = new URL(target);
                    if (!(url.host in feeds)) return new Response(null, {status: 503});
                    calls.push(url);
                    expect(new Headers(init?.headers).has("Cookie")).toBe(false);
                    return Response.json(feeds[url.host]);
                },
            },
        );
    const local = "http://127.0.0.1:5173";
    expect((await run(local, false)).status).toBe(403);
    expect((await run(local, true, "?venue=coingecko")).status).toBe(403);
    expect((await run(MARKETPLACE_ORIGIN, true)).status).toBe(503);
    expect(calls).toHaveLength(0);
    const response = await run(local, true);
    expect(response.status).toBe(200);
    const result = (await response.json()) as Briefing;
    expect(result.mapae).toBeNull();
    expect(result.comparison?.sources).toEqual(["coinmarketcap", "coingecko"]);
    expect(result.comparison?.btc.day).toBe(1.5);
    expect(result.comparison?.agreement?.board).toBeNull();
    expect(calls.map((u) => u.hostname + u.pathname).sort()).toEqual([
        "api.coingecko.com/api/v3/simple/price",
        "pro-api.coinmarketcap.com/public-api/v3/cryptocurrency/quotes/latest",
    ]);
    expect((await run(MARKETPLACE_ORIGIN, false)).status).toBe(503);
    expect(calls).toHaveLength(2);
});

test("comparison credentials stay server-side and neither scheduled reports nor alert reads request venues", async () => {
    using state = marketTestDb();
    const settings = {
        ...marketSettings({
            MARKET_COMPARISON_SOURCES: "coinmarketcap,coingecko",
            CMC_PRO_API_KEY: "cmc-private",
            COINGECKO_PRO_API_KEY: "cg-private",
        }),
        db: state.db,
    };
    const url = new URL("/api/marketplace/briefing", MARKETPLACE_ORIGIN);
    const seen: string[] = [];
    const fetcher = async (target: string) => {
        const u = new URL(target);
        if (!(u.host in feeds)) return new Response(null, {status: 503});
        seen.push(u.host);
        return Response.json(feeds[u.host]);
    };
    for (const mode of ["alerts", "report"] as const) await briefing(url, fetcher, now, settings, undefined, mode);
    expect(seen).toEqual([]);
    const r = await marketplaceApi(new Request(url), {...settings, repo: state.repo, fetcher, now});
    expect(r.status).toBe(200);
    const body = await r.text();
    expect(body).not.toMatch(/private|last_updated|api_key|coinmarketcap\.com|geckoKey|cmcKey/i);
    expect(JSON.parse(body).comparison.sources).toEqual(["coinmarketcap", "coingecko"]);
    expect(seen.sort()).toEqual(["pro-api.coingecko.com", "pro-api.coinmarketcap.com"]);
});

test("invalid symbols, duplicate pairs, old dates, non-rolling windows and delisted or misaligned perps are dropped", async () => {
    using state = marketTestDb();
    const bad: Record<string, unknown> = {
        "pro-api.coinmarketcap.com": {...ticker, data: [...ticker.data, ...ticker.data]},
        "api.coingecko.com": {
            bitcoin: {...btc, last_updated_at: now / 1000 + 61},
            ethereum: {...btc, usd_24h_change: null},
            BTC: btc,
        },
        "www.bitstamp.net": [
            btcUsd,
            btcUsd,
            {...btcUsd, pair: "ETH/USDT"},
            {...btcUsd, pair: "ETH/USD", market_type: "PERPETUAL"},
        ],
        "data-api.binance.vision": [
            {...btcUsdt, openTime: now - 3600000},
            {...btcUsdt, symbol: "ETHUSDT", count: 0},
        ],
        "api.kraken.com": {error: ["EGeneral:Temporary lockout"], result: {XXBTZUSD: {c: ["100", "0.2"]}}},
        "api.hyperliquid.xyz": [
            {universe: [{name: "ETH", isDelisted: true}, {name: "BTC"}]},
            [context, {...context, funding: "0.006"}],
        ],
    };
    const fetcher = async (target: string) => Response.json(bad[new URL(target).host]);
    expect(await readVenues(state.db, fetcher, now, {sources: [...venues]}, true)).toEqual(venues.map(() => null));
    bad["api.hyperliquid.xyz"] = [{universe: [{name: "ETH"}, {name: "BTC"}]}, [context]];
    expect(await readVenues(state.db, fetcher, now + MAPAE_INTERVAL, {sources: ["hyperliquid"]}, true)).toEqual([null]);
});

test("a cached coin expires independently and stale response dates, redirects and oversized bodies are never displayed", async () => {
    using state = marketTestDb();
    let calls = 0;
    const read = (at: number) =>
        readVenues(
            state.db,
            async (target) => {
                calls++;
                switch (new URL(target).host) {
                    case "api.coingecko.com":
                        return Response.json({bitcoin: {...btc, last_updated_at: now / 1000 - 480}, ethereum: btc});
                    case "api.kraken.com":
                        return Response.json(feeds["api.kraken.com"], {headers: {Date: new Date(now - 600000).toUTCString()}});
                    case "www.bitstamp.net":
                        return Response.redirect("https://example.com/");
                    default:
                        return Response.json([{...btcUsdt, extra: "a".repeat(256 * 1024)}]);
                }
            },
            at,
            {sources: ["coingecko", "kraken", "bitstamp", "binance"]},
            true,
        );
    const first = await read(now);
    expect(first[0]).toHaveProperty("coins.BTC");
    expect(first[0]).toHaveProperty("coins.ETH");
    expect(first.slice(1)).toEqual([null, null, null]);
    const next = await read(now + 180000);
    expect(next[0]).not.toHaveProperty("coins.BTC");
    expect(next[0]).toHaveProperty("coins.ETH");
    expect(calls).toBe(4);
});

test("concurrent reads share one request per source and a throttled source rejoins only after Retry-After", async () => {
    using state = marketTestDb();
    let geckoCalls = 0,
        perpCalls = 0;
    const read = (at: number) =>
        readVenues(
            state.db,
            async (target) => {
                const host = new URL(target).host;
                if (host === "api.coingecko.com") {
                    geckoCalls++;
                    if (geckoCalls === 1) return new Response(null, {status: 429, headers: {"Retry-After": "620"}});
                    return Response.json({bitcoin: {...btc, last_updated_at: at / 1000}});
                }
                perpCalls++;
                return Response.json(feeds[host]);
            },
            at,
            {sources: ["coingecko", "hyperliquid"]},
            true,
        );
    const batch = await Promise.all([read(now), read(now), read(now)]);
    for (const results of batch) {
        const snapshot = compareMarkets(["coingecko", "hyperliquid"], results);
        expect(snapshot.unavailable).toEqual([{venue: "coingecko", limited: true}]);
        expect(snapshot.sources).toEqual(["hyperliquid"]);
        expect(snapshot.btc.median).toBeNull();
        expect(snapshot.perps[0]?.funding).toBeCloseTo(-0.00125);
    }
    expect(perpCalls).toBe(1);
    expect((await read(now + 2 * MAPAE_INTERVAL))[0]).toEqual({venue: "coingecko", limited: true});
    expect(geckoCalls).toBe(1);
    const restored = await read(now + 620000);
    expect(restored[0]).toHaveProperty("coins.BTC.day", 2);
    expect(compareMarkets(["coingecko", "hyperliquid"], restored).unavailable).toEqual([]);
    expect(geckoCalls).toBe(2);
    expect(perpCalls).toBe(2);
    let noHeaderCalls = 0;
    const capped = (at: number) =>
        readVenues(
            state.db,
            async () => {
                noHeaderCalls++;
                return new Response(null, {status: 429});
            },
            at,
            {sources: ["coinmarketcap"]},
            true,
        );
    await capped(now + MAPAE_INTERVAL - 1000);
    await capped(now + MAPAE_INTERVAL);
    expect(noHeaderCalls).toBe(1);
    await capped(now + 2 * MAPAE_INTERVAL);
    expect(noHeaderCalls).toBe(2);
});

test("explicit spot and perpetual questions use the public comparison without intercepting shopping, payment or wallet requests", () => {
    expect(briefingTopic("시장 동향")).toBe("market");
    for (const request of [
        "코인마켓캡이랑 코인게코 등락률 비교",
        "거래소별 시세 비교",
        "Binance market trends",
        "Compare Kraken price spread",
        "Hyperliquid BTC funding",
        "하이퍼리퀴드 미결제약정 알려줘",
    ])
        expect(briefingTopic(request)).toBe("comparison");
    for (const request of [
        "코인게코 등락률 API 구매",
        "Buy Hyperliquid funding data",
        "Hyperliquid funding for my wallet",
        "거래소별 시세 비교 상품 추천",
        "비트코인 상품 비교",
        "Compare BTC price APIs",
        "코인마켓캡 등락률 결제",
        "하이퍼리퀴드 미결제약정 상품 결제",
    ])
        expect(briefingTopic(request)).toBeUndefined();
});
