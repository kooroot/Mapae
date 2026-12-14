import {MOCK_USDC} from "@mapae/shared";
import {formatUnits, getAddress, isAddressEqual, isHash, type Address, type Hex} from "viem";

type Transfer = {
    address: Address;
    args: {from: Address; to: Address; value: bigint};
    blockNumber: bigint;
    logIndex: number;
    removed: boolean;
    transactionHash: Hex;
};
type Totals = {incoming: bigint; outgoing: bigint; count: number};
const empty = (): Totals => ({incoming: 0n, outgoing: 0n, count: 0});
const amount = (value: bigint) => formatUnits(value, MOCK_USDC.decimals);
function totals({incoming, outgoing, count}: Totals) {
    return {received: amount(incoming), sent: amount(outgoing), net: amount(incoming - outgoing), count};
}
const volume = (t: Totals) => t.incoming + t.outgoing;

/** Count a log once even if the RPC repeats it. Keep all token arithmetic in base units. */
export function flowAnalysis(address: Address, fromBlock: bigint, head: bigint, logs: Transfer[], minOut?: bigint) {
    const summary = empty();
    const buckets = Array.from({length: Number((head - fromBlock) / 1000n) + 1}, empty);
    const accounts = new Map<Address, Totals>();
    const seen = new Set<string>();
    const entries: Array<
        Pick<Transfer, "transactionHash" | "logIndex" | "blockNumber"> & {party: Address; received: boolean; value: bigint}
    > = [];
    for (const {
        args: {from, to, value},
        address: token,
        transactionHash,
        blockNumber,
        logIndex,
        removed,
    } of logs) {
        if (
            removed ||
            !isAddressEqual(token, MOCK_USDC.address) ||
            value <= 0n ||
            isAddressEqual(from, to) ||
            typeof blockNumber !== "bigint" ||
            blockNumber < fromBlock ||
            blockNumber > head ||
            !isHash(transactionHash) ||
            !Number.isSafeInteger(logIndex) ||
            logIndex < 0
        )
            continue;
        const received = isAddressEqual(to, address);
        if (!received && !isAddressEqual(from, address)) continue;
        const id = transactionHash.toLowerCase() + "-" + logIndex;
        if (seen.has(id)) continue;
        seen.add(id);
        const party = getAddress(received ? from : to);
        const account = accounts.get(party) ?? empty();
        accounts.set(party, account);
        for (const tally of [summary, account, buckets[Number((blockNumber - fromBlock) / 1000n)]!]) {
            tally[received ? "incoming" : "outgoing"] += value;
            tally.count++;
        }
        entries.push({party, received, transactionHash, logIndex, blockNumber, value});
    }
    entries.sort((a, b) => Number(b.blockNumber - a.blockNumber) || b.logIndex - a.logIndex);
    const present = (entry: (typeof entries)[number]) => ({
        party: entry.party,
        received: entry.received,
        hash: entry.transactionHash,
        index: entry.logIndex,
        block: entry.blockNumber.toString(),
        amount: amount(entry.value),
    });
    const largest = entries.reduce<(typeof entries)[number] | null>((best, item) => (!best || item.value > best.value ? item : best), null);
    const out = minOut === undefined ? null : entries.filter(e => !e.received && e.value >= minOut);
    return {
        ...(out ? {flagged:{count:out.length,entries:out.slice(0,20).map(present)}} : {}),
        address,
        fromBlock: fromBlock.toString(),
        ...totals(summary),
        parties: accounts.size,
        top: [...accounts]
            .sort(([, a], [, b]) => (volume(a) === volume(b) ? 0 : volume(a) > volume(b) ? -1 : 1))
            .slice(0, 5)
            .map(([party, stats]) => ({party, ...totals(stats)})),
        intervals: buckets.map((stats, i) => ({...totals(stats), start: String(fromBlock + BigInt(i) * 1000n)})),
        largest: largest && present(largest),
        recent: entries.slice(0, 8).map(present),
    };
}
