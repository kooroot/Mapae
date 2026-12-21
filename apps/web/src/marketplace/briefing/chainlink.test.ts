import {expect, test} from "bun:test";
import {decodeFunctionData, encodeAbiParameters, encodeFunctionResult, multicall3Abi, parseAbiParameters, type Hex} from "viem";
import {optimism} from "viem/chains";
import {marketTestDb} from "../market-test-db";
import {vault} from "../tasks/vault";
import {breadth, ECB_RATES, euroRates, mapaeIndex, observeMarket, type IndexMarket} from "./mapae-index";
import {briefingTopic, SOURCES} from "./topics";
import {runBriefing, scheduleBriefings} from "./schedule";
import {readInbox, saveWatch} from "./store";
import {dailyReport} from "./daily";

import {PROXIES} from "./proxies";
import {compare, references} from "./chainlink";
import {defaults, MAX_TIME_GAP, QUOTE_TTL, symbols, type Quote} from "./watch";

const now = Date.parse("2026-12-14T08:00:00Z");
const time = BigInt(now / 1000);
const block = 160000000;
const success = (returnData: Hex) => ({success: true, returnData});
const uint = (value: bigint) => success(encodeAbiParameters(parseAbiParameters("uint256"), [value]));
const name = (value: string) => success(encodeAbiParameters(parseAbiParameters("string"), [value]));
const round = (value: bigint, at = time, started = at) =>
    success(encodeAbiParameters(parseAbiParameters("uint80,int256,uint256,uint256,uint80"), [1n, value, started, at, 1n]));
const result = () => [
    uint(10n),
    uint(BigInt(block)),
    uint(time),
    round(0n, time - 7200n),
    ...symbols.flatMap((s) => [name(s + " / USD"), uint(8n), round(12345678000n)]),
];

function rpc(readings: ReturnType<typeof result>, requests: string[] = []) {
    return async (url: string, init?: RequestInit) => {
        const {id, method, params} = JSON.parse(String(init?.body));
        const {args, functionName} = decodeFunctionData({abi: multicall3Abi, data: params[0].data});
        requests.push([url, init?.method, init?.redirect, method, params[0].to, params[1], functionName].join(" "));
        if (functionName !== "aggregate3" || args[0].length !== 64) throw Error("wrong call count");
        const targets = args[0].slice(4).map((call) => call.target.toLowerCase());
        expect(targets).toEqual(symbols.flatMap((coin) => Array(3).fill(PROXIES[coin].toLowerCase())));
        return Response.json({
            jsonrpc: "2.0",
            id,
            result: encodeFunctionResult({
                abi: multicall3Abi,
                functionName,
                result: readings,
            }),
        });
    };
}

test("one read-only OP Mainnet multicall checks the network, block, sequencer and all 20 USD feeds", async () => {
    const sent: string[] = [];
    const data = await references(rpc(result(), sent), now);
    expect(Object.keys(data)).toEqual(symbols);
    expect(data.ETH).toEqual({at: now, usd: 123.45678, block});
    expect(sent).toEqual([
        "https://mainnet.optimism.io/ POST manual eth_call " + optimism.contracts.multicall3.address + " latest aggregate3",
    ]);
});

test("wrong chain, stale block or an offline or recently restarted OP sequencer yields no comparisons", async () => {
    for (const [i, bad] of [
        [0, uint(1n)],
        [1, uint(0n)],
        [2, uint(time - 121n)],
        [2, uint(time + 61n)],
        [3, round(1n, time - 7200n)],
        [3, round(0n, time - 3600n)],
        [3, round(0n, time, 0n)],
    ] as const) {
        const readings = result();
        readings[i] = bad;
        expect(await references(rpc(readings), now)).toEqual({});
    }
});

test("an invalid symbol, unit, price, round time or a reverted call invalidates only that feed", async () => {
    const readings = result();
    readings[4] = name("BTC / EUR");
    readings[8] = uint(18n);
    readings[12] = round(0n);
    readings[15] = round(12n, time + 1n);
    readings[18] = {success: false, returnData: "0x"};
    readings[21] = round(-1n);
    readings[24] = round(12n, time - 86401n);
    expect(Object.keys(await references(rpc(readings), now))).toEqual(symbols.slice(7));
});

test("the 1% price and 5-minute time limits are inclusive, old or unavailable data cannot match", () => {
    const usd: Quote = {at: now, usd: 1, day: 1, hour: 0, check: {status: "unavailable"}};
    const reference = {at: now - MAX_TIME_GAP, usd: 0.99, block};
    expect(compare(usd, reference, now)).toMatchObject({status: "matched", gap: 1});
    expect(compare(usd, {...reference, usd: 1.01}, now).status).toBe("matched");
    expect(compare(usd, {...reference, usd: 1.010001}, now).status).toBe("diverged");
    expect(compare(usd, {...reference, at: reference.at - 1}, now).status).toBe("delayed");
    expect(compare(usd, {...reference, at: now}, now + QUOTE_TTL + 1).status).toBe("delayed");
    expect(compare(usd, undefined, now)).toEqual({status: "unavailable"});
});

const xml = (date = "2026-12-11") =>
    '<gesmes:Envelope><Cube><Cube time="' +
    date +
    '"><Cube currency="USD" rate="1.2"/><Cube rate="1560.00" currency="KRW"/></Cube></Cube></gesmes:Envelope>';

test("ECB conversion requires a single recent reference day and exactly one positive EUR rate per currency", async () => {
    expect(await euroRates(xml(), now)).toEqual({date: "2026-12-11", usd: 1.2, krw: 1560});
    for (const body of [
        xml("2026-12-07"),
        xml("2026-12-15"),
        xml("2026-11-31"),
        xml().slice(0, -1),
        xml().replace("USD", "JPY"),
        xml().replace("1.2", "-1"),
        xml().replace("1560.00", "0"),
        xml().replace("<Cube>", '<Cube><Cube currency="USD" rate="1"/>'),
        xml().replace("<Cube>", '<Cube time="2026-12-11">'),
    ])
        expect(await euroRates(body, now)).toBeNull();
});

test("MAPAE Breadth excludes USDT, counts half for an unchanged asset and requires 15 assets with BTC and ETH", () => {
    const coins: IndexMarket["coins"] = {};
    for (const [i, coin] of symbols.entries()) coins[coin] = {at: now, usd: 10, hour: null, day: i < 7 ? 1 : i === 7 ? 0 : -1};
    expect(breadth(coins)).toEqual({up: 7, flat: 1, down: 11, score: 39});
    for (const coin of ["BTC", "ETH"] as const) expect(breadth({...coins, [coin]: undefined})).toBeNull();
    for (const coin of symbols.slice(15)) delete coins[coin];
    expect(breadth(coins)).toEqual({up: 7, flat: 1, down: 7, score: 50});
    coins.SOL!.day = null;
    expect(breadth(coins)).toBeNull();
    expect(briefingTopic("마패 상승지수 알려줘")).toBe("market");
    expect(briefingTopic("MAPAE Breadth")).toBe("market");
    expect(briefingTopic("공포·탐욕 지수")).toBe("market");
    expect(briefingTopic("마패 시장 동향")).toBe("market");
    expect(briefingTopic("마패 상승지수 결제")).toBeUndefined();
});

const indexAt = now - 15_000;
const indexTime = BigInt(indexAt / 1000);
const indexBlock = 105235063 + (indexAt - 1686068903000) / 2000;

type Rpc = {id: number; method: string; params: [{to: string; data: Hex}, string]};
const currentRpc = "https://optimism.drpc.org/";
const archiveRpc = "https://optimism.api.onfinality.io/public";
function archive(adjust?: (rows: ReturnType<typeof result>, minutes: number) => void) {
    const calls: number[] = [];
    const routes: string[] = [];
    const offsets: number[] = [];
    const read = ({id, method, params}: Rpc) => {
        if (method !== "eth_call" || params[0].to.toLowerCase() !== optimism.contracts.multicall3.address.toLowerCase())
            throw Error("unexpected RPC");
        const {args, functionName} = decodeFunctionData({abi: multicall3Abi, data: params[0].data});
        if (functionName !== "aggregate3") throw Error("unexpected call");
        const height = Number(params[1]);
        const minutes = (indexBlock - height) / 30;
        offsets.push(minutes);
        const at = 1686068903n + 2n * BigInt(height - 105235063);
        const price = minutes === 0 ? 800 : minutes === 5 ? 105 : minutes === 10 ? 102 : minutes >= 1440 ? 100 : 120;
        const rows = [
            uint(10n),
            uint(BigInt(height)),
            uint(at),
            round(0n, at - 7200n),
            ...symbols.flatMap((s) => [name(s + " / USD"), uint(8n), round(BigInt(price) * 100000000n, at)]),
        ].slice(0, args[0].length);
        adjust?.(rows, minutes);
        return {id, jsonrpc: "2.0", result: encodeFunctionResult({abi: multicall3Abi, functionName, result: rows})};
    };
    async function fetcher(url: string, init?: RequestInit) {
        if (init?.redirect !== "manual") throw Error("redirect");
        if (url === ECB_RATES) {
            calls.push(0);
            return new Response(xml());
        }
        if (url !== currentRpc && url !== archiveRpc) throw Error("unexpected origin");
        routes.push(url);
        const request = JSON.parse(String(init.body));
        calls.push(1);
        return Response.json(read(request));
    }
    return {fetcher, calls, offsets, routes};
}

async function fill(state: ReturnType<typeof marketTestDb>, provider: ReturnType<typeof archive>, count = 42) {
    for (let i = 0; i < count; i++) await observeMarket(state.db, provider.fetcher, now);
}

test("a warm window shares exact OP observations, filters spikes and performs no repeat requests for pages or alerts", async () => {
    using state = marketTestDb();
    const provider = archive();
    await fill(state, provider);
    const {calls, fetcher, offsets} = provider;
    expect(provider.routes).toEqual(offsets.map((m) => (m === 0 ? currentRpc : archiveRpc)));
    expect(offsets.slice(0, 9)).toEqual([0, 5, 10, 60, 65, 70, 1440, 1445, 1450]);
    expect(new Set(offsets).size).toBe(42);
    calls.length = 0;
    const sample = await mapaeIndex(state, fetcher, now, "page");
    expect(sample?.breadth).toEqual({score: 100, up: 19, down: 0, flat: 0});
    expect(sample?.coins.BTC).toEqual({at: indexAt, usd: 105, hour: -12.5, day: 5});
    expect(sample?.periods.ETH).toEqual({line: [100, 100, 100, 100, 100, 100, 100, 105], d7: 5, d30: 5, d90: 5});
    expect(sample?.fx).toMatchObject({krw: 1560, usd: 1.2});
    const next = await mapaeIndex(state, fetcher, now + 299000, "alerts");
    expect(next).toEqual({...sample!, fx: null, periods: {}});
    const report = dailyReport(
        {...defaults("UTC"), period: "mapae24h"},
        {mapae: next, giwaWeek: null, status: null, mood: null, ko: null, en: null, btc: null, eth: null},
        indexAt,
    );
    expect(report).toMatchObject({
        source: "MAPAE",
        block: indexBlock,
        breadth: {score: 100},
        coins: [
            {coin: "BTC", quote: {usd: 105}},
            {coin: "ETH", quote: {usd: 105}},
        ],
    });
    expect(calls).toEqual([0]);
    expect(state.sqlite.query("SELECT count(*) n FROM market_brief_index").get()).toEqual({n: 3});
    const later = now + 300000;
    await scheduleBriefings({...state, fetcher, now: later}, later);
    const updated = await mapaeIndex(state, fetcher, later, "page");
    expect(updated?.block).toBe(indexBlock + 150);
    expect(updated?.delayed).toBe(false);
    expect(provider.routes.at(-1)).toBe(currentRpc);
    expect(calls).toEqual([0, 1]);
    // No further archive reads are required to keep 1h and 24h returns live for the next hour.
    for (let minute = 10; minute <= 60; minute += 5) {
        const value = await mapaeIndex(state, fetcher, now + minute * 60_000, "alerts");
        expect(value?.breadth).toEqual({score: 50, up: 0, flat: 19, down: 0});
        expect(value?.coins.BTC?.hour).toBeNumber();
    }
    expect(provider.routes.slice(-12)).toEqual(Array(12).fill(currentRpc));
});

test("wrong OP height and time cannot seed an observation or a synthetic flat return", async () => {
    using state = marketTestDb();
    for (const pos of [1, 2]) {
        const {fetcher} = archive((rows) => {
            rows[pos] = uint(2n);
        });
        expect(await observeMarket(state.db, fetcher, now)).toBeNull();
    }
    expect(state.sqlite.query("SELECT count(*) n FROM market_brief_points").get()).toEqual({n: 0});
    const provider = archive();
    await fill(state, provider, 3);
    const sample = await observeMarket(state.db, provider.fetcher, now);
    expect(sample?.coins.BTC).toEqual({at: indexAt, usd: 105, hour: null, day: null});
    expect(breadth(sample!.coins)).toBeNull();
});

test("a ten-second ETH publication delay does not invalidate three consecutive MAPAE medians", async () => {
    using state = marketTestDb();
    const provider = archive((rows, m) => {
        if (m === 0) rows[9] = round(11100000000n, indexTime - 1210n);
    });
    await fill(state, provider);
    for (const minute of [0, 5, 10]) {
        const sample = await mapaeIndex(state, provider.fetcher, now + minute * 60_000, "alerts");
        expect(sample?.coins.ETH?.day).toBeNumber();
        expect(sample?.breadth).not.toBeNull();
        if (minute === 0) expect(sample?.coins.ETH?.at).toBe(indexAt - 1210_000);
    }
});

test("missing or delayed observations in any of the three price samples are excluded independently", async () => {
    using state = marketTestDb();
    const provider = archive((rows, m) => {
        if (m === 10) {
            // This block is ten minutes before indexTime. The cutoff is 21 minutes at that block.
            rows[6] = round(111n, indexTime - 1861n);
            rows[9] = round(111n, indexTime - 1860n);
            rows[12] = round(111n, indexTime - 22201n);
            rows[15] = {success: false, returnData: "0x"};
            rows[24] = round(123n, indexTime - 4200n);
        }
    });
    await fill(state, provider, 8);
    const sample = await observeMarket(state.db, provider.fetcher, now);
    expect(sample?.coins.BTC).toBeUndefined();
    expect(sample?.coins.ETH?.usd).toBe(105);
    expect(sample?.coins.ADA?.hour).toBeNull();
    expect(sample?.coins.ADA?.day).toBe(5);
    expect(sample?.coins.XRP).toBeUndefined();
    expect(sample?.coins.SOL).toBeUndefined();
    expect(breadth(sample!.coins)).toBeNull();
});

test("a throttled slot retains a labelled result for up to 15 minutes only on screen, respecting Retry-After", async () => {
    using state = marketTestDb();
    const provider = archive();
    await fill(state, provider, 11);
    const sample = await mapaeIndex(state, provider.fetcher, now, "alerts");
    expect(sample?.fx).toBeNull();
    let attempts = 0;
    const outage = async (url: string) => {
        if (url === ECB_RATES) return new Response("", {status: 503});
        attempts++;
        return new Response("", {status: 429, headers: {"Retry-After": "120"}});
    };
    const partial = await mapaeIndex(state, outage, now + 1, "page");
    expect(partial).toEqual(sample);
    const later = now + 300000;
    expect(await mapaeIndex(state, outage, later, "page")).toEqual({...sample!, delayed: true});
    expect(await mapaeIndex(state, outage, later + 60000, "alerts")).toBeNull();
    expect(await mapaeIndex(state, outage, later + 60000, "report")).toBeNull();
    expect(attempts).toBe(1);
    expect(await mapaeIndex(state, outage, later + 120000, "page")).toMatchObject({delayed: true});
    expect(attempts).toBe(2);
    expect(await mapaeIndex(state, outage, now + 900000, "page")).toBeNull();
});

test("a late block publishes the current daily report and evaluates its crossing once, without a page visit", async () => {
    using state = marketTestDb();
    const provider = archive();
    await fill(state, provider);
    state.sqlite.query("DELETE FROM market_brief_points WHERE at=?").run(indexAt);
    const taskKey = "01".repeat(32),
        key = await vault(taskKey);
    const watch = {
        ...defaults("UTC"),
        period: "mapae24h" as const,
        threshold: 10,
        coins: ["BTC" as const],
        alerts: true,
        daily: true,
    };
    await saveWatch(state.db, key, "owner", watch, null, now - 60_000);
    const jobs: (string | number)[] = [];
    const tick = async (minute: number) => {
        const current = now + minute * 60_000;
        const deps = {
            ...state,
            taskKey,
            now: current,
            jobs: {send: async (message: string | number) => jobs.push(message)},
            fetcher: async (url: string, init?: RequestInit) => {
                if (minute % 5 === 0 || url !== currentRpc) return new Response(null, {status: 503});
                return provider.fetcher(url, init);
            },
        };
        await scheduleBriefings(deps, current);
        const messages = jobs.splice(0);
        for (const message of messages) {
            await runBriefing(deps, String(message));
            await runBriefing(deps, String(message));
        }
        return messages;
    };
    expect(await tick(0)).toEqual([]);
    expect(await tick(1)).toEqual(["brief:publish:" + (now + 60_000)]);
    expect(await tick(2)).toEqual([]);
    expect(await tick(5)).toEqual([]);
    expect(await tick(6)).toEqual(["brief:publish:" + (now + 360_000)]);
    expect(await tick(7)).toEqual([]);
    const inbox = await readInbox(state.db, key, "owner", now + 420_000, Number.MAX_SAFE_INTEGER);
    expect(inbox.messages.map((m) => m.content)).toMatchObject([
        {kind: "swing", source: "MAPAE", change: 20, threshold: 10},
        {kind: "daily", source: "MAPAE", coins: [{coin: "BTC", quote: {day: 5}}]},
    ]);
});

test("a missing MAPAE observation delays a daily report only until the last minute of its window", async () => {
    using state = marketTestDb();
    const taskKey = "01".repeat(32),
        key = await vault(taskKey);
    const watch = {...defaults("UTC"), period: "mapae24h" as const, daily: true};
    await saveWatch(state.db, key, "owner", watch, null, now - 60_000);
    const jobs: (string | number)[] = [];
    const deps = {
        ...state,
        taskKey,
        now,
        jobs: {send: async (message: string | number) => jobs.push(message)},
        fetcher: async (url: string) =>
            url.startsWith(SOURCES.status + "/")
                ? Response.json({
                      page: {url: SOURCES.status},
                      status: {indicator: "none"},
                      incidents: [],
                      scheduled_maintenances: [],
                  })
                : new Response(null, {status: 503}),
    };
    for (let i = 0; i < 5; i++) {
        deps.now = now + i * 60_000;
        await scheduleBriefings(deps, deps.now);
    }
    expect(jobs).toEqual(["brief:publish:" + deps.now]);
    await runBriefing(deps, String(jobs[0]));
    const inbox = await readInbox(state.db, key, "owner", deps.now, Number.MAX_SAFE_INTEGER);
    expect(inbox.messages[0]?.content).toMatchObject({
        kind: "daily",
        at: null,
        breadth: null,
        status: {value: {level: "none"}},
    });
});

test("the existing cron fills an empty database across midnight, limits RPC reads and discards obsolete points", async () => {
    using state = marketTestDb();
    const provider = archive();
    const start = Date.parse("2026-12-14T23:35:00Z");
    let firstScore: number | undefined;
    for (let minute = 0; minute < 65; minute++) {
        const current = start + minute * 60000;
        const before = provider.offsets.length;
        await scheduleBriefings({...state, fetcher: provider.fetcher, now: current}, current);
        const report = await mapaeIndex(state, provider.fetcher, current + 10, "report");
        expect(provider.offsets.length - before).toBeLessThanOrEqual(1);
        if (report?.breadth) firstScore ??= minute;
    }
    expect(firstScore).toBeLessThan(25);
    const data = await mapaeIndex(state, provider.fetcher, start + 64 * 60000 + 20, "page");
    expect(data?.periods.BTC?.line).toHaveLength(8);
    expect(data?.delayed).toBe(false);
    const old = Date.parse("2026-08-01T00:00:00Z");
    state.sqlite.query("INSERT INTO market_brief_points(at,sample) VALUES(?,?)").run(old, "{}");
    await mapaeIndex(state, provider.fetcher, start + 65 * 60000, "alerts");
    expect(state.sqlite.query("SELECT at FROM market_brief_points WHERE at=?").get(old)).toBeNull();
});
