import {afterAll, beforeAll, beforeEach, expect, test} from "bun:test";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {InMemoryTransport} from "@modelcontextprotocol/sdk/inMemory.js";
import type {DelegatedAgentRuntime} from "@mapae/delegation";
import {privateKeyToAccount} from "viem/accounts";
import {createAgentServer, toSellerPath} from "./server.js";

/**
 * "마패로 아메리카노 사 줘"가 경로 없이 통하려면 구동 모델이 상품 이름을 경로로 바꿀 수
 * 있어야 한다. 이 케이스들은 그 다리인 mapae_list_items와 전체 URL 정규화를 고정한다.
 */
const SELLER = new URL("http://127.0.0.1:3001");
const runtime = {
    account: privateKeyToAccount(`0x${"11".repeat(32)}`),
    sellerUrl: SELLER,
} as unknown as DelegatedAgentRuntime;

const catalog = {
    version: 1,
    slug: "demo-cafe",
    name: "데모 카페",
    payTo: "0x550e9180fD747f218Aff714F37Df816Ea1BB2A55",
    items: [
        {key: "americano", name: "아메리카노", description: "따뜻한 아메리카노 한 잔", price: "1.00", url: "http://127.0.0.1:3001/s/demo-cafe/americano"},
        {key: "croissant", name: "크루아상", price: "2.00", url: "http://127.0.0.1:3001/s/demo-cafe/croissant"},
    ],
};

let requests: {url: string; accept: string | null; redirect: RequestRedirect | undefined}[] = [];
let answer: () => Response = () => Response.json(catalog);
const realFetch = globalThis.fetch;
let client: Client;

beforeAll(async () => {
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
        requests.push({url: String(url), accept: new Headers(init?.headers).get("accept"), redirect: init?.redirect});
        return answer();
    }) as typeof fetch;
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createAgentServer(async () => runtime).connect(serverSide);
    client = new Client({name: "mapae-catalog", version: "0.0.0"});
    await client.connect(clientSide);
});

afterAll(async () => {
    globalThis.fetch = realFetch;
    await client?.close();
});

beforeEach(() => {
    requests = [];
    answer = () => Response.json(catalog);
});

async function list(args: Record<string, unknown>) {
    const result = await client.callTool({name: "mapae_list_items", arguments: args});
    const content = result.content as {type: string; text: string}[];
    return {isError: result.isError === true, body: JSON.parse(content[0]!.text) as Record<string, unknown>};
}

test("without a shop it lists the demo shop as payable paths and mUSDC prices", async () => {
    const {isError, body} = await list({});
    expect(isError).toBe(false);
    expect(requests).toEqual([{url: "http://127.0.0.1:3001/s/demo-cafe", accept: "application/json", redirect: "error"}]);
    expect(body.shop).toEqual({slug: "demo-cafe", name: "데모 카페"});
    expect(body.items).toEqual([
        {name: "아메리카노", description: "따뜻한 아메리카노 한 잔", price: "1.00 mUSDC", resource: "/s/demo-cafe/americano"},
        {name: "크루아상", price: "2.00 mUSDC", resource: "/s/demo-cafe/croissant"},
    ]);
    expect(String(body.next)).toContain("mapae_pay_for_resource");
});

test("a shop that is not a slug is refused before any request", async () => {
    const {isError, body} = await list({shop: "../metrics"});
    expect(isError).toBe(true);
    expect(body.code).toBe("INVALID_SHOP");
    expect(requests).toEqual([]);
});

test("an unknown shop is SHOP_NOT_FOUND, a seller error is SELLER_UNAVAILABLE", async () => {
    answer = () => new Response("not found", {status: 404});
    expect((await list({shop: "nope"})).body.code).toBe("SHOP_NOT_FOUND");
    answer = () => new Response("down", {status: 503});
    const down = await list({shop: "demo-cafe"});
    expect(down.body.code).toBe("SELLER_UNAVAILABLE");
    expect(down.body.status).toBe(503);
    answer = () => Response.json({unexpected: true});
    expect((await list({})).body.code).toBe("SELLER_UNAVAILABLE");
    // A description long enough to carry instructions to the driving model is refused whole.
    answer = () => Response.json({...catalog, items: [{...catalog.items[0], description: "x".repeat(205)}]});
    expect((await list({})).body.code).toBe("SELLER_UNAVAILABLE");
});

test("an external shop's items come back as the full URLs on the seller's own server, unchanged", async () => {
    answer = () => Response.json({
        version: 1,
        slug: "acme-reports",
        name: "Acme Reports",
        kind: "external",
        origin: "https://shop.example.com",
        items: [
            {key: "reports-daily", name: "Daily report", description: "GET /reports/daily", price: "1.50", url: "https://shop.example.com/reports/daily", payTo: "0x550e9180fD747f218Aff714F37Df816Ea1BB2A55"},
        ],
    });
    const {isError, body} = await list({shop: "acme-reports"});
    expect(isError).toBe(false);
    expect(body.shop).toEqual({slug: "acme-reports", name: "Acme Reports", kind: "external"});
    expect(body.items).toEqual([
        {name: "Daily report", description: "GET /reports/daily", price: "1.50 mUSDC", resource: "https://shop.example.com/reports/daily"},
    ]);
    expect(String(body.next)).toContain("third-party");
});

test("an external item as long as the marketplace allows is listed, one past it is refused with a fixed reason", async () => {
    // The service stores name = the endpoint's description (200 code points) and
    // description = "GET <path>" (path up to 200).
    const path = `/${"a".repeat(199)}`;
    const external = (name: string, description: string) => ({
        slug: "acme-reports",
        name: "Acme Reports",
        kind: "external",
        items: [{key: "k", name, description, price: "1.00", url: `https://shop.example.com${path}`}],
    });
    for (const name of ["d".repeat(200), "😀".repeat(200)]) {
        answer = () => Response.json(external(name, `GET ${path}`));
        const {isError, body} = await list({shop: "acme-reports"});
        expect(isError).toBe(false);
        expect(body.items).toEqual([
            {name, description: `GET ${path}`, price: "1.00 mUSDC", resource: `https://shop.example.com${path}`},
        ]);
    }
    for (const [name, description] of [
        ["d".repeat(201), `GET ${path}`],
        ["😀".repeat(201), `GET ${path}`],
        ["d", `GET ${path}a`],
    ] as const) {
        answer = () => Response.json(external(name, description));
        const {body} = await list({shop: "acme-reports"});
        expect(body.code).toBe("SELLER_UNAVAILABLE");
        // Not the validator's issue dump.
        expect(body.detail).toBe("the seller returned a shop this server will not show");
    }
});

test("an external shop listing a URL the pay tool would not accept is refused whole", async () => {
    for (const url of [
        "http://shop.example.com/reports/daily",
        "https://203.0.113.7/reports/daily",
        "https://shop.example.com/reports/daily?id=1",
        "https://Shop.example.com/reports/daily",
        "/s/acme-reports/daily",
    ]) {
        answer = () => Response.json({slug: "acme-reports", name: "Acme Reports", kind: "external", items: [{key: "k", name: "n", price: "1.00", url}]});
        expect((await list({shop: "acme-reports"})).body.code).toBe("SELLER_UNAVAILABLE");
    }
});

async function shops() {
    const result = await client.callTool({name: "mapae_list_shops", arguments: {}});
    const content = result.content as {type: string; text: string}[];
    return {isError: result.isError === true, body: JSON.parse(content[0]!.text) as Record<string, unknown>};
}

test("mapae_list_shops reads the marketplace index and names each shop's kind", async () => {
    answer = () => Response.json({
        version: 1,
        shops: [
            {slug: "demo-cafe", name: "데모 카페", kind: "hosted", official: true, items: 3, url: "http://127.0.0.1:3001/s/demo-cafe"},
            {slug: "acme-reports", name: "Acme Reports", kind: "external", official: false, items: 2, url: "http://127.0.0.1:3001/s/acme-reports"},
            {slug: "release-check-261212", name: "QA", kind: "hosted", official: false, items: 1, url: "http://127.0.0.1:3001/s/release-check-261212"},
        ],
        next: null,
    });
    const {isError, body} = await shops();
    expect(isError).toBe(false);
    expect(requests).toEqual([{url: "http://127.0.0.1:3001/marketplace/shops", accept: "application/json", redirect: "error"}]);
    expect(body.shops).toEqual([
        {shop: "demo-cafe", name: "데모 카페", kind: "hosted", official: true, items: 3},
        {shop: "acme-reports", name: "Acme Reports", kind: "external", official: false, items: 2},
    ]);
    expect(String(body.next)).toContain("mapae_list_items");
});

test("a shop index that is down, over-long or misshapen is SELLER_UNAVAILABLE", async () => {
    answer = () => new Response("down", {status: 503});
    const down = await shops();
    expect(down.body.code).toBe("SELLER_UNAVAILABLE");
    expect(down.body.status).toBe(503);
    const shop = {slug: "demo-cafe", name: "데모 카페", kind: "hosted", official: true, items: 3};
    for (const index of [
        {shops: Array.from({length: 101}, () => shop)},
        // A name long enough to carry instructions to the driving model.
        {shops: [{...shop, name: "x".repeat(81)}]},
        {shops: [{...shop, kind: "partner"}]},
        {shops: [{...shop, items: "3"}]},
        {unexpected: true},
    ]) {
        answer = () => Response.json(index);
        expect((await shops()).body.code).toBe("SELLER_UNAVAILABLE");
    }
});

test("toSellerPath turns a same-origin URL into a path and leaves everything else alone", () => {
    expect(toSellerPath(SELLER, "http://127.0.0.1:3001/s/demo-cafe/americano")).toBe("/s/demo-cafe/americano");
    expect(toSellerPath(SELLER, "http://127.0.0.1:3001/s/demo-cafe/americano?size=L")).toBe("/s/demo-cafe/americano?size=L");
    expect(toSellerPath(SELLER, "/s/demo-cafe/americano")).toBe("/s/demo-cafe/americano");
    // Another origin stays a URL, so resolveResourceTarget refuses it as before.
    expect(toSellerPath(SELLER, "https://evil.example/s/demo-cafe/americano")).toBe("https://evil.example/s/demo-cafe/americano");
});

test("the runtime starts loading when the server is created, before any tool call", async () => {
    let loads = 0;
    createAgentServer(async () => {
        loads += 1;
        return runtime;
    });
    // Deployment verification is a hundred RPC round trips: starting it on the first tool
    // call made the user's first question wait for all of them.
    expect(loads).toBe(1);
});
