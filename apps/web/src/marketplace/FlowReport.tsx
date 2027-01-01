import {ArrowUpRightIcon} from "../brand/icons";
import {DetailsSummary} from "../components/DetailsSummary";
import {MOCK_USDC} from "@mapae/shared";
import {zeroAddress, type Address} from "viem";
import {explorerAddressUrl, explorerTxUrl} from "../lib/config";
import {shortAddress} from "../lib/dial";
import {useLocale} from "../lib/locale";
import type {MarketData} from "./data-api";

type Flows = Extract<MarketData, {tool: "flows"}>;
function AccountLink({address}: {address: Address}) {
    const ko = useLocale().locale === "ko";
    return (
        <a href={explorerAddressUrl(address)} title={address} target="_blank" rel="noreferrer">
            {address === zeroAddress ? (ko ? "발행·소각" : "Mint / burn") : shortAddress(address)} <ArrowUpRightIcon size={15} aria-hidden="true" />
        </a>
    );
}

function Activity({intervals}: Pick<Flows, "intervals">) {
    const ko = useLocale().locale === "ko";
    const maximum = Math.max(...intervals.flatMap((t) => [Number(t.received), Number(t.sent)]));
    const scale = (x: string) => (Number(x) ? Math.max(1, (Number(x) / maximum) * 41) : 0);
    return (
        <div className="mk-flow-history">
            <p>
                {ko ? "1,000블록 단위" : "Per 1,000 blocks"} · <span>{ko ? "입금 ↑" : "Received ↑"}</span> ·{" "}
                <span>{ko ? "출금 ↓" : "Sent ↓"}</span>
            </p>
            <svg viewBox={`0 0 ${intervals.length * 42} 94`} role="img" aria-label={ko ? "구간별 입출금" : "Transfers by block range"}>
                <path d={`M0 47h${intervals.length * 42}`} stroke="var(--hair-strong)" />
                {intervals.map(({start, received, sent}, i) => (
                    <g key={start}>
                        <title>
                            #{start} · +{received} / −{sent}
                        </title>
                        <rect x={8 + i * 42} y={46 - scale(received)} width="26" height={scale(received)} rx="2" fill="currentColor" />
                        <rect x={8 + i * 42} y="48" width="26" height={scale(sent)} rx="2" fill="var(--red-ink)" />
                    </g>
                ))}
            </svg>
            <details>
                <DetailsSummary>{ko ? "구간별 수치 보기" : "Show interval values"}</DetailsSummary>
                {intervals.map(({start, received, sent}) => (
                    <div key={start} className="mk-flow-row">
                        <code>#{start}</code>
                        <span>+{received}</span>
                        <span>−{sent}</span>
                    </div>
                ))}
            </details>
        </div>
    );
}

export function FlowReport({data}: {data: Flows}) {
    const ko = useLocale().locale === "ko";
    const {count, largest, parties} = data;
    return (
        <div className="mk-flow">
            <p>
                <AccountLink address={data.address} /> · {MOCK_USDC.symbol} · #{data.fromBlock} – #{data.block}
            </p>
            <dl className="mk-stats">
                <div>
                    <dt>{ko ? "입금" : "Received"}</dt>
                    <dd>{data.received}</dd>
                </div>
                <div>
                    <dt>{ko ? "출금" : "Sent"}</dt>
                    <dd>{data.sent}</dd>
                </div>
                <div>
                    <dt>{ko ? "순증감" : "Net"}</dt>
                    <dd>{data.net}</dd>
                </div>
            </dl>
            {data.periods && largest && <div className="mk-flow-compare">
                <h3>{ko ? "순유입 비교" : "Net flows"} · {data.periods.blocks.toLocaleString("en-US")}{ko?"블록씩":" blocks each"}</h3>
                <dl>
                    <div><dt>{ko?"직전 구간":"Previous"}</dt><dd>{data.periods.prior.net}</dd></div>
                    <div><dt>{ko?"최근 구간":"Latest"}</dt><dd>{data.periods.current.net}</dd></div>
                    <div><dt>{ko?"변화":"Change"}</dt><dd>{data.periods.delta}</dd></div>
                </dl>
                <p>{ko?`입출금 합계의 ${data.topShare}%가 아래 첫 번째 상대 주소와 오간 금액입니다.`:`The top counterparty accounts for ${data.topShare}% of gross transfers.`}</p>
            </div>}
            {!largest ? (
                <p>{ko ? "이 구간에 다른 주소와 주고받은 토큰이 없습니다." : "No transfers with other addresses in this range."}</p>
            ) : (
                <>
                    <p>
                        {ko
                            ? `전송 ${count}건 · 상대 주소 ${parties}개 · 최대 단일 전송 `
                            : `${count} ${count===1?"transfer":"transfers"} · ${parties} ${parties===1?"counterparty":"counterparties"} · Largest transfer `}
                        <a href={explorerTxUrl(largest.hash)} target="_blank" rel="noreferrer">
                            {largest.received ? "+" : "−"}
                            {largest.amount} {MOCK_USDC.symbol} <ArrowUpRightIcon size={15} aria-hidden="true" />
                        </a>
                    </p>
                    <Activity intervals={data.intervals} />
                    <h3>{ko ? "거래량 상위 상대 주소" : "Top counterparties by volume"}</h3>
                    <div className="mk-flow-row">
                        <small>{ko ? "상대 주소" : "Address"}</small>
                        <small>{ko ? "입금" : "Received"}</small>
                        <small>{ko ? "출금" : "Sent"}</small>
                    </div>
                    {data.top.map(({party, received, sent}) => (
                        <div key={party} className="mk-flow-row">
                            <AccountLink address={party} />
                            <span>{received}</span>
                            <span>{sent}</span>
                        </div>
                    ))}
                    <h3>
                        {ko ? "최근 전송" : "Latest transfers"} · {data.recent.length}/{count}
                    </h3>
                    {data.recent.map(({hash, index, block, party, amount, received}) => (
                        <div key={hash + ":" + index} className="mk-flow-row">
                            <AccountLink address={party} />
                            <span>
                                {received ? "+" : "−"}
                                {amount}
                            </span>
                            <a href={explorerTxUrl(hash)} title={hash} target="_blank" rel="noreferrer">
                                #{block} <ArrowUpRightIcon size={15} aria-hidden="true" />
                            </a>
                        </div>
                    ))}
                </>
            )}
        </div>
    );
}
