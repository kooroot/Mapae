import {ChevronDown} from "lucide-react";
import {useLocale} from "../../lib/locale";
import type {Comparison} from "./comparison";
import {Change} from "./presentation";
import {Source, Stamp} from "./source-link";
import type {Venue} from "./venue-settings";
import "./comparison.css";

const names = {
    coinmarketcap: "CoinMarketCap",
    coingecko: "CoinGecko",
    bitstamp: "Bitstamp",
    binance: "Binance",
    kraken: "Kraken",
    hyperliquid: "Hyperliquid",
} satisfies Record<Venue, string>;
const links = {
    coinmarketcap: "https://coinmarketcap.com/",
    coingecko: "https://www.coingecko.com/en/api",
    bitstamp: "https://www.bitstamp.net/markets/",
    binance: "https://www.binance.com/en/markets/overview",
    kraken: "https://www.kraken.com/prices",
    hyperliquid: "https://app.hyperliquid.xyz/trade",
} satisfies Record<Venue, string>;
const hourly = new Intl.NumberFormat("en-US", {signDisplay: "exceptZero", minimumFractionDigits: 5, maximumFractionDigits: 5});
const compactEn = new Intl.NumberFormat("en-US", {notation: "compact", maximumSignificantDigits: 3});
const compactKo = new Intl.NumberFormat("ko-KR", {notation: "compact", maximumSignificantDigits: 3});

export function VenueLink({venue}: {venue: Venue}) {
    return <Source href={links[venue]}>{names[venue]}</Source>;
}

export function VenueCredit({data}: {data: Comparison}) {
    return data.sources.includes("coingecko") ? <Source href={links.coingecko}>Powered by CoinGecko API</Source> : null;
}

export function MissingVenues({data, ko}: {data: Comparison; ko: boolean}) {
    if (!data.unavailable.length) return null;
    return (
        <p className="brief-venue-missing">
            {ko ? "집계 제외" : "Excluded"}{" "}
            {data.unavailable.map(({venue, limited}, i) => (
                <span key={venue}>
                    {i > 0 && " · "}
                    <VenueLink venue={venue} />{" "}
                    ({limited ? (ko ? "요청 한도 초과" : "rate limited") : ko ? "조회 불가" : "unavailable"})
                </span>
            ))}
        </p>
    );
}

function spread(gap: number) {
    return gap > 0 && gap < 0.001 ? "<0.001%" : gap.toFixed(3) + "%";
}

function Spot({data, ko}: {data: Comparison; ko: boolean}) {
    const a = data.agreement;
    const usd = data.changes.filter((s) => s.venue !== "binance");
    const single = usd.length === 1 ? usd[0] : undefined;
    return (
        <section>
            <h3>
                {ko ? "현물 비교" : "Spot markets"} <small>USD · 24{ko ? "시간" : "h"}</small>
            </h3>
            {a ? (
                <p>
                    {a.mixed.length
                        ? ko
                            ? a.total + "종 중 " + a.mixed.length + "종은 출처별 등락 방향이 다릅니다."
                            : "Sources disagree on " + a.mixed.length + " of " + a.total + " assets."
                        : ko
                          ? a.total + "종 모두 출처 " + a.count + "곳의 등락 방향이 일치합니다."
                          : "All " + a.count + " sources agree on direction for " + a.total + " assets."}
                </p>
            ) : single ? (
                <p>
                    {ko
                        ? names[single.venue] + " 기준 " + single.count + "종 중 " + single.up + "종 상승"
                        : names[single.venue] + " · " + single.up + " of " + single.count + " assets up"}
                </p>
            ) : (
                <p>{ko ? "비교 가능한 달러 등락률이 부족합니다." : "Not enough comparable USD returns."}</p>
            )}
            <table aria-label={ko ? "현물 등락률과 가격 차이" : "Spot returns and price ranges"}>
                <thead>
                    <tr>
                        <th scope="col">{ko ? "종목" : "Asset"}</th>
                        <th scope="col">{single ? (ko ? "등락률" : "Return") : ko ? "등락률 중앙값" : "Median return"}</th>
                        <th scope="col">{ko ? "가격 차이" : "Price range"}</th>
                    </tr>
                </thead>
                <tbody>
                    {(["BTC", "ETH"] as const).map((coin) => {
                        const values = coin === "BTC" ? data.btc : data.eth;
                        return (
                            <tr key={coin}>
                                <th scope="row">{coin}</th>
                                <td>
                                    <Change value={single ? single[coin] : values.day} />
                                </td>
                                <td>{values.range ? spread(values.range.gap) : "—"}</td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </section>
    );
}

function Futures({data, ko}: {data: Comparison; ko: boolean}) {
    return (
        <section>
            <h3>
                {ko ? "무기한 선물" : "Perpetuals"} <Source href={links.hyperliquid}>Hyperliquid</Source> <small>USDT</small>
            </h3>
            <p>
                {ko ? "펀딩비 지급" : "Funding paid by"} ·{" "}
                {data.perps
                    .map(
                        ({coin, funding}) =>
                            coin +
                            " " +
                            (funding > 0 ? (ko ? "롱" : "longs") : funding < 0 ? (ko ? "숏" : "shorts") : ko ? "없음" : "none"),
                    )
                    .join(" · ")}
            </p>
            <table aria-label={ko ? "Hyperliquid 무기한 선물" : "Hyperliquid perpetuals"}>
                <thead>
                    <tr>
                        <th scope="col">{ko ? "종목" : "Asset"}</th>
                        <th scope="col">{ko ? "시간당 펀딩률" : "Funding / 1h"}</th>
                        <th scope="col">{ko ? "미결제약정" : "Open interest"}</th>
                    </tr>
                </thead>
                <tbody>
                    {data.perps.map(({coin, funding, interest}) => (
                        <tr key={coin}>
                            <th scope="row">{coin}</th>
                            <td>{hourly.format(funding)}%</td>
                            <td>{(ko ? compactKo : compactEn).format(interest)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </section>
    );
}

function Details({data, ko}: {data: Comparison; ko: boolean}) {
    const {changes, agreement, sources} = data;
    const usd = sources.filter((v) => v !== "binance" && v !== "hyperliquid");
    return (
        <details>
            <summary>
                <span>
                    {sources.length > 1 ? (
                        <>
                            {ko ? "출처별 비교" : "Compare sources"}{" "}
                            <span>{ko ? sources.length + "곳" : "(" + sources.length + ")"}</span>
                        </>
                    ) : ko ? (
                        "출처 및 산출 기준"
                    ) : (
                        "Source and method"
                    )}
                    <ChevronDown size={15} aria-hidden="true" />
                </span>
                {data.checked && <Stamp at={data.checked} compact time />}
            </summary>
            {changes.length > 0 && (
                <table className="brief-venue-table" aria-label={ko ? "출처별 24시간 등락률" : "24h returns by source"}>
                    <thead>
                        <tr>
                            <th scope="col">{ko ? "출처 · 24시간" : "Source · 24h"}</th>
                            <th scope="col">{ko ? "상승/전체" : "Up / all"}</th>
                            <th scope="col">BTC</th>
                            <th scope="col">ETH</th>
                        </tr>
                    </thead>
                    <tbody>
                        {changes.map(({venue, up, count, BTC, ETH}) => (
                            <tr key={venue}>
                                <th scope="row">
                                    <VenueLink venue={venue} /> <small>{venue === "binance" ? "USDT" : "USD"}</small>
                                </th>
                                <td>
                                    {up} / {count}
                                </td>
                                <td>
                                    <Change value={BTC} />
                                </td>
                                <td>
                                    <Change value={ETH} />
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {!!agreement?.mixed.length && (
                <p>
                    {ko ? "출처별로 방향이 다른 종목" : "Direction differs across sources"} · {agreement.mixed.join(", ")}
                </p>
            )}
            {usd.length > 0 && (
                <p>
                    {ko ? "달러 가격 비교" : "USD price sources"} ·{" "}
                    {usd.map((v) => (
                        <Source key={v} href={links[v]}>
                            {names[v]}
                        </Source>
                    ))}
                </p>
            )}
            {(["BTC", "ETH"] as const).map((coin) => {
                const value = coin === "BTC" ? data.btc : data.eth;
                const range = value.range;
                if (!range) return null;
                return (
                    <p key={coin}>
                        {coin} ·{" "}
                        {ko
                            ? range.count + "곳 중 최저 " + names[range.low] + " · 최고 " + names[range.high]
                            : range.count + " sources · Low " + names[range.low] + " · High " + names[range.high]}{" "}
                        ({spread(range.gap)})
                    </p>
                );
            })}
            {usd.length > 0 && (
                <p>
                    {ko
                        ? "마패 19종 중 모든 달러 등락률 출처에 있는 종목만 방향을 비교합니다. 등락 방향은 소수 둘째 자리까지 반올림해 정합니다. 중앙값과 가격 차이(최고가 ÷ 최저가 − 1)는 두 곳 이상의 자료가 5분 이내에 관측된 경우에만 표시합니다."
                        : "Direction compares assets covered by all USD return sources from the 19-asset MAPAE basket. Direction uses returns rounded to two decimals. Medians and price ranges (high ÷ low − 1) need at least two sources within five minutes."}
                </p>
            )}
            {agreement?.board && (
                <p>
                    {ko
                        ? "BTC·ETH를 포함해 15종 이상을 비교할 수 있을 때만 24시간 현물 등락 분포와 순위를 산출합니다. 중앙값은 반올림 전 수치로 계산합니다. MAPAE는 5분 간격으로 세 번 관측한 Chainlink 가격을 사용해 현물과 등락 방향이 다를 수 있습니다."
                        : "The 24h distribution and rankings require at least 15 common assets including BTC and ETH. Medians use unrounded returns. MAPAE uses three Chainlink prices five minutes apart, so its direction may differ from spot."}
                </p>
            )}
            {sources.includes("kraken") && (
                <p>{ko ? "Kraken은 달러 현물 가격 비교에만 포함합니다." : "Kraken contributes to USD spot prices only."}</p>
            )}
            {sources.includes("binance") && (
                <p>
                    {ko
                        ? "Binance는 USDT 마켓이므로 달러 통계에서 제외합니다."
                        : "Binance pairs are quoted in USDT and excluded from USD calculations."}
                </p>
            )}
            {data.perps.length > 0 && (
                <>
                    <p>
                        {ko ? "오라클 대비 표시가격" : "Mark vs. oracle"} ·{" "}
                        {data.perps
                            .map(({coin, basis}) => coin + " " + (basis > 0 ? "+" : "") + basis.toFixed(3) + "%")
                            .join(" · ")}
                    </p>
                    <p>
                        {ko
                            ? "펀딩률이 양수면 롱이 숏에, 음수면 숏이 롱에 매시간 펀딩비를 지급합니다. 미결제약정은 수량에 표시가격을 곱한 USDT 추정액입니다."
                            : "Positive hourly funding means longs pay shorts. Negative funding means shorts pay longs. Estimated open interest in USDT equals the base amount times the mark price."}
                    </p>
                </>
            )}
            <p>
                {ko
                    ? "시각은 가장 먼저 확인한 출처 기준입니다. 이 비교는 MAPAE 상승지수와 관심 코인 등락 알림에 반영하지 않습니다."
                    : "Time shows the earliest source check. Comparisons do not affect MAPAE Breadth or watchlist return alerts."}
            </p>
        </details>
    );
}

export function MarketComparison({data}: {data: Comparison}) {
    const ko = useLocale().locale === "ko";
    const differences = data.agreement?.board?.differences;
    return (
        <div className="brief-comparison">
            <div className="brief-venue-grid">
                {data.sources.some((s) => s !== "hyperliquid" && s !== "binance") && <Spot data={data} ko={ko} />}
                {data.perps.length > 0 && <Futures data={data} ko={ko} />}
            </div>
            {!!differences?.length && (
                <div className="brief-basis-gap">
                    <strong>{ko ? "기준별 등락 방향 차이" : "Different 24h directions"}</strong>
                    {differences.map(({symbol, mapae, spot}) => (
                        <span key={symbol}>
                            <b>{symbol}</b>
                            <span>
                                MAPAE <Change value={mapae} />
                            </span>
                            <span>
                                {ko ? "현물" : "Spot"} <Change value={spot} />
                            </span>
                        </span>
                    ))}
                </div>
            )}
            <MissingVenues data={data} ko={ko} />
            {data.checked && (
                <div className="brief-venue-more">
                    <Details data={data} ko={ko} />
                    <VenueCredit data={data} />
                </div>
            )}
        </div>
    );
}
