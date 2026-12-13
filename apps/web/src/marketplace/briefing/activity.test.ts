import {expect, test} from "bun:test";
import {giwaSepolia} from "@mapae/shared";
import {toHex} from "viem";
import {marketplaceApi, MARKETPLACE_ORIGIN} from "../api";
import {marketTestDb} from "../market-test-db";
import {nativeActivity} from "./activity";

const now = Date.parse("2026-12-14T08:00:00Z");
const transfer = (i: number) => ({
    hash: toHex(i, {size: 32}),
    from: {hash: toHex(1, {size: 20})},
    to: {hash: toHex(2, {size: 20})},
    value: "1000000000000000001",
    timestamp: new Date(now - i * 1000).toISOString(),
    block_number: 99 - i,
    status: "ok",
    raw_input: "not displayed",
});

test("the native overview measures only successful top-level transfers to different addresses with exact wei arithmetic", () => {
    const items = [
        transfer(1),
        transfer(2),
        {...transfer(3), status: "error"},
        {...transfer(4), value: "0"},
        {...transfer(5), to: transfer(1).from},
        {...transfer(6), to: null},
    ];
    const sample = nativeActivity({items}, now);
    expect(sample).toMatchObject({
        total: "2.000000000000000002",
        largest: "1.000000000000000001",
        block: 98,
        count: 2,
        sample: 6,
        senders: 1,
        recipients: 1,
    });
    expect(sample!.recent).toHaveLength(2);
    expect(JSON.stringify(sample)).not.toContain("raw_input");
    expect(nativeActivity({items: Array.from({length: 50}, (_, i) => transfer(i))}, now)!.recent).toHaveLength(6);
});

test("bad or stale explorer samples do not present a misleading zero balance", () => {
    const row = transfer(1);
    for (const items of [
        [],
        [row, row],
        [{...row, timestamp: "bad"}],
        [{...row, from: {hash: "fake"}}],
        [{...row, value: "-3"}],
        [{...row, hash: "fake"}],
        [{...row, status: "pending"}],
        Array(51).fill(row),
    ])
        expect(nativeActivity({items}, now)).toBeNull();
    expect(nativeActivity({items: [row]}, now + 20 * 60000)).toBeNull();
    expect(nativeActivity({items: [{...row, value: "0"}]}, now)?.count).toBe(0);
});

test("network activity fetches a fixed explorer URL and never forwards request headers or a user-selected query", async () => {
    using state = marketTestDb();
    const urls: string[] = [];
    const read = (suffix = "") =>
        marketplaceApi(
            new Request(MARKETPLACE_ORIGIN + "/api/marketplace/activity" + suffix, {
                headers: {"CF-Connecting-IP": "198.51.100.1", Cookie: "secret=1", Authorization: "Bearer user"},
            }),
            {
                repo: state.repo,
                now,
                fetcher: async (url, init) => {
                    urls.push(url);
                    expect(init?.headers).toBeUndefined();
                    expect(init?.redirect).toBe("manual");
                    return Response.json({items: [transfer(1)]});
                },
            },
        );
    expect((await read("?address=other")).status).toBe(403);
    expect(urls).toHaveLength(0);
    const result = await read();
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({checked: now, value: {count: 1}});
    expect(urls).toEqual([giwaSepolia.blockExplorers.default.url + "/api/v2/transactions"]);
});
