import {expect, test} from "bun:test";
import {giwaSepolia, MOCK_USDC} from "@mapae/shared";
import {getAddress, toHex, type PublicClient} from "viem";
import {parseAgentReply, parseAgentRequest, TEXT_TOOLS} from "./agent";
import {agentResponse} from "./agent-api";
import {SERVICES} from "./Catalog";
import {marketData} from "./data-api";
import {DATA_TOOLS, dataRequest, detectDataTool} from "./data-tools";
import {marketTestDb} from "./market-test-db";

const owner = getAddress(toHex(21, {size: 20})),
    other = getAddress(toHex(22, {size: 20}));
const chain = {
    getChainId: async () => giwaSepolia.id,
    getBlock: async () => ({number: 20_000n, timestamp: 100n, gasLimit: 100n, gasUsed: 15n, transactions: [{}], baseFeePerGas: 1n}),
};

test("ten tools have distinct Korean and English listings", () => {
    const keys = [...TEXT_TOOLS, ...DATA_TOOLS].sort();
    expect(keys.length).toBe(10);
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
                    return {response: "4월 8일"};
                },
            },
            "unit",
            123_000,
        );
        expect(await response.json()).toEqual({action: tool, answer: "4월 8일"});
    }
    expect(new Set(calls).size).toBe(5);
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
    expect(detectDataTool("Transfers for " + owner)).toEqual({tool: "flows", value: owner});
    expect(detectDataTool("gas price on GIWA")).toEqual({tool: "fees"});
    expect(detectDataTool("잔액 " + toHex(5, {size: 32}))).toBeUndefined();
    expect(detectDataTool("잔액 " + owner + " " + other)).toBeUndefined();
});

test("a fixed block range excludes transfers to self and reports a negative net accurately", async () => {
    const client = {
        ...chain,
        getLogs: async ({args, address, fromBlock, toBlock}: {args: {to?: string}; address: string; fromBlock: bigint; toBlock: bigint}) => {
            expect(address).toBe(MOCK_USDC.address);
            expect([fromBlock, toBlock]).toEqual([10_001n, 20_000n]);
            return [
                {args: {from: owner, to: owner, value: 10_000_000n}},
                {args: args.to ? {from: other, to: owner, value: 250_000n} : {from: owner, to: other, value: 750_000n}},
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
