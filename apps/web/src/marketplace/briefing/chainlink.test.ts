import {expect, test} from "bun:test";
import {decodeFunctionData, encodeAbiParameters, encodeFunctionResult, multicall3Abi, parseAbiParameters, type Hex} from "viem";
import {optimism} from "viem/chains";
import {compare, PROXIES, references} from "./chainlink";
import {MAX_TIME_GAP, QUOTE_TTL, symbols, type Quote} from "./watch";

const now = Date.parse("2026-12-14T08:00:00Z");
const time = BigInt(now / 1000);
const block = 160000000;
const success = (returnData: Hex) => ({success: true, returnData});
const uint = (value: bigint) => success(encodeAbiParameters(parseAbiParameters("uint256"), [value]));
const name = (value: string) => success(encodeAbiParameters(parseAbiParameters("string"), [value]));
const round = (value: bigint, at = time, started = at) =>
    success(encodeAbiParameters(parseAbiParameters("uint80,int256,uint256,uint256,uint80"), [1n, value, started, at, 1n]));
const result = () => [
    uint(10n),
    uint(BigInt(block)),
    uint(time),
    round(0n, time - 7200n),
    ...symbols.flatMap((s) => [name(s + " / USD"), uint(8n), round(12345678000n)]),
];

function rpc(readings: ReturnType<typeof result>, requests: string[] = []) {
    return async (url: string, init?: RequestInit) => {
        const {id, method, params} = JSON.parse(String(init?.body));
        const {args, functionName} = decodeFunctionData({abi: multicall3Abi, data: params[0].data});
        requests.push([url, init?.method, init?.redirect, method, params[0].to, params[1], functionName].join(" "));
        if (functionName !== "aggregate3" || args[0].length !== 64) throw Error("wrong call count");
        const targets = args[0].slice(4).map((call) => call.target.toLowerCase());
        expect(targets).toEqual(symbols.flatMap((coin) => Array(3).fill(PROXIES[coin].toLowerCase())));
        return Response.json({
            jsonrpc: "2.0",
            id,
            result: encodeFunctionResult({
                abi: multicall3Abi,
                functionName,
                result: readings,
            }),
        });
    };
}

test("one read-only OP Mainnet multicall checks the network, block, sequencer and all 20 USD feeds", async () => {
    const sent: string[] = [];
    const data = await references(rpc(result(), sent), now);
    expect(Object.keys(data)).toEqual(symbols);
    expect(data.ETH).toEqual({at: now, usd: 123.45678, block});
    expect(sent).toEqual([
        "https://mainnet.optimism.io/ POST manual eth_call " + optimism.contracts.multicall3.address + " latest aggregate3",
    ]);
});

test("wrong chain, stale block or an offline or recently restarted OP sequencer yields no comparisons", async () => {
    for (const [i, bad] of [
        [0, uint(1n)],
        [1, uint(0n)],
        [2, uint(time - 121n)],
        [2, uint(time + 61n)],
        [3, round(1n, time - 7200n)],
        [3, round(0n, time - 3600n)],
        [3, round(0n, time, 0n)],
    ] as const) {
        const readings = result();
        readings[i] = bad;
        expect(await references(rpc(readings), now)).toEqual({});
    }
});

test("an invalid symbol, unit, price, round time or a reverted call invalidates only that feed", async () => {
    const readings = result();
    readings[4] = name("BTC / EUR");
    readings[8] = uint(18n);
    readings[12] = round(0n);
    readings[15] = round(12n, time + 1n);
    readings[18] = {success: false, returnData: "0x"};
    readings[21] = round(-1n);
    readings[24] = round(12n, time - 86401n);
    expect(Object.keys(await references(rpc(readings), now))).toEqual(symbols.slice(7));
});

test("the 1% price and 5-minute time limits are inclusive, old or unavailable data cannot match", () => {
    const usd: Quote = {at: now, usd: 1, day: 1, hour: 0, check: {status: "unavailable"}};
    const reference = {at: now - MAX_TIME_GAP, usd: 0.99, block};
    expect(compare(usd, reference, now)).toMatchObject({status: "matched", gap: 1});
    expect(compare(usd, {...reference, usd: 1.01}, now).status).toBe("matched");
    expect(compare(usd, {...reference, usd: 1.010001}, now).status).toBe("diverged");
    expect(compare(usd, {...reference, at: reference.at - 1}, now).status).toBe("delayed");
    expect(compare(usd, {...reference, at: now}, now + QUOTE_TTL + 1).status).toBe("delayed");
    expect(compare(usd, undefined, now)).toEqual({status: "unavailable"});
});
