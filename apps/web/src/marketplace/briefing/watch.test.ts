import {expect, test} from "bun:test";
import {toHex} from "viem";
import {tokenHash} from "../../lib/siwe-session";
import {MARKET_SITE, MARKETPLACE_ORIGIN, marketplaceApi, type MarketplaceApiDependencies} from "../api";
import {marketTestDb} from "../market-test-db";
import {vault} from "../tasks/vault";
import {closeCrossings, crossings, recordPrices} from "./alerts";
import {dailyReport, localDay, nextDaily} from "./daily";
import {runBriefing, scheduleBriefings} from "./schedule";
import {quotes} from "./coinmarketcap";
import {deleteWatch, markRead, profileFor, readInbox, RETENTION, saveWatch, type Inbox} from "./store";
import {personalTopic} from "./topics";
import {briefingView, COINS, defaults, parseWatch, symbols, viewLink, type Market, type Watch} from "./watch";

const now = Date.parse("2026-12-14T08:00:00Z"),
    minute = 60_000;
const taskKey = "01".repeat(32),
    owner = toHex(1, {size: 20}),
    other = toHex(2, {size: 20});
const watch: Watch = {...defaults("UTC"), coins: ["BTC"], alerts: true};
const prices = (at: number, day: number, hour = 0): Market => ({
    at,
    coins: {BTC: {at, usd: 100, day, hour, check: {status: "unavailable"}}},
});
const ticker = (at: number, day = 0) => ({
    status: {timestamp: new Date(at).toISOString(), error_code: "0"},
    data: symbols.map((symbol) => ({
        symbol: String(symbol),
        id: COINS[symbol],
        quote: [
            {
                id: 2781,
                symbol: "USD",
                price: 100,
                last_updated: new Date(at).toISOString(),
                percent_change_1h: 1,
                percent_change_24h: day,
            },
        ],
    })),
});
const list = async (state: ReturnType<typeof marketTestDb>, account = owner, at = now) =>
    readInbox(state.db, await vault(taskKey), account, at, Number.MAX_SAFE_INTEGER);

test("watch settings reject foreign keys, invalid times, unknown symbols, duplicates and unsupported zones", () => {
    expect(parseWatch(watch)).toEqual(watch);
    expect(symbols.length).toBe(20);
    expect(new Set(Object.values(COINS)).size).toBe(20);
    for (const patch of [
        {coins: []},
        {coins: ["BTC", "BTC"]},
        {coins: ["__proto__"]},
        {coins: symbols.slice(0, 9)},
        {coins: ["btc"]},
        {alerts: 1},
        {daily: "true"},
        {threshold: 0},
        {threshold: 0.12},
        {threshold: 101},
        {threshold: Infinity},
        {threshold: "5"},
        {zone: "Moon/Tycho"},
        {time: "8:00"},
        {time: "24:00"},
        {time: "23:60"},
        {period: "month"},
        {period: "close", coins: ["LTC"]},
        {news: "investment"},
        {owner},
    ])
        expect(parseWatch({...watch, ...patch})).toBeNull();
    expect(parseWatch({...watch, coins: symbols.slice(0, 8), threshold: 0.1, zone: "Australia/Brisbane"})).not.toBeNull();
});

test("personal shortcuts preserve the tab in either language without hijacking shopping or address reads", () => {
    for (const section of ["overview", "watch", "inbox", "flows"] as const) expect(briefingView(viewLink(section))).toBe(section);
    for (const bad of ["#inbox", "#briefing/watch/foo", "#briefing?coin=BTC"]) expect(briefingView(bad)).toBeUndefined();
    for (const text of [
        "관심 코인 등록",
        "급등락 알림",
        "매일 브리핑",
        "daily crypto briefing",
        "my watchlist",
        "ETH price alerts",
    ])
        expect(personalTopic(text)).toBe("watch");
    expect(personalTopic("내 알림함")).toBe("inbox");
    expect(personalTopic("온체인 자금 이동 분석")).toBe("flows");
    for (const text of ["시세 알림 상품 추천", "buy a watchlist", owner + " 자금 이동", "거래소 시세"])
        expect(personalTopic(text)).toBeUndefined();
});

test("one twenty-asset quote batch isolates missing, duplicate and mislabeled pairs", () => {
    const data = ticker(now);
    expect(Object.keys(quotes(data, now)!.coins)).toEqual(symbols);
    data.data.push(data.data[0]!);
    data.data[1]!.symbol = "SOL";
    const parsed = quotes(data, now)!;
    expect(Object.keys(parsed.coins)).toHaveLength(18);
    expect(parsed.coins.BTC).toBeUndefined();
    expect(parsed.coins.ETH).toBeUndefined();
    expect(parsed.coins.SOL?.usd).toBe(100);
});

test("civil schedules follow zone offsets, daylight transitions, and one delivery per local day", () => {
    const morning = {...watch, daily: true, zone: "Asia/Seoul"};
    expect(nextDaily(watch, now, null)).toBeNull();
    expect(nextDaily(morning, now, null)).toBe(Date.parse("2026-12-14T23:00:00Z"));
    expect(localDay(now, "Australia/Brisbane")).toBe("2026-12-14");
    expect(nextDaily({...morning, zone: "UTC"}, now - 1, "2026-12-14")).toBe(now + 86400000);
    const ny = {...morning, zone: "America/New_York"};
    expect(nextDaily(ny, Date.parse("2026-03-07T13:00:00Z"), null)).toBe(Date.parse("2026-03-08T12:00:00Z"));
    expect(nextDaily(ny, Date.parse("2026-10-31T12:00:00Z"), null)).toBe(Date.parse("2026-11-01T13:00:00Z"));
    const shifted = nextDaily({...ny, time: "02:30"}, Date.parse("2026-03-08T05:00:00Z"), null);
    expect(shifted).toBe(Date.parse("2026-03-08T07:30:00Z"));
    expect(nextDaily({...ny, time: "01:30"}, Date.parse("2026-11-01T05:30:00Z"), "2026-11-01")).toBe(
        Date.parse("2026-11-02T06:30:00Z"),
    );
});

test("reports honor coin selection, source gaps, security filters and headline opt-out", () => {
    const item = {title: "Release", path: "/en/notice", kind: "release" as const, at: now};
    const data = {
        market: {checked: now, value: prices(now, 2)},
        mood: null,
        giwaWeek: null,
        status: null,
        ko: null,
        en: null,
        btc: {checked: now, value: [item]},
        eth: {checked: now, value: [{...item, kind: "security" as const}]},
    };
    const report = (news: Watch["news"]) => dailyReport({...watch, coins: ["BTC", "SOL"], news}, data, now);
    expect(report("all").coins[1]).toEqual({coin: "SOL", quote: null});
    expect(report("all").stories.map((x) => x.key)).toEqual(["btc"]);
    expect(report("security").stories.map((x) => x.key)).toEqual(["eth"]);
    expect(report("off").stories).toEqual([]);
});

test("preferences are sealed, rules replaced atomically, stale edits and stale deletes rejected", async () => {
    using state = marketTestDb();
    const {db, sqlite} = state,
        key = await vault(taskKey);
    expect(await saveWatch(db, key, owner, watch, null, now)).toBe(true);
    const a = await profileFor(db, owner);
    expect(a!.preferences).not.toContain("BTC");
    expect(await saveWatch(db, key, owner, watch, null, now)).toBe(false);
    expect(await saveWatch(db, key, other, watch, a!.rev, now)).toBe(false);
    const edited = {...watch, daily: true, coins: ["ETH" as const], period: "hour" as const, threshold: 2.5};
    expect(await saveWatch(db, key, owner, edited, a!.rev, now)).toBe(true);
    expect(await saveWatch(db, key, owner, watch, a!.rev, now)).toBe(false);
    expect(await deleteWatch(db, owner, a!.rev)).toBe(false);
    expect((await list(state)).profile?.watch).toEqual(edited);
    expect(sqlite.query("SELECT coin,threshold,period FROM market_brief_rules").all()).toEqual([
        {coin: "ETH", threshold: 2.5, period: "hour"},
    ]);
    expect(await list(state, other)).toMatchObject({profile: null, messages: [], unread: 0});
    const revision = (await list(state)).profile!.revision;
    expect(await saveWatch(db, key, owner, defaults("UTC"), revision, now)).toBe(true);
    expect(sqlite.query("SELECT coin FROM market_brief_rules").all()).toHaveLength(0);
    expect((await list(state)).profile?.next).toBeNull();
});

test("concurrent first saves choose one complete revision, with matching rule rows", async () => {
    using state = marketTestDb();
    const key = await vault(taskKey);
    const results = await Promise.all([watch, {...watch, threshold: 12}].map((w) => saveWatch(state.db, key, owner, w, null, now)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(state.sqlite.query("SELECT threshold FROM market_brief_rules").get()).toEqual({
        threshold: (await list(state)).profile!.watch.threshold,
    });
});

test("threshold bands include exact arrival, exclude an already reached edge and reset on stale observations", () => {
    expect(crossings(prices(now, 2), prices(now + 1, 5))).toMatchObject([{low: 2, high: 5, change: {period: "day", change: 5}}]);
    expect(crossings(prices(now, 5), prices(now + 1, 5))).toHaveLength(0);
    expect(crossings(prices(now, 6), prices(now + 1, -5))).toMatchObject([{low: 0, high: 5, change: {change: -5}}]);
    expect(crossings(prices(now, 2), prices(now + 31 * minute, 7))).toHaveLength(0);
    expect(crossings(prices(now, 2), prices(now - 1, 7))).toHaveLength(0);
    expect(crossings({at: now, coins: {}}, prices(now + 1, 8))).toHaveLength(0);
});

test("unidentified baselines, disputed prices and repeated trade times cannot trigger or seed a crossing", async () => {
    using state = marketTestDb();
    const {db} = state;
    await saveWatch(db, await vault(taskKey), owner, watch, null, now - 2);
    state.sqlite
        .query("INSERT INTO market_brief_baseline(id,source_at,quotes) VALUES(1,?,?)")
        .run(now - 1, JSON.stringify(prices(now - 1, 1).coins));
    await recordPrices(db, prices(now, 6), now);
    expect((await list(state)).unread).toBe(0);
    const conflict = prices(now, 2);
    conflict.coins.BTC!.check = {status: "diverged", at: now, block: 33, gap: 5};
    const next = prices(now + minute, 6);
    expect(crossings(conflict, next)).toHaveLength(0);
    next.coins.BTC!.check = conflict.coins.BTC!.check;
    expect(crossings(prices(now, 0), next)).toHaveLength(0);
    const replay = prices(now + minute, 7);
    replay.coins.BTC!.at = now;
    expect(crossings(prices(now, 1), replay)).toHaveLength(0);
});

const upbit = (at: number, close: number) => ({at, coins: {BTC: {at, krw: 60_000_000, close}}});

test("the 09:00 KST reset, reused trades and pre-subscription trades do not count as KRW threshold events", async () => {
    const midnight = Date.parse("2026-12-14T00:00:00Z");
    expect(closeCrossings(upbit(midnight - 1, 1), upbit(midnight, 9))).toEqual([]);
    expect(closeCrossings(upbit(now, 0), {...upbit(now, -9), at: now + minute})).toEqual([]);
    using state = marketTestDb();
    const {db} = state;
    await saveWatch(db, await vault(taskKey), owner, {...watch, period: "close"}, null, now);
    await recordPrices(db, undefined, now, {...upbit(now - minute, 3), at: now});
    await recordPrices(db, undefined, now + minute, upbit(now + minute, 7));
    expect((await list(state)).unread).toBe(0);
    await recordPrices(db, undefined, now + 2 * minute, upbit(now + 2 * minute, -5));
    expect((await list(state)).messages[0]?.content).toEqual({
        source: "Upbit",
        period: "close",
        kind: "swing",
        at: now + 2 * minute,
        coin: "BTC",
        krw: 60_000_000,
        change: -5,
        threshold: 5,
    });
});

test("identical symbols in KRW and USD have independent prices, rules, reporting and deduplication", async () => {
    using state = marketTestDb();
    const {db} = state,
        key = await vault(taskKey);
    const krw: Watch = {...watch, period: "close"};
    expect(parseWatch(krw)).toEqual(krw);
    await saveWatch(db, key, owner, krw, null, now);
    await saveWatch(db, key, other, watch, null, now);
    await recordPrices(db, prices(now, 1), now, upbit(now, 1));
    const at = now + 5 * minute;
    await recordPrices(db, prices(at, 2), at, upbit(at, -5));
    await recordPrices(db, prices(at, 2), at, upbit(at, -5));
    expect((await list(state)).unread).toBe(1);
    expect((await list(state, other)).unread).toBe(0);
    const later = at + 5 * minute;
    await recordPrices(db, prices(later, 8), later, upbit(later, -6));
    expect((await list(state)).unread).toBe(1);
    expect((await list(state, other)).messages[0]!.content).toMatchObject({source: "CoinMarketCap", period: "day", change: 8});
    const data = {
        market: {checked: at, value: prices(at, 2)},
        upbit: {checked: at, value: upbit(at, -5)},
        mood: null,
        giwaWeek: null,
        status: null,
        ko: null,
        en: null,
        btc: null,
        eth: null,
    };
    expect(dailyReport(krw, data, now).coins[0]?.quote).toBeNull(); // The observation is still in the future.
    const report = dailyReport(krw, data, at);
    expect(report.source).toBe("Upbit");
    expect(report.coins[0]?.quote).toEqual({at, krw: 60_000_000, close: -5});
    expect(dailyReport(krw, {...data, upbit: null}, at).coins[0]?.quote).toBeNull();
    expect(dailyReport(watch, data, at).coins[0]?.quote).toMatchObject({day: 2, usd: 100});
});

test("a short gap in either feed preserves its own baseline without comparing across a long outage", async () => {
    for (const krw of [true, false]) {
        using state = marketTestDb();
        const {db} = state;
        await saveWatch(db, await vault(taskKey), owner, {...watch, period: krw ? "close" : "day"}, null, now);
        await recordPrices(db, prices(now, 4), now, upbit(now, 4));
        const gap = now + 5 * minute;
        await recordPrices(db, krw ? prices(gap, 9) : undefined, gap, krw ? undefined : upbit(gap, 9));
        expect((await list(state)).unread).toBe(0);
        const back = now + 10 * minute;
        await recordPrices(db, prices(back, 6), back, upbit(back, 6));
        expect((await list(state)).messages.map((m) => m.content)).toMatchObject([
            {source: krw ? "Upbit" : "CoinMarketCap", at: back, change: 6},
        ]);
        const late = back + 31 * minute;
        await recordPrices(db, prices(late, -8), late, upbit(late, -8));
        expect((await list(state)).unread).toBe(1);
    }
});

test("an omitted or regressed coin never clears a recent baseline or becomes an alert itself", async () => {
    using state = marketTestDb();
    const {db} = state;
    await saveWatch(db, await vault(taskKey), owner, watch, null, now - 1);
    await recordPrices(db, prices(now, 4), now);
    const partial = prices(now + 5 * minute, 9);
    partial.coins = {ETH: partial.coins.BTC};
    await recordPrices(db, partial, partial.at);
    const delayed = prices(now + 10 * minute, 9);
    delayed.coins.BTC!.at = now - 1;
    await recordPrices(db, delayed, delayed.at);
    expect((await list(state)).unread).toBe(0);
    await recordPrices(db, prices(now + 15 * minute, 6), now + 15 * minute);
    expect((await list(state)).messages.map((m) => m.content)).toMatchObject([{coin: "BTC", change: 6}]);
});

test("simultaneous providers advance independently even when their publication clocks differ", async () => {
    using state = marketTestDb();
    const {db} = state,
        key = await vault(taskKey);
    await saveWatch(db, key, owner, watch, null, now - 1);
    await saveWatch(db, key, other, {...watch, period: "close"}, null, now - 1);
    await Promise.all([recordPrices(db, prices(now, 4), now), recordPrices(db, undefined, now, upbit(now, 4))]);
    const at = now + 5 * minute;
    await recordPrices(db, prices(now - 1, 1), at, upbit(at, 6));
    await recordPrices(db, prices(at - 1, 6), at, upbit(now + 1, 1));
    await recordPrices(db, prices(at + 1, 7), at, upbit(at + 1, 7));
    expect((await list(state, owner)).messages.map((m) => m.content)).toMatchObject([{source: "CoinMarketCap", at: at - 1}]);
    expect((await list(state, other)).messages.map((m) => m.content)).toMatchObject([{source: "Upbit", at}]);
});

test("a repeated, reordered or sustained market move cannot emit duplicate inbox alerts", async () => {
    using state = marketTestDb();
    const {db} = state,
        key = await vault(taskKey);
    await saveWatch(db, key, owner, watch, null, now);
    await saveWatch(db, key, other, {...watch, period: "hour"}, null, now);
    let at = now;
    for (const day of [4, 5, 5, 6, 4, 5, -6]) {
        const point = prices(at, day);
        await Promise.all([recordPrices(db, point, at), recordPrices(db, point, at)]);
        await recordPrices(db, prices(at - 1, 0), at);
        at += 5 * minute;
    }
    const page = await list(state, owner, at);
    expect(page.unread).toBe(3);
    expect(page.messages.map((m) => m.content)).toMatchObject(
        [-6, 5, 5].map((change) => ({kind: "swing", change, threshold: 5, period: "day", coin: "BTC"})),
    );
    expect((await list(state, other, at)).messages).toHaveLength(0);
    await markRead(db, other, page.messages[0]!.id);
    expect((await list(state, other, at)).seen).toBe(0);
    await markRead(db, owner, page.messages[0]!.id);
    await markRead(db, owner, page.messages[2]!.id);
    expect((await list(state, owner, at)).unread).toBe(0);
    expect(await deleteWatch(db, owner, page.profile!.revision)).toBe(true);
    expect(state.sqlite.query("SELECT * FROM market_brief_messages").all()).toEqual([]);
    expect((await list(state, other, at)).profile).not.toBeNull();
});
test("newly activated rules wait for their first baseline, and stale or gapped feeds cannot produce retroactive alerts", async () => {
    using state = marketTestDb();
    const {db} = state;
    await recordPrices(db, prices(now, 0), now);
    await saveWatch(db, await vault(taskKey), owner, watch, null, now + 1);
    await recordPrices(db, prices(now + minute, 6), now + minute);
    await recordPrices(db, prices(now + 2 * minute, 0), now + 20 * minute);
    await recordPrices(db, prices(now + 2 * minute, -5), now + 35 * minute);
    await recordPrices(db, prices(now + 40 * minute, -5), now + 40 * minute);
    expect((await list(state)).messages).toEqual([]);
    await recordPrices(db, prices(now + 45 * minute, 6), now + 45 * minute);
    expect((await list(state)).unread).toBe(1);
});

test("cursor pagination, unread counts and retention never leak messages into another account", async () => {
    using state = marketTestDb();
    const key = await vault(taskKey);
    await saveWatch(state.db, key, owner, watch, null, now);
    const id = (await profileFor(state.db, owner))!.id;
    for (let i = 0; i < 17; i++)
        state.sqlite
            .query("INSERT INTO market_brief_messages(profile,event,created,content) VALUES(?,?,?,?)")
            .run(id, "e" + i, i === 0 ? now - RETENTION - 1 : now, "{}");
    const page = await list(state);
    expect(page).toMatchObject({more: true, unread: 16});
    expect(page.messages).toHaveLength(12);
    const earlier = await readInbox(state.db, key, owner, now, page.messages.at(-1)!.id);
    expect(earlier.more).toBe(false);
    expect(earlier.messages).toHaveLength(4);
    expect(new Set([...page.messages, ...earlier.messages].map((r) => r.id)).size).toBe(16);
    await markRead(state.db, owner, page.messages[1]!.id);
    expect((await list(state)).unread).toBe(1);
    expect((await list(state, other)).unread).toBe(0);
    await scheduleBriefings({...state, taskKey, jobs: {send: async () => {}}}, now + 27 * minute);
    expect(state.sqlite.query("SELECT count(*) AS n FROM market_brief_messages").get()).toEqual({n: 16});
});

const token = "a".repeat(64);
function watchCaller(
    state: ReturnType<typeof marketTestDb>,
    access: Partial<MarketplaceApiDependencies>,
    site = MARKETPLACE_ORIGIN,
    cookie = token,
) {
    return (body: unknown, wallet = owner, origin = site) =>
        marketplaceApi(
            new Request(site + "/api/marketplace/watch", {
                method: "POST",
                body: JSON.stringify(body),
                headers: {
                    "X-Mapae-Wallet": wallet,
                    "CF-Connecting-IP": "203.0.113.1",
                    Origin: origin,
                    Cookie: MARKET_SITE.sessionCookie + "=" + cookie,
                    "Content-Type": "application/json",
                },
            }),
            {db: state.db, repo: state.repo, taskKey, now, ...access},
        );
}

test("wallet and passkey sessions can only manage their own profile on the same origin", async () => {
    using state = marketTestDb();
    const call = watchCaller(state, {cmcKey: "test-cmc"});
    const save = {action: "save", revision: null, watch};
    expect((await call(save)).status).toBe(401);
    await state.repo.session(await tokenHash(token), {owner, origin: MARKETPLACE_ORIGIN + "/passkey", expires_at: now + 10000});
    expect((await call(save, other)).status).toBe(401);
    expect((await call(save, owner, "https://elsewhere.invalid")).status).toBe(403);
    expect((await call({...save, watch: {...watch, threshold: 0}})).status).toBe(400);
    expect((await call({...save, watch: {...watch, period: "close"}})).status).toBe(400);
    expect((await call({action: "list", before: -1})).status).toBe(400);
    expect((await call({action: "read", through: "1"})).status).toBe(400);
    const result = (await (await call(save)).json()) as Inbox;
    expect(result.profile!.watch).toEqual(watch);
    expect((await call(save)).status).toBe(409);
    const revision = result.profile!.revision;
    expect((await call({action: "enable-push", revision, subscription: {}, locale: "en"})).status).toBe(400);
    expect((await call({action: "delete", revision})).status).toBe(200);
    expect(await (await call({action: "list"})).json()).toEqual({messages: [], more: false, profile: null, seen: 0, unread: 0});
    expect((await call({action: "delete", revision})).status).toBe(409);
});

test("CoinMarketCap alerts require a server key even on loopback, while saving a plain watchlist and disabling alerts still work", async () => {
    using state = marketTestDb();
    await state.repo.session(await tokenHash(token), {owner, origin: MARKETPLACE_ORIGIN + "/passkey", expires_at: now + 10000});
    const access: Partial<MarketplaceApiDependencies> = {development: true};
    const call = watchCaller(state, access);
    const save = {action: "save", revision: null, watch};
    for (const period of ["hour", "day"]) {
        const disabled = await call({...save, watch: {...watch, period}});
        expect(disabled.status).toBe(503);
        expect(await disabled.json()).toMatchObject({error: {code: "usd_alerts_unavailable"}});
    }
    expect((await list(state)).profile).toBeNull();
    const origin = "http://127.0.0.1:3000",
        localToken = "b".repeat(64);
    await state.repo.session(await tokenHash(localToken), {owner, origin: origin + "/passkey", expires_at: now + 10000});
    const local = watchCaller(state, access, origin, localToken);
    expect((await local(save)).status).toBe(503);
    access.cmcKey = "test-cmc";
    const result = await (await local(save)).json<Inbox>();
    expect(result.profile!.watch).toEqual(watch);
    const revision = result.profile!.revision;
    access.cmcKey = "  ";
    expect((await call({...save, revision})).status).toBe(503);
    expect((await list(state)).profile?.revision).toBe(revision);
    expect((await call({...save, revision, watch: {...watch, alerts: false}})).status).toBe(200);
    expect(state.sqlite.query("SELECT * FROM market_brief_rules").all()).toEqual([]);
});

function scheduled(state: ReturnType<typeof marketTestDb>) {
    const jobs: (string | number)[] = [],
        urls: string[] = [];
    const deps: MarketplaceApiDependencies = {
        db: state.db,
        repo: state.repo,
        taskKey,
        cmcKey: "test-cmc",
        jobs: {send: async (message) => jobs.push(message)},
        now,
        fetcher: async (url) => {
            urls.push(url);
            return url.includes("/cryptocurrency/quotes/latest")
                ? Response.json(ticker(deps.now!, deps.now === now ? 2 : 7))
                : new Response(null, {status: 503});
        },
    };
    return {deps, jobs, urls};
}

test("idle scheduling avoids publisher calls and only active rules fetch one shared quote batch every five minutes", async () => {
    using state = marketTestDb();
    const {deps, jobs, urls} = scheduled(state);
    await scheduleBriefings(deps, now);
    expect(jobs).toEqual([]);
    for (const account of [owner, other]) await saveWatch(state.db, await vault(taskKey), account, watch, null, now - 1);
    await scheduleBriefings(deps, now - 1);
    expect(jobs).toEqual([]);
    for (const at of [now, now + 5 * minute]) {
        deps.now = at;
        await scheduleBriefings(deps, at);
        const queued = jobs.shift();
        expect(queued).toBe("brief:publish:" + at);
        await runBriefing(deps, String(queued));
    }
    expect(urls).toHaveLength(4);
    expect(urls.filter((u) => u.includes(Object.values(COINS).join(",")))).toHaveLength(2);
    expect(urls.filter((u) => new URL(u).host === "mainnet.optimism.io")).toHaveLength(2);
    expect(urls.join("")).not.toContain(owner);
    for (const account of [owner, other])
        expect((await list(state, account)).messages[0]?.content).toMatchObject({kind: "swing", coin: "BTC", change: 7});
});

test("a KRW daily report and threshold alert share the approved Upbit feed even without global credentials", async () => {
    using state = marketTestDb();
    const {deps, jobs, urls} = scheduled(state);
    deps.cmcKey = undefined;
    deps.upbitDisplay = true;
    deps.fetcher = async (target) => {
        urls.push(target);
        const at = deps.now!;
        const move = at === now ? 2 : 5;
        return target.startsWith("https://api.upbit.com/")
            ? Response.json([
                  {
                      market: "KRW-BTC",
                      trade_timestamp: at,
                      timestamp: at,
                      trade_date: "20261214",
                      trade_price: 100 + move,
                      prev_closing_price: 100,
                      signed_change_rate: move / 100,
                  },
              ])
            : new Response(null, {status: 503});
    };
    await saveWatch(state.db, await vault(taskKey), owner, {...watch, period: "close", daily: true}, null, now - 10);
    for (const at of [now, now + 5 * minute]) {
        deps.now = at;
        await scheduleBriefings(deps, at);
        const job = String(jobs.shift());
        await runBriefing(deps, job);
        await runBriefing(deps, job);
    }
    const messages = (await list(state)).messages;
    expect(messages).toHaveLength(2);
    expect(messages[1]!.content).toMatchObject({
        kind: "daily",
        source: "Upbit",
        coins: [{coin: "BTC", quote: {krw: 102, close: 2}}],
    });
    expect(messages[0]!.content).toMatchObject({kind: "swing", source: "Upbit", coin: "BTC", change: 5, krw: 105});
    expect(urls.filter((s) => s.startsWith("https://api.upbit.com/"))).toHaveLength(2);
    expect(urls.some((s) => /coinmarketcap|optimism/.test(s))).toBe(false);
});

test("duplicate queue messages publish one local day, advance the schedule and stop after cancellation", async () => {
    using state = marketTestDb();
    const {deps, jobs, urls} = scheduled(state);
    const key = await vault(taskKey);
    await saveWatch(state.db, key, owner, {...watch, daily: true, alerts: false}, null, now - 1);
    await scheduleBriefings(deps, now);
    const job = String(jobs.shift());
    await runBriefing(deps, job);
    await runBriefing(deps, job);
    expect(urls).toHaveLength(12);
    const page = await list(state);
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0]?.content).toMatchObject({
        kind: "daily",
        date: "2026-12-14",
        coins: [{coin: "BTC", quote: {day: 2}}],
        giwaWeek: null,
        status: null,
    });
    expect(page.profile!.next).toBe(now + 86400000);
    await saveWatch(state.db, key, owner, {...watch, alerts: false, daily: true, time: "09:00"}, page.profile!.revision, now + 60);
    const next = (await list(state)).profile!;
    expect(next.next).toBe(now + 86400000 + 60 * minute);
    await scheduleBriefings(deps, next.next!);
    expect(jobs).toHaveLength(1);
    await deleteWatch(state.db, owner, next.revision);
    deps.now = next.next!;
    await runBriefing(deps, String(jobs.shift()));
    expect(urls).toHaveLength(12);
    expect((await list(state)).messages).toEqual([]);
});

test("a missed day is skipped before today's delivery time, and a full source outage keeps today's report due", async () => {
    using state = marketTestDb();
    const {deps} = scheduled(state);
    await saveWatch(state.db, await vault(taskKey), owner, {...watch, daily: true, alerts: false}, null, now - 86400000 - 1);
    deps.now = now - minute;
    await runBriefing(deps, "brief:publish:" + deps.now);
    expect(await list(state)).toMatchObject({profile: {next: now}, messages: []});
    deps.now = now;
    await runBriefing({...deps, fetcher: async () => new Response(null, {status: 500})}, "brief:publish:" + now);
    expect(await list(state)).toMatchObject({profile: {next: now}, messages: []});
    await runBriefing({...deps, fetcher: async url => url.includes("docs.giwa.io")
        ? new Response("# Chain upgrade\n\n> Notice date: December 12, 2026\n\n")
        : new Response(null, {status: 503})}, "brief:publish:" + now);
    expect(await list(state)).toMatchObject({profile: {next: now}, messages: []});
    await runBriefing(deps, "brief:publish:" + now);
    expect((await list(state)).messages).toEqual([]);
    deps.now = now + 5 * minute;
    await runBriefing(deps, "brief:publish:" + deps.now);
    expect((await list(state, owner, deps.now)).messages[0]?.content).toMatchObject({date: "2026-12-14"});
});

test("foreign queue messages and future clocks fail closed, delayed messages do not hit publishers", async () => {
    using state = marketTestDb();
    const {deps, urls} = scheduled(state);
    await saveWatch(state.db, await vault(taskKey), owner, watch, null, now);
    await expect(runBriefing(deps, "brief:publish:" + String(now + 1))).rejects.toThrow("invalid_briefing_message");
    await expect(runBriefing(deps, "brief:https://wrong.invalid")).rejects.toThrow("invalid_briefing_message");
    await runBriefing(deps, "brief:publish:" + String(now - 20 * minute));
    expect(urls).toEqual([]);
});
test("a busy delivery slot drains in bounded batches and gives each profile exactly one report", async () => {
    using state = marketTestDb();
    const {deps, jobs} = scheduled(state),
        key = await vault(taskKey);
    for (let i = 0; i < 23; i++) await saveWatch(state.db, key, String(i), {...watch, daily: true, alerts: false}, null, now - 1);
    await scheduleBriefings(deps, now);
    for (const count of [10, 20, 23]) {
        expect(jobs).toHaveLength(1);
        await runBriefing(deps, String(jobs.shift()));
        expect(state.sqlite.query("SELECT count(*) AS n FROM market_brief_messages").get()).toEqual({n: count});
    }
    expect(jobs).toEqual([]);
    expect(state.sqlite.query("SELECT count(DISTINCT profile) AS n FROM market_brief_messages").get()).toEqual({n: 23});
});

test("idle, threshold, delivery and retention lookups use the marketplace indexes", () => {
    using state = marketTestDb();
    for (const [sql, index] of [
        [
            "SELECT id FROM market_brief_profiles WHERE next_daily IS NOT NULL AND next_daily<123 ORDER BY next_daily LIMIT 11",
            "market_brief_due",
        ],
        [
            "SELECT profile FROM market_brief_rules WHERE coin='BTC' AND period='day' AND threshold>1 AND threshold<=2",
            "market_brief_threshold",
        ],
        [
            "SELECT id FROM market_brief_messages WHERE push_at IS NOT NULL AND push_at<=10 ORDER BY push_at LIMIT 7",
            "market_brief_delivery",
        ],
        ["SELECT id FROM market_brief_messages WHERE profile='a' AND id<123 ORDER BY id DESC LIMIT 13", "market_brief_inbox"],
        ["SELECT id FROM market_brief_messages WHERE created<100 ORDER BY created LIMIT 500", "market_brief_expiry"],
    ] as const)
        expect(JSON.stringify(state.sqlite.query("EXPLAIN QUERY PLAN " + sql).all())).toContain(index);
});

test("MAPAE watch rules use distinct instruments and never fire from CMC or Upbit observations", async () => {
    using state = marketTestDb();
    await state.repo.session(await tokenHash(token), {owner, origin: MARKETPLACE_ORIGIN + "/passkey", expires_at: now + 10000});
    const rule = {...watch, period: "mapae1h" as const};
    const save = {action: "save", revision: null, watch: rule};
    expect((await watchCaller(state, {cmcKey: "other"})(save)).status).toBe(400);
    expect((await watchCaller(state, {upbitDisplay: true})(save)).status).toBe(400);
    expect((await watchCaller(state, {})(save)).status).toBe(200);
    expect((await list(state)).profile?.watch).toEqual(rule);
    expect(state.sqlite.query("SELECT coin,period FROM market_brief_rules").all()).toEqual([{coin: "MAPAE-BTC", period: "hour"}]);
    const sample = (at: number, hour: number) => ({at, block: 123, coins: {BTC: {at, hour, day: 8, usd: 100}}});
    for (const [i, hour] of [1, 2, 5, 6, -5].entries()) {
        const at = now + i * 5 * minute;
        const value = sample(at, hour);
        await recordPrices(state.db, prices(at, 10 * i, 10 * i), at, upbit(at, 10 * i), value);
        await recordPrices(state.db, undefined, at, undefined, value);
    }
    expect((await list(state)).messages.map((m) => m.content)).toMatchObject([
        {source: "MAPAE", coin: "BTC", period: "hour", block: 123, change: -5, threshold: 5},
        {source: "MAPAE", coin: "BTC", period: "hour", block: 123, change: 5, threshold: 5},
    ]);
});

test("MAPAE alert baselines do not span gaps, delayed rounds or missing comparisons", async () => {
    using state = marketTestDb();
    await saveWatch(state.db, await vault(taskKey), owner, {...watch, period: "mapae24h"}, null, now);
    const record = (minuteOffset: number, day: number | null, lag = 0) => {
        const at = now + minuteOffset * minute;
        return recordPrices(state.db, undefined, at, undefined, {
            at,
            block: minuteOffset + 10,
            coins: {BTC: {at: at - lag * minute, usd: 100, hour: 0, day}},
        });
    };
    await record(0, 1);
    await record(10, 6); // Missed one observation. Do not interpolate the threshold crossing.
    await record(35, -6);
    await record(40, -6, 16);
    await record(45, 5);
    await record(50, null);
    await record(55, -5);
    expect((await list(state)).unread).toBe(0);
    await record(60, 5);
    expect((await list(state)).messages[0]?.content).toMatchObject({period: "day", source: "MAPAE", change: 5, block: 70});
});
