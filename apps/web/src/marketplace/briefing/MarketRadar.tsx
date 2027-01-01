import {BellIcon, CloseIcon, SearchIcon, SortDescendingIcon} from "../../brand/icons";
import {useEffect, useState} from "react";
import {trackEngagement} from "../../arcade/engagement/client";
import {useLocale} from "../../lib/locale";
import type {Briefing} from "./api";
import {IndexMethod, wonRate} from "./MapaePrices";
import {useMarketChoice} from "./MarketChoice";
import {Change, convertedPrice, MarketCards} from "./presentation";
import {Source, Stamp} from "./source-link";
import {feedUrl} from "./TrendPanel";
import type {Coin} from "./watch";
import {assetNames, radarRows, type Direction, type RadarPeriod} from "./radar";
import {SignalBoard} from "./SignalBoard";
import {RadarAlert} from "./RadarAlert";
import "./radar.css";

const directions = {
    ko: {all: "전체", up: "상승", down: "하락", mixed: "엇갈림"},
    en: {all: "All", up: "Up", down: "Down", mixed: "Opposite"},
};
const periods = {ko: {hour: "1시간", day: "24시간"}, en: {hour: "1h", day: "24h"}};

function MoveBar({value, max}: {value: number | null; max: number}) {
    const width = value && max ? (99 * Math.abs(value)) / max : 0;
    return (
        <svg className="radar-bar" viewBox="0 0 200 16" preserveAspectRatio="none" aria-hidden="true">
            <path d="M100 0v16" stroke="var(--hair-strong)" vectorEffect="non-scaling-stroke" />
            {value != null && (
                <rect
                    x={value < 0 ? 100 - width : 100}
                    y={4}
                    width={width}
                    height={8}
                    rx={2}
                    fill={value < 0 ? "var(--red-ink)" : "var(--brief-green)"}
                />
            )}
        </svg>
    );
}

export function MarketRadar({data, stale}: {data: Briefing; stale: boolean}) {
    const {locale} = useLocale();
    const ko = locale === "ko";
    const {preferKrw, choose} = useMarketChoice();
    const [period, setPeriod] = useState<RadarPeriod>("day");
    const [direction, setDirection] = useState<Direction>("all");
    const [search, setSearch] = useState("");
    const [minimum, setMinimum] = useState(0);
    const [selected, select] = useState<Coin>();
    const index = data.mapae;
    const rate = preferKrw ? wonRate(index) : undefined;
    const rows = index ? radarRows(index, {period, direction, search, minimum}) : [];
    const comparable = rows.filter((row) => row.change !== null).length;
    const max = Math.max(0, ...rows.map(({change}) => Math.abs(change ?? 0)));
    const delayed = stale || !!index?.delayed;
    const hasReturns = !delayed && !!index && Object.values(index.coins).some((quote) => quote.hour != null || quote.day != null);
    useEffect(() => {
        if (hasReturns) trackEngagement({event: "market_radar_view", locale});
    }, [hasReturns, locale]);
    const reset = () => {
        setDirection("all");
        setSearch("");
        setMinimum(0);
    };
    const active = minimum > 0 || !!search || direction !== "all";
    const periodName = periods[locale][period];
    return (
        <>
            {data.comparison && <SignalBoard data={data.comparison} stale={stale} />}
            {index ? (
                <div className="market-radar">
                    <MarketCards
                        mapae
                        krw={!!rate}
                        onChange={choose}
                        allowKrw={!!index.fx}
                        delayedAt={delayed ? index.at : undefined}
                    />
                    <div className="radar-tools">
                        <div className="radar-pick" role="group" aria-label={ko ? "변동 기간" : "Return period"}>
                            {(["hour", "day"] as const).map((key) => (
                                <button key={key} type="button" aria-pressed={key === period} onClick={() => setPeriod(key)}>
                                    {periods[locale][key]}
                                </button>
                            ))}
                        </div>
                        <div className="radar-directions" role="group" aria-label={ko ? "등락 방향" : "Direction"}>
                            {(["all", "up", "down", "mixed"] as const).map((key) => (
                                <button type="button" key={key} aria-pressed={key === direction} onClick={() => setDirection(key)}>
                                    {directions[locale][key]}
                                </button>
                            ))}
                        </div>
                        <label className="radar-search">
                            <SearchIcon size={16} aria-hidden="true" />
                            <input
                                type="search"
                                value={search}
                                maxLength={50}
                                autoComplete="off"
                                spellCheck={false}
                                onChange={(e) => setSearch(e.target.value)}
                                aria-label={ko ? "종목 검색" : "Search coins"}
                                placeholder={ko ? "종목 검색" : "Search coins"}
                            />
                        </label>
                    </div>
                    <div className="radar-options">
                        <div role="group" className="radar-threshold" aria-label={ko ? "최소 변동폭" : "Minimum move"}>
                            <span>{ko ? "변동폭" : "Move"}</span>
                            {[1, 3, 5].map((value) => (
                                <button
                                    key={value}
                                    type="button"
                                    aria-pressed={minimum === value}
                                    onClick={() => setMinimum(minimum === value ? 0 : value)}
                                >
                                    {value}%{ko ? " 이상" : "+"}
                                </button>
                            ))}
                        </div>
                        {active && (
                            <button type="button" className="radar-clear" onClick={reset}>
                                <CloseIcon size={14} aria-hidden="true" />
                                {ko ? "초기화" : "Reset"}
                            </button>
                        )}
                    </div>
                    <div className="radar-meta">
                        <span aria-live="polite" aria-atomic="true">
                            {ko
                                ? `${periodName} 변동폭 순 · ${comparable}종 비교${comparable < rows.length ? ` · 비교 불가 ${rows.length - comparable}종` : ""}`
                                : `Largest ${periodName} moves · ${comparable} compared${comparable < rows.length ? ` · ${rows.length - comparable} unavailable` : ""}`}
                        </span>
                        <span>
                            {ko ? "비교 시각 " : "As of "}
                            <Stamp at={index.at} time compact />
                        </span>
                    </div>
                    {direction === "mixed" && (
                        <p className="radar-explain">
                            {ko
                                ? "1시간과 24시간 등락 방향이 반대인 종목입니다. 보합과 비교값이 없는 종목은 제외합니다."
                                : "1h and 24h returns have opposite signs. Flat and missing returns are excluded."}
                        </p>
                    )}
                    {rows.length ? (
                        <table className="radar-table" aria-label={ko ? "MAPAE 종목별 등락률" : "MAPAE returns by coin"}>
                            <thead>
                                <tr>
                                    <th scope="col">{ko ? "종목" : "Coin"}</th>
                                    <th scope="col" className="radar-value">
                                        {ko ? "기준가 · 갱신 시각" : "Price · Feed time"}
                                    </th>
                                    <th scope="col" className="radar-graph">
                                        {periodName} {ko ? "변동폭" : "move"}
                                    </th>
                                    {(["hour", "day"] as const).map((key) => (
                                        <th key={key} scope="col" aria-sort={period === key ? "other" : undefined}>
                                            <button type="button" aria-pressed={period === key} onClick={() => setPeriod(key)}>
                                                {period === key && <SortDescendingIcon size={14} aria-hidden="true" />}
                                                {periods[locale][key]}
                                            </button>
                                        </th>
                                    ))}
                                    <th scope="col">{ko ? "알림" : "Alert"}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map(({coin, quote, change}) => {
                                    const price = quote ? (
                                        <>
                                            {convertedPrice(quote.usd, rate)}
                                            <Stamp at={quote.at} time compact />
                                        </>
                                    ) : (
                                        "—"
                                    );
                                    const title = ko ? `${coin} 급등락 알림 설정` : `Set a price alert for ${coin}`;
                                    return (
                                        <tr key={coin}>
                                            <th scope="row">
                                                <Source href={feedUrl(coin)}>{coin}</Source>
                                                <span className="radar-name">{assetNames[coin][ko ? 0 : 1]}</span>
                                                <small>{price}</small>
                                            </th>
                                            <td className="radar-value">{price}</td>
                                            <td className="radar-graph">
                                                <MoveBar value={change} max={max} />
                                            </td>
                                            <td>
                                                <Change value={quote?.hour} />
                                            </td>
                                            <td>
                                                <Change value={quote?.day} />
                                            </td>
                                            <td>
                                                <button
                                                    type="button"
                                                    aria-label={title}
                                                    title={title}
                                                    aria-haspopup="dialog"
                                                    onClick={() => select(coin)}
                                                >
                                                    <BellIcon aria-hidden="true" size={16} />
                                                </button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    ) : (
                        <div className="radar-empty" role="status">
                            <p>{ko ? "조건에 맞는 종목이 없습니다." : "No coins match these filters."}</p>
                            <button type="button" className="mkt-text-button" onClick={reset}>
                                {ko ? "전체 종목 보기" : "Show all coins"}
                            </button>
                        </div>
                    )}
                    <p className="radar-foot">
                        {ko
                            ? "가격 아래에 종목별 시세 갱신 시각을 표시합니다. 등락률은 MAPAE 달러 기준가로 계산하며, 자료가 부족하면 —로 표시합니다. USDT는 상승지수에서 제외합니다."
                            : "Each price shows its last feed update. Returns use MAPAE USD references. A dash means data is missing. MAPAE Breadth excludes USDT."}
                    </p>
                    <IndexMethod index={index} />
                </div>
            ) : (
                <p className="brief-unavailable" role="status">
                    {index === undefined
                        ? ko
                            ? "이 마켓에서는 마패 기준가를 제공하지 않습니다."
                            : "This market does not provide MAPAE reference prices."
                        : ko
                          ? "마패 기준가를 확인할 수 없습니다. 잠시 후 새로고침해 주세요."
                          : "MAPAE prices are unavailable. Refresh in a few minutes."}
                </p>
            )}
            {selected && (
                <RadarAlert
                    data={data}
                    coin={selected}
                    period={period}
                    minimum={minimum}
                    delayed={delayed}
                    close={() => select(undefined)}
                />
            )}
        </>
    );
}
