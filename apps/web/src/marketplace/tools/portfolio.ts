import {explorerAddressUrl, explorerTxUrl, fromTokenAmount, giwaSepolia, MOCK_USDC, parseNodeRpcUrl, toTokenAmount} from "@mapae/shared";
import {createPublicClient, erc20Abi, formatEther, formatUnits, getAddress, http, parseEther, type PublicClient} from "viem";
import {rpcUrl} from "../../lib/config";
import {marketData, tokenLogs} from "../data-api";
import {flowAnalysis, presentTransfer, tokenTransfers} from "../flow-analysis";
import {ToolError, type Plan, type Sample, type Snapshot} from "./model";

const blocks = 10000n;
const first = (end: bigint) => (end >= blocks ? end - blocks + 1n : 0n);
const units = (value: bigint) => formatUnits(value, MOCK_USDC.decimals);

export async function walletAnalysis(plan: Plan, client: PublicClient): Promise<Sample[]> {
    const ko = plan.locale === "ko",
        owner = getAddress(plan.inputs[0]!);
    const account = await marketData({tool: "account", value: owner}, client);
    if (account.tool !== "account") throw new ToolError("offline");
    const end = BigInt(account.block),
        start = first(end);
    const balance = (address: typeof owner) =>
        client.readContract({
            address: MOCK_USDC.address,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [address],
            blockNumber: start - 1n,
        });
    const [logs, prior] = await Promise.all([
        tokenLogs(client, owner, start, end),
        start > 0n
            ? Promise.allSettled([
                  client.getBalance({address: owner, blockNumber: start - 1n}),
                  balance(owner),
                  balance(account.payer),
              ])
            : [],
    ]);
    const flows = flowAnalysis(owner, start, end, logs);
    const delta = (i: number, current: bigint, format: (value: bigint) => string) => {
        const old = prior[i];
        if (old?.status !== "fulfilled") return "—";
        return (current > old.value ? "+" : "") + format(current - old.value);
    };
    const accountName = ko ? "결제 계정" : "Payer";
    const positions = [
        ["ETH", account.ownerEth, delta(0, parseEther(account.ownerEth), formatEther)],
        [MOCK_USDC.symbol, account.ownerMusdc, delta(1, toTokenAmount(account.ownerMusdc), units)],
        [accountName + " · " + MOCK_USDC.symbol, account.payerMusdc, delta(2, toTokenAmount(account.payerMusdc), units)],
    ];
    const ownerStart = prior[1];
    const mismatch = ownerStart?.status === "fulfilled" && units(toTokenAmount(account.ownerMusdc) - ownerStart.value) !== flows.net;
    const period = (ko ? "GIWA Sepolia · 블록 " : "GIWA Sepolia · blocks ") + start + "–" + end;
    const text = [
        period,
        (ko ? "현재 잔액 " : "Balance ") + account.ownerEth + " ETH · " + account.ownerMusdc + " " + MOCK_USDC.symbol,
        ko
            ? "증감은 첫 블록 직전 잔액과 비교합니다. 결제 계정은 별도로 표시합니다."
            : "Changes start just before the first block. Payer balances are separate.",
        positions.some((r) => r[2] === "—")
            ? ko
                ? "과거 잔액을 읽지 못한 항목은 —로 표시합니다."
                : "A dash means the historical balance is unavailable."
            : "",
        mismatch
            ? ko
                ? "잔액 변화와 전송 합계가 다릅니다. 탐색기에서 원문을 확인하세요."
                : "Balance changes and indexed transfers differ. Verify them in the explorer."
            : "",
    ]
        .filter(Boolean)
        .join("\n");
    const amounts = ko
        ? `입금 ${flows.received} · 출금 ${flows.sent} · 순변동 ${flows.net} ${MOCK_USDC.symbol}`
        : `In ${flows.received} · Out ${flows.sent} · Net ${flows.net} ${MOCK_USDC.symbol}`;
    return [
        {
            id: owner,
            lines: positions.map((row) => row.join(" · ")),
            output: {
                title: ko ? "지갑 분석" : "Wallet Analyst",
                text,
                table: [[ko ? "자산" : "Asset", ko ? "현재" : "Balance", ko ? "증감" : "Change"], ...positions],
                links: [
                    {title: owner, url: explorerAddressUrl(owner)},
                    {title: accountName + " · " + account.payer, url: explorerAddressUrl(account.payer)},
                ],
            },
        },
        {
            id: "transfers",
            lines: [amounts, String(flows.count), ...flows.recent.map((row) => row.hash + "#" + row.index)],
            output: {
                title: ko ? "테스트 토큰 이체 내역" : "Test token transfers",
                text:
                    amounts +
                    "\n" +
                    (ko
                        ? `전체 ${flows.count}건 중 최근 ${flows.recent.length}건 · 본인 간 이체 제외`
                        : `Latest ${flows.recent.length} of ${flows.count} · self-transfers excluded`),
                table: [
                    [ko ? "블록" : "Block", ko ? "방향" : "Direction", ko ? "금액" : "Amount", ko ? "상대 주소" : "Counterparty"],
                    ...flows.recent.map((r) => [r.block, r.received ? (ko ? "입금" : "In") : ko ? "출금" : "Out", r.amount, r.party]),
                ],
                links: flows.recent.map((r) => ({title: "Tx " + r.hash.slice(0, 10) + "… #" + r.index, url: explorerTxUrl(r.hash)})),
            },
        },
        {
            id: "counterparties",
            lines: flows.top.map((r) => [r.party, r.count, r.received, r.sent].join(" · ")),
            output: {
                title: ko ? "주요 상대 주소" : "Top counterparties",
                text: ko
                    ? `총 ${flows.parties}개 주소 · 입출금 합계 기준 최대 5개` +
                      (flows.topShare === null ? "" : ` · 1위 비중 ${flows.topShare}%`)
                    : `${flows.parties} addresses · up to five by total volume` +
                      (flows.topShare === null ? "" : ` · top share ${flows.topShare}%`),
                table: [
                    [ko ? "주소" : "Address", ko ? "횟수" : "Count", ko ? "입금" : "In", ko ? "출금" : "Out", ko ? "순변동" : "Net"],
                    ...flows.top.map((r) => [r.party, String(r.count), r.received, r.sent, r.net]),
                ],
                links: flows.top.map((r) => ({title: r.party.slice(0, 10) + "…", url: explorerAddressUrl(r.party)})),
            },
        },
    ];
}

// Four windows, two directions each. The longest catch-up takes 16 log batches
// instead of 128 HTTP calls. Keep this transport separate from settlement clients.
const windows = 4;
export function whaleReader(url = rpcUrl) {
    return createPublicClient({
        chain: giwaSepolia,
        transport: http(parseNodeRpcUrl(url), {
            batch: {batchSize: windows * 2},
            retryCount: 1,
            timeout: 5000,
            fetchOptions: {redirect: "manual"},
        }),
    });
}

// GIWA limits eth_getLogs to 10,000 blocks. Commit the cursor with the encrypted result
// only after every range and both directions succeed. Start at the next unprocessed block.
export async function whaleWatch(plan: Plan, client: PublicClient, previous: Snapshot[]): Promise<Sample[]> {
    const ko = plan.locale === "ko";
    const address = getAddress(plan.inputs[0]!);
    const threshold = toTokenAmount(plan.focus);
    if ((await client.getChainId()) !== giwaSepolia.id) throw new ToolError("offline");
    const head = await client.getBlock({blockTag: "safe"});
    if (head.number === null) throw new ToolError("offline");
    const id = address + "@" + threshold;
    const saved = previous.find((s) => s.id === id)?.throughBlock;
    const start = saved === undefined ? first(head.number) : BigInt(saved) + 1n;
    if (start > head.number + 1n) throw new ToolError("offline");
    // At one block/s this covers a weekly interval. A longer interruption resumes on the next run.
    const end = head.number < start + 639999n ? head.number : start + 639999n;
    let incoming = 0n,
        outgoing = 0n,
        count = 0;
    const recent: ReturnType<typeof presentTransfer>[] = [];
    for (let cursor = start; cursor <= end; cursor += blocks * BigInt(windows)) {
        const length = Math.min(windows, Number((end - cursor) / blocks) + 1);
        const ranges = await Promise.all(
            Array.from({length}, async (_, i) => {
                const from = cursor + blocks * BigInt(i);
                const last = from + blocks - 1n;
                const to = last < end ? last : end;
                const logs = await tokenLogs(client, address, from, to);
                return tokenTransfers(address, from, to, logs).filter((row) => row.value >= threshold);
            }),
        );
        for (const hits of ranges) {
            for (const r of hits) {
                if (r.received) incoming += r.value;
                else outgoing += r.value;
            }
            count += hits.length;
            recent.unshift(...hits.slice(0, 20).map(presentTransfer));
            recent.splice(20);
        }
    }
    const range =
        start <= end ? (ko ? "확인한 블록 " : "Blocks ") + start + "–" + end : (ko ? "새 블록 없음 · " : "No new blocks · ") + end;
    const text = [
        "GIWA Sepolia · " + range,
        ko
            ? `건별 ${plan.focus} ${MOCK_USDC.symbol} 이상 · ${count}건`
            : `${count} transfers of at least ${plan.focus} ${MOCK_USDC.symbol}`,
        (ko ? "입금 " : "In ") + fromTokenAmount(incoming) + (ko ? " · 출금 " : " · Out ") + fromTokenAmount(outgoing) + " " + MOCK_USDC.symbol,
        count > 20 ? (ko ? "최근 20건만 표에 표시합니다." : "Only the latest 20 are shown.") : "",
        end < head.number
            ? ko
                ? `미확인 ${head.number - end}블록 · 다음 실행에서 이어서 확인합니다.`
                : `${head.number - end} blocks pending. The next run will continue here.`
            : "",
    ]
        .filter(Boolean)
        .join("\n");
    return [
        {
            id,
            throughBlock: String(end),
            ...(count ? {matched: true} : {}),
            lines: recent.map((row) => row.hash + "#" + row.index),
            output: {
                title: ko ? "대규모 이체 추적" : "Whale Watch",
                text,
                links: [
                    {title: address, url: explorerAddressUrl(address)},
                    ...recent.map((r) => ({title: "Tx " + r.hash.slice(0, 10) + "… #" + r.index, url: explorerTxUrl(r.hash)})),
                ],
                table: [
                    [ko ? "블록" : "Block", ko ? "방향" : "Direction", MOCK_USDC.symbol, ko ? "상대 주소" : "Counterparty"],
                    ...recent.map((r) => [r.block, r.received ? (ko ? "입금" : "In") : ko ? "출금" : "Out", r.amount, r.party]),
                ],
            },
        },
    ];
}
