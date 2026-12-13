import {expect, test} from "bun:test";
import {MARKETPLACE_ORIGIN, marketplaceApi} from "../api";
import {marketTestDb} from "../market-test-db";
import {briefing, type Briefing} from "./api";
import {giwaNotice, giwaStatus, headlines, quotes, sentiment} from "./sources";
import {briefingTopic, quoteCoins} from "./topics";

const now = Date.parse("2026-12-13T12:00:00Z"),
    day = 86_400_000;
const url = new URL("/api/marketplace/briefing", MARKETPLACE_ORIGIN);
const ticker = {
    data: [
        {id: "80", symbol: "ETH", percent_change_1h: "0.1", price_usd: "1234.5678", percent_change_24h: "-0.25"},
        {id: "90", symbol: "BTC", percent_change_1h: "0.2", price_usd: "12345.67", percent_change_24h: "1.75"},
    ],
    meta: {synced_at: new Date(now).toISOString()},
};
const summary = {page: {url: "https://status.giwa.io"}, status: {indicator: "none"}, incidents: [], scheduled_maintenances: []};
const days = Array.from({length: 7}, (_, i) => ({
    timestamp: String((now - i * day) / 1000),
    value: String(52 - i),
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

test("CoinLore pairs use both IDs and symbols, retain signs and require a fresh finite price", () => {
    expect(quotes(ticker, now)).toEqual({
        at: now,
        coins: {BTC: {usd: 12345.67, day: 1.75, hour: 0.2}, ETH: {usd: 1234.5678, day: -0.25, hour: 0.1}},
    });
    const small = {...ticker.data[0], id: "45088", symbol: "SHIB", price_usd: "3.2534190892183e-6"};
    expect(quotes({...ticker, data: [small]}, now)?.coins.SHIB?.usd).toBe(3.2534190892183e-6);
    for (const price_usd of ["3.2e300", "1e-999", "1e", "0x1"]) expect(quotes({...ticker, data: [{...small, price_usd}]}, now)).toBeNull();
    expect(quotes(ticker, now + 16 * 60_000)).toBeNull();
    expect(quotes(ticker, now - 120_000)).toBeNull();
    for (const invalid of [
        {price_usd: "NaN"},
        {price_usd: ""},
        {price_usd: "0"},
        {id: "90"},
        {symbol: "BTC"},
        {percent_change_24h: "-101"},
    ]) {
        expect(quotes({...ticker, data: [{...ticker.data[0], ...invalid}, ticker.data[1]]}, now)?.coins.ETH).toBeUndefined();
    }
});

test("sentiment is a dated index, gaps never represent seven successive days", () => {
    expect(sentiment({data: days}, now)).toEqual({at: now, score: 52, label: "Neutral", week: [46, 47, 48, 49, 50, 51, 52]});
    expect(sentiment({data: [days[0], ...days.slice(2)]}, now)?.week).toEqual([]);
    expect(sentiment({data: days}, now + 3 * day)).toBeNull();
    expect(() => sentiment({data: [{...days[0], value: "101"}]}, now)).toThrow();
    expect(() => sentiment({data: [{...days[0], value_classification: "Buy"}]}, now)).toThrow();
});

test("GIWA status rejects missing indicators and never describes an open incident as healthy", () => {
    expect(giwaStatus(summary)?.level).toBe("none");
    expect(
        giwaStatus({...summary, status: {indicator: "minor"}, components: [{name: "Testnet", group: true, status: "operational"}]}),
    ).toMatchObject({level: "minor", network: "operational"});
    for (const value of [{}, {...summary, status: {}}, {...summary, status: {indicator: "green"}}, {...summary, incidents: [{}]}])
        expect(giwaStatus(value)).toBeNull();
    expect(giwaStatus({...summary, status: {indicator: "minor"}, incidents: [{name: "RPC delay", url: "https://other.example"}]})).toEqual({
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
        now,
        serviceToken: "not-for-publishers",
        fetcher: async (target: string, init?: RequestInit) => {
            calls.push({target, init});
            return target.includes("coinlore.net") ? Response.json(ticker) : new Response("", {status: 503});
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
        "api.alternative.me",
        "api.coinlore.net",
        "bitcoincore.org",
        "blog.ethereum.org",
        "docs.giwa.io",
        "docs.giwa.io",
        "status.giwa.io",
    ]);
    for (const {init} of calls) {
        expect(init?.redirect).toBe("manual");
        expect(init?.headers).toBeUndefined();
        expect(init?.body).toBeUndefined();
    }
});

test("status and market quotes refresh separately from slow-moving announcements", async () => {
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
        if (url.includes("coinlore.net")) return Response.json(ticker);
        if (url.includes("status.giwa.io")) return Response.json(summary);
        if (url.includes("alternative.me")) return Response.json({data: days});
        if (url.includes("docs.giwa.io")) return new Response(notice);
        if (url.includes("bitcoincore.org")) return new Response(btc);
        return new Response(eth);
    };
    const first = await briefing(url, fetcher, now, cache);
    expect(Object.values(first).every(Boolean)).toBe(true);
    expect(await briefing(url, fetcher, now + 60_000, cache)).toEqual(first);
    expect(calls.length).toBe(7);
    const refreshed = await briefing(url, fetcher, now + 120_000, cache);
    expect(calls.length).toBe(9);
    expect(refreshed.status?.checked).toBe(now + 120_000);
    expect(refreshed.ko?.checked).toBe(now);
});

test("malformed, oversized, redirected and unavailable publishers are not republished as healthy or empty news", async () => {
    using state = marketTestDb();
    const response = await marketplaceApi(new Request(url, {headers: {"CF-Connecting-IP": "192.0.2.10"}}), {
        repo: state.repo,
        now,
        fetcher: async (target) => {
            if (target.includes("status.giwa.io")) return Response.json(summary, {headers: {"Content-Length": "9999999"}});
            if (target.includes("docs.giwa.io")) return new Response(notice + " ".repeat(65536));
            if (target.includes("coinlore.net"))
                return new Response(JSON.stringify(ticker), {status: 302, headers: {Location: "https://other.example"}});
            if (target.includes("alternative.me")) return new Response("{");
            throw Error("timeout");
        },
    });
    expect(response.status).toBe(503);
});
