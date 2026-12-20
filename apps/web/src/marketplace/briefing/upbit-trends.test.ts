import {expect, test} from "bun:test";
import {marketTestDb} from "../market-test-db";
import {marketMetrics} from "./metrics";
import {dailyCloses, krwMarket, UPBIT_TICKER} from "./upbit";
import {marketTrends, performanceFor} from "./upbit-trends";
import {QUOTE_TTL} from "./watch";

const now = Date.parse("2026-12-14T12:00:00Z");
const day = 86_400_000;
function ticker(symbol: string, move: number, turnover: number, at = now) {
    return {
        market: "KRW-" + symbol,
        trade_price: 100 + move,
        prev_closing_price: 100,
        signed_change_rate: move / 100,
        acc_trade_price_24h: turnover,
        trade_timestamp: at,
        timestamp: at,
        trade_date: new Date(at).toISOString().slice(0, 10).replaceAll("-", ""),
    };
}
function candles(symbol = "BTC", at = now) {
    return Array.from({length: 91}, (_, i) => ({
        market: "KRW-" + symbol,
        candle_date_time_utc: new Date(at - i * day).toISOString().slice(0, 10) + "T00:00:00",
        timestamp: at - i * day,
        trade_price: i === 0 ? 450 : i === 7 ? 80 : i === 30 ? 120 : i === 90 ? 60 : 100,
    }));
}

test("the KRW breadth and top threes cover fresh validated pairs independently of the alert list", () => {
    const input = [
        ticker("BTC", 20, 750.7),
        ticker("NEW", -15, 999),
        ticker("TIE", 20, 751),
        ticker("USDT", 0, 55),
        ticker("C", -8, 67),
        ticker("D", -11, 70),
        ticker("E", -10, 67),
        ticker("Z", 5, 45),
        ticker("A", 3, 10),
        ticker("OLD", 95, 9999, now - QUOTE_TTL - 1),
        ticker("BTC?x", 500, 9999),
        ticker("DUP", 90, 9999),
        ticker("DUP", 95, 9999),
        ticker("NAN", 95, NaN),
        ticker("ZERO", 45, 0),
        ticker("INF", -40, Infinity),
        {...ticker("BROKEN", -70, 9999), signed_change_rate: 0.7},
    ];
    const m = krwMarket(input, now)!;
    expect(Object.keys(m.coins)).toEqual(["BTC", "USDT"]);
    const trends = marketTrends(m.trades, now);
    expect(trends).toEqual({
        up: 4,
        flat: 1,
        down: 4,
        turnover: [
            {symbol: "NEW", value: 999},
            {symbol: "BTC", value: 751},
            {symbol: "TIE", value: 751},
        ],
        gainers: [
            {symbol: "BTC", value: 20},
            {symbol: "TIE", value: 20},
            {symbol: "Z", value: 5},
        ],
        losers: [
            {symbol: "NEW", value: -15},
            {symbol: "D", value: -11},
            {symbol: "E", value: -10},
        ],
    });
    expect(marketTrends(krwMarket(input.reverse(), now)!.trades, now)).toEqual(trends);
    expect(marketTrends(m.trades, now + QUOTE_TTL + 1)).toBeUndefined();
    expect(marketTrends(krwMarket([ticker("NEW", 0, 8)], now)!.trades, now)).toMatchObject({flat: 1, gainers: [], losers: []});
});

test("periods compare the current KRW quote with dated closes, ignoring today's incomplete candle and tolerating tick storage lag", () => {
    const bars = candles();
    bars[1]!.timestamp = now - day / 2 + 53;
    const closes = dailyCloses(bars, "BTC", now);
    expect(closes).toEqual({week: [80, 100, 100, 100, 100, 100, 100], month: 120, quarter: 60});
    expect(dailyCloses(bars.slice(1).reverse(), "BTC", now)).toEqual(closes);
    const quote = {at: now, krw: 120, close: 20};
    expect(performanceFor(quote, closes)).toEqual({line: [80, 100, 100, 100, 100, 100, 100, 120], d7: 50, d30: 0, d90: 100});
    expect(performanceFor({...quote, close: 21}, closes)).toBeUndefined();
    expect(performanceFor(undefined, closes)).toBeUndefined();
    expect(performanceFor(quote, null)).toBeUndefined();
});

test("missing, duplicated, cross-market, future and malformed daily bars never shift the comparison date", () => {
    const bars = candles();
    for (const patch of [
        {market: "KRW-ETH"},
        {trade_price: 0},
        {trade_price: Infinity},
        {trade_price: "3"},
        {timestamp: now},
        {timestamp: now - day * 12},
        {candle_date_time_utc: "2026-12-07T00:00:01"},
        {candle_date_time_utc: "2026-11-31T00:00:00"},
        bars[6]!,
    ])
        expect(
            dailyCloses(
                bars.map((bar, i) => (i === 7 ? {...bar, ...patch} : bar)),
                "BTC",
                now,
            ),
        ).toBeNull();
    expect(dailyCloses(bars.slice(0, 90), "BTC", now)).toBeNull();
    expect(
        dailyCloses(
            bars.filter((_, i) => i !== 30),
            "BTC",
            now,
        ),
    ).toBeNull();
    expect(dailyCloses(bars, "ETH", now)).toBeNull();
    expect(dailyCloses(candles("BTC", now + day), "BTC", now)).toBeNull();
});

test("only pages read daily feeds, D1 shares them until UTC midnight and expired pairs drop out of cached ranks", async () => {
    using state = marketTestDb();
    const access = {db: state.db, upbitDisplay: true};
    const calls: string[] = [];
    let at = now;
    const fetcher = async (url: string, init?: RequestInit) => {
        calls.push(url);
        if (init?.method !== "GET" || init.redirect !== "manual" || init.headers || init.body)
            throw Error("Unexpected Upbit request");
        if (url === UPBIT_TICKER)
            return Response.json([
                ticker("BTC", 20, 500, at),
                ticker("ETH", -10, 400, at),
                ticker("NEW", 30, 800, at - QUOTE_TTL + 500),
            ]);
        return Response.json(candles(url.includes("KRW-BTC") ? "BTC" : "ETH", at));
    };
    const page = async () => (await marketMetrics(access, fetcher, at, "page")).upbit?.value;
    for (const mode of ["alerts", "report"] as const) {
        const item = (await marketMetrics(access, fetcher, at, mode)).upbit!.value;
        expect(Object.keys(item).sort()).toEqual(["at", "coins"]);
    }
    expect(calls).toEqual([UPBIT_TICKER]);
    const snap = await page();
    expect(snap?.periods?.BTC?.d7).toBe(50);
    expect(snap?.periods?.ETH?.d30).toBe(-25);
    expect(snap?.trends?.up).toBe(2);
    expect(snap).not.toHaveProperty("trades");
    expect(snap?.coins).not.toHaveProperty("NEW");
    expect(calls.slice(1).sort()).toEqual(
        ["BTC", "ETH"].map((s) => "https://api.upbit.com/v1/candles/days?market=KRW-" + s + "&count=91"),
    );
    at += 501;
    expect((await page())?.trends?.up).toBe(1);
    expect((await marketMetrics({db: state.db}, fetcher, at, "page")).upbit).toBeUndefined();
    expect(calls).toHaveLength(3);
    at += 60_000;
    expect((await page())?.periods?.BTC?.d7).toBe(50);
    expect(calls.slice(3)).toEqual([UPBIT_TICKER]);
    at = now + day;
    expect((await page())?.periods?.BTC?.d7).toBe(50);
    expect(calls).toHaveLength(7);
});

test("unavailable ETH history retries on the shared budget without hiding BTC, ranks or current prices", async () => {
    using state = marketTestDb();
    let attempts = 0;
    const fetcher = async (url: string) => {
        if (url === UPBIT_TICKER) return Response.json([ticker("BTC", 20, 500), ticker("ETH", -10, 400)]);
        if (url.includes("KRW-BTC")) return Response.json(candles());
        if (++attempts === 1) return new Response(null, {status: 429, headers: {"Retry-After": "120"}});
        return Response.json(candles("ETH"));
    };
    const page = async (ms: number) =>
        (await marketMetrics({db: state.db, upbitDisplay: true}, fetcher, now + ms, "page")).upbit!.value;
    const initial = await page(0);
    expect(initial.coins.ETH?.krw).toBe(90);
    expect(initial.periods?.BTC?.d30).toBe(0);
    expect(initial.periods).not.toHaveProperty("ETH");
    expect(initial.trends?.losers).toEqual([{symbol: "ETH", value: -10}]);
    expect((await page(119999)).periods).not.toHaveProperty("ETH");
    expect(attempts).toBe(1);
    expect((await page(120000)).periods?.ETH?.d7).toBe(12.5);
    expect(attempts).toBe(2);
});
