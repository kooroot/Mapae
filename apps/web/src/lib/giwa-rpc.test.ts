import {expect, test} from "bun:test";
import {guardianAbi} from "@mapae/arcade/guardian-abi";
import {giwaSepolia} from "@mapae/shared/chain";
import {createPublicClient, encodeFunctionData, http, keccak256, toHex, type Hex} from "viem";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";
import {createBrowserKeyProvider, BROWSER_KEY_STORAGE_KEY} from "./browser-key-connector";
import {rpcUrl} from "./config";
import {giwaRpcApi} from "./giwa-rpc";
import {rateLimiter} from "./test-rate-limits";

const site = "https://app.mapae.io";
const origin = "https://test.giwa-sepolia.quiknode.pro/";
const token = "fixture-token";
const collection = toHex(71, {size: 20});
const topic = toHex(1, {size: 32});
const headers = {Origin: site, "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.3", Cookie: "session=local", Authorization: "test"};
const request = (method: string, params: unknown[] = []) => ({jsonrpc: "2.0", id: 12, method, params});

function fixture() {
    const sent: Request[] = [];
    const deps = {
        collection, rpcUrl: origin + token + "/", sessionOwner: async (): Promise<string | null> => null,
        budget: {network: rateLimiter(120), all: rateLimiter(600)},
        fetcher: async (url: string, init: RequestInit) => {
            sent.push(new Request(url, init));
            const {method, params, id} = JSON.parse(String(init.body));
            const result = (() => {
                switch (method) {
                    case "eth_chainId": return toHex(giwaSepolia.id);
                    case "eth_blockNumber": return "0x4";
                    case "eth_getTransactionCount": return "0x0";
                    case "eth_getTransactionReceipt": return null;
                    case "eth_getLogs": return [];
                    case "eth_getBalance": return "0x10";
                    case "eth_getCode": return "0x";
                    case "eth_call": return topic;
                    case "eth_estimateGas": return "0x10000";
                    case "eth_gasPrice":
                    case "eth_maxPriorityFeePerGas": return "0x1";
                    case "eth_getBlockByNumber": return {number: "0x4", baseFeePerGas: "0x10", timestamp: "0x123", transactions: []};
                    case "eth_sendRawTransaction": return keccak256(params[0]);
                    default: throw new Error("unexpected RPC");
                }
            })();
            return Response.json({jsonrpc: "2.0", id, result, other: "private"}, {headers: {"X-Token": token}});
        },
    };
    const run = (value: unknown, override?: Record<string, string>) => giwaRpcApi(new Request(site + rpcUrl, {
        method: "POST", headers: {...headers, ...override}, body: JSON.stringify(value),
    }), deps);
    const fetchFn = async (url: Request | string | URL, init?: RequestInit) => {
        if (url !== rpcUrl) throw new Error("not a same-origin request");
        return run(JSON.parse(String(init?.body)));
    };
    return {sent, deps, run, fetchFn};
}

test("viem uses a single same-origin hop for blocks, account, receipt and log reads", async () => {
    const {fetchFn, sent} = fixture();
    expect(rpcUrl).toBe("/api/giwa");
    const chain = createPublicClient({chain: giwaSepolia, transport: http(rpcUrl, {fetchFn, retryCount: 0})});
    expect(await chain.getChainId()).toBe(91342);
    expect((await chain.getBlock({blockTag: "safe"})).number).toBe(4n);
    expect(await chain.getBalance({address: collection})).toBe(16n);
    expect(await chain.getCode({address: collection})).toBeUndefined();
    expect(await chain.readContract({address: collection, abi: guardianAbi, functionName: "mintFee"})).toBe(1n);
    await expect(chain.getTransactionReceipt({hash: topic})).rejects.toThrow("could not be found");
    expect(await chain.getLogs({address: collection, event: {
        type: "event", name: "Sample", inputs: [{name: "owner", type: "address", indexed: true}],
    }, args: {owner: collection}, fromBlock: 0n, toBlock: 9999n})).toEqual([]);
    expect(sent).toHaveLength(7);
    for (const forwarded of sent) {
        expect(forwarded.url).toBe(origin);
        expect(forwarded.redirect).toBe("manual");
        expect(forwarded.headers.get("x-token")).toBe(token);
        for (const name of ["Authorization", "Cookie", "CF-Connecting-IP", "Origin"]) expect(forwarded.headers.has(name)).toBe(false);
    }
});

test("only one bounded, same-origin call may spend budget, with no user-selected endpoint", async () => {
    const {run, deps, sent} = fixture();
    const read = request("eth_chainId");
    expect((await run(read, {Origin: "https://other.example"})).status).toBe(403);
    expect((await run(read, {"Sec-Fetch-Site": "cross-site"})).status).toBe(403);
    expect((await run(read, {"Content-Type": "text/plain"})).status).toBe(415);
    for (const input of [
        [read], {...read, url: "https://other.example"}, {...read, id: "non-numeric"},
        request("personal_sign"), request("eth_sendTransaction"), request("debug_traceBlockByNumber"),
        request("eth_call", [{to: toHex(9999, {size: 20}), data: "0x12345678"}, "latest"]),
        request("eth_call", [{to: collection, data: "0x1234"}, "latest", {}]),
        request("eth_call", [{to: collection, data: "0x" + "ff".repeat(40000)}, "latest"]),
        request("eth_getLogs", [{address: collection, fromBlock: "0x0", toBlock: "0x2710", topics: [topic]}]),
        request("eth_getLogs", [{address: collection, fromBlock: "0x1", toBlock: "0x2", topics: []}]),
    ]) expect((await run(input)).status).toBe(400);
    expect(sent).toHaveLength(0);
    deps.budget.network = rateLimiter(1);
    const response = await run(read);
    expect(response.headers.get("x-token")).toBeNull();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({jsonrpc: "2.0", id: 12, result: "0x164ce"});
    expect((await run(read)).status).toBe(429);
    expect(sent).toHaveLength(1);
});

test("bad configuration, redirects and malformed replies cannot leak credentials or select another node", async () => {
    const {run, deps, sent} = fixture();
    const read = request("eth_blockNumber");
    for (const rpc of ["", "https://sepolia-rpc.giwa.io", "https://other.example/secret"]) {
        deps.rpcUrl = rpc;
        expect((await run(read)).status).toBe(503);
    }
    expect(sent).toHaveLength(0);
    deps.rpcUrl = origin + token;
    for (const reply of [
        Response.redirect("https://other.example/", 307),
        new Response(token, {status: 429}),
        Response.json({jsonrpc: "2.0", id: 13, result: "0x10"}),
        Response.json({jsonrpc: "2.0", id: 12, result: token}),
    ]) {
        deps.fetcher = async () => reply;
        const response = await run(read);
        expect(response.status).toBe(503);
        expect(await response.text()).not.toContain(token);
    }
    deps.fetcher = async () => Response.json({jsonrpc: "2.0", id: 12, error: {code: 3, message: "internal details", data: "0xabcd"}});
    expect(await (await run(read)).json()).toEqual({jsonrpc: "2.0", id: 12, error: {code: 3, message: "execution reverted", data: "0xabcd"}});
});

test("browser key signs a mint locally and the gateway only relays the matching session's GIWA Guardian action", async () => {
    const {run, sent, deps, fetchFn} = fixture();
    const key = generatePrivateKey(), account = privateKeyToAccount(key);
    deps.sessionOwner = async () => account.address;
    const provider = createBrowserKeyProvider({
        store: {getItem: k => k === BROWSER_KEY_STORAGE_KEY ? key : null, setItem: () => {}}, confirm: async () => true, fetchFn,
    });
    const data = encodeFunctionData({abi: guardianAbi, functionName: "mint", args: [topic, 1n]});
    const hash = await provider.request({method: "eth_sendTransaction", params: [{from: account.address, to: collection, value: "0x1", data}]});
    const all = await Promise.all(sent.map(r => r.json() as Promise<{method: string; params: Hex[]}>));
    const writes = all.filter(x => x.method === "eth_sendRawTransaction");
    expect(writes).toHaveLength(1);
    expect(hash).toBe(keccak256(writes[0]!.params[0]!));
    const calls = sent.length;
    const tx = {chainId: 91342, gas: 65536n, to: collection, data, maxFeePerGas: 20n, maxPriorityFeePerGas: 1n, nonce: 1};
    for (const invalid of [{...tx, chainId: 1}, {...tx, to: account.address}, {...tx, data: "0x12345678" as Hex}]) {
        const raw = await account.signTransaction(invalid);
        expect((await run(request("eth_sendRawTransaction", [raw]))).status).toBe(403);
    }
    deps.sessionOwner = async () => collection;
    expect((await run(writes[0])).status).toBe(403);
    deps.sessionOwner = async () => null;
    expect((await run(writes[0])).status).toBe(403);
    expect(sent).toHaveLength(calls);
});
