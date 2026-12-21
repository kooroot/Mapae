import {expect, test} from "bun:test";
import {marketTestDb} from "../market-test-db";
import {vault} from "../tasks/vault";
import {execute, type Execution} from "../tools/execute";
import {planSchema} from "../tools/model";
import {runAgent} from "../tools/schedule";
import {controlAgent, listAgents, saveAgent} from "../tools/store";
import {createPlan, defaults} from "../tools/templates";
import {compareMarkets} from "./comparison";
import {signals, signalLevel} from "./signals";
import type {Observation} from "./venue-data";
import {contextFrame, subscription} from "./hyperliquid-fixture";
import {MAX_TIME_GAP} from "./watch";

const at = Date.parse("2026-12-21T00:02:23Z");
const plan = createPlan("signals", "en");
const owner = "0x" + "01".repeat(20);
const comparison = {sources: ["binance", "hyperliquid"] as ("binance" | "hyperliquid")[]};
const contract = {at, perp: {mark: 101, funding: 0.01, interest: 20, basis: 7}};
const perp: Observation = {venue: "hyperliquid", checked: at, coins: {BTC: contract}};
const spot: Observation = {venue: "binance", checked: at, coins: {BTC: {at: at - MAX_TIME_GAP, usdt: 100}}};
const usd: Observation = {venue: "kraken", checked: at, coins: {BTC: {at, usd: 2}}};
test("premium uses only time-aligned USDT prices and stays separate from oracle basis, USD spot and votes", () => {
    const report = compareMarkets(["kraken", "binance", "hyperliquid"], [usd, spot, perp]);
    expect(report.perps[0]).toMatchObject({basis: 7, mark: 101, pair: {price: 100, premium: 1}});
    expect(report.btc.prices.map((row) => row.usd)).toEqual([2]);
    expect(report.btc.median).toBeNull();
    expect(report.agreement).toBeNull();
    expect(signals(report)[0]).toMatchObject({coin: "BTC", spreadLevel: "positive", fundingLevel: "positive"});
    expect(signals(report)[1]).toMatchObject({coin: "ETH", spreadLevel: "missing", fundingLevel: "missing"});
    const old = {...spot, coins: {BTC: {at: at - MAX_TIME_GAP - 1, usdt: 100}}};
    for (const q of [old, null, usd]) {
        const unavailable = compareMarkets(comparison.sources, [perp, q]);
        expect(unavailable.perps[0]?.pair).toBeNull();
        expect(signals(unavailable)[0]).toMatchObject({spreadLevel: "missing", fundingLevel: "positive"});
    }
});
test("USD median uses original prices and cannot compare timestamps more than five minutes apart", () => {
    const rows: Observation[] = [usd, {venue: "coingecko", checked: at, coins: {BTC: {at, usd: 3.123}}}];
    expect(compareMarkets(["kraken", "coingecko"], rows).btc.median).toBeCloseTo(2.5615);
    rows.push({venue: "bitstamp", checked: at, coins: {BTC: {at, usd: 20}}});
    expect(compareMarkets([], rows).btc.median).toBe(3.123);
    rows[0] = {...usd, coins: {BTC: {at: at - MAX_TIME_GAP - 1, usd: 2}}};
    expect(compareMarkets([], rows).btc.median).toBeNull();
});
test("alert thresholds are inclusive, finite and configurable within bounds in percentage points", () => {
    for (const inputs of [
        ["0", "0.01"],
        ["1", "0"],
        ["-2", "0.1"],
        ["101", "0.01"],
        ["1", "0.500001"],
        ["1e2", "1"],
        ["1"],
        ["1", "0.1", "1"],
    ])
        expect(planSchema.safeParse({...plan, inputs}).success).toBeFalse();
    expect(planSchema.safeParse({...plan, inputs: ["100", "0.5"]}).success).toBeTrue();
    expect(signalLevel(0.5, 0.5)).toBe("positive");
    expect(signalLevel(-0.01, 0.01)).toBe("negative");
    expect(signalLevel(0, 0.5)).toBe("normal");
    expect(signalLevel(undefined, 0.5)).toBe("missing");
});
function runtime(state: ReturnType<typeof marketTestDb>) {
    let mark = "101",
        funding = "0.0001",
        missing = false,
        offline = false;
    const called: string[] = [];
    const ctx: Execution = {
        actor: "test",
        owner,
        at,
        deps: {
            db: state.db,
            repo: state.repo,
            comparison,
            fetcher: async (url) => {
                const host = new URL(url).hostname;
                called.push(host);
                if (offline) return new Response(null, {status: 503});
                if (host === "data-api.binance.vision") {
                    if (missing) return new Response(null, {status: 503});
                    return Response.json(
                        ["BTC", "ETH"].map((coin) => ({
                            symbol: coin + "USDT",
                            openTime: ctx.at - 86400000,
                            closeTime: ctx.at,
                            openPrice: "100",
                            lastPrice: "100",
                            count: 8,
                        })),
                    );
                }
                if (host !== "api.hyperliquid.xyz") throw new Error("unexpected source");
                return subscription([
                    contextFrame("BTC", {markPx: mark, funding, openInterest: "10", oraclePx: "99"}),
                    contextFrame("ETH", {markPx: "100", funding: "0", openInterest: "15", oraclePx: "99"}),
                ]).response;
            },
        },
    };
    return {
        ctx,
        called,
        move: (next: string, rate: string, omit = false, down = false) => {
            ctx.at += 3_600_000;
            mark = next;
            funding = rate;
            missing = omit;
            offline = down;
        },
    };
}
test("a stale or absent venue does not vote as zero and losing both cannot reset a saved reference", async () => {
    using state = marketTestDb();
    const {ctx, called, move} = runtime(state);
    const first = await execute(plan, ctx);
    expect(first.result.change).toBe("initial");
    expect(first.result.outputs[0]?.text).toContain("+1%");
    expect(first.result.outputs[1]?.text).toContain("+0.01%");
    expect(first.snapshots.filter((s) => s.matched)).toHaveLength(2);
    expect((await execute(plan, ctx, first.snapshots, true)).result.change).toBe("same");
    expect(called).toHaveLength(2);
    move("102", "0.0001", true);
    const partial = await execute(plan, ctx, first.snapshots, true);
    expect(partial.snapshots[0]?.unavailable).toBeTrue();
    expect(partial.snapshots[0]?.digest).toEqual(first.snapshots[0]?.digest);
    expect(partial.result.outputs[0]?.text).toContain("five minutes");
    expect(partial.result.outputs[1]?.text).toContain("+0.01%");
    move("110", "0.0001");
    expect((await execute(plan, ctx, partial.snapshots, true)).result.change).toBe("changed");
    move("100", "0", true, true);
    await expect(execute(plan, ctx, first.snapshots)).rejects.toThrow("offline");
    expect(state.sqlite.query("SELECT COUNT(*) AS n FROM market_brief_baseline").get()).toEqual({n: 0});
});
test("an initial threshold match notifies once, unchanged extremes stay silent, returning into range and changing sign notify", async () => {
    using state = marketTestDb();
    const {ctx, move} = runtime(state);
    const store = {db: state.db, key: await vault("22".repeat(32))};
    const schedule = {...defaults(), zone: "UTC", cadence: "hourly" as const};
    const {id, revision} = await saveAgent(store, owner, {plan, schedule}, at - 3_600_000);
    async function run() {
        await runAgent({...ctx.deps, now: ctx.at}, store, id);
        return (await listAgents(store, owner, ctx.at)).runs[0]!;
    }
    expect(await run()).toMatchObject({unread: true, changed: false, failure: null});
    move("100.8", "0.0002");
    expect(await run()).toMatchObject({unread: false, changed: false});
    move("100", "0");
    expect(await run()).toMatchObject({unread: true, changed: true});
    move("99.5", "-0.0001");
    expect(await run()).toMatchObject({unread: true, changed: true});
    move("99", "-0.0002", true, true);
    expect(await run()).toMatchObject({unread: true, failure: "offline"});
    move("99", "-0.0002", true, true);
    expect(await run()).toMatchObject({unread: false, failure: "offline"});
    move("99", "-0.0002");
    expect(await run()).toMatchObject({unread: true, changed: false, failure: null});
    await controlAgent(store, owner, id, revision, "pause", ctx.at);
    move("100", "0");
    await run();
    expect((await listAgents(store, owner, ctx.at)).runs).toHaveLength(7);
});
