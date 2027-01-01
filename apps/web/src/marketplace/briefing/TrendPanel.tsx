import {Collapsible} from "@base-ui/react/collapsible";
import {ChevronDownIcon, StarIcon} from "../../brand/icons";
import {Fragment, useState, type ReactNode} from "react";
import type {SpotBoard} from "./comparison";
import {VenueLink} from "./MarketComparison";
import {useLocale} from "../../lib/locale";
import {Change, krwPrice, percent} from "./presentation";
import {PROXIES} from "./proxies";
import {Source} from "./source-link";
import {SOURCES} from "./topics";
import type {Performance, Trends, UpbitSummary} from "./upbit-trends";
import type {Coin} from "./watch";
import "./market-trends.css";

const compactKo = new Intl.NumberFormat("ko-KR", {notation: "compact", useGrouping: "always", maximumFractionDigits: 1});
const compactEn = new Intl.NumberFormat("en-US", {notation: "compact", maximumFractionDigits: 1});

export const turnover = (value: number, ko: boolean) => (ko ? compactKo.format(value) + " 원" : "₩" + compactEn.format(value));

export function PriceLine({performance, mapae = false}: {performance: Performance; mapae?: boolean}) {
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
            title={
                mapae
                    ? ko
                        ? "7일 전 UTC 0시 대비"
                        : "Since midnight UTC 7 days ago"
                    : ko
                      ? "7일 전 일봉 종가 대비"
                      : "Since the daily close 7 days ago"
            }
        >
            <svg
                viewBox="0 0 106 36"
                role="img"
                aria-label={
                    mapae
                        ? ko
                            ? "최근 7일 달러 기준가"
                            : "7-day USD reference trend"
                        : ko
                          ? "최근 7일 원화 시세"
                          : "7-day KRW price trend"
                }
            >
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

export function Breadth({trends}: {trends: Pick<Trends, "up" | "flat" | "down">}) {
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

export const feedUrl = (coin: Coin) => "https://optimistic.etherscan.io/address/" + PROXIES[coin] + "#readContract";
export function WatchCoinLink({coin, label=false}: {coin: Coin; label?: boolean}) {
    const ko = useLocale().locale === "ko";
    const title = ko ? coin + " 관심 코인 설정" : "Add " + coin + " to watchlist";
    return <a className="brief-follow" href={"#briefing/watch/" + coin} aria-label={title} title={title}>
        {label && coin}<StarIcon size={14} aria-hidden="true" />
    </a>;
}

type Movers = Pick<Trends, "gainers" | "losers"> & {movers: Trends["gainers"]};
export function Rankings({trends, board}: {trends: Trends | Movers; board?: SpotBoard | null}) {
    const [expanded, setExpanded] = useState<string>();
    const ko = useLocale().locale === "ko";
    const mapae = "movers" in trends;
    const columns = [mapae ? trends.movers : trends.turnover, (board ?? trends).gainers, (board ?? trends).losers];
    const ranks = Math.max(1, ...columns.map((column) => column.length));
    return (
        <table
            className="brief-rankings"
            aria-label={
                board
                    ? ko
                        ? "현물 등락률 순위"
                        : "Spot return rankings"
                    : mapae
                      ? ko
                          ? "마패 등락률 순위"
                          : "MAPAE price rankings"
                      : ko
                        ? "원화마켓 순위"
                        : "KRW market rankings"
            }
        >
            <thead>
                <tr>
                    <th scope="col">{ko ? "순위" : "Rank"}</th>
                    <th scope="col">
                        {mapae ? (
                            <>
                                {ko ? "변동폭" : "Movers"} <span>1h</span>
                            </>
                        ) : (
                            <>
                                {ko ? "거래대금" : "Turnover"} <span>24h</span>
                            </>
                        )}
                    </th>
                    <th scope="col">
                        {ko ? "상승률" : "Gainers"}
                        {mapae && <span> 24h</span>}
                    </th>
                    <th scope="col">
                        {ko ? "하락률" : "Losers"}
                        {mapae && <span> 24h</span>}
                    </th>
                </tr>
            </thead>
            <tbody>
                {Array.from({length: ranks}, (_, i) => {
                    const detail = [board?.gainers[i], board?.losers[i]].find((r) => r && r.symbol === expanded);
                    return (
                        <Fragment key={i}>
                            <tr>
                                <th scope="row">{i + 1}</th>
                                {columns.map((column, j) => {
                                    const entry = column[i];
                                    const median = j === 1 ? board?.gainers[i] : j === 2 ? board?.losers[i] : undefined;
                                    return (
                                        <td key={j}>
                                            {median ? (
                                                <button
                                                    type="button"
                                                    aria-expanded={expanded === median.symbol}
                                                    onClick={() =>
                                                        setExpanded(expanded === median.symbol ? undefined : median.symbol)
                                                    }
                                                >
                                                    <span>{median.symbol}</span>
                                                    <Change value={median.value} />
                                                    <ChevronDownIcon size={14} aria-hidden="true" />
                                                </button>
                                            ) : entry && mapae ? (
                                                <div className="brief-rank-pair">
                                                    <WatchCoinLink coin={entry.symbol as Coin} label />
                                                    <Source href={feedUrl(entry.symbol as Coin)}>
                                                        <span className="sr-only">{entry.symbol} · </span>
                                                        <Change value={entry.value} />
                                                    </Source>
                                                </div>
                                            ) : entry ? (
                                                <Source href={SOURCES.upbit + entry.symbol}>
                                                    <span>{entry.symbol}</span>
                                                    {j === 0 ? (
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
                            {detail && (
                                <tr className="brief-rank-details">
                                    <td colSpan={4}>
                                        <div>
                                            <strong>
                                                {detail.symbol} · 24{ko ? "시간" : "h"}
                                            </strong>
                                            <WatchCoinLink coin={detail.symbol} />
                                            {detail.evidence.map(({venue, day}) => (
                                                <span key={venue}>
                                                    <VenueLink venue={venue} /> <Change value={day} />
                                                </span>
                                            ))}
                                        </div>
                                    </td>
                                </tr>
                            )}
                        </Fragment>
                    );
                })}
            </tbody>
        </table>
    );
}

export function Periods({periods}: {periods: NonNullable<UpbitSummary["periods"]>}) {
    const ko = useLocale().locale === "ko";
    return (
        <table className="brief-periods" aria-label={ko ? "기간별 등락률" : "Price changes by period"}>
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

export function TrendPanel({heading, children}: {heading: ReactNode; children: ReactNode}) {
    const ko = useLocale().locale === "ko";
    return (
        <Collapsible.Root className="brief-trends" defaultOpen>
            <Collapsible.Trigger className="brief-trend-head">
                {heading}
                <span className="brief-trend-action">
                    <span>{ko ? "펼치기" : "Expand"}</span>
                    <span>{ko ? "접기" : "Collapse"}</span>
                    <ChevronDownIcon aria-hidden="true" size={16} data-icon="inline-end" />
                </span>
            </Collapsible.Trigger>
            <Collapsible.Panel>{children}</Collapsible.Panel>
        </Collapsible.Root>
    );
}
