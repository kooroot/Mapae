import {expect, test} from "bun:test";
import type {MarketplaceApiDependencies} from "../api";
import {marketTestDb} from "../market-test-db";
import type {Service} from "../service";
import {compareMarkets} from "./comparison";
import {readHyperliquid} from "./hyperliquid";
import {contextFrame, subscription} from "./hyperliquid-fixture";
import {scheduleBriefings} from "./schedule";
import {readVenues} from "./venues";
import type {VenueAccess} from "./venue-settings";
import {MAPAE_INTERVAL} from "./watch";

const now = Date.parse("2026-12-22T00:00:00Z");
const btc = contextFrame("BTC"),
    eth = contextFrame("ETH", {funding: "0", openInterest: "0"});
const access: VenueAccess = {sources: ["hyperliquid"]};
function market(db: ReturnType<typeof marketTestDb>["db"], fetcher: Service["fetcher"]) {
    return async (at: number) => compareMarkets(["hyperliquid"], await readVenues(db, fetcher, at, access, false));
}

test("one fixed subscription takes the first valid context per symbol and closes on the pair", async () => {
    const ack = JSON.stringify({channel: "subscriptionResponse", data: {}});
    const s = subscription([ack, eth, contextFrame("ETH"), contextFrame("SOL"), btc], "silent");
    const result = await readHyperliquid(async (url, init) => {
        expect(url).toBe("https://api.hyperliquid.xyz/ws");
        expect(init?.redirect).toBe("manual");
        expect(init?.headers).toEqual({Upgrade: "websocket"});
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        return s.response;
    }, now);
    expect(s.sent).toEqual(["BTC", "ETH"].map((coin) => ({method: "subscribe", subscription: {type: "activeAssetCtx", coin}})));
    expect(s.accepts()).toBe(1);
    expect(s.closes()).toBe(1);
    expect(result).toMatchObject({
        BTC: {at: now, perp: {mark: 101, interest: 3257.25, funding: -0.00125}},
        ETH: {at: now, perp: {funding: 0, interest: 0}},
    });
    expect(Object.keys(result!).sort()).toEqual(["BTC", "ETH"]);
    expect(JSON.stringify(result)).not.toMatch(/markPx|oraclePx|openInterest/);
});

test("stale handshakes, unrelated channels, malformed values and unbounded frames cannot publish", async () => {
    for (const date of ["invalid", new Date(now + 61000).toUTCString(), new Date(now - MAPAE_INTERVAL - 1000).toUTCString()]) {
        const s = subscription([btc, eth], "close", date);
        expect(await readHyperliquid(async () => s.response, now)).toBeNull();
        expect(s.sent).toEqual([]);
        expect(s.closes()).toBe(1);
    }
    for (const frames of [
        [btc.replace("activeAssetCtx", "trades"), contextFrame("@1"), contextFrame("__proto__")],
        [contextFrame("BTC", {funding: "0.006"}), contextFrame("ETH", {funding: "-0.006"})],
        [contextFrame("BTC", {oraclePx: "0"}), contextFrame("ETH", {openInterest: "-1"})],
        [contextFrame("BTC", {markPx: "NaN"}), contextFrame("ETH", {markPx: "0"})],
        ["{", btc],
        [new ArrayBuffer(20), btc],
        [" ".repeat(4096) + btc, eth],
        [...Array(16).fill("{}"), btc],
    ]) {
        const s = subscription(frames);
        expect(await readHyperliquid(async () => s.response, now)).toBeNull();
        expect(s.closes()).toBe(1);
    }
    expect(await readHyperliquid(async () => Response.json({}), now)).toBeNull();
});

test("a silent subscription releases the connection within the shared deadline", async () => {
    const s = subscription([], "silent");
    expect(await readHyperliquid(async () => s.response, now)).toBeNull();
    expect(s.closes()).toBe(1);
}, 6500);

test("a partial pair stays partial until one shared retry recovers, without mixing observations", async () => {
    using state = marketTestDb();
    let calls = 0;
    const read = market(state.db, async () =>
        ++calls === 1
            ? subscription([btc], "error").response
            : subscription([eth, contextFrame("BTC", {markPx: "103"})]).response,
    );
    const first = await read(now);
    expect(first.perps.map((v) => v.coin)).toEqual(["BTC"]);
    expect(await read(now + 44999)).toEqual(first);
    const batch = await Promise.all([read(now + 45000), read(now + 45000), read(now + 45000)]);
    for (const data of batch) {
        expect(data.perps.map((v) => [v.coin, v.at, v.mark])).toEqual([
            ["BTC", now + 45000, 103],
            ["ETH", now + 45000, 101],
        ]);
    }
    expect(await read(now + MAPAE_INTERVAL - 1)).toEqual(batch[0]!);
    expect(calls).toBe(2);
});

test("network errors, premature close and transient HTTP errors get one reconnect per slot", async () => {
    for (const fail of [
        () => {
            throw Error("network");
        },
        () => subscription([]).response,
        () => new Response(null, {status: 408}),
        () => new Response(null, {status: 503}),
    ]) {
        using state = marketTestDb();
        let calls = 0;
        const read = market(state.db, async () => {
            calls++;
            return fail();
        });
        for (const delta of [0, 1000, 44999, 45000, 60000, 120000, 299999]) {
            const v = await read(now + delta);
            expect(v.perps).toEqual([]);
            expect(v.unavailable).toEqual([{venue: "hyperliquid", limited: false}]);
        }
        expect(calls).toBe(2);
        await read(now + MAPAE_INTERVAL);
        expect(calls).toBe(3);
    }
});

test("the daily reconnect budget is shared across all five-minute windows and resets at UTC midnight", async () => {
    using state = marketTestDb();
    let calls = 0;
    const read = market(state.db, async () => {
        calls++;
        return new Response(null, {status: 503});
    });
    for (let minute = 0; minute < 1440; minute++) await read(now + minute * 60000);
    expect(calls).toBe(288 + 12);
    expect(state.sqlite.query("SELECT retries FROM market_brief_venues WHERE metric='hyperliquid'").get()).toEqual({
        retries: 12,
    });
    await read(now + 86400000);
    await read(now + 86460000);
    expect(calls).toBe(302);
});

test("429 shares the longer of a full interval and Retry-After without borrowing old marks or issuing early requests", async () => {
    const at = now + MAPAE_INTERVAL * 2 - 1000;
    for (const [delay, header] of [
        [300000, null],
        [300000, "1"],
        [620000, "620"],
        [630000, new Date(at + 630000).toUTCString()],
    ] as const) {
        using state = marketTestDb();
        let calls = 0;
        const read = market(state.db, async () =>
            ++calls === 2
                ? new Response(null, {status: 429, headers: header ? {"Retry-After": header} : {}})
                : subscription([btc, eth]).response,
        );
        expect((await read(now)).perps).toHaveLength(2);
        for (const delta of [0, 1000, 45000, 60000, delay - 1]) {
            const result = await read(at + delta);
            expect(result.unavailable).toEqual([{venue: "hyperliquid", limited: true}]);
            expect(result.sources).toEqual([]);
            expect(result.perps).toEqual([]);
        }
        expect(calls).toBe(2);
        expect((await read(at + delay)).perps).toHaveLength(2);
        expect(calls).toBe(3);
    }
});

test("redirects and hard rejections do not earn reconnects, and 503 respects Retry-After", async () => {
    for (const status of [302, 401, 403, 503]) {
        using state = marketTestDb();
        let calls = 0;
        const read = market(state.db, async () => {
            calls++;
            return new Response(null, {status, headers: status === 503 ? {"Retry-After": "120"} : {}});
        });
        await read(now);
        await read(now + 119999);
        expect(calls).toBe(1);
        await read(now + 120000);
        expect(calls).toBe(status === 503 ? 2 : 1);
    }
});

test("cron preloads only enabled Hyperliquid data, independently of wallet profiles and the daily report queue", async () => {
    using state = marketTestDb();
    const jobs: Promise<void>[] = [];
    const urls: string[] = [];
    const fetcher = async (url: string) => {
        urls.push(url);
        return subscription([eth, btc]).response;
    };
    state.sqlite
        .prepare("INSERT INTO market_brief_index(metric,checked,next_at,retries,sample) VALUES('reference',?,?,0,'null')")
        .run(now, now + 600000);
    const deps: MarketplaceApiDependencies = {
        repo: state.repo,
        db: state.db,
        now,
        fetcher,
        defer: (work) => jobs.push(work),
        comparison: {sources: ["binance", "hyperliquid"]},
    };
    const disabled: Partial<MarketplaceApiDependencies>[] = [
        {comparison: undefined},
        {comparison: {sources: ["kraken"]}},
        {upbitDisplay: true},
        {cmcKey: "test"},
    ];
    for (const extra of disabled) {
        await scheduleBriefings({...deps, ...extra}, now);
    }
    expect(jobs).toHaveLength(0);
    await scheduleBriefings(deps, now);
    await Promise.all(jobs);
    expect(urls).toEqual(["https://api.hyperliquid.xyz/ws"]);
    expect((await market(state.db, fetcher)(now + 24000)).perps).toHaveLength(2);
    await scheduleBriefings({...deps, now: now + 60000}, now + 60000);
    await Promise.all(jobs);
    expect(urls).toHaveLength(1);
    expect(state.sqlite.query("SELECT COUNT(*) n FROM market_brief_messages").get()).toEqual({n: 0});
});

test("a stalled connection cannot overwrite a more recent pair after its D1 lease expires", async () => {
    using state = marketTestDb();
    const slow = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    let calls = 0;
    const read = market(state.db, async () => {
        if (++calls === 1) {
            started.resolve();
            return slow.promise;
        }
        return subscription([btc, eth]).response;
    });
    const waiting = read(now);
    await started.promise;
    const fresh = await read(now + 16000);
    expect(fresh.perps).toHaveLength(2);
    slow.resolve(new Response(null, {status: 429, headers: {"Retry-After": "600"}}));
    await waiting;
    expect(await read(now + 20000)).toEqual(fresh);
    expect(calls).toBe(2);
});

test("the next cron minute restores a dropped subscription before a page or agent opens", async () => {
    using state = marketTestDb();
    const work: Promise<void>[] = [];
    let calls = 0;
    const fetcher = async () => (++calls === 1 ? subscription([], "error").response : subscription([btc, eth]).response);
    state.sqlite
        .prepare("INSERT INTO market_brief_index(metric,checked,next_at,retries,sample) VALUES('reference',?,?,0,'null')")
        .run(now, now + 600000);
    const tick = async (at: number) => {
        await scheduleBriefings(
            {repo: state.repo, db: state.db, now: at, fetcher, comparison: access, defer: (p) => work.push(p)},
            at,
        );
        await Promise.all(work.splice(0));
    };
    await tick(now);
    expect(calls).toBe(1);
    await tick(now + 60000);
    expect(calls).toBe(2);
    const observed = await market(state.db, fetcher)(now + 120000);
    expect(observed.checked).toBe(now + 60000);
    expect(observed.perps).toHaveLength(2);
    expect(calls).toBe(2);
});
