import {Collapsible} from "@base-ui/react/collapsible";
import {ChartNoAxesColumn, ChevronDown} from "lucide-react";
import {useLocale} from "../../lib/locale";
import {Change, krwPrice, percent, TradeTime} from "./presentation";
import {Source} from "./source-link";
import {SOURCES} from "./topics";
import type {Performance, Trends, UpbitSummary} from "./upbit-trends";
import "./upbit-trends.css";

const compactKo = new Intl.NumberFormat("ko-KR", {notation: "compact", useGrouping: "always", maximumFractionDigits: 1});
const compactEn = new Intl.NumberFormat("en-US", {notation: "compact", maximumFractionDigits: 1});

const turnover = (value: number, ko: boolean) => (ko ? compactKo.format(value) + " 원" : "₩" + compactEn.format(value));

export function TurnoverLeader({leader}: {leader: Trends["turnover"][number]}) {
    const ko = useLocale().locale === "ko";
    return (
        <div className="brief-mood brief-leader">
            <div className="brief-label">
                <ChartNoAxesColumn size={21} aria-hidden="true" />
                <strong>{ko ? "24시간 거래대금 1위" : "24h turnover leader"}</strong>
            </div>
            <div className="brief-score">
                <b>
                    <Source href={SOURCES.upbit + leader.symbol}>
                        {leader.symbol}
                        <small>/ KRW</small>
                    </Source>
                </b>
            </div>
            <span title={krwPrice(leader.value)}>{turnover(leader.value, ko)}</span>
        </div>
    );
}

export function PriceLine({performance}: {performance: Performance}) {
    const ko = useLocale().locale === "ko";
    const {line, d7} = performance;
    const low = Math.min(...line),
        range = Math.max(...line) - low;
    const y = (price: number) => (range ? 32 - (28 * (price - low)) / range : 18);
    const points = line.map((v, i) => 4 + 14 * i + "," + y(v)).join(" ");
    return (
        <div
            className="brief-price-line"
            data-sign={Math.sign(d7)}
            title={ko ? "7일 전 일봉 종가 대비" : "Since the daily close 7 days ago"}
        >
            <svg viewBox="0 0 106 36" role="img" aria-label={ko ? "최근 7일 원화 시세" : "7-day KRW price trend"}>
                <polyline
                    points={points}
                    stroke="currentColor"
                    strokeWidth="1.8"
                    fill="none"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                />
                <circle cx="102" cy={y(line[7]!)} fill="currentColor" r="3" />
            </svg>
            <span>
                <span>{ko ? "7일" : "7d"}</span> {percent.format(d7)}%
            </span>
        </div>
    );
}

function Breadth({trends}: {trends: Trends}) {
    const ko = useLocale().locale === "ko";
    const {up, flat, down} = trends;
    return (
        <span className="brief-breadth">
            <span data-sign="1">
                {ko ? "상승" : "Up"} <strong>{up}</strong>
            </span>
            <span>
                {ko ? "보합" : "Flat"} <strong>{flat}</strong>
            </span>
            <span data-sign="-1">
                {ko ? "하락" : "Down"} <strong>{down}</strong>
            </span>
            <svg viewBox={`0 0 ${up + flat + down} 1`} preserveAspectRatio="none" aria-hidden="true">
                <rect width={up} height="1" fill="var(--brief-green)" />
                <rect x={up} width={flat} height="1" fill="var(--brief-line)" />
                <rect x={up + flat} width={down} height="1" fill="var(--red-ink)" />
            </svg>
        </span>
    );
}

function Rankings({trends}: {trends: Trends}) {
    const ko = useLocale().locale === "ko";
    const fields = ["turnover", "gainers", "losers"] as const;
    const ranks = Math.max(...fields.map((field) => trends[field].length));
    return (
        <table className="brief-rankings" aria-label={ko ? "원화마켓 순위" : "KRW market rankings"}>
            <thead>
                <tr>
                    <th scope="col">{ko ? "순위" : "Rank"}</th>
                    <th scope="col">
                        {ko ? "거래대금" : "Turnover"} <span>24h</span>
                    </th>
                    <th scope="col">{ko ? "상승률" : "Gainers"}</th>
                    <th scope="col">{ko ? "하락률" : "Losers"}</th>
                </tr>
            </thead>
            <tbody>
                {Array.from({length: ranks}, (_, i) => (
                    <tr key={i}>
                        <th scope="row">{i + 1}</th>
                        {fields.map((field) => {
                            const entry = trends[field][i];
                            return (
                                <td key={field}>
                                    {entry ? (
                                        <Source href={SOURCES.upbit + entry.symbol}>
                                            <span>{entry.symbol}</span>
                                            {field === "turnover" ? (
                                                <span title={krwPrice(entry.value)}>{turnover(entry.value, ko)}</span>
                                            ) : (
                                                <Change value={entry.value} />
                                            )}
                                        </Source>
                                    ) : (
                                        <span className="brief-rank-empty" title={ko ? "해당 종목 없음" : "No pair"}>
                                            —
                                        </span>
                                    )}
                                </td>
                            );
                        })}
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

function Periods({periods}: {periods: NonNullable<UpbitSummary["periods"]>}) {
    const ko = useLocale().locale === "ko";
    return (
        <table className="brief-periods" aria-label={ko ? "기간별 등락률" : "KRW price changes by period"}>
            <thead>
                <tr>
                    <th scope="col">{ko ? "등락률" : "Coin"}</th>
                    {[7, 30, 90].map((days) => (
                        <th scope="col" key={days}>
                            {days}
                            {ko ? "일" : "d"}
                        </th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {(["BTC", "ETH"] as const).map((symbol) => {
                    const values = periods[symbol];
                    return (
                        values && (
                            <tr key={symbol}>
                                <th scope="row">{symbol}</th>
                                {[values.d7, values.d30, values.d90].map((v, i) => (
                                    <td key={i}>
                                        <Change value={v} />
                                    </td>
                                ))}
                            </tr>
                        )
                    );
                })}
            </tbody>
        </table>
    );
}

export function UpbitTrends({market, reply = false}: {market?: UpbitSummary; reply?: boolean}) {
    const ko = useLocale().locale === "ko";
    const {trends, periods} = market ?? {};
    if (!trends && !periods)
        return reply ? (
            <p role="status">
                {ko ? "원화마켓 동향을 불러오지 못했습니다. " : "KRW market trends are unavailable. "}
                <Source href={SOURCES.trends}>{ko ? "업비트 코인동향" : "Upbit Trends"}</Source>
            </p>
        ) : null;
    const count = trends && trends.up + trends.flat + trends.down;
    const heading = (
        <>
            <span className="brief-trend-title">
                <strong>{ko ? "원화마켓 동향" : "KRW market trends"}</strong>
                {count && (
                    <small>
                        {ko ? `최근 15분 체결 ${count}종` : `${count} ${count === 1 ? "pair" : "pairs"} traded in 15 min`}
                    </small>
                )}
            </span>
            {trends && <Breadth trends={trends} />}
        </>
    );
    const body = (
        <>
            {trends && <Rankings trends={trends} />}
            {periods && <Periods periods={periods} />}
            <p className="brief-trend-note">
                {ko ? "마패 집계" : "Calculated by Mapae from Upbit KRW trades"}
                {trends && (ko ? " · 상승·하락은 전일 종가 대비" : " · Moves since the previous close")}
                {periods && (ko ? " · 기간별 등락률은 각 기간 전 종가 대비" : " · Returns from the close 7, 30 or 90 days ago")}
                {ko ? " (오전 9시 KST)" : " (09:00 KST)"}
            </p>
        </>
    );
    if (reply)
        return (
            <div className="brief-trends">
                <div className="brief-trend-head">{heading}</div>
                {body}
                <div className="brief-credits">
                    <Source href={SOURCES.trends}>{ko ? "업비트 코인동향" : "Upbit Trends"}</Source>
                    {market && (
                        <span>
                            {ko ? "조회" : "Checked"} <TradeTime at={market.at} /> KST
                        </span>
                    )}
                </div>
            </div>
        );
    return (
        <Collapsible.Root className="brief-trends" defaultOpen>
            <Collapsible.Trigger className="brief-trend-head">
                {heading}
                <span className="brief-trend-action">
                    <span>{ko ? "펼치기" : "Expand"}</span>
                    <span>{ko ? "접기" : "Collapse"}</span>
                    <ChevronDown aria-hidden="true" size={16} data-icon="inline-end" />
                </span>
            </Collapsible.Trigger>
            <Collapsible.Panel>{body}</Collapsible.Panel>
        </Collapsible.Root>
    );
}
