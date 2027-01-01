import {giwaSepolia} from "@mapae/shared";
import {useQuery} from "@tanstack/react-query";
import {ArrowUpRightIcon, RefreshIcon} from "../../brand/icons";
import {explorerAddressUrl, explorerTxUrl} from "../../lib/config";
import {shortAddress} from "../../lib/dial";
import {useLocale} from "../../lib/locale";
import {marketRequest} from "../client";
import type {Activity as Sample} from "./activity";
import {Source, Stamp} from "./source-link";

const amount = new Intl.NumberFormat("en-US", {maximumSignificantDigits: 6});
export function Activity() {
    const ko = useLocale().locale === "ko";
    const {data, isError, isFetching, refetch} = useQuery({
        queryKey: ["market-giwa-activity"],
        queryFn: async () => (await marketRequest("/activity", {timeout: 10000})) as {checked: number; value: Sample},
        staleTime: 60_000,
        retry: false,
    });
    const sample = data?.value;
    return (
        <section className="brief-activity">
            <div className="brief-heading">
                <h2>{ko ? "GIWA 테스트 ETH 이동" : "GIWA test ETH transfers"}</h2>
                <button className="mk-refresh" type="button" disabled={isFetching} onClick={() => void refetch()}>
                    <RefreshIcon size={15} aria-hidden="true" className={isFetching ? "mapae-spinner" : ""} />
                    {ko ? "새로고침" : "Refresh"}
                </button>
            </div>
            {isError ? (
                <p role="status">
                    {ko
                        ? "탐색기 자료를 불러오지 못했습니다. 주소별 입출금은 따로 확인할 수 있습니다."
                        : "Explorer data is unavailable. You can still look up flows for an address."}
                </p>
            ) : !sample ? (
                <p role="status">{ko ? "기와 탐색기에서 확인 중…" : "Checking GIWA Explorer…"}</p>
            ) : (
                <>
                    <p className="brief-help">
                        {ko
                            ? `GIWA Sepolia 최신 트랜잭션 ${sample.sample}건 중 성공한 외부 주소 간 ETH 전송을 집계합니다. 가스비와 내부 전송은 제외합니다.`
                            : `Successful ETH transfers between distinct addresses in the latest ${sample.sample} GIWA Sepolia transactions. Excludes gas and internal transfers.`}
                    </p>
                    <dl className="mk-stats">
                        <div>
                            <dt>{ko ? "전송 건수" : "Transfers"}</dt>
                            <dd>
                                {sample.count} / {sample.sample}
                            </dd>
                        </div>
                        <div>
                            <dt>{ko ? "전송 합계" : "Total"} · ETH</dt>
                            <dd title={sample.total}>{amount.format(Number(sample.total))}</dd>
                        </div>
                        <div>
                            <dt>{ko ? "최대 전송" : "Largest"} · ETH</dt>
                            <dd title={sample.largest}>{amount.format(Number(sample.largest))}</dd>
                        </div>
                    </dl>
                    {sample.count > 0 ? (
                        <>
                            <p>
                                {ko
                                    ? `보낸 주소 ${sample.senders}개 · 받은 주소 ${sample.recipients}개`
                                    : `${sample.senders} senders · ${sample.recipients} recipients`}
                            </p>
                            <div className="mk-flow-row">
                                <small>{ko ? "보낸 주소" : "From"}</small>
                                <small>{ko ? "받은 주소" : "To"}</small>
                                <small>ETH <ArrowUpRightIcon size={15} aria-hidden="true" /></small>
                            </div>
                            {sample.recent.map(({from, to, amount: value, hash}) => (
                                <div key={hash} className="mk-flow-row">
                                    <a href={explorerAddressUrl(from)} target="_blank" rel="noreferrer" title={from}>
                                        {shortAddress(from)}
                                    </a>
                                    <a href={explorerAddressUrl(to)} target="_blank" rel="noreferrer" title={to}>
                                        {shortAddress(to)}
                                    </a>
                                    <a href={explorerTxUrl(hash)} target="_blank" rel="noreferrer" title={value + " ETH · " + hash}>
                                        {amount.format(Number(value))} <ArrowUpRightIcon size={15} aria-hidden="true" />
                                    </a>
                                </div>
                            ))}
                        </>
                    ) : (
                        <p>{ko ? "이 표본에는 ETH 전송이 없습니다." : "No ETH transfers in this sample."}</p>
                    )}
                    <div className="brief-source">
                        <Source href={giwaSepolia.blockExplorers.default.url + "/txs"}>GIWA Explorer</Source>
                        <span>
                            #{sample.block} · <Stamp at={sample.at} time />
                        </span>
                        <span>
                            {ko ? "조회" : "Checked"} · <Stamp at={data.checked} time />
                        </span>
                    </div>
                </>
            )}
        </section>
    );
}
