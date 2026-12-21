import {expect, test} from "bun:test";
import {MARKETPLACE_ORIGIN, marketplaceApi} from "../api";
import {marketTestDb} from "../market-test-db";
import {briefing, type Briefing} from "./api";
import {giwaNotice, giwaStatus, headlines} from "./sources";
import {quotes, history, sentiment} from "./coinmarketcap";
import {marketMetrics} from "./metrics";
import {briefingTopic, priceCurrency, quoteCoins} from "./topics";

const now = Date.parse("2026-12-13T12:00:00Z"),
    day = 86_400_000;
const url = new URL("/api/marketplace/briefing", MARKETPLACE_ORIGIN);
const utc = (time: number) => new Date(time).toISOString();
const status = {timestamp: utc(now), error_code: 0};
const usd = {id: 2781, symbol: "USD", last_updated: utc(now), price: 1234.5678, percent_change_1h: 0.1, percent_change_24h: -0.25};
const ether = {id: 1027, symbol: "ETH", quote: [usd]};
const ticker = {
    status,
    data: [ether, {id: 1, symbol: "BTC", quote: [{...usd, price: 12345.67, percent_change_1h: 0.2, percent_change_24h: 1.75}]}],
};
const index = {status, data: {value: 52, value_classification: "Neutral", update_time: utc(now)}};
const summary = {page: {url: "https://status.giwa.io"}, status: {indicator: "none"}, incidents: [], scheduled_maintenances: []};
const days = Array.from({length: 7}, (_, i) => ({
    timestamp: String((now - day / 2 - i * day) / 1000),
    value: 52 - i,
    value_classification: "Neutral",
}));
const entry = (title: string, path: string, category = "") =>
    "<item><title>" +
    title +
    "</title><pubDate>Sat, 12 Dec 2026 00:00:00 GMT</pubDate><guid>" +
    path +
    "</guid><category>" +
    category +
    "</category></item>";
const bitcoin = "https://bitcoincore.org/en/2026/12/12/";
const btc = entry("Bitcoin Core 31.3 released", bitcoin + "release-31.3/");
const eth = entry("<![CDATA[Protocol & updates]]>", "https://blog.ethereum.org/en/2026/12/12/update", "Protocol Announcements");
const notice = "# Chain upgrade\n\n> Notice date: December 12, 2026\n\n";

test("English and Korean public data requests bypass the catalog without intercepting purchases or wallet actions", () => {
    expect(briefingTopic("오늘 블록체인 이슈 알려 줘")).toBe("overview");
    expect(briefingTopic("Crypto news")).toBe("overview");
    expect(briefingTopic("블록체인 보안 이슈")).toBe("security");
    expect(briefingTopic("Bitcoin news API")).toBeUndefined();
    expect(briefingTopic("기와 공지랑 장애 이력")).toBe("giwa");
    expect(briefingTopic("GIWA network outage")).toBe("giwa");
    expect(briefingTopic("ETH ecosystem updates")).toBe("eth");
    expect(briefingTopic("비트코인 뉴스")).toBe("btc");
    expect(briefingTopic("BTC/ETH 가격은?")).toBe("market");
    expect(briefingTopic("업비트 시세 보여줘")).toBe("market");
    for (const query of [
        "업비트 코인동향",
        "원화마켓 거래대금 Top 3",
        "업비트 BTC 7일 등락률",
        "Upbit trends",
        "KRW gainers",
        "Upbit market breadth",
    ])
        expect(briefingTopic(query)).toBe("trends");
    for (const query of [
        "업비트 거래대금 순위 API 구매",
        "업비트 급등 종목 추천",
        "Upbit rankings for my wallet",
        "buy Upbit gainers",
        "글로벌 거래대금 순위",
    ])
        expect(briefingTopic(query)).not.toBe("trends");
    expect(briefingTopic("원화로 비트코인")).toBe("market");
    expect(briefingTopic("BTC USD")).toBe("market");
    expect(priceCurrency("업비트 이더리움 얼마야?")).toBe("KRW");
    expect(priceCurrency("BTC price in USD")).toBe("USD");
    expect(briefingTopic("업비트에서 이더리움 매수")).toBeUndefined();
    expect(briefingTopic("솔라나 시세")).toBe("market");
    expect(briefingTopic("SOL and AVAX prices")).toBe("market");
    expect(quoteCoins("솔라나・XRP・DOGE 가격")).toEqual(["XRP", "SOL", "DOGE"]);
    expect(quoteCoins("Bitcoin Cash 시세")).toEqual(["BCH"]);
    expect(quoteCoins("ETH ETH 비트코인과 이더리움")).toEqual(["BTC", "ETH"]);
    expect(briefingTopic("markets near me")).toBeUndefined();
    expect(briefingTopic("공포 탐욕 지수")).toBe("market");
    for (const text of [
        "GIWA 가스비",
        "GIWA 현황",
        "비트코인 시세 상품 추천",
        "블록체인 뉴스 번역",
        "Buy ETH news",
        "Ethereum wallet news",
        "news about methodology",
        "GIWA 잔액 0x12345678",
        "coffee under 1 USDC",
    ]) {
        expect(briefingTopic(text)).toBeUndefined();
    }
});

test("CoinMarketCap V3 validates each identifier, USD currency, quote timestamp and numeric field", () => {
    expect(quotes(ticker, now)).toMatchObject({
        at: now,
        coins: {BTC: {at: now, usd: 12345.67, day: 1.75, hour: 0.2}, ETH: {usd: 1234.5678, day: -0.25, hour: 0.1}},
    });
    const small = {id: 5994, symbol: "SHIB", quote: [{...usd, price: 3.25e-6}]};
    expect(quotes({...ticker, data: [small]}, now)?.coins.SHIB?.usd).toBe(3.25e-6);
    expect(quotes(ticker, now + 16 * 60_000)).toBeNull();
    expect(quotes(ticker, now - 120_000)).toBeNull();
    expect(quotes({...ticker, status: {...status, error_code: 429}}, now)).toBeNull();
    for (const bad of [
        {id: 1},
        {symbol: "BTC"},
        {quote: []},
        {quote: [usd, usd]},
        ...[
            {id: 1},
            {symbol: "USDT"},
            {price: "100"},
            {price: NaN},
            {price: 0},
            {price: Infinity},
            {percent_change_1h: -101},
            {percent_change_24h: null},
            {last_updated: utc(now - day)},
            {last_updated: utc(now + day)},
            {last_updated: "2026-02-30T00:00:00Z"},
        ].map((patch) => ({quote: [{...usd, ...patch}]})),
    ]) {
        expect(quotes({...ticker, data: [{...ether, ...bad}, ticker.data[1]]}, now)?.coins.ETH).toBeUndefined();
    }
});

test("the current CMC index and seven consecutive UTC daily observations are independent", () => {
    expect(sentiment(index, now)).toEqual({at: now, score: 52, label: "Neutral"});
    const extreme = {...index, data: {...index.data, value: 8, value_classification: "Extreme fear"}};
    expect(sentiment(extreme, now)?.label).toBe("Extreme Fear");
    expect(history({status, data: days}, now)).toEqual({through: now - day / 2, week: [46, 47, 48, 49, 50, 51, 52]});
    for (const patch of [
        {value: 101},
        {value: -1},
        {value: "5"},
        {value: 5.5},
        {value_classification: "Buy"},
        {update_time: utc(now - day)},
    ])
        expect(sentiment({...index, data: {...index.data, ...patch}}, now)).toBeNull();
    for (const data of [
        days.slice(1),
        [days[0], ...days.slice(0, 6)],
        [...days].reverse(),
        days.map((d) => ({...d, timestamp: String(Number(d.timestamp) + 1)})),
    ])
        expect(history({status, data}, now)).toBeNull();
});

test("GIWA status rejects missing indicators and never describes an open incident as healthy", () => {
    expect(giwaStatus(summary)?.level).toBe("none");
    expect(
        giwaStatus({...summary, status: {indicator: "minor"}, components: [{name: "Testnet", group: true, status: "operational"}]}),
    ).toMatchObject({level: "minor", network: "operational"});
    for (const value of [{}, {...summary, status: {}}, {...summary, status: {indicator: "green"}}, {...summary, incidents: [{}]}])
        expect(giwaStatus(value)).toBeNull();
    expect(
        giwaStatus({...summary, status: {indicator: "minor"}, incidents: [{name: "RPC delay", url: "https://other.example"}]}),
    ).toEqual({
        level: "minor",
        network: null,
        alerts: ["RPC delay"],
        maintenance: 0,
    });
    expect(giwaStatus({...summary, scheduled_maintenances: [{name: "Next upgrade"}]})?.maintenance).toBe(1);
});

test("notice publication dates come from GIWA's metadata, not retrieval or activation time", () => {
    const at = Date.UTC(2026, 11, 12);
    expect(giwaNotice(notice + "## Later date\nDecember 28, 2026", now)).toEqual({title: "Chain upgrade", at});
    expect(giwaNotice("> index\n\n# 변경 안내\n\n> 공지일자: 2026년 12월 12일\n> 적용일자: 2026년 12월 22일", now)).toEqual({
        title: "변경 안내",
        at,
    });
    expect(giwaNotice("# Missing date", now)).toBeNull();
    expect(giwaNotice("# Date\n> 공지일자: 2026년 2월 30일", now)).toBeNull();
    expect(giwaNotice("# Page Not Found\n> Notice date: January 1, 2029", now)).toBeNull();
});

test("publisher feeds accept dotted Bitcoin release versions and CDATA, deduplicate sources and reject foreign links", async () => {
    const unsafe = [
        bitcoin + "../redirect",
        "https://bitcoincore.org/en/2026/02/30/invalid",
        bitcoin + "read?to=other",
        "https://bitcoincore.org.other.example/en/2026/12/12/update",
        "javascript:alert(1)",
    ];
    const items = await headlines(
        "<rss><channel>" +
            btc +
            btc +
            unsafe.map((s) => entry("Other", s)).join("") +
            eth +
            entry("<![CDATA[<script>]]>", bitcoin + "unsafe") +
            entry("Security notice", bitcoin + "security") +
            "</channel></rss>",
        "btc",
        now,
    );
    expect(items?.map(({path, kind}) => [path, kind])).toEqual([
        ["/en/2026/12/12/release-31.3/", "release"],
        ["/en/2026/12/12/security", "security"],
    ]);
    expect(await headlines("<rss>" + eth + "</rss>", "eth", now)).toEqual([
        {title: "Protocol & updates", at: Date.UTC(2026, 11, 12), path: "/en/2026/12/12/update", kind: "protocol"},
    ]);
    expect(await headlines("<html>Blocked</html>", "eth", now)).toBeNull();
});

test("public briefing is a fixed GET, with no arbitrary target, credentials, prompts or seller requests", async () => {
    using state = marketTestDb();
    const calls: {target: string; init?: RequestInit}[] = [];
    const deps = {
        repo: state.repo,
        db: state.db,
        cmcKey: "test-cmc",
        now,
        serviceToken: "not-for-publishers",
        fetcher: async (target: string, init?: RequestInit) => {
            calls.push({target, init});
            return target.includes("/cryptocurrency/quotes/latest") ? Response.json(ticker) : new Response("", {status: 503});
        },
    };
    const headers = {"CF-Connecting-IP": "192.0.2.10", Cookie: "user=session", Authorization: "Bearer user"};
    for (const req of [
        new Request(url + "?src=foo", {headers}),
        new Request(url, {headers, method: "POST"}),
        new Request(url, {headers: {...headers, Origin: "https://other.example"}}),
    ])
        expect([403, 405]).toContain((await marketplaceApi(req, deps)).status);
    expect(calls).toHaveLength(0);
    const response = await marketplaceApi(new Request(url, {headers}), deps);
    expect(response.status).toBe(200);
    const data = await response.json<Briefing>();
    expect(data.market?.value.coins.ETH?.usd).toBe(1234.5678);
    expect(data.status).toBeNull();
    expect(calls.map((c) => new URL(c.target).hostname).sort()).toEqual([
        "api.github.com",
        "bitcoincore.org",
        "blog.ethereum.org",
        "docs.giwa.io",
        "docs.giwa.io",
        "mainnet.optimism.io",
        ...Array(3).fill("pro-api.coinmarketcap.com"),
        ...Array(3).fill("sepolia-explorer.giwa.io"),
        "status.giwa.io",
    ]);
    for (const {target, init} of calls) {
        expect(init?.redirect).toBe("manual");
        const h = new Headers(init?.headers);
        const cmc = target.startsWith("https://pro-api.coinmarketcap.com/v3/");
        expect(h.get("X-CMC_PRO_API_KEY")).toBe(cmc ? "test-cmc" : null);
        expect(h.has("Authorization") || h.has("Cookie")).toBe(false);
        if (new URL(target).host === "mainnet.optimism.io") {
            expect(JSON.parse(String(init?.body)).method).toBe("eth_call");
        } else expect(init?.body).toBeUndefined();
        expect(JSON.stringify({target, body: init?.body})).not.toContain("test-cmc");
    }
    expect(JSON.stringify(data)).not.toContain("test-cmc");
});

test("status and market quotes refresh separately from slow-moving announcements", async () => {
    using state = marketTestDb();
    const access = {db: state.db, cmcKey: "key"};
    const storage = new Map<string, Response>();
    const cache = {
        match: async (key: Request) => storage.get(key.url)?.clone(),
        put: async (key: Request, result: Response) => {
            storage.set(key.url, result);
        },
    } as unknown as Cache;
    const calls: string[] = [];
    const fetcher = async (url: string) => {
        calls.push(url);
        if (url.includes("/cryptocurrency/quotes/latest")) return Response.json(ticker);
        if (url.includes("status.giwa.io")) return Response.json(summary);
        if (url.includes("fear-and-greed/latest")) return Response.json(index);
        if (url.includes("fear-and-greed/historical")) return Response.json({status, data: days});
        if (url.includes("/stats-service/api/v1/lines/")) {
            const id = new URL(url).pathname.split("/").at(-1);
            return Response.json({info: {id}, chart: Array.from({length: 14}, (_, i) => {
                const date = utc(now - (i + 1) * day).slice(0, 10);
                return {date, date_to: date, value: "42"};
            })});
        }
        if (url.includes("docs.giwa.io")) return new Response(notice);
        if (url.includes("bitcoincore.org")) return new Response(btc);
        return new Response(eth);
    };
    const first = await briefing(url, fetcher, now, access, cache);
    expect(Object.values(first).every(Boolean)).toBe(true);
    expect(await briefing(url, fetcher, now + 60_000, access, cache)).toEqual(first);
    expect(calls.length).toBe(12);
    const refreshed = await briefing(url, fetcher, now + 120_000, access, cache);
    expect(calls.length).toBe(13);
    expect(refreshed.giwaWeek?.checked).toBe(now);
    expect(refreshed.status?.checked).toBe(now + 120_000);
    expect(refreshed.ko?.checked).toBe(now);
    expect(refreshed.market?.checked).toBe(now);
    await briefing(url, fetcher, now + 300_000, access, cache);
    expect(calls.filter((x) => x.includes("/cryptocurrency/"))).toHaveLength(2);
    expect(calls.filter((x) => x.includes("/fear-and-greed/"))).toHaveLength(2);
});

test("malformed, oversized, redirected and unavailable publishers are not republished as healthy or empty news", async () => {
    using state = marketTestDb();
    const response = await marketplaceApi(new Request(url, {headers: {"CF-Connecting-IP": "192.0.2.10"}}), {
        repo: state.repo,
        db: state.db,
        cmcKey: "key",
        now,
        fetcher: async (target) => {
            if (target.includes("status.giwa.io")) return Response.json(summary, {headers: {"Content-Length": "9999999"}});
            if (target.includes("docs.giwa.io")) return new Response(notice + " ".repeat(65536));
            if (target.includes("/cryptocurrency/quotes/latest"))
                return new Response(JSON.stringify(ticker), {status: 302, headers: {Location: "https://other.example"}});
            if (target.includes("/fear-and-greed/")) return new Response("{");
            throw Error("timeout");
        },
    });
    expect(response.status).toBe(503);
});

test("a page, cron and concurrent readers share one quote and one oracle request, including failure slots", async () => {
    using state = marketTestDb();
    const access = {db: state.db, cmcKey: "server-only"};
    const calls: string[] = [];
    let error = false;
    const fetcher = async (target: string) => {
        calls.push(target);
        if (error || target.includes("optimism")) throw Error("unavailable");
        return Response.json(ticker);
    };
    const sample = (at: number) => briefing(url, fetcher, at, access, undefined, "alerts");
    const values = await Promise.all([sample(now), sample(now + 1), sample(now + 2)]);
    expect(calls).toHaveLength(2);
    for (const value of values) {
        expect(value.market?.value.coins.BTC?.check).toEqual({status: "unavailable"});
        expect(value.market?.value).toEqual(values[0].market?.value);
    }
    error = true;
    expect((await sample(now + 300_000)).market).toBeNull();
    error = false;
    expect((await sample(now + 400_000)).market).toBeNull();
    expect(calls).toHaveLength(4);
    expect((await sample(now + 600_000)).market?.value.coins.BTC?.usd).toBe(12345.67);
    expect(calls).toHaveLength(6);
    expect(state.sqlite.query("SELECT metric FROM market_brief_sources").all()).toEqual([{metric: "quotes"}]);
});

test("a temporary CMC limit releases the daily series on Retry-After and only one reader retries", async () => {
    using state = marketTestDb();
    let requests = 0;
    const fetcher = async (target: string) => {
        if (target.includes("/historical")) {
            requests++;
            if (requests === 1) return new Response(null, {status: 429, headers: {"Retry-After": "90"}});
            return Response.json({status, data: days});
        }
        if (target.includes("fear-and-greed/latest")) return Response.json(index);
        return new Response(null, {status: 403});
    };
    const sample = (ms: number) => marketMetrics({db: state.db, cmcKey: "key"}, fetcher, now + ms, "page");
    expect((await sample(0)).mood?.value.week).toEqual([]);
    expect((await sample(89_999)).mood?.value.week).toEqual([]);
    expect(requests).toBe(1);
    const recovered = await Promise.all([sample(90_000), sample(90_001), sample(90_002)]);
    for (const value of recovered) expect(value.mood?.value.week).toEqual([46, 47, 48, 49, 50, 51, 52]);
    expect((await sample(600_000)).mood?.value.week).toHaveLength(7);
    expect(requests).toBe(2);
});

test("Retry-After dates span UTC slots, while failed quote retries are bounded across the day", async () => {
    using state = marketTestDb();
    let requests = 0;
    const fetcher = async (target: string) => {
        if (!target.includes("quotes/latest")) return new Response(null, {status: 503});
        requests++;
        const headers = requests === 1 ? {"Retry-After": new Date(now + 360_000).toUTCString()} : undefined;
        return new Response(null, {status: 429, headers});
    };
    const sample = (minute: number) => marketMetrics({db: state.db, cmcKey: "key"}, fetcher, now + 60_000 * minute, "alerts");
    for (let minute = 0; minute < 6; minute++) expect((await sample(minute)).market).toBeNull();
    expect(requests).toBe(1);
    await sample(6);
    expect(requests).toBe(2);
    for (let minute = 7; minute < 60; minute++) await sample(minute);
    expect(requests).toBe(12 + 2);
    for (const minute of [720, 722]) await sample(minute);
    expect(requests).toBe(16);
});

test("a stalled reader loses its lease and cannot publish over a recovered feed", async () => {
    using state = marketTestDb();
    const waiting = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    const access = {db: state.db, cmcKey: "key"};
    let requests = 0;
    const fetcher = async (target: string) => {
        if (!target.includes("/quotes/latest")) return new Response(null, {status: 503});
        if (++requests === 1) {
            started.resolve();
            return waiting.promise;
        }
        return Response.json(ticker);
    };
    const stalled = marketMetrics(access, fetcher, now, "alerts");
    await started.promise;
    const current = await marketMetrics(access, fetcher, now + 20_000, "alerts");
    expect(current.market?.checked).toBe(now + 20_000);
    waiting.resolve(new Response(null, {status: 429}));
    expect(await stalled).toEqual(current);
    expect(await marketMetrics(access, fetcher, now + 21_000, "alerts")).toEqual(current);
    expect(await marketMetrics({db: state.db, cmcKey: " "}, fetcher, now + 22_000, "alerts")).not.toHaveProperty("market");
    expect(requests).toBe(2);
});

test("an entire UTC day of rate limits stays within the combined CMC retry budget", async () => {
    using state = marketTestDb();
    const hits = {quotes: 0, mood: 0, week: 0};
    const fetcher = async (target: string) => {
        if (target.includes("coinmarketcap.com"))
            hits[target.includes("/quotes/") ? "quotes" : target.includes("historical") ? "week" : "mood"]++;
        return new Response(null, {status: 429});
    };
    const midnight = now - (now % day);
    for (let ms = 0; ms < day; ms += 60_000) await marketMetrics({db: state.db, cmcKey: "key"}, fetcher, midnight + ms, "page");
    expect(hits).toEqual({quotes: 288 + 2, mood: 48 + 2, week: 1 + 12});
});

test("MAPAE is the default even in loopback dev and never contacts unconfigured exchanges", async () => {
    using state = marketTestDb();
    const requests: string[] = [];
    const leaks: string[] = [];
    const deps = {
        repo: state.repo,
        db: state.db,
        now,
        development: true,
        fetcher: async (target: string, init?: RequestInit) => {
            requests.push(target);
            if (new Headers(init?.headers).has("X-CMC_PRO_API_KEY")) leaks.push(target);
            return target.includes("/quotes/latest") ? Response.json(ticker) : new Response("", {status: 503});
        },
    };
    const headers = {"CF-Connecting-IP": "192.0.2.12", Host: "localhost"};
    expect((await marketplaceApi(new Request(url, {headers}), deps)).status).toBe(503);
    const local = new URL(url.pathname, "http://127.0.0.1:3000");
    expect((await marketplaceApi(new Request(local), deps)).status).toBe(503);
    expect(requests.some((v) => /coinmarketcap|upbit/.test(v))).toBe(false);
    expect(requests.filter((v) => v.includes("optimism"))).toHaveLength(1);
    expect(requests.filter((v) => v.includes("ecb.europa.eu"))).toHaveLength(1);
    expect(leaks).toEqual([]);
});

test("if today's UTC history is not available the chart cannot adopt live index data as its last daily close", async () => {
    using state = marketTestDb();
    const access = {db: state.db, cmcKey: "worker"};
    const almostStale = {...usd, last_updated: utc(now - 14 * 60_000)};
    const fetcher = async (target: string) => {
        if (target.includes("fear-and-greed/latest")) return Response.json(index);
        if (target.includes("/quotes/latest"))
            return Response.json({...ticker, data: [{...ether, quote: [almostStale]}, ticker.data[1]]});
        return new Response("", {status: 503});
    };
    const current = await briefing(url, fetcher, now, access);
    expect(current.mood?.value).toMatchObject({score: 52, week: [], through: null});
    expect(current.market?.value.coins.ETH).toBeDefined();
    const cached = await briefing(url, fetcher, now + 90_000, access);
    expect(cached.market?.value.coins.ETH).toBeUndefined();
    expect(cached.market?.value.coins.BTC).toBeDefined();
});
