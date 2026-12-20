import {BaseError, createPublicClient, formatUnits, http, HttpRequestError, parseAbi, RpcRequestError, TimeoutError} from "viem";
import {optimism} from "viem/chains";
import type {Service} from "../service";
import {MAX_PRICE_GAP, MAX_TIME_GAP, QUOTE_TTL, symbols, type Coin, type Market, type PriceCheck, type Quote} from "./watch";

import {PROXIES} from "./proxies";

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
export type References = Partial<Record<Coin, Reference>>;
function round(row: unknown): row is readonly [bigint, bigint, bigint, bigint, bigint] {
    return Array.isArray(row) && row.length === 5 && row.every((n) => typeof n === "bigint") && row[0]! > 0n && row[3]! > 0n;
}

/** One fixed read-only eth_call. Block context, sequencer status and all prices come from the same OP block. */
export function chainReader(fetcher: Service["fetcher"], endpoint: string = optimism.rpcUrls.default.http[0]) {
    const client = createPublicClient({
        chain: optimism,
        transport: http(endpoint, {
            fetchFn: (url, init) => fetcher(String(url), init),
            fetchOptions: {redirect: "manual"},
            maxResponseBodySize: 65536,
            retryCount: 0,
            timeout: 4800,
        }),
    });
    return async (now: number, blockNumber?: number, majorsOnly = false) => {
        // Four context calls followed by three per asset. BTC and ETH lead the fixed basket.
        const results = await client.multicall({
            contracts: majorsOnly ? calls.slice(0, 10) : calls,
            blockNumber: blockNumber === undefined ? undefined : BigInt(blockNumber),
            allowFailure: true,
            batchSize: 4096,
        });
        // With allowFailure, viem reports a rejected RPC call on each result.
        // Log it once, without the endpoint, request body or response text.
        if (blockNumber !== undefined && results[0]?.status === "failure") {
            const error = results[0].error;
            const cause =
                error instanceof BaseError
                    ? error.walk((e) => e instanceof HttpRequestError || e instanceof RpcRequestError || e instanceof TimeoutError)
                    : null;
            console.warn("MAPAE observation unavailable", {
                blockNumber,
                reason: cause?.name ?? "multicall",
                status: cause instanceof HttpRequestError || cause instanceof RpcRequestError ? cause.status : undefined,
                code: cause instanceof RpcRequestError ? cause.code : undefined,
            });
            return null;
        }
        const [network, height, time, uptime, ...readings] = results.map((r) => r.result);
        if (network !== BigInt(optimism.id) || typeof height !== "bigint" || typeof time !== "bigint" || !round(uptime))
            return null;
        const block = Number(height),
            blockAt = Number(time) * 1000;
        if (!Number.isSafeInteger(block) || block <= 0 || blockAt > now + 60_000 || blockAt < now - 120_000) return null;
        if (blockNumber !== undefined && (block !== blockNumber || Math.abs(blockAt - now) >= 2000)) return null;
        if (uptime[1] !== 0n || uptime[2] <= 0n || time - uptime[2] <= 3600n || uptime[3] > time) return null;
        const feeds: References = {};
        for (const [i, coin] of symbols.entries()) {
            const [name, decimals, reading] = readings.slice(3 * i, 3 * i + 3);
            if (name !== coin + " / USD" || decimals !== 8 || !round(reading)) continue;
            const [, answer, , updated] = reading;
            if (answer <= 0n || updated > time || updated < time - 86_400n) continue;
            const usd = Number(formatUnits(answer, decimals));
            if (usd > 1e14) continue;
            feeds[coin] = {at: Number(updated) * 1000, usd, block};
        }
        return {at: blockAt, block, feeds};
    };
}

export async function references(fetcher: Service["fetcher"], now: number): Promise<References> {
    return (await chainReader(fetcher)(now))?.feeds ?? {};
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
