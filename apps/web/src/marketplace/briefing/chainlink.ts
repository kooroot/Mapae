import {createPublicClient, formatUnits, http, parseAbi, type Address} from "viem";
import {optimism} from "viem/chains";
import type {Service} from "../service";
import {MAX_PRICE_GAP, MAX_TIME_GAP, QUOTE_TTL, symbols, type Coin, type Market, type PriceCheck, type Quote} from "./watch";

// OP Mainnet standard USD proxies, checked against the Chainlink directory on 2026-12-20.
// https://docs.chain.link/data-feeds/price-feeds/addresses?network=optimism
export const PROXIES = {
    BTC: "0xD702DD976Fb76Fffc2D3963D037dfDae5b04E593",
    ETH: "0x13e3Ee699D1909E989722E753853AE30b17e08c5",
    XRP: "0x8788F0DBDa7678244Ac7FF09d963d7696D56A8a0",
    SOL: "0xC663315f7aF904fbbB0F785c32046dFA03e85270",
    DOGE: "0xC6066533917f034Cf610c08e1fe5e9c7eADe0f54",
    BNB: "0xD38579f7cBD14c22cF1997575eA8eF7bfe62ca2c",
    ADA: "0x43dEa17DeE1ca50c6266acb59b32659E44D3ee5D",
    TRX: "0x0E09921cf7801A5aD47B892C8727593275625a9f",
    LINK: "0xCc232dcFAAE6354cE191Bd574108c1aD03f86450",
    AVAX: "0x5087Dc69Fd3907a016BD42B38022F7f024140727",
    SUI: "0xEaf1a9fe242aa9928faedc6CE7e09aD4875f7133",
    DOT: "0x28e67BAeEB5dE7A788f3Dde6CF6ee491369Bb3Fa",
    LTC: "0x45954efBD01f5A12428A09E4C38b8434C3dD4Ac3",
    BCH: "0x33E047119359161288bcB143e0C15467C7151d4c",
    AAVE: "0x338ed6787f463394D24813b297401B9F05a8C9d1",
    UNI: "0x11429eE838cC01071402f21C219870cbAc0a59A0",
    XLM: "0x799A346e7dBfa0f66Ad0961259366F93A1ee34C4",
    NEAR: "0xca6fa4b8CB365C02cd3Ba70544EFffe78f63ac82",
    SHIB: "0xd1e56e7657C0E0d20c0e11C2B6ae0D90932d5665",
    USDT: "0xECef79E109e997bCA29c1c0897ec9d7b03647F5E",
} as const satisfies Record<Coin, Address>;
const sequencer = "0x371EAD81c9102C9BF4874A9075FFFf170F2Ee389"; // OP sequencer uptime feed
const aggregator = parseAbi([
    "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
    "function description() view returns (string)",
    "function decimals() view returns (uint8)",
]);
const blockInfo = parseAbi([
    "function getChainId() view returns (uint256)",
    "function getBlockNumber() view returns (uint256)",
    "function getCurrentBlockTimestamp() view returns (uint256)",
]);
const calls = [
    ...(["getChainId", "getBlockNumber", "getCurrentBlockTimestamp"] as const).map((functionName) => ({
        address: optimism.contracts.multicall3.address,
        abi: blockInfo,
        functionName,
    })),
    {address: sequencer, abi: aggregator, functionName: "latestRoundData"},
    ...symbols.flatMap((coin) =>
        (["description", "decimals", "latestRoundData"] as const).map((functionName) => ({
            address: PROXIES[coin],
            abi: aggregator,
            functionName,
        })),
    ),
] as const;

type Reference = {at: number; usd: number; block: number};
type References = Partial<Record<Coin, Reference>>;
function round(row: unknown): row is readonly [bigint, bigint, bigint, bigint, bigint] {
    return Array.isArray(row) && row.length === 5 && row.every((n) => typeof n === "bigint") && row[0]! > 0n && row[3]! > 0n;
}

/** One fixed read-only eth_call. Block context, sequencer status and all prices come from the same OP block. */
export async function references(fetcher: Service["fetcher"], now: number): Promise<References> {
    const client = createPublicClient({
        chain: optimism,
        transport: http(optimism.rpcUrls.default.http[0], {
            fetchFn: (url, init) => fetcher(String(url), init),
            fetchOptions: {redirect: "manual"},
            maxResponseBodySize: 65536,
            retryCount: 0,
            timeout: 5500,
        }),
    });
    const results = await client.multicall({contracts: calls, allowFailure: true, batchSize: 4096});
    const [network, height, time, uptime, ...readings] = results.map((r) => r.result);
    if (network !== BigInt(optimism.id) || typeof height !== "bigint" || typeof time !== "bigint" || !round(uptime)) return {};
    const block = Number(height),
        blockAt = Number(time) * 1000;
    if (!Number.isSafeInteger(block) || block <= 0 || blockAt > now + 60_000 || blockAt < now - 120_000) return {};
    if (uptime[1] !== 0n || uptime[2] <= 0n || time - uptime[2] <= 3600n || uptime[3] > time) return {};
    const feeds: References = {};
    for (const [i, coin] of symbols.entries()) {
        const [name, decimals, reading] = readings.slice(3 * i, 3 * i + 3);
        if (name !== coin + " / USD" || decimals !== 8 || !round(reading)) continue;
        const [, answer, , updated] = reading;
        if (answer <= 0n || updated > time || updated < time - 86_400n) continue;
        feeds[coin] = {at: Number(updated) * 1000, usd: Number(formatUnits(answer, decimals)), block};
    }
    return feeds;
}

export function compare(quote: Quote, reference: Reference | undefined, now: number): PriceCheck {
    if (!reference) return {status: "unavailable"};
    const {at, block, usd} = reference;
    if (at < now - QUOTE_TTL || quote.at < now - QUOTE_TTL || Math.abs(at - quote.at) > MAX_TIME_GAP)
        return {status: "delayed", at, block};
    const gap = Number(((Math.abs(usd - quote.usd) / quote.usd) * 100).toFixed(10));
    return {status: gap <= MAX_PRICE_GAP ? "matched" : "diverged", gap, at, block};
}

export function crossCheck(market: Market, feeds: References, now: number) {
    for (const coin of symbols) {
        const quote = market.coins[coin];
        if (quote) quote.check = compare(quote, feeds[coin], now);
    }
    return market;
}
