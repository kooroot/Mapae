import {giwaSepolia} from "@mapae/shared";
import {useQuery} from "@tanstack/react-query";
import {ArrowUpRight, RefreshCw} from "lucide-react";
import {useLocale} from "../lib/locale";
import {publicClient} from "../lib/chain-client";

export async function readNetworkReport() {
    const [chain, block] = await Promise.all([publicClient.getChainId(), publicClient.getBlock({blockTag: "latest"})]);
    if (chain !== giwaSepolia.id || block.number === null || block.gasLimit <= 0n || block.gasUsed > block.gasLimit) throw new Error("invalid_block");
    return {
        number: block.number, timestamp: new Date(Number(block.timestamp) * 1000), transactions: block.transactions.length,
        gas: Number(block.gasUsed * 10_000n / block.gasLimit) / 100,
    };
}

export function NetworkReport() {
    const {locale} = useLocale(), ko = locale === "ko";
    const {data, isError, isFetching, refetch} = useQuery({queryKey: ["market-giwa-block"], queryFn: readNetworkReport, retry: 1});
    return <div className="mk-network">
        <div className="mk-line"><strong>GIWA Sepolia</strong>
            <button className="mk-refresh" type="button" disabled={isFetching} onClick={() => void refetch()}><RefreshCw size={14} aria-hidden="true" />{ko ? "새로고침" : "Refresh"}</button>
        </div>
        {data && <>
            <dl className="mk-stats">
                <div><dt>{ko ? "블록" : "Block"}</dt><dd><a href={`${giwaSepolia.blockExplorers.default.url}/block/${data.number}`} target="_blank" rel="noopener noreferrer">#{data.number.toString()}<ArrowUpRight size={14} /></a></dd></div>
                <div><dt>{ko ? "트랜잭션" : "Transactions"}</dt><dd>{data.transactions}</dd></div>
                <div><dt>{ko ? "가스 사용률" : "Gas used"}</dt><dd>{data.gas}%</dd></div>
            </dl>
            <small>{ko ? "블록 생성 시각" : "Block time"} · {data.timestamp.toLocaleString(locale, {dateStyle: "medium", timeStyle: "medium"})}</small>
        </>}
        {isFetching && !data && <span role="status">{ko ? "최신 블록을 확인하고 있어요…" : "Reading the latest block…"}</span>}
        {isError && <span role="alert">{ko ? "최신 블록을 확인할 수 없어요. 다시 조회해 주세요." : "Could not refresh this block. Try again."}</span>}
    </div>;
}
