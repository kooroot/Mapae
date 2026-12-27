import {expect, test} from "bun:test";
import {briefing, type Briefing} from "./api";
import {dailyReport} from "./daily";
import {defaults} from "./watch";
import {marketTestDb} from "../market-test-db";
import {dailyPayments, giwaLine, readGiwaWeek} from "./giwa-week";
import {weeklySeries} from "./giwa-series";

const now = Date.parse("2026-12-21T23:59:59Z");
const dayMs = 86_400_000;
const end = Math.floor(now / dayMs) * dayMs;
const url = new URL("https://marketplace.mapae.io/");
const dates = Array.from({length: 14}, (_, i) => new Date(end - (14 - i) * dayMs).toISOString().slice(0, 10));
const days = dates.map((day, i) => ({day, count: i < 7 ? 100 : 110, system: i < 7 ? 9 : 10, active: i < 7 ? 10 : 12, payments: 0}));
const rows = days.map(({day, count}) => ({date: day, date_to: day, value: String(count)}));
const parse = (chart: unknown[]) => giwaLine({chart, info: {id: "newTxns"}}, "newTxns", dates);

function chart(id: string, n?: number) {
    return Response.json({
        info: {id},
        chart: days
            .map((row) => ({
                date: row.day,
                date_to: row.day,
                value: String(n ?? (id === "newTxns" ? row.count : id === "activeAccounts" ? row.active : row.count - row.system)),
            }))
            .toReversed(),
    });
}
const readChart = async (target: string) => chart(new URL(target).pathname.split("/").at(-1)!);

test("only exact UTC dates and the requested explorer series enter a comparison, regardless of ordering", () => {
    expect(parse(rows.toReversed())).toEqual(days.map((row) => row.count));
    expect(parse(rows.map((row) => ({...row, value: "0", is_approximate: false})))).toEqual(Array(14).fill(0));
    expect(giwaLine({chart: rows, info: {id: "activeAccounts"}}, "newTxns", dates)).toBeNull();
    expect(parse(rows.slice(1))).toBeNull();
    expect(parse([rows[1], ...rows.slice(1)])).toBeNull();
    for (const patch of [
        {date_to: "2026-12-08"},
        {date: "2026-12-21", date_to: "2026-12-21"},
        {is_approximate: true},
        {is_approximate: "false"},
    ])
        expect(parse([{...rows[0], ...patch}, ...rows.slice(1)])).toBeNull();
    for (const value of [null, true, 1, "1.3", "01", "-1", "1e3", "", String(Number.MAX_SAFE_INTEGER)])
        expect(parse([{...rows[0], value}, ...rows.slice(1)])).toBeNull();
});

test("a provisional or absent final day preserves the other 13 exact UTC observations", () => {
    const last = rows.at(-1)!;
    const closed = rows.slice(0, -1);
    const expected = [...closed.map(row => Number(row.value)), null];
    expect(parse(closed)).toEqual(expected);
    expect(parse([{...last, value: "42", is_approximate: true}, ...closed])).toEqual(expected);
    expect(parse([...closed, {...last, value: "0"}])?.at(-1)).toBe(0);
    expect(parse(closed.slice(1))).toBeNull();
    expect(parse([...closed, {...last, is_approximate: "true"}])).toBeNull();
    expect(parse([...closed, {...last, value: "invalid", is_approximate: true}])).toBeNull();
});

test("only a pending line refreshes after five minutes and no provisional number enters the weekly comparison", async () => {
    using state = marketTestDb();
    const storage = new Map<string, Response>();
    const cache = {
        match: async (key: Request) => storage.get(key.url)?.clone(),
        put: async (key: Request, response: Response) => storage.set(key.url, response),
    } as unknown as Cache;
    const reads: string[] = [];
    const fetcher = async (target: string) => {
        const id = new URL(target).pathname.split("/").at(-1)!;
        reads.push(id);
        if (id !== "activeAccounts" || reads.length > 3) return chart(id);
        const data = await chart(id).json<{chart: {is_approximate?: boolean}[]}>();
        data.chart[0]!.is_approximate = true;
        return Response.json(data);
    };
    const read = async (offset: number) => (await readGiwaWeek(url, fetcher, now - 600_000 + offset, state.db, cache))!.value.days;
    const pending = await read(0);
    expect(pending.slice(0, -1)).toEqual(days.slice(0, -1));
    expect(pending.at(-1)).toEqual({...days.at(-1)!, active: null});
    expect(weeklySeries(pending, "active")).toBeNull();
    expect(weeklySeries(pending, "system")?.current).toBe(70);
    expect(await read(299_999)).toEqual(pending);
    expect(reads).toHaveLength(3);
    expect(await read(300_000)).toEqual(days);
    expect(reads.slice(3)).toEqual(["activeAccounts"]);
    expect(storage.get(url.origin + "/api/marketplace/briefing/giwa/" + dates[13] + "/activeAccounts")?.headers.get("cache-control"))
        .toBe("public, max-age=3600");
});

test("weekly transaction totals, mean daily senders and zero payment baselines have distinct meanings", () => {
    expect(weeklySeries(days, "count")).toMatchObject({previous: 700, current: 770, change: 0.1, average: 110, peak: null});
    expect(weeklySeries(days, "system")).toMatchObject({previous: 63, current: 70});
    expect(weeklySeries(days, "active")).toMatchObject({previous: 10, current: 12, change: 0.2});
    expect(weeklySeries(days, "payments")).toMatchObject({previous: 0, current: 0, change: null, max: 0});
    const partial = days.map((row, i) => ({...row, payments: i === 7 ? null : row.payments, active: i === 8 ? 19 : row.active}));
    expect(weeklySeries(partial, "payments")).toBeNull();
    expect(weeklySeries(partial, "active")).toMatchObject({current: 13, peak: {day: dates[8], value: 19}});
});

test("the preview and issued report use the same three GIWA lines, with no extra work on price-only alerts", async () => {
    using state = marketTestDb();
    const reads: string[] = [];
    const read = (mode: "page" | "report" | "alerts") =>
        briefing(
            url,
            async (target) => {
                const u = new URL(target);
                if (u.host !== "sepolia-explorer.giwa.io") return new Response(null, {status: 503});
                reads.push(u.pathname + u.search);
                return readChart(target);
            },
            now,
            {db: state.db, cmcKey: "test"},
            undefined,
            mode,
        );
    const preview = await read("page"),
        report = await read("report");
    expect(preview.giwaWeek?.value.days).toEqual(days);
    expect(dailyReport(defaults("Asia/Seoul"), report, now).giwaWeek).toEqual(preview.giwaWeek);
    expect((await read("alerts")).giwaWeek).toBeNull();
    const expected = ["newTxns", "opStackNewOperationalTxns", "activeAccounts"].map(
        (id) => "/stats-service/api/v1/lines/" + id + "?from=2026-12-07&to=2026-12-20&resolution=DAY",
    );
    expect(reads.sort()).toEqual([...expected, ...expected].sort());
});

test("a missing line or contradictory totals affect only dependent metrics and never produce synthetic users", async () => {
    const last = async (line: string, n?: number) =>
        (
            await readGiwaWeek(
                url,
                async (target) => {
                    if (!target.includes("/" + line + "?")) return readChart(target);
                    return n === undefined ? new Response(null, {status: 503}) : chart(line, n);
                },
                now,
            )
        )?.value.days.at(-1);
    expect(await last("newTxns")).toEqual({day: dates.at(-1)!, count: null, system: null, active: 12, payments: null});
    expect(await last("opStackNewOperationalTxns")).toMatchObject({count: 110, system: null, active: 12});
    expect(await last("opStackNewOperationalTxns", 111)).toMatchObject({count: 110, system: null, active: 12});
    expect(await last("activeAccounts", 111)).toMatchObject({count: 110, system: 10, active: null});
    expect(await last("activeAccounts", 0)).toMatchObject({count: 110, system: 10, active: 0});
    expect(await last("opStackNewOperationalTxns", 0)).toMatchObject({count: 110, system: 110, active: 12});
    const active = async (response: Response) => (await readGiwaWeek(
        url,
        async (target) => target.includes("/activeAccounts?") ? response : readChart(target),
        now,
    ))?.value;
    for (const response of [chart("activeAccounts", 111), chart("activeAccounts", -1), new Response("malformed")]) {
        const result = await active(response);
        expect(result?.rejected).toEqual(["activeAccounts"]);
        expect(result?.days.every(day => day.active === null)).toBe(true);
    }
    expect((await active(new Response(null, {status: 503})))?.rejected).toBeUndefined();
});

test("UTC order dates count only verified marketplace receipts once, including late confirmations and excluding release checks", async () => {
    using state = marketTestDb();
    const insert = state.sqlite
        .prepare(`INSERT OR IGNORE INTO market_sales(leaf,slug,item,price,pay_to,payer,created,delivered,tx,confirmed)
        VALUES(?,?,'api',1,'private-recipient','private-sender',?,?,?,?)`);
    const start = end - 14 * dayMs;
    insert.run("a", "demo-cafe", start, 1, "first", start + 1);
    insert.run("b", "shop", start - 1, 1, "before", start);
    insert.run("c", "shop", end - 1, 0, "last", end + 3);
    insert.run("d", "shop", end, 1, "today", end + 1);
    insert.run("e", "shop", end - 50, 1, null, null);
    insert.run("f", "shop", end - 20, 1, "last", end + 5);
    insert.run("g", "release-check-market", end - 100, 1, "qa", end - 99);
    insert.run("h", "shop", end - 30, 1, "pending", null);
    insert.run("i", "shop", end - 10, 1, null, end);
    insert.run("j", "shop", end - 10, 1, "future", now + 1);
    insert.run("k", "shop", end - 5, 1, "scheduled", end - 1);
    expect(await dailyPayments(state.db, end, now)).toEqual([1, ...Array(12).fill(0), 2]);
    const result = await readGiwaWeek(url, readChart, now, state.db);
    expect(result?.value.days.at(-1)?.payments).toBe(2);
    expect(JSON.stringify(result)).not.toMatch(/private-|shop|demo-cafe|scheduled|first|last/);
    expect(await readGiwaWeek(url, async () => new Response(null, {status: 503}), now, state.db)).toBeNull();
    state.sqlite.exec("DROP TABLE market_sales");
    expect((await readGiwaWeek(url, readChart, now, state.db))?.value.days.at(-1)).toMatchObject({count: 110, payments: null});
});

test("a new UTC date cannot reuse a cached activity series and D1 reads use the created index", async () => {
    using state = marketTestDb();
    const storage = new Map<string, Response>();
    const cache = {
        match: async (key: Request) => storage.get(key.url)?.clone(),
        put: async (key: Request, r: Response) => {
            storage.set(key.url, r);
        },
    } as unknown as Cache;
    let reads = 0;
    const db = {
        ...state.db,
        prepare: (sql: string) => {
            reads++;
            const plan = state.sqlite.query("EXPLAIN QUERY PLAN " + sql).all(1, 1, end, now, "release-check-*");
            expect(JSON.stringify(plan)).toContain("market_sales_expiry");
            return state.db.prepare(sql);
        },
    };
    const first = await readGiwaWeek(url, readChart, now, db, cache);
    expect(first?.value.days.at(-1)?.payments).toBe(0);
    expect(await readGiwaWeek(url, readChart, now + 990, db, cache)).toEqual(first);
    expect(reads).toBe(1);
    expect(await readGiwaWeek(url, readChart, now + 1000, db, cache)).toBeNull();
    expect(reads).toBe(2);
});

test("daily issues omit stale headlines, partial price windows and the previous day's cached week", () => {
    const headline = (at: number) => ({at, title: "Release", path: "/release", kind: "release" as const});
    const data: Briefing = {
        giwaWeek: {checked: now, value: {days}},
        mood: null,
        status: null,
        ko: {checked: now, value: {title: "Old", at: now - 86_400_000}},
        en: null,
        btc: {checked: now, value: [headline(now - 86_400_000), headline(now - 1), headline(now + 3)]},
        eth: null,
        mapae: {
            at: now,
            block: 81,
            coins: {BTC: {at: now, usd: 100, hour: 1, day: 1}},
            fx: null,
            breadth: null,
            delayed: false,
            periods: {},
        },
    };
    const watch = {...defaults("Asia/Seoul"), period: "mapae24h" as const};
    const current = dailyReport(watch, data, now);
    expect(current.ko).toBeNull();
    expect(current.stories.map((h) => h.at)).toEqual([now - 1]);
    expect(current.giwaWeek).toBe(data.giwaWeek);
    expect(current.coins[0]?.quote?.at).toBe(now);
    expect(dailyReport(watch, data, now + 1000).giwaWeek).toBeNull();
    expect(dailyReport(watch, data, now + 16 * 60_000).coins[0]?.quote).toBeNull();
    expect(dailyReport(watch, {...data, mapae: {...data.mapae!, delayed: true}}, now).coins[0]?.quote).toBeNull();
    expect(dailyReport({...watch, news: "off"}, data, now).stories).toEqual([]);
});
