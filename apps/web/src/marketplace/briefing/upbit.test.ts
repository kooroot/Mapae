import {expect, test} from "bun:test";
import {marketTestDb} from "../market-test-db";
import {marketMetrics} from "./metrics";
import {fetchUpbit, krwMarket, UPBIT_TICKER} from "./upbit";
import {krwSymbols, QUOTE_TTL} from "./watch";

const now = Date.parse("2026-12-14T12:00:00Z");
const minute = 60_000;
const trade = {
    market: "KRW-BTC",
    trade_date: "20261214",
    trade_timestamp: now - 4_000,
    timestamp: now - 2000,
    trade_price: 62_000_000,
    prev_closing_price: 64_000_000,
    signed_change_rate: -0.03125,
};

test("Upbit KRW quotes use the latest trade time and the signed move since the previous close", () => {
    const tiny = {...trade, market: "KRW-SHIB", trade_price: 0.0091, prev_closing_price: 0.01, signed_change_rate: -0.09};
    expect(krwMarket([trade, tiny, {...trade, market: "KRW-LTC"}, {...trade, market: "BTC-ETH"}], now)).toEqual({
        at: now,
        trades: [],
        coins: {
            BTC: {at: now - 4000, krw: 62_000_000, close: -3.125},
            SHIB: {at: now - 4000, krw: 0.0091, close: -9},
        },
    });
    expect(krwSymbols).toHaveLength(19);
    expect(krwMarket([trade, trade, tiny], now)?.coins).toEqual({SHIB: {at: now - 4000, krw: 0.0091, close: -9}});
    expect(krwMarket({data: [trade]}, now)).toBeNull();
});

test("bad pairs, old trades, wrong closing days, invalid clocks and inconsistent signed changes are never shown", () => {
    for (const patch of [
        {trade_price: 0},
        {trade_price: "62000000"},
        {prev_closing_price: 0},
        {signed_change_rate: 0.03125},
        {market: "USDT-BTC"},
        {market: "KRW-btc"},
        {market: "__proto__"},
        {trade_date: "20261213"},
        {trade_timestamp: now - QUOTE_TTL - 1},
        {trade_timestamp: now},
        {timestamp: now + 61000},
        {trade_price: Infinity},
        {signed_change_rate: undefined},
    ])
        expect(krwMarket([{...trade, ...patch}], now)).toBeNull();
    const midnight = Date.parse("2026-12-14T00:00:00Z");
    expect(krwMarket([{...trade, trade_timestamp: midnight - 1, timestamp: midnight}], midnight)).toBeNull();
});

test("public KRW data uses a fixed credential-free GET, refuses redirects, HTML, oversized or failed responses", async () => {
    let seen = false;
    const value = await fetchUpbit(async (url, init) => {
        seen = true;
        expect(url).toBe(UPBIT_TICKER);
        expect(init?.method).toBe("GET");
        expect(init?.redirect).toBe("manual");
        expect(init?.body).toBeUndefined();
        expect(init?.headers).toBeUndefined();
        return Response.json([trade]);
    }, now);
    expect(seen).toBe(true);
    expect(value?.coins.BTC?.close).toBe(-3.125);
    for (const response of [new Response("[]"), Response.json([trade], {status: 302}), Response.json([trade], {status: 429})])
        expect(await fetchUpbit(async () => response, now)).toBeNull();
    const large = Response.json([{...trade, extra: "x".repeat(512 * 1024)}]);
    expect(await fetchUpbit(async () => large, now).catch(() => null)).toBeNull();
});

test("Upbit works independently of a CMC key and requires display permission even on a cache hit", async () => {
    using state = marketTestDb();
    const {db} = state;
    const calls: string[] = [];
    const fetcher = async (url: string) => {
        calls.push(url);
        return Response.json([{...trade, trade_timestamp: now - QUOTE_TTL + 10_000}]);
    };
    const allowed = {db, upbitDisplay: true};
    expect(await marketMetrics({db}, fetcher, now, "page")).toEqual({mood: null});
    expect(calls).toEqual([]);
    const quotes = await marketMetrics(allowed, fetcher, now, "report");
    expect(quotes.upbit?.value.coins.BTC?.krw).toBe(62_000_000);
    expect(quotes).not.toHaveProperty("market");
    expect(await marketMetrics({db}, fetcher, now + 1, "page")).not.toHaveProperty("upbit");
    expect((await marketMetrics(allowed, fetcher, now + 11_000, "alerts")).upbit).toBeNull();
    expect(calls).toEqual([UPBIT_TICKER]);
    expect((await marketMetrics(allowed, fetcher, now + minute, "alerts")).upbit).toBeNull();
    expect(calls).toHaveLength(2);
});
