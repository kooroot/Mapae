import {ChartNoAxesCombined} from "lucide-react";
import {useLocale} from "../../lib/locale";
import type {MapaeIndex} from "./mapae-index";
import {Change, CoinMark, convertedPrice, MarketCards} from "./presentation";
import {Source, Stamp} from "./source-link";
import {SOURCES} from "./topics";
import {Breadth, feedUrl, Periods, PriceLine, Rankings, TrendPanel} from "./TrendPanel";
import {symbols} from "./watch";
import "./mapae-index.css";

export function wonRate(index?: MapaeIndex | null) {
    return index?.fx ? index.fx.krw / index.fx.usd : undefined;
}

function members(index: MapaeIndex) {
    return symbols.filter((symbol) => symbol !== "USDT" && index.coins[symbol]?.day != null);
}

function rankings(index: MapaeIndex) {
    const rows = members(index);
    function top(period: "hour" | "day", direction: number) {
        const score = (value: number) => (direction ? direction * value : Math.abs(value));
        return rows
            .flatMap((symbol) => {
                const value = index.coins[symbol]?.[period];
                return value != null && score(value) > 0 ? [{symbol, value}] : [];
            })
            .sort((a, b) => score(b.value) - score(a.value) || a.symbol.localeCompare(b.symbol, "en"))
            .slice(0, 3);
    }
    return {movers: top("hour", 0), gainers: top("day", 1), losers: top("day", -1)};
}

export function IndexMethod({index}: {index: MapaeIndex}) {
    const ko = useLocale().locale === "ko";
    const {fx, block, at} = index;
    const count = members(index).length;
    return (
        <div className="brief-method">
            <div className="brief-credits">
                <span>
                    <Source href={SOURCES.blocks + block}>OP #{block}</Source>
                    <Stamp at={at} time compact />
                </span>
                <span>
                    <Source href={SOURCES.oracle}>Chainlink</Source>
                    {fx && <Source href={SOURCES.ecb}>ECB · {fx.date}</Source>}
                </span>
            </div>
            <details>
                <summary>{ko ? "마패 산출 기준" : "How MAPAE calculates this"}</summary>
                <p>
                    {ko
                        ? "상승지수 = (상승 종목 수 + 보합 종목 수 × 0.5) ÷ 집계 종목 수 × 100"
                        : "Breadth = (advancers + 0.5 × unchanged) ÷ eligible assets × 100"}
                </p>
                <p>
                    {ko
                        ? "USDT를 제외한 19종 중 BTC·ETH를 포함한 15종 이상을 비교할 수 있을 때만 지수와 순위를 표시합니다. 24시간 등락률을 소수 둘째 자리까지 반올림해 0.00%면 보합으로 봅니다. 지수는 정수로 반올림합니다."
                        : "The index and rankings require at least 15 of 19 assets, including BTC and ETH. USDT is excluded. A 24h change of 0.00% after rounding to two decimals counts as flat. The score rounds to a whole number."}
                </p>
                <p>
                    {ko
                        ? "각 시점의 달러 기준가는 OP 네트워크에서 조회한 Chainlink 가격 3개(해당 시점, 5분 전, 10분 전)의 중앙값입니다. 1시간·24시간 전도 같은 방식으로 계산합니다. 7·30·90일 등락률은 해당 날짜 UTC 0시의 가격과 비교합니다."
                        : "Each USD reference is the median of three Chainlink readings on OP Mainnet, taken at the indicated time and 5 and 10 minutes earlier. The same method applies 1h and 24h ago. Longer returns use the price at 00:00 UTC on each comparison date."}
                </p>
                {fx && (
                    <p>
                        {ko ? "유럽중앙은행(ECB) 기준환율" : "Source: ECB reference rates"} · {fx.date} · 1 EUR = {fx.usd} USD ={" "}
                        {fx.krw} KRW. {ko ? "마패 원화 환산가 = 달러 기준가 × " : "MAPAE KRW estimate = USD reference × "}
                        {fx.krw} ÷ {fx.usd}.
                    </p>
                )}
                <p>
                    {ko
                        ? "20분 주기 피드는 블록에 기록되는 시간 1분을 더해 최대 21분까지, 나머지는 6시간까지 사용합니다. 1시간 등락률은 관측 당시 갱신된 지 1시간 미만인 가격만 비교합니다. 종목을 누르면 피드 계약을 확인할 수 있습니다."
                        : "Feeds with a 20-minute heartbeat have one extra minute for on-chain publication. We exclude readings older than 21 minutes for these feeds and 6 hours for others. For 1h returns, each reading must be less than an hour old when observed. Select an asset to inspect its feed contract."}
                </p>
                <p>
                    {ko ? "비교 가능 " + count + "종" : count + " comparable assets"} · {members(index).join(", ")}
                </p>
            </details>
        </div>
    );
}

export function MapaePrices({index, krw, onChange}: {index: MapaeIndex | null; krw: boolean; onChange: (krw: boolean) => void}) {
    const ko = useLocale().locale === "ko";
    if (!index)
        return (
            <div className="brief-unavailable" role="status">
                <p>
                    {ko
                        ? "마패 기준가를 계산할 수 없습니다. 잠시 후 새로고침해 주세요."
                        : "MAPAE prices are unavailable. Refresh in a few minutes."}
                </p>
                <div className="brief-source">
                    <Source href={SOURCES.oracle}>Chainlink · OP Mainnet</Source>
                </div>
            </div>
        );
    const {breadth, periods} = index;
    const count = members(index).length;
    const names = ko ? {BTC: "비트코인", ETH: "이더리움"} : {BTC: "Bitcoin", ETH: "Ethereum"};
    const rate = krw ? wonRate(index) : undefined;
    const hasPeriods = periods.BTC || periods.ETH;
    return (
        <div className="brief-prices brief-mapae">
            <MarketCards
                mapae
                delayedAt={index?.delayed ? index.at : undefined}
                krw={!!rate}
                allowKrw={!!index.fx}
                onChange={onChange}
            />
            <div className="brief-coins">
                {(["BTC", "ETH"] as const).map((symbol) => {
                    const coin = index.coins[symbol],
                        performance = periods[symbol];
                    return (
                        <div className="brief-coin" key={symbol}>
                            <div className="brief-label">
                                <CoinMark symbol={symbol} />
                                <strong>
                                    <Source href={feedUrl(symbol)}>{names[symbol]}</Source>
                                </strong>
                                <small>{symbol}</small>
                            </div>
                            {coin ? (
                                <>
                                    <b>
                                        <span>{convertedPrice(coin.usd, rate)}</span>
                                    </b>
                                    <div className="brief-change">
                                        <Change value={coin.day} />
                                        <small>{ko ? "24시간" : "24h"}</small>
                                    </div>
                                    <small className="brief-trade">
                                        <Stamp at={coin.at} time compact />
                                    </small>
                                    {performance && <PriceLine mapae performance={performance} />}
                                </>
                            ) : (
                                <p role="status">{ko ? "기준가 확인 불가" : "Price unavailable"}</p>
                            )}
                        </div>
                    );
                })}
            </div>
            <div className="brief-mood brief-index">
                <div className="brief-label">
                    <ChartNoAxesCombined size={21} strokeWidth={1.75} aria-hidden="true" />
                    <strong>{ko ? "MAPAE 상승지수" : "MAPAE Breadth"}</strong>
                </div>
                {breadth ? (
                    <>
                        <div className="brief-score">
                            <b>{breadth.score}</b>
                            <small>/ 100</small>
                        </div>
                        <span>{ko ? count + "종 중 " + breadth.up + "종 상승" : breadth.up + " of " + count + " assets up"}</span>
                        <small>{ko ? "최근 24시간" : "Past 24 hours"}</small>
                    </>
                ) : (
                    <p role="status">
                        {ko
                            ? "집계 보류 · BTC와 ETH를 포함해 15종 이상이 필요합니다."
                            : "Waiting for 15 assets including BTC and ETH."}
                    </p>
                )}
            </div>
            {(breadth || hasPeriods) && (
                <TrendPanel
                    heading={
                        <>
                            <span className="brief-trend-title">
                                <strong>{ko ? "시장 동향" : "Market trends"}</strong>
                                <small>{ko ? "달러 기준" : "USD basis"}</small>
                            </span>
                            {breadth && <Breadth trends={breadth} />}
                        </>
                    }
                >
                    {breadth && <Rankings trends={rankings(index)} />}
                    {hasPeriods && <Periods periods={periods} />}
                    <p className="brief-trend-note">
                        {breadth &&
                            (ko ? "변동폭은 1시간 등락률의 절댓값 순입니다. " : "Movers are ranked by absolute 1h change. ")}
                        {hasPeriods &&
                            (ko ? "기간별 등락률은 각 날짜의 UTC 0시 기준입니다." : "Period returns start at 00:00 UTC.")}
                    </p>
                </TrendPanel>
            )}
            <IndexMethod index={index} />
        </div>
    );
}
