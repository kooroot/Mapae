import {expect, test} from "bun:test";
import {marketTestDb} from "../market-test-db";
import {vault} from "../tasks/vault";
import {recordPrices} from "./alerts";
import {readInbox, saveWatch} from "./store";
import type {IndexMarket, IndexQuote} from "./mapae-index";
import {personalTopic} from "./topics";
import {alertReady, mixed, radarRows, radarWatch, type RadarFilter} from "./radar";
import {briefingView, defaults, QUOTE_TTL, symbols, viewLink, type Watch} from "./watch";

const at = Date.parse("2026-12-21T12:00:00Z");
const q = (hour: number | null, day: number | null, age = 0): IndexQuote => ({usd: 100, at: at - age, hour, day});
const index: IndexMarket = {
    at,
    block: 10,
    coins: {
        BTC: q(3, -3),
        ETH: q(-3, 4),
        SOL: q(0, 0),
        ADA: q(1, null),
        XRP: q(null, -5),
        DOT: q(-2, -2),
        USDT: q(-0.01, 0),
    },
};
const rows = (patch: Partial<RadarFilter> = {}) =>
    radarRows(index, {period: "day", direction: "all", minimum: 0, search: "", ...patch});
const coins = (patch: Partial<RadarFilter>) => rows(patch).map((row) => row.coin);

test("radar ranks absolute MAPAE moves, keeps zeroes, and puts unavailable periods last", () => {
    expect(rows()).toHaveLength(symbols.length);
    expect(coins({}).slice(0, 6)).toEqual(["XRP", "ETH", "BTC", "DOT", "SOL", "USDT"]);
    expect(
        rows()
            .slice(6)
            .every((row) => row.change === null),
    ).toBe(true);
    expect(coins({period: "hour"}).slice(0, 6)).toEqual(["BTC", "ETH", "DOT", "ADA", "USDT", "SOL"]);
    expect(coins({minimum: 3})).toEqual(["XRP", "ETH", "BTC"]);
    expect(coins({period: "hour", minimum: 3, direction: "down"})).toEqual(["ETH"]);
    expect(coins({direction: "up"})).toEqual(["ETH"]);
    expect(coins({direction: "down"})).toEqual(["XRP", "BTC", "DOT"]);
    expect(coins({direction: "up", minimum: 5})).toEqual([]);
});

test("opposite signs require two observations with no flat values", () => {
    for (const sample of [undefined, q(0, -1), q(1, -0), q(null, 1), q(1, null), q(2, 1), q(-1, -2)])
        expect(mixed(sample)).toBe(false);
    expect(coins({direction: "mixed"})).toEqual(["ETH", "BTC"]);
    expect(coins({direction: "mixed", minimum: 4})).toEqual(["ETH"]);
    expect(coins({period: "hour", direction: "mixed", minimum: 4})).toEqual([]);
});

test("the local coin search accepts tickers, names and Korean aliases without mistaking BTC for BCH", () => {
    for (const search of ["ＢＴＣ", " btc ", "비트코인", "Bitcoin"]) expect(coins({search})).toEqual(["BTC"]);
    for (const search of ["bitcoin cash", "비트코인캐시", "bch", "비트코인 캐", "bitcoin ca"])
        expect(coins({search})).toEqual(["BCH"]);
    expect(coins({search: "솔라"})).toEqual(["SOL"]);
    expect(coins({search: "crypto not listed"})).toEqual([]);
    expect(coins({search: "체인링크"})).toEqual(["LINK"]);
    expect(coins({search: "near"})).toEqual(["NEAR"]);
    expect(coins({search: "eth, link"})).toEqual(["ETH", "LINK"]);
    expect(coins({search: "btc near uni dot"}).sort()).toEqual(["BTC", "DOT", "NEAR", "UNI"]);
    expect(coins({search: "eth", direction: "down"})).toEqual([]);
    expect(coins({search: "비트코인, 이더리움"})).toEqual(["ETH", "BTC"]);
});

test("the radar distinguishes a displayed reference from a recent alert input", () => {
    const ready = (sample: IndexQuote) => alertReady({...index, coins: {BTC: sample}}, "BTC", "hour");
    expect(ready(q(0, null, QUOTE_TTL))).toBe(true);
    expect(ready(q(3, 0, QUOTE_TTL + 1))).toBe(false);
    expect(ready(q(null, 1))).toBe(false);
    expect(ready(q(1, 1, -1))).toBe(false);
    expect(alertReady(index, "LINK", "day")).toBe(false);
});

test("an alert proposal preserves daily settings, full lists and price source boundaries", () => {
    const initial: Watch = {...defaults("Australia/Brisbane"), period: "mapae24h", daily: true, news: "security", time: "07:35"};
    const request = {coin: "SOL", period: "hour", threshold: 1.5} as const;
    const next = radarWatch(initial, request);
    expect(next).toEqual({...initial, coins: ["BTC", "ETH", "SOL"], alerts: true, period: "mapae1h", threshold: 1.5});
    expect(radarWatch(next!, request)).toEqual(next);
    expect(initial.coins).toEqual(["BTC", "ETH"]);
    for (const period of ["hour", "close", "day"] as const) expect(radarWatch({...initial, period}, request)).toBeNull();
    const full = {...initial, coins: symbols.slice(0, 8)};
    expect(radarWatch(full, request)?.coins).toEqual(full.coins);
    expect(radarWatch(full, {...request, coin: "SHIB"})).toBeNull();
    for (const threshold of [0, 0.03, NaN, Infinity, 101]) expect(radarWatch(initial, {...request, threshold})).toBeNull();
    expect(radarWatch(initial, {...request, threshold: 0.1, period: "day"})?.period).toBe("mapae24h");
});

test("radar links and local chat shortcuts are read-only and never accept supplied settings in a URL", () => {
    expect(briefingView(viewLink("radar"))).toBe("radar");
    for (const hash of ["#briefing/radar/ETH", "#briefing/radar?threshold=5", "#briefing/RADAR"])
        expect(briefingView(hash)).toBeUndefined();
    for (const prompt of ["마켓 레이더 열어줘", "전 종목 등락률 보여줘", "Open Market Radar", "crypto radar"])
        expect(personalTopic(prompt)).toBe("radar");
    for (const prompt of ["마켓 레이더 결제", "buy crypto radar", "translate Market Radar", "0x123456 market radar"])
        expect(personalTopic(prompt)).toBeUndefined();
});

test("a saved radar rule delivers only new crossings to the owner's inbox and stops when turned off", async () => {
    using state = marketTestDb();
    const key = await vault("01".repeat(32));
    const owner = "0x" + "11".repeat(20);
    const inbox = async (account = owner) => readInbox(state.db, key, account, at + 4_000_000, Number.MAX_SAFE_INTEGER);
    const base: Watch = {...defaults("Asia/Seoul"), period: "mapae24h", coins: ["SOL"], daily: true, news: "off"};
    const rule = radarWatch(base, {coin: "SOL", period: "hour", threshold: 1.5})!;
    expect(await saveWatch(state.db, key, owner, rule, null, at)).toBe(true);
    const tick = async (slot: number, move: number) => {
        const time = at + slot * 300_000;
        const quote = {at: time, hour: move, usd: 120, day: 8};
        const sample = {at: time, block: 100 + slot, coins: {SOL: quote, BTC: quote}};
        await recordPrices(state.db, undefined, time, undefined, sample);
        await recordPrices(state.db, undefined, time, undefined, sample);
    };
    await tick(0, 3);
    await tick(1, 4);
    expect((await inbox()).unread).toBe(0);
    await tick(2, 0.5);
    await tick(3, 1.5);
    await tick(4, 2);
    await tick(5, -1.6);
    const page = await inbox();
    expect(page.messages.map((m) => m.content)).toMatchObject([
        {source: "MAPAE", kind: "swing", coin: "SOL", change: -1.6, threshold: 1.5, period: "hour", block: 105},
        {source: "MAPAE", kind: "swing", coin: "SOL", change: 1.5, threshold: 1.5, period: "hour", block: 103},
    ]);
    expect(page.unread).toBe(2);
    expect((await inbox("0x" + "22".repeat(20))).messages).toEqual([]);
    expect(await saveWatch(state.db, key, owner, {...rule, alerts: false}, page.profile!.revision, at + 5 * 300_000 + 1)).toBe(true);
    await tick(6, 0);
    await tick(7, 2);
    const stopped = await inbox();
    expect(stopped.unread).toBe(2);
    expect(stopped.profile?.next).toBe(page.profile?.next);
});
