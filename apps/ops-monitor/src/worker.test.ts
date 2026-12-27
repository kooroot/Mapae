import {Database} from "bun:sqlite";
import {expect, test} from "bun:test";
import {readFileSync} from "node:fs";
import {REQUIRED_HOURLY_ITEMS} from "@mapae/shared/ops-ingest";
import type {Env} from "./config";
import type {Fetcher} from "./probes";
import {healthyBriefing, healthyResponse} from "./probe-fixture";
import type {D1Like, D1Statement} from "./store";
import {snapshotFixture} from "./snapshot-fixture";
import {handleRequest, runScheduled, type Deps} from "./worker";

const TOKEN = "123456:" + "A".repeat(35);
const SECRETS = {TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "42", TELEGRAM_WEBHOOK_SECRET: "w".repeat(32), INGEST_TOKEN: "i".repeat(32), SELLER_METRICS_TOKEN: "s".repeat(16), FACILITATOR_METRICS_TOKEN: "f".repeat(16)};
const H = 60 * 60_000;
const healthyHourly = REQUIRED_HOURLY_ITEMS.map(name => ({name, ok: true}));

/** The real schema on bun:sqlite behind the five D1 calls the Worker makes. */
function fakeD1(): {db: Database; d1: D1Like} {
    const db = new Database(":memory:");
    db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
    const statement = (sql: string, values: (string | number | null)[] = []): D1Statement => ({
        bind: (...next) => statement(sql, next),
        first: async () => db.query(sql).get(...values),
        all: async () => ({results: db.query(sql).all(...values)}),
        run: async () => db.query(sql).run(...values),
    });
    return {db, d1: {prepare: sql => statement(sql), batch: async items => db.transaction(() => items.map(i => i.run()))()}};
}

function fixture(options: {down?: string[]; telegramUp?: boolean; briefing?: (now: number) => unknown} = {}) {
    const {db, d1} = fakeD1();
    const sent: string[] = [];
    const modes: (string | undefined)[] = [];
    const clock = {now: 1_000 * H};
    const fetcher: Fetcher = async (url, init) => {
        if (url.startsWith("https://api.telegram.org/")) {
            if (options.telegramUp === false) return new Response("", {status: 502});
            const body = JSON.parse(String(init?.body)) as {text: string; parse_mode?: string};
            sent.push(body.text);
            modes.push(body.parse_mode);
            return Response.json({ok: true});
        }
        if (options.down?.some(d => url.includes(d))) return new Response("", {status: 503});
        if (options.briefing && url.endsWith("/marketplace/briefing")) return Response.json(options.briefing(clock.now));
        return healthyResponse(url, clock.now);
    };
    const env: Env = {DB: d1, ...SECRETS};
    const deps: Deps = {fetch: fetcher, now: () => clock.now};
    const pending: Promise<unknown>[] = [];
    const ctx = {waitUntil: (p: Promise<unknown>) => void pending.push(p)};
    const call = async (path: string, init: RequestInit) => {
        const response = await handleRequest(new Request(`https://ops.example${path}`, init), env, deps, ctx);
        await Promise.all(pending.splice(0));
        return response;
    };
    const ingest = (body: unknown, token = SECRETS.INGEST_TOKEN) => call("/ingest", {method: "POST", headers: {Authorization: `Bearer ${token}`}, body: JSON.stringify(body)});
    const telegram = (body: unknown, secret = SECRETS.TELEGRAM_WEBHOOK_SECRET) => call("/telegram", {method: "POST", headers: {"X-Telegram-Bot-Api-Secret-Token": secret}, body: JSON.stringify(body)});
    return {db, env, deps, clock, sent, modes, options, ingest, telegram, tick: () => runScheduled(env, deps)};
}

test("a probe outage pages once, reminds hourly and recovers once across cron ticks", async () => {
    const f = fixture();
    await f.tick();
    expect(f.sent).toEqual([]);
    f.options.down = ["seller.mapae.io/health"];
    for (let i = 0; i < 14; i++) {f.clock.now += 5 * 60_000; await f.tick();}
    expect(f.sent[0]).toBe("[mapae ops]\nFAIL seller — HTTP 503");
    expect(f.sent.filter(m => m.includes("STILL FAILING seller"))).toHaveLength(1);
    f.options.down = [];
    f.clock.now += 5 * 60_000; await f.tick();
    f.clock.now += 5 * 60_000; await f.tick();
    expect(f.sent.at(-1)).toContain("RECOVERED seller after 70m");
    expect(f.sent).toHaveLength(3);
});

test("an undelivered alert is retried on the next tick instead of being marked sent", async () => {
    const f = fixture({down: ["facilitator.mapae.io/health"], telegramUp: false});
    await f.tick();
    expect((f.db.query("SELECT COUNT(*) AS n FROM alert_state WHERE name = 'facilitator'").get() as {n: number}).n).toBe(0);
    f.options.telegramUp = true;
    await f.tick();
    expect(f.sent).toEqual(["[mapae ops]\nFAIL facilitator — HTTP 503"]);
});

test("ingest authenticates, validates, records heartbeats and judges hourly items", async () => {
    const f = fixture();
    expect((await f.ingest({kind: "hourly", items: []}, "x".repeat(32))).status).toBe(401);
    expect((await f.ingest({kind: "hourly", items: [{name: "bad name", ok: true}]})).status).toBe(400);
    expect(f.db.query("SELECT * FROM heartbeats").all()).toEqual([]);

    const optional = {name: "wallet-bootstrap-sponsor", ok: false, detail: "balance unreadable"};
    expect((await f.ingest({kind: "hourly", items: [...healthyHourly, optional]})).status).toBe(200);
    expect(f.sent).toEqual(["[mapae ops]\nFAIL hourly:wallet-bootstrap-sponsor — balance unreadable"]);
    f.clock.now += H; await f.ingest({kind: "hourly", items: healthyHourly});
    expect(f.sent.at(-1)).toBe("[mapae ops]\nRECOVERED hourly:wallet-bootstrap-sponsor after 60m — no longer reported");

    expect((await f.ingest({kind: "daily", day: "2026-10-12", snapshot: {toBlock: 7}})).status).toBe(400);
    expect((await f.ingest({kind: "daily", day: "2026-10-12", snapshot: snapshotFixture("2026-10-12")})).status).toBe(200);
    expect(f.db.query("SELECT kind, at FROM heartbeats ORDER BY kind").all()).toEqual([{kind: "daily", at: f.clock.now}, {kind: "hourly", at: f.clock.now}]);
});

test("a missing reconciliation check fails at first ingest and stays failed until explicitly healthy", async () => {
    const f = fixture();
    const missing = {kind: "hourly", items: healthyHourly.filter(i => i.name !== "full-reconciliation")};
    expect((await f.ingest(missing)).status).toBe(200);
    expect(f.sent).toEqual(["[mapae ops]\nFAIL hourly:full-reconciliation — missing from hourly report"]);
    f.clock.now += H;
    await f.ingest(missing);
    expect(f.sent.at(-1)).toContain("STILL FAILING hourly:full-reconciliation");
    f.clock.now += H;
    await f.ingest({kind: "hourly", items: healthyHourly});
    expect(f.sent.at(-1)).toBe("[mapae ops]\nRECOVERED hourly:full-reconciliation after 2h");
    f.clock.now += H;
    await f.ingest({kind: "hourly", items: []});
    expect(f.sent.at(-1)?.split("\n").length).toBe(REQUIRED_HOURLY_ITEMS.length + 1);
    expect(f.sent.at(-1)).toContain("FAIL hourly:pending-bindings");
    expect(f.sent.at(-1)).toContain("FAIL hourly:unattributed-settlements");
});

test("a silent collector raises a heartbeat alert after 2h, and clears when it reports again", async () => {
    const f = fixture();
    await f.ingest({kind: "hourly", items: healthyHourly});
    f.clock.now += 2 * H; await f.tick();
    expect(f.sent).toEqual([]);
    f.clock.now += 5 * 60_000; await f.tick();
    expect(f.sent).toEqual(["[mapae ops]\nFAIL collector-heartbeat-hourly — last hourly ingest 2h5m ago"]);
    await f.ingest({kind: "hourly", items: healthyHourly});
    f.clock.now += 5 * 60_000; await f.tick();
    expect(f.sent.at(-1)).toContain("RECOVERED collector-heartbeat-hourly");
});

test("the webhook needs the secret, answers only the allowed chat, and acks everything else", async () => {
    const f = fixture({down: ["mapae.io/ko/arcade"]});
    const update = (id: number, text: string) => ({update_id: 1, message: {chat: {id}, text}});
    expect((await f.telegram(update(42, "/help"), "x".repeat(32))).status).toBe(401);
    expect((await f.telegram(update(7, "/status"))).status).toBe(200);
    expect(f.sent).toEqual([]);
    await f.telegram(update(42, "/status"));
    expect(f.sent[0]).toStartWith("DEGRADED");
    expect(f.sent[0]).toContain("FAIL web (HTTP 503)");
    expect(f.sent[0]).toContain("collector: hourly never, daily never");
    await f.telegram(update(42, "/report"));
    expect(f.sent[1]).toBe("No daily snapshot has been ingested yet.");
    await f.ingest({kind: "daily", day: "2026-10-12", snapshot: snapshotFixture("2026-10-12")});
    await f.telegram(update(42, "/report"));
    expect(f.sent[3]).toStartWith("<b>Mapae daily · 2026-10-12 KST</b>");
    expect(f.sent[3]).toBe(f.sent[2]!);
    expect(f.sent.join("\n")).not.toContain(SECRETS.INGEST_TOKEN);
});

test("routing, methods and a missing secret", async () => {
    const f = fixture();
    expect((await handleRequest(new Request("https://ops.example/"), f.env, f.deps, {waitUntil: () => {}})).status).toBe(404);
    expect((await handleRequest(new Request("https://ops.example/ingest"), f.env, f.deps, {waitUntil: () => {}})).status).toBe(405);
    const {INGEST_TOKEN: _, ...rest} = f.env;
    expect((await handleRequest(new Request("https://ops.example/ingest", {method: "POST"}), rest, f.deps, {waitUntil: () => {}})).status).toBe(503);
    await expect(runScheduled(rest, f.deps)).rejects.toThrow("config_invalid: INGEST_TOKEN");
});

const daily = (day: string, tweak?: Parameters<typeof snapshotFixture>[1]) => ({kind: "daily", day, snapshot: snapshotFixture(day, tweak)});

test("every daily ingest sends the daily report as HTML, with deltas once the day before is on file", async () => {
    const f = fixture();
    f.clock.now = Date.parse("2026-10-14T00:30:00+09:00");
    // Weekdays whose week's Sunday is not on file, so only daily reports go out.
    await f.ingest(daily("2026-10-12"));
    await f.ingest(daily("2026-10-13", s => {s.day_metrics.settlements.organic = 5;}));
    expect(f.sent).toHaveLength(2);
    expect(f.modes).toEqual(["HTML", "HTML"]);
    expect(f.sent[0]).toContain("no snapshot for 2026-10-11; no deltas");
    expect(f.sent[1]).toContain("vs 2026-10-12");
    expect(f.sent[1]).toContain("other 5 (+2)");
});

test("the weekly report goes out once per Sunday snapshot, and a refused Monday send is delivered on Tuesday", async () => {
    const f = fixture();
    const weeks = () => f.db.query("SELECT week FROM weekly_reports ORDER BY week").all();
    f.clock.now = Date.parse("2026-10-05T00:30:00+09:00");
    await f.ingest(daily("2026-10-04"));
    expect(f.sent[1]).toStartWith("<b>Mapae weekly · 2026-09-28 – 2026-10-04 KST</b>");
    f.sent.length = 0;

    f.clock.now = Date.parse("2026-10-12T00:30:00+09:00"); // Monday in Korea
    f.options.telegramUp = false;
    expect((await f.ingest(daily("2026-10-11"))).status).toBe(200);
    expect(weeks()).toEqual([{week: "2026-10-04"}]);

    f.options.telegramUp = true;
    f.clock.now = Date.parse("2026-10-13T00:30:00+09:00"); // Tuesday: the week is not lost
    await f.ingest(daily("2026-10-12"));
    expect(f.sent).toHaveLength(2);
    expect(f.sent[0]).toStartWith("<b>Mapae daily · 2026-10-12 KST</b>");
    expect(f.sent[1]).toStartWith("<b>Mapae weekly · 2026-10-05 – 2026-10-11 KST</b>");
    expect(f.sent[1]).toContain("vs week ending 2026-10-04");
    expect(weeks()).toEqual([{week: "2026-10-04"}, {week: "2026-10-11"}]);
    // A re-run corrects the daily report but does not repeat the week, and later days stay quiet.
    await f.ingest(daily("2026-10-12"));
    f.clock.now += 24 * H;
    await f.ingest(daily("2026-10-13"));
    expect(f.sent.filter(m => m.includes("Mapae weekly"))).toHaveLength(1);
    expect(f.sent).toHaveLength(4);
});

test("a Sunday snapshot that lands late still sends its week, from the stored Sunday", async () => {
    const f = fixture();
    f.clock.now = Date.parse("2026-10-20T00:30:00+09:00");
    await f.ingest(daily("2026-10-19")); // the Monday run for Sunday failed; that week is not on file yet
    expect(f.sent.filter(m => m.includes("Mapae weekly"))).toHaveLength(0);
    f.clock.now += H;
    await f.ingest(daily("2026-10-18")); // Sunday backfilled by hand on Tuesday
    expect(f.sent.at(-1)).toStartWith("<b>Mapae weekly · 2026-10-12 – 2026-10-18 KST</b>");
});

test("a daily ingest answers and records its heartbeat without waiting for Telegram", async () => {
    const {db, d1} = fakeD1();
    const hanging: Fetcher = url => url.startsWith("https://api.telegram.org/") ? new Promise<Response>(() => {}) : Promise.resolve(new Response(""));
    const detached: Promise<unknown>[] = [];
    const request = new Request("https://ops.example/ingest", {method: "POST", headers: {Authorization: `Bearer ${SECRETS.INGEST_TOKEN}`}, body: JSON.stringify(daily("2026-10-11"))});
    const response = await handleRequest(request, {DB: d1, ...SECRETS}, {fetch: hanging, now: () => 5 * H}, {waitUntil: p => void detached.push(p)});
    expect(response.status).toBe(200);
    expect(detached).toHaveLength(1);
    expect(db.query("SELECT kind, at FROM heartbeats").all()).toEqual([{kind: "daily", at: 5 * H}]);
    expect(db.query("SELECT day FROM snapshots").all()).toEqual([{day: "2026-10-11"}]);
});

test("/report skips a stored snapshot this Worker can no longer read", async () => {
    const f = fixture();
    f.db.query("INSERT INTO snapshots (day, kind, json, created_at) VALUES ('2026-10-12', 'daily', '{\"toBlock\":7}', 1)").run();
    await f.telegram({update_id: 1, message: {chat: {id: 42}, text: "/report"}});
    expect(f.sent).toEqual(["The latest snapshot (2026-10-12) is in a shape this Worker cannot read."]);
});

test("only a completed cron refreshes /health and a missed interval is reported on resume", async () => {
    const f = fixture();
    const health = () => handleRequest(new Request("https://ops.example/health"), f.env, f.deps, {waitUntil() {}});
    expect((await health()).status).toBe(503);
    await f.tick();
    expect((await health()).status).toBe(200);
    f.clock.now += 15 * 60_000;
    expect((await health()).status).toBe(200);
    f.clock.now += 1;
    expect((await health()).status).toBe(503);
    await f.telegram({update_id: 1, message: {chat: {id: 42}, text: "/status"}});
    expect(f.sent[0]).toContain("DEGRADED");
    expect((await health()).status).toBe(503);
    await f.tick();
    expect(f.sent.at(-1)).toContain("FAIL monitor-clock");
    expect((await health()).status).toBe(200);
    f.clock.now += 5 * 60_000;
    await f.tick();
    expect(f.sent.at(-1)).toContain("RECOVERED monitor-clock");
});

const minute = 60_000;
const limited = (now: number) => ({
    ...healthyBriefing(now),
    comparison: {checked: null, sources: [], unavailable: [{venue: "hyperliquid", limited: true}], perps: []},
});
const warning = "[mapae ops]\nWARN market-briefing/Hyperliquid — HTTP 429 rate limited, BTC/ETH perpetuals and funding unavailable";
const requestStatus = {update_id: 1, message: {chat: {id: 42}, text: "/status"}};

test("a temporary venue limit warns, appears in /status without mutating state, and recovers exactly once", async () => {
    const f = fixture();
    await f.tick();
    f.options.briefing = limited;
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent).toEqual([warning]);
    const rows = () => f.db.query("SELECT name,ok,since,last_notified FROM alert_state WHERE ok=0").all();
    const failed = rows();
    expect(failed).toEqual([{name: "market-briefing/Hyperliquid", ok: 0, since: f.clock.now, last_notified: f.clock.now}]);
    await f.telegram(requestStatus);
    expect(f.sent[1]).toStartWith("WARN — ");
    expect(f.sent[1]).toContain("WARN market-briefing/Hyperliquid (HTTP 429 rate limited");
    expect(f.sent[1]).not.toContain("HTTP 200");
    expect(f.sent[1]).not.toContain("FAIL ");
    expect(rows()).toEqual(failed);
    f.options.briefing = undefined;
    f.clock.now += 5 * minute;
    await f.tick();
    await f.tick();
    expect(f.sent.slice(2)).toEqual(["[mapae ops]\nRECOVERED market-briefing/Hyperliquid after 5m"]);
    expect(rows()).toEqual([]);
});

test("a failed endpoint cannot resolve an existing source warning, even with an unreadable 200", async () => {
    const f = fixture({briefing: limited});
    await f.tick();
    f.clock.now += 5 * minute;
    f.options.down = ["/api/marketplace/briefing"];
    await f.tick();
    expect(f.sent).toEqual([warning, "[mapae ops]\nFAIL market-briefing — HTTP 503"]);
    await f.telegram(requestStatus);
    expect(f.sent.at(-1)).toStartWith("DEGRADED");
    expect(f.sent.at(-1)).toContain("WARN market-briefing/Hyperliquid since");
    f.clock.now += 5 * minute;
    f.options.down = [];
    f.options.briefing = () => ({error: "secret"});
    await f.tick();
    expect(f.sent).toHaveLength(3);
    f.clock.now += 5 * minute;
    f.options.briefing = limited;
    await f.tick();
    expect(f.sent.at(-1)).toBe("[mapae ops]\nRECOVERED market-briefing after 10m");
    f.clock.now += 5 * minute;
    f.options.briefing = undefined;
    await f.tick();
    expect(f.sent.at(-1)).toBe("[mapae ops]\nRECOVERED market-briefing/Hyperliquid after 20m");
});

test("independent rate limits share one message and recover independently without a second fetch", async () => {
    let calls = 0;
    const f = fixture({briefing: now => {
        calls++;
        const data = limited(now);
        data.comparison.unavailable.push({venue: "coingecko", limited: true});
        return data;
    }});
    await f.tick();
    expect(calls).toBe(1);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toContain("WARN market-briefing/CoinGecko — HTTP 429");
    expect(f.sent[0]).toContain("WARN market-briefing/Hyperliquid — HTTP 429");
    f.options.briefing = now => ({...limited(now), comparison: {
        ...limited(now).comparison, sources: ["coingecko"], checked: now,
    }});
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent[1]).toBe("[mapae ops]\nRECOVERED market-briefing/CoinGecko after 5m");
});

test("failure and warning transitions are retried together on delivery failure, never promoted by a reminder", async () => {
    const f = fixture({briefing: now => ({...limited(now), mapae: null}), telegramUp: false});
    await f.tick();
    expect(f.db.query("SELECT name FROM alert_state WHERE ok=0").all()).toEqual([]);
    f.options.telegramUp = true;
    await f.tick();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toContain("FAIL market-briefing — MAPAE reference prices unavailable");
    expect(f.sent[0]).toContain("WARN market-briefing/Hyperliquid — HTTP 429");
    for (let i = 0; i < 12; i++) {
        f.clock.now += 5 * minute;
        await f.tick();
    }
    expect(f.sent).toHaveLength(2);
    expect(f.sent[1]).toContain("STILL FAILING market-briefing for 60m");
    expect(f.sent[1]).toContain("WARN market-briefing/Hyperliquid for 60m");
    expect(f.sent[1]).not.toContain("FAILING market-briefing/Hyperliquid");
});

test("freshness warnings do not mask a loss of reference prices or recover without a fresh slot", async () => {
    const f = fixture({briefing: now => {
        const data = healthyBriefing(now);
        data.mapae.delayed = true;
        return data;
    }});
    await f.tick();
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent).toEqual([]);
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent[0]).toContain("WARN market-briefing/freshness — delayed reference");
    f.options.briefing = now => ({...healthyBriefing(now), mapae: null});
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent[1]).toBe("[mapae ops]\nFAIL market-briefing — MAPAE reference prices unavailable");
    f.options.briefing = undefined;
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent[2]).toContain("RECOVERED market-briefing after 5m");
    expect(f.sent[2]).toContain("RECOVERED market-briefing/freshness after 20m");
});

test("a brief feed gap is visible to /status but only a real RPC failure and recovery are sent", async () => {
    const f = fixture({briefing: now => ({...healthyBriefing(now), status: null})});
    await f.tick();
    expect(f.sent).toEqual([]);
    const row = () => f.db.query("SELECT ok, since, last_notified FROM alert_state WHERE name='market-briefing/GIWA'").get();
    const started = f.clock.now;
    expect(row()).toEqual({ok: 0, since: started, last_notified: null});
    await f.telegram(requestStatus);
    expect(f.sent.pop()).toContain("WARN market-briefing/GIWA (GIWA status page unavailable)");
    f.options.down = ["/marketplace/data"];
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent).toEqual(["[mapae ops]\nFAIL market-giwa-rpc — HTTP 503"]);
    expect(row()).toEqual({ok: 0, since: started, last_notified: null});
    f.options.down = [];
    f.options.briefing = undefined;
    f.clock.now += 5 * minute;
    await f.tick();
    expect(row()).toEqual({ok: 1, since: f.clock.now, last_notified: null});
    expect(f.sent[1]).toBe("[mapae ops]\nRECOVERED market-giwa-rpc after 5m — block 45022221, 1s old");
});

test("a late active-address close, short feed gaps and a directory outage stay independent", async () => {
    // Times in Brisbane. Only yesterday is provisional until the explorer's 04:00 UTC job finishes.
    const start = Date.parse("2026-12-27T05:00:26+10:00");
    const f = fixture({briefing: now => {
        const elapsed = (now - start) / minute;
        const data = healthyBriefing(now);
        data.mapae.delayed = elapsed === 370;
        const days = data.giwaWeek.value.days.map((day, i) =>
            elapsed >= 300 && elapsed < 545 && i === 13 ? {...day, active: null} : day);
        return {
            ...data,
            giwaWeek: {checked: now, value: {days}},
            status: elapsed < 10 || elapsed === 600 || elapsed === 765 ? null : data.status,
        };
    }});
    for (let elapsed = 0; elapsed <= 770; elapsed += 5) {
        f.clock.now = start + elapsed * minute;
        f.options.down = elapsed === 605 ? ["/api/marketplace/shops"] : [];
        await f.tick();
    }
    expect(f.sent).toEqual(["[mapae ops]\nFAIL public-shops — HTTP 503", "[mapae ops]\nRECOVERED public-shops after 5m"]);
    expect(f.db.query("SELECT name FROM alert_state WHERE ok=0").all()).toEqual([]);
});

test("unannounced warnings survive send failures and prolonged data gaps have a single recovery", async () => {
    const f = fixture({briefing: now => ({...healthyBriefing(now), giwaWeek: null})});
    f.clock.now = Date.parse("2026-12-27T01:00:26Z");
    await f.tick();
    f.clock.now += 5 * minute;
    await f.tick();
    f.options.telegramUp = false;
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent).toEqual([]);
    f.options.telegramUp = true;
    for (let i = 0; i < 35; i++) {
        f.clock.now += 5 * minute;
        await f.tick();
    }
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toContain("WARN market-briefing/GIWA-history");
    f.options.briefing = undefined;
    f.clock.now += 5 * minute;
    await f.tick();
    await f.tick();
    expect(f.sent.slice(1)).toEqual(["[mapae ops]\nRECOVERED market-briefing/GIWA-history after 3h10m"]);
});

test("a missing comparison does not retire a venue, but a valid configuration change closes it explicitly", async () => {
    const f = fixture({briefing: now => {
        const data = healthyBriefing(now);
        return {...data, comparison: {...data.comparison, unavailable: [{venue: "kraken", limited: false}]}};
    }});
    await f.tick();
    expect(f.sent[0]).toContain("WARN market-briefing/Kraken");
    f.options.briefing = now => ({...healthyBriefing(now), comparison: null});
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent[1]).toContain("WARN market-briefing/sources");
    expect(f.sent[1]).not.toContain("RECOVERED");
    f.options.briefing = undefined;
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent[2]).toContain("RECOVERED market-briefing/Kraken after 10m — no longer configured");
    await f.tick();
    expect(f.sent).toHaveLength(3);
});

test("midnight grace neither opens a new incident nor clears an unresolved GIWA history warning", async () => {
    const f = fixture({briefing: now => ({...healthyBriefing(now), giwaWeek: null})});
    f.clock.now = Date.parse("2026-12-21T23:45:26Z");
    await f.tick();
    f.clock.now += 5 * minute;
    await f.tick();
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent[0]).toContain("WARN market-briefing/GIWA-history");
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent).toHaveLength(1);
    f.options.briefing = undefined;
    f.clock.now += 5 * minute;
    await f.tick();
    expect(f.sent[1]).toBe("[mapae ops]\nRECOVERED market-briefing/GIWA-history after 20m");
});
