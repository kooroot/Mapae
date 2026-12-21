import {expect, test} from "bun:test";
import {giwaSepolia, MOCK_USDC} from "@mapae/shared";
import {getAddress, toHex, type Address, type PublicClient} from "viem";
import {flowAnalysis} from "../flow-analysis";
import {tokenLogs} from "../data-api";
import {compareSamples} from "./monitor";
import {walletAnalysis, whaleReader, whaleWatch} from "./portfolio";
import {createPlan} from "./templates";
import {planSchema} from "./model";

const owner = toHex(1, {size: 20}),
    party = toHex(2, {size: 20}),
    other = toHex(3, {size: 20});
const watch = {...createPlan("whales", "en"), inputs: [owner], focus: "1.000001"};
function log(n: number, value: bigint, incoming = true, index = 0) {
    return {
        address: MOCK_USDC.address,
        args: incoming ? {from: party, to: owner, value} : {from: owner, to: other, value},
        blockNumber: BigInt(n),
        logIndex: index,
        removed: false,
        transactionHash: toHex(n, {size: 32}),
    };
}
type Range = {address: Address; fromBlock: bigint; toBlock: bigint; args: {from?: Address; to?: Address}};
function network(head: number, logs: ReturnType<typeof log>[] = [], failAt?: bigint) {
    const calls: Range[] = [];
    const client = {
        getChainId: async () => giwaSepolia.id,
        getBlock: async ({blockTag}: {blockTag: string}) => {
            expect(blockTag).toBe("safe");
            return {number: BigInt(head)};
        },
        getLogs: async (range: Range) => {
            calls.push(range);
            if (range.fromBlock === failAt && range.args.from) throw new Error("unavailable");
            expect(range.address).toBe(MOCK_USDC.address);
            expect(range.toBlock - range.fromBlock).toBeLessThan(10000n);
            return logs;
        },
    } as unknown as PublicClient;
    return {client, calls};
}
test("Whale Watch uses a safe head, includes the exact micro-unit threshold, and ignores duplicate logs, self transfers and wrong assets", async () => {
    const hit = log(18031, 1000001n);
    const read = network(20000, [
        hit,
        hit,
        log(18031, 5000000n, false, 1),
        log(18030, 1000000n),
        log(20001, 9999999n),
        {...hit, logIndex: 2, removed: true},
        {...hit, logIndex: 3, address: other},
        {...hit, logIndex: 4, args: {...hit.args, from: owner}},
        {...hit, logIndex: 5, args: {from: other, to: party, value: 2000000n}},
        log(10000, 5000000n),
    ]);
    const [value] = await whaleWatch(watch, read.client, []);
    expect(read.calls.map((r) => [r.fromBlock, r.toBlock, r.args])).toEqual([
        [10001n, 20000n, {to: owner}],
        [10001n, 20000n, {from: owner}],
    ]);
    expect(value?.throughBlock).toBe("20000");
    expect(value?.matched).toBeTrue();
    expect(value?.output.text).toContain("In 1.000001 · Out 5.0");
    expect(value?.lines).toHaveLength(2);
    expect(value?.output.table?.slice(1)).toEqual([
        ["18031", "Out", "5", other],
        ["18031", "In", "1.000001", party],
    ]);
});

test("the cursor advances continuously across a gap and never emits a deletion alert when an old transfer leaves the window", async () => {
    const first = await compareSamples(await whaleWatch(watch, network(20, [log(1, 2000000n)]).client, []), [], false);
    const previous = first.snapshots;
    const noNew = network(20);
    const empty = await compareSamples(await whaleWatch(watch, noNew.client, previous), previous, false);
    expect(noNew.calls).toHaveLength(0);
    expect(empty.change).toBe("same");
    const down = network(20023, [log(22, 2000000n)], 10021n);
    await expect(whaleWatch(watch, down.client, previous)).rejects.toThrow("unavailable");
    expect(previous[0]?.throughBlock).toBe("20");
    const recovered = network(20023, [log(21, 2000000n), log(10021, 2000000n), log(20023, 2000000n)]);
    const samples = await whaleWatch(watch, recovered.client, previous);
    expect(recovered.calls.filter((r) => r.args.to).map((r) => [r.fromBlock, r.toBlock])).toEqual([
        [21n, 10020n],
        [10021n, 20020n],
        [20021n, 20023n],
    ]);
    expect(samples[0]?.lines).toHaveLength(3);
    expect((await compareSamples(samples, previous, false)).change).toBe("changed");
    expect(samples[0]?.output.text).not.toContain("Removed");
    await expect(whaleWatch(watch, network(19).client, previous)).rejects.toThrow("offline");
});

test("long outages leave an explicit backlog, resume at the next block and cap the table without capping the aggregate", async () => {
    const start = (await compareSamples(await whaleWatch(watch, network(1).client, []), [], false)).snapshots;
    const after = network(
        640003,
        Array.from({length: 22}, (_, i) => log(640001 - i, 2000000n)),
    );
    const rows = await whaleWatch(watch, after.client, start);
    expect(rows[0]?.throughBlock).toBe("640001");
    expect(rows[0]?.output.text).toContain("2 blocks pending");
    expect(rows[0]?.output.text).toContain("In 44.0");
    expect(rows[0]?.output.table).toHaveLength(21);
    const next = network(640003);
    await whaleWatch(watch, next.client, (await compareSamples(rows, start, false)).snapshots);
    expect(next.calls[0]?.fromBlock).toBe(640002n);
});

test("a full catch-up fits in sixteen log batches and a failed batch member cannot advance the cursor", async () => {
    const previous = (await compareSamples(await whaleWatch(watch, network(20).client, []), [], false)).snapshots;
    const batches: string[][] = [];
    let fail = false;
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(req) {
            const requests = (await req.json()) as {id: number; method: string}[];
            batches.push(requests.map((r) => r.method));
            const replies = requests.map(({id, method}, i) => {
                const header = {jsonrpc: "2.0", id};
                if (method === "eth_chainId") return {...header, result: toHex(giwaSepolia.id)};
                if (method === "eth_getBlockByNumber") return {...header, result: {number: toHex(640020), transactions: []}};
                if (fail && i === 5) return {...header, error: {code: -32602, message: "invalid range"}};
                return {...header, result: []};
            });
            return Response.json(replies.reverse());
        },
    });
    try {
        const client = whaleReader(server.url.href);
        const sample = await whaleWatch(watch, client, previous);
        expect(sample[0]?.throughBlock).toBe("640020");
        expect(batches.slice(0, 2)).toEqual([["eth_chainId"], ["eth_getBlockByNumber"]]);
        expect(batches.slice(2)).toEqual(Array.from({length: 16}, () => Array(8).fill("eth_getLogs")));
        fail = true;
        await expect(whaleWatch(watch, client, previous)).rejects.toThrow();
        expect(previous[0]?.throughBlock).toBe("20");
    } finally {
        server.stop(true);
    }
});

test("GIWA log bounds and chain identity are enforced before fetching either direction", async () => {
    const {client, calls} = network(2);
    for (const [from, to] of [
        [-1n, 0n],
        [1n, 0n],
        [1n, 10001n],
    ] as const)
        await expect(tokenLogs(client, owner, from, to)).rejects.toThrow("invalid_range");
    await expect(whaleWatch(watch, {...client, getChainId: async () => 1} as PublicClient, [])).rejects.toThrow("offline");
    expect(calls).toHaveLength(0);
    for (const focus of ["0", "-1", ".5", "1e3", "00.1", "0.0000009", "1000000000000"])
        expect(planSchema.safeParse({...watch, focus}).success).toBeFalse();
    expect(planSchema.safeParse(watch).success).toBeTrue();
});

test("Wallet Analyst compares the same endpoints used for log filtering and separates payer funds without inventing missing deltas", async () => {
    const current = 15000n,
        previous = 5000n;
    let oldAvailable = true;
    const reader = {
        getChainId: async () => giwaSepolia.id,
        getBlock: async () => ({number: current, gasLimit: 100n, gasUsed: 10n, timestamp: 5n}),
        getCode: async () => "0x",
        getBalance: async ({blockNumber}: {blockNumber: bigint}) => {
            if (!oldAvailable && blockNumber === previous) throw new Error("archive");
            return blockNumber === previous ? 1500000000000000000n : 1000000000000000000n;
        },
        readContract: async ({blockNumber, args}: {blockNumber: bigint; args: Address[]}) => {
            if (blockNumber !== current && blockNumber !== previous) throw Error("block");
            if (args[0] === getAddress(owner)) return blockNumber === previous ? 1000000n : 2000001n;
            return blockNumber === previous ? 200_000_000n : 190_000_000n;
        },
        getLogs: async () => [log(5001, 2000001n), log(14999, 1000000n, false)],
    } as unknown as PublicClient;
    const plan = {...createPlan("wallet", "en"), inputs: [owner]};
    const rows = await walletAnalysis(plan, reader);
    expect(rows[0]?.output.table?.slice(1)).toEqual([
        ["ETH", "1", "-0.5"],
        ["mUSDC", "2.000001", "+1.000001"],
        ["Payer · mUSDC", "190.0", "-10"],
    ]);
    expect(rows[0]?.output.text).not.toContain("differ.");
    expect(rows[1]?.output.text).toContain("Net 1.000001");
    expect(rows[2]?.output.links).toHaveLength(2);
    oldAvailable = false;
    expect((await walletAnalysis(plan, reader))[0]?.output.table?.[1]?.[2]).toBe("—");
});

test("period flows use matched windows, signed exact units, and volume weighted counterparty concentration", () => {
    const result = flowAnalysis(owner, 1n, 10000n, [log(5000, 3000000n), log(5001, 1000000n, false)]);
    expect(result.periods).toEqual({
        blocks: 5000,
        prior: {received: "3", sent: "0", count: 1, net: "3"},
        current: {received: "0", sent: "1", count: 1, net: "-1"},
        delta: "-4",
    });
    expect(result.topShare).toBe(75);
    const large = flowAnalysis(owner, 0n, 3n, [log(0, 10n ** 32n), log(3, 10n ** 32n - 1n, false)]);
    expect(large.net).toBe("0.000001");
    expect(large.topShare).toBe(50);
    const empty = flowAnalysis(owner, 0n, 0n, []);
    expect(empty.topShare).toBeNull();
    expect(empty.periods).toBeNull();
});
