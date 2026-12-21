import {expect, test} from "bun:test";
import {giwaSepolia, MOCK_USDC} from "@mapae/shared";
import {getAddress, toHex, type PublicClient} from "viem";
import {parseAgentReply, parseAgentRequest, TEXT_TOOLS} from "./agent";
import {agentResponse} from "./agent-api";
import {SERVICES} from "./Catalog";
import {flowAnalysis} from "./flow-analysis";
import {marketData} from "./data-api";
import {DATA_TOOLS, dataRequest, detectDataTool} from "./data-tools";
import {marketTestDb} from "./market-test-db";

const owner = getAddress(toHex(21, {size: 20})),
    other = getAddress(toHex(22, {size: 20}));
const chain = {
    getChainId: async () => giwaSepolia.id,
    getBlock: async () => ({number: 20_000n, timestamp: 100n, gasLimit: 100n, gasUsed: 15n, transactions: [{}], baseFeePerGas: 1n}),
};

test("seven official agents and eleven other services have distinct Korean and English listings", () => {
    const keys = ["daily", "radar", "whales", "explorer", "wallet", "releases", "evidence", "briefing", ...TEXT_TOOLS, ...DATA_TOOLS].sort();
    expect(keys.length).toBe(18);
    for (const locale of ["ko", "en"] as const) {
        expect(Object.keys(SERVICES[locale]).sort()).toEqual(keys);
        expect(new Set(Object.values(SERVICES[locale]).map((v) => v.name)).size).toBe(keys.length);
    }
});

test("structured text tools share the model cap and reject an answer for another action", async () => {
    using state = marketTestDb();
    const calls: string[] = [];
    for (const tool of TEXT_TOOLS) {
        const input = parseAgentRequest({tool, locale: "ko", prompt: "4월 8일 보고서 전달", candidates: [], previous: ""})!;
        expect(parseAgentReply({action: "help"}, input)).toBeNull();
        const response = await agentResponse(
            input,
            state.repo,
            {
                run: async (_name, args) => {
                    calls.push(JSON.stringify(args));
                    if (tool === "translate") expect(JSON.stringify(args)).toContain("Korean source into English");
                    return {response: "4월 8일"};
                },
            },
            "unit",
            123_000,
        );
        expect(await response.json()).toEqual({action: tool, answer: "4월 8일"});
    }
    expect(new Set(calls).size).toBe(5);
    const prompt = "Introducing the Ethereum Kernel";
    const translated = await agentResponse(
        {tool: "translate", locale: "ko", prompt, candidates: [], previous: ""},
        state.repo,
        {
            run: async (_name, args) => {
                const {messages} = JSON.parse(JSON.stringify(args));
                expect(messages[0].content).toContain("English source into Korean");
                expect(messages[1]).toEqual({role: "user", content: prompt});
                return {response: "이더리움 커널 소개"};
            },
        },
        "unit",
        123_000,
    );
    expect(await translated.json()).toEqual({action: "translate", answer: "이더리움 커널 소개"});
});

test("GIWA routes never accept a network, freeform URL, extra parameter or malformed identifier", () => {
    for (const input of [
        {tool: "network", value: "x"},
        {tool: "fees", url: "https://wrong.invalid"},
        {tool: "receipt", value: owner},
        {tool: "account", value: "0x00"},
        {tool: "flows", value: toHex(0, {size: 20})},
        {tool: "rpc"},
    ])
        expect(dataRequest(input)).toBeNull();
    expect(detectDataTool(owner + " 잔액 조회")).toEqual({tool: "account", value: owner});
    expect(detectDataTool("온체인 자금 이동 분석 " + owner)).toEqual({tool: "flows", value: owner});
    expect(detectDataTool("Transfers for " + owner)).toEqual({tool: "flows", value: owner});
    expect(detectDataTool("gas price on GIWA")).toEqual({tool: "fees"});
    expect(detectDataTool("잔액 " + toHex(5, {size: 32}))).toBeUndefined();
    expect(detectDataTool("잔액 " + owner + " " + other)).toBeUndefined();
});

test("a fixed block range excludes transfers to self and reports a negative net accurately", async () => {
    const client = {
        ...chain,
        getLogs: async ({
            args,
            address,
            fromBlock,
            toBlock,
        }: {
            args: {to?: string};
            address: string;
            fromBlock: bigint;
            toBlock: bigint;
        }) => {
            expect(address).toBe(MOCK_USDC.address);
            expect([fromBlock, toBlock]).toEqual([10_001n, 20_000n]);
            const log = {address, blockNumber: toBlock, removed: false, transactionHash: toHex(1, {size: 32})};
            return [
                {...log, logIndex: 0, args: {from: owner, to: owner, value: 10_000_000n}},
                {
                    ...log,
                    logIndex: args.to ? 1 : 2,
                    args: args.to ? {from: other, to: owner, value: 250_000n} : {from: owner, to: other, value: 750_000n},
                },
            ];
        },
    } as unknown as PublicClient;
    expect(await marketData({tool: "flows", value: owner}, client)).toMatchObject({sent: "0.75", received: "0.25", net: "-0.5"});
});

test("a network mismatch or invalid receipt cannot turn into a confirmed transfer", async () => {
    const wrong = {...chain, getChainId: async () => 1} as unknown as PublicClient;
    await expect(marketData({tool: "network"}, wrong)).rejects.toThrow("wrong_chain");
    const client = {...chain, getTransactionReceipt: async () => ({transactionHash: toHex(4, {size: 32})})} as unknown as PublicClient;
    await expect(marketData({tool: "receipt", value: toHex(3, {size: 32})}, client)).rejects.toThrow("wrong_receipt");
    expect(await marketData({tool: "network"}, client)).toMatchObject({transactions: 1, gas: 15});
});
test("flow summaries deduplicate logs, isolate the token and block range, and keep base-unit precision", () => {
    const event = {
        address: MOCK_USDC.address,
        transactionHash: toHex(1, {size: 32}),
        logIndex: 0,
        blockNumber: 1n,
        removed: false,
        args: {from: other, to: owner, value: 9007199254740993n},
    };
    const debit = {...event, logIndex: 1, blockNumber: 10_000n, args: {from: owner, to: other, value: 9007199254740994n}};
    const result = flowAnalysis(owner, 1n, 10_000n, [
        event,
        event,
        debit,
        {...event, logIndex: 2, removed: true},
        {...event, logIndex: 3, address: other},
        {...event, logIndex: 4, blockNumber: 10_001n},
        {...event, logIndex: 5, blockNumber: 0n},
        {...event, logIndex: 6, args: {from: other, to: getAddress(toHex(11, {size: 20})), value: 10n}},
        {...event, logIndex: 7, args: {from: owner, to: other, value: 0n}},
    ]);
    expect(result).toMatchObject({received: "9007199254.740993", sent: "9007199254.740994", net: "-0.000001", count: 2, parties: 1});
    expect(result.intervals).toHaveLength(10);
    expect(result.intervals[0]).toMatchObject({start: "1", count: 1, net: result.received});
    expect(result.intervals[9]).toMatchObject({start: "9001", count: 1, sent: result.sent});
    expect(result.largest).toMatchObject({received: false, block: "10000", index: 1, party: other});
    expect(result.recent.map((x) => x.index)).toEqual([1, 0]);
    expect(result.top).toEqual([{party: other, count: 2, received: result.received, sent: result.sent, net: result.net}]);
});

test("flow views bound recent events and counterparties without truncating the aggregate", () => {
    const logs = Array.from({length: 15}, (_, i) => ({
        address: MOCK_USDC.address,
        transactionHash: toHex(1, {size: 32}),
        logIndex: i,
        blockNumber: 1n,
        removed: false,
        args: {from: toHex(100 + i, {size: 20}), to: owner, value: BigInt(i + 1) * 1000000n},
    }));
    const data = flowAnalysis(owner, 0n, 10n, logs);
    expect(data).toMatchObject({received: "120", count: 15, parties: 15});
    expect(data.top.map((t) => t.received)).toEqual(["15", "14", "13", "12", "11"]);
    expect(data.recent.map((t) => t.index)).toEqual([14, 13, 12, 11, 10, 9, 8, 7]);
    expect(flowAnalysis(owner, 0n, 10n, [])).toMatchObject({net: "0", count: 0, largest: null, top: [], recent: []});
});
