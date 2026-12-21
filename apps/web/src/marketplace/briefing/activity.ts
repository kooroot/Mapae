import {giwaSepolia} from "@mapae/shared";
import {formatEther, getAddress, isAddress, isHash, type Address, type Hex} from "viem";
import {error, json, object} from "../../lib/siwe-session";
import type {Service} from "../service";
import {snapshot} from "./snapshot";

type Movement = {hash: Hex; from: Address; to: Address; amount: string; block: number};

/** The explorer's first page is a sample of top-level transactions, not a complete block or an account history. */
export function nativeActivity(input: unknown, now: number) {
    if (!object(input) || !Array.isArray(input.items) || !input.items.length || input.items.length > 50) return null;
    const seen = new Set<string>();
    const moves: Movement[] = [];
    const senders = new Set<Address>(),
        recipients = new Set<Address>();
    let total = 0n,
        largest = 0n,
        latest = 0,
        height = 0;
    for (const row of input.items as unknown[]) {
        if (
            !object(row) ||
            typeof row.hash !== "string" ||
            !isHash(row.hash) ||
            seen.has(row.hash.toLowerCase()) ||
            typeof row.block_number !== "number" ||
            !Number.isSafeInteger(row.block_number) ||
            row.block_number < 0 ||
            typeof row.timestamp !== "string" ||
            (row.status !== "ok" && row.status !== "error")
        )
            return null;
        const at = Date.parse(row.timestamp);
        if (!Number.isFinite(at) || at > now + 60_000) return null;
        seen.add(row.hash.toLowerCase());
        height = Math.max(height, row.block_number);
        latest = Math.max(at, latest);
        if (row.status !== "ok") continue;
        if (typeof row.value !== "string" || !/^\d{1,78}$/.test(row.value)) return null;
        const value = BigInt(row.value);
        if (!value || row.to === null) continue;
        if (
            !object(row.from) ||
            !object(row.to) ||
            typeof row.from.hash !== "string" ||
            typeof row.to.hash !== "string" ||
            !isAddress(row.from.hash) ||
            !isAddress(row.to.hash)
        )
            return null;
        const from = getAddress(row.from.hash),
            to = getAddress(row.to.hash);
        if (from === to) continue;
        total += value;
        if (value > largest) largest = value;
        senders.add(from);
        recipients.add(to);
        moves.push({from, to, hash: row.hash, amount: formatEther(value), block: row.block_number});
    }
    if (latest < now - 15 * 60_000) return null;
    return {
        sample: seen.size,
        count: moves.length,
        block: height,
        at: latest,
        total: formatEther(total),
        largest: formatEther(largest),
        senders: senders.size,
        recipients: recipients.size,
        recent: moves.slice(0, 6),
    };
}

export type Activity = NonNullable<ReturnType<typeof nativeActivity>>;
export async function activityApi(url: URL, fetcher: Service["fetcher"], now: number, cache?: Promise<Cache>) {
    const data = await snapshot(
        url,
        fetcher,
        now,
        await cache?.catch(() => undefined),
        "activity",
        giwaSepolia.blockExplorers.default.url + "/api/v2/transactions",
        60,
        1024 * 1024,
        (body) => nativeActivity(JSON.parse(body), now),
    );
    return data ? json(data) : error("unavailable", 503);
}
