import {ChartNoAxesColumn} from "lucide-react";
import {useLocale} from "../../lib/locale";
import {krwPrice, TradeTime} from "./presentation";
import {Source} from "./source-link";
import {SOURCES} from "./topics";
import {Breadth, Periods, Rankings, TrendPanel, turnover} from "./TrendPanel";
import type {Trends, UpbitSummary} from "./upbit-trends";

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
    return <TrendPanel heading={heading}>{body}</TrendPanel>;
}
