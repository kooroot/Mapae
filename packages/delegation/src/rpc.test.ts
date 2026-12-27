import {describe, expect, test} from "bun:test";
import {giwaSepolia} from "@mapae/shared";
import {createPublicClient} from "viem";
import {defaultPaceMs, isRateLimitError, throttledHttp, type ThrottledHttpOptions} from "./rpc.js";

test("QuickNode tokens stay out of request URLs and viem errors, including a redirect", async () => {
    const origin = "https://test.giwa-sepolia.quiknode.pro/";
    const sent: Request[] = [];
    const transport = throttledHttp(origin + "only-in-header/", {maxAttempts: 1}, {
        retryCount: 0,
        fetchFn: async (url, init) => {
            sent.push(new Request(url, init));
            return Response.redirect("https://other.example/", 307);
        },
    });
    const client = createPublicClient({chain: giwaSepolia, transport});
    const reason = await client.getChainId().catch((failure: unknown) => String(failure));
    expect(typeof reason).toBe("string");
    expect(String(reason)).not.toContain("only-in-header");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(origin);
    expect(sent[0]?.redirect).toBe("manual");
    expect(sent[0]?.headers.get("x-token")).toBe("only-in-header");
});

/**
 * This predicate decides whether a failure is retried or surfaced. A false positive
 * is not harmless: it sends a real error through the whole backoff ladder — roughly
 * a minute — before the caller learns anything, which is the opposite of what the
 * transport promises.
 */
describe("isRateLimitError", () => {
    test("recognises what the GIWA public RPC actually sends", () => {
        // A JSON-RPC error body, not an HTTP 429 — viem's own retry never sees it.
        expect(isRateLimitError(new Error("over rate limit"))).toBe(true);
        expect(isRateLimitError(new Error("rate-limited, slow down"))).toBe(true);
    });

    test("recognises the HTTP shapes viem produces", () => {
        expect(isRateLimitError(new Error("HTTP request failed.\nStatus: 429\nURL: …"))).toBe(true);
        expect(isRateLimitError(new Error("Request failed with status code 429"))).toBe(true);
        expect(isRateLimitError(new Error("429 Too Many Requests"))).toBe(true);
    });

    test("finds the signal in details and in a nested cause", () => {
        const withDetails = Object.assign(new Error("RPC failed"), {details: "over rate limit"});
        expect(isRateLimitError(withDetails)).toBe(true);
        expect(
            isRateLimitError(new Error("outer", {cause: new Error("inner: too many requests")})),
        ).toBe(true);
    });

    test("a revert has precedence over rate-limit prose in nested RPC errors", () => {
        expect(isRateLimitError(new Error("execution reverted: rate limit exceeded"))).toBe(false);
        expect(isRateLimitError(new Error("over rate limit", {cause: Object.assign(new Error("contract error"), {code: 3})}))).toBe(false);
        expect(isRateLimitError(Object.assign(new Error("RPC unavailable"), {status: 429}))).toBe(true);
    });

    test("a bare 429 inside a number or hash is not a rate limit", () => {
        // Each of these is a real failure that must surface immediately.
        expect(
            isRateLimitError(new Error("insufficient funds: have 429000000000000000 want 5")),
        ).toBe(false);
        expect(isRateLimitError(new Error("query returned no results for block 4291"))).toBe(false);
        expect(isRateLimitError(new Error("execution reverted for tx 0xdead429beef"))).toBe(false);
    });

    test("a caveat rejection is never retried", () => {
        // Retrying this would delay the demo's own headline evidence by a minute.
        expect(
            isRateLimitError(
                new Error("ERC20PeriodTransferEnforcer:transfer-amount-exceeded"),
            ),
        ).toBe(false);
        expect(isRateLimitError(new Error("TimestampEnforcer:expired-delegation"))).toBe(false);
    });

    test("stops walking a cause cycle instead of hanging", () => {
        const a = new Error("a");
        const b = new Error("b", {cause: a});
        (a as {cause?: unknown}).cause = b;
        expect(isRateLimitError(a)).toBe(false);
    });

    test("survives a non-Error", () => {
        expect(isRateLimitError("over rate limit")).toBe(false); // only Errors are walked
        expect(isRateLimitError(undefined)).toBe(false);
    });
});

describe("defaultPaceMs", () => {
    test("paces the public GIWA endpoint and loopback forks of it", () => {
        expect(defaultPaceMs("https://sepolia-rpc.giwa.io")).toBe(400);
        expect(defaultPaceMs("https://sepolia-rpc.giwa.io/")).toBe(400);
        expect(defaultPaceMs("http://127.0.0.1:8545")).toBe(400);
        expect(defaultPaceMs("http://localhost:8545")).toBe(400);
    });

    test("a dedicated provider endpoint runs unpaced", () => {
        expect(defaultPaceMs("https://giwa-sepolia.provider.example/v1/abc123")).toBe(0);
    });
});

describe("throttledHttp waiting line", () => {
    /** A transport whose node answers only when told to; `sent` counts what reached it. */
    function gated(options: ThrottledHttpOptions) {
        const answers: (() => void)[] = [];
        let sent = 0;
        const transport = throttledHttp("https://rpc.example", {paceMs: 0, ...options}, {
            retryCount: 0,
            fetchFn: async () => {
                const result = `0x${(sent += 1).toString(16)}`;
                await new Promise<void>((resolve) => answers.push(resolve));
                return Response.json({jsonrpc: "2.0", id: 1, result});
            },
        })({chain: giwaSepolia});
        const ask = () => transport.request({method: "eth_blockNumber"}) as Promise<string>;
        const answer = async () => {
            while (answers.length === 0) await Bun.sleep(1);
            answers.shift()!();
        };
        return {ask, answer, sent: () => sent};
    }

    test("a full line refuses the next request at once and keeps the ones it holds", async () => {
        const node = gated({maxWaiting: 2});
        const held = [node.ask(), node.ask(), node.ask()];
        // Nothing has been answered yet, so a refusal here did not wait for its turn.
        await expect(Promise.race([node.ask(), Bun.sleep(200)])).rejects.toThrow("RPC queue is full");
        expect(node.sent()).toBe(1);
        for (const _ of held) await node.answer();
        expect(await Promise.all(held)).toEqual(["0x1", "0x2", "0x3"]);
        const later = node.ask();
        await node.answer();
        expect(await later).toBe("0x4");
    });

    test("a failed request gives its place back", async () => {
        let up = false;
        const transport = throttledHttp("https://rpc.example", {paceMs: 0, maxWaiting: 0}, {
            retryCount: 0,
            fetchFn: async () => {
                if (!up) throw new Error("node down");
                return Response.json({jsonrpc: "2.0", id: 1, result: "0x1"});
            },
        })({chain: giwaSepolia});
        await expect(transport.request({method: "eth_blockNumber"})).rejects.toThrow("node down");
        up = true;
        expect(await transport.request({method: "eth_blockNumber"})).toBe("0x1");
    });

    test("without a limit every caller waits its turn, one request at a time", async () => {
        const node = gated({});
        const held = Array.from({length: 60}, () => node.ask());
        for (let i = 1; i <= held.length; i += 1) {
            await node.answer();
            expect(await held[i - 1]).toBe(`0x${i.toString(16)}`);
            expect(node.sent()).toBeLessThanOrEqual(i + 1);
        }
    });
});

describe("throttledHttp and a lost answer", () => {
    /** A gateway that answers 502 whatever the node behind it did; `posts` counts what reached it. */
    function lossy() {
        let posts = 0;
        const client = createPublicClient({
            chain: giwaSepolia,
            transport: throttledHttp("https://rpc.example", {paceMs: 0}, {
                retryDelay: 1,
                fetchFn: async () => {
                    posts += 1;
                    return new Response("bad gateway", {status: 502});
                },
            }),
        });
        return {client, posts: () => posts};
    }

    test("a transaction is posted once: the node may have taken the first post", async () => {
        const node = lossy();
        await expect(node.client.sendRawTransaction({serializedTransaction: "0x02"})).rejects.toThrow("502");
        expect(node.posts()).toBe(1);
    });

    test("a read is asked again", async () => {
        const node = lossy();
        await expect(node.client.getBlockNumber()).rejects.toThrow("502");
        expect(node.posts()).toBe(4);
    });
});
