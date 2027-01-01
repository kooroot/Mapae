import {ArrowRightIcon} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import {useLocale} from "../../lib/locale";
import type {Comparison} from "./comparison";
import {Change} from "./presentation";
import {MissingVenues, VenueCredit, VenueLink} from "./MarketComparison";
import {signals, signalDefaults, percent, signalLabel, type signalLevel} from "./signals";
import {Stamp} from "./source-link";

const number = new Intl.NumberFormat("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 4});
const price = (n?: number | null) => (n == null ? "—" : number.format(n));

function Value({level, value, ko}: {level: ReturnType<typeof signalLevel>; value?: number; ko: boolean}) {
    return (
        <div data-level={level}>
            <b>{percent(value)}</b>
            <small>{signalLabel(level, ko)}</small>
        </div>
    );
}

function Contract({row, ko}: {row: ReturnType<typeof signals>[number]; ko: boolean}) {
    const {contract, premium, funding, spreadLevel, fundingLevel} = row;
    if (!contract) return <p role="status">{ko ? "선물 시세를 기다리고 있습니다." : "Waiting for this contract."}</p>;
    return (
        <>
            <div className="signals-quotes">
                <span>
                    {ko ? "현물" : "Spot"} <b>{price(contract.pair?.price)}</b>
                </span>
                <span>
                    {ko ? "선물" : "Mark"} <b>{price(contract.mark)}</b>
                </span>
            </div>
            <div className="signals-values">
                <div>
                    {ko ? "가격 차이" : "Premium"}
                    <Value ko={ko} level={spreadLevel} value={premium} />
                </div>
                <div>
                    {ko ? "시간당 펀딩비" : "Hourly funding"}
                    <Value ko={ko} level={fundingLevel} value={funding} />
                </div>
            </div>
        </>
    );
}

function Returns({data: {matrix, agreement}, ko}: {data: Comparison; ko: boolean}) {
    if (!matrix.length) return null;
    const usdt = matrix.some((row) => row.usdt !== null);
    const venues = matrix[0]!.evidence.map((r) => r.venue);
    const mixed = agreement?.mixed ?? [];
    const change = (row: (typeof matrix)[number]) => Math.abs(row.value ?? row.evidence[0]!.day);
    const rows = matrix.toSorted(
        (a, b) => Number(mixed.includes(b.symbol)) - Number(mixed.includes(a.symbol)) || change(b) - change(a),
    );
    return (
        <section className="signals-returns">
            <h3>{ko ? "거래소·시세 제공처별 24시간 등락률" : "24h returns by source"}</h3>
            <p>
                {agreement
                    ? ko
                        ? `공통 ${rows.length}종 중 달러 등락 방향이 다른 종목 ${mixed.length}개 · 달러 시세 ${agreement.count}곳의 중앙값`
                        : `${mixed.length} of ${rows.length} common assets differ in direction · Median of ${agreement.count} USD sources`
                    : ko
                      ? "달러 등락률을 제공한 곳이 한 곳이라 중앙값은 표시하지 않습니다."
                      : "Only one USD source reported 24h returns. No median is shown."}
                {usdt && (ko ? " · 바이낸스 USDT 등락률은 별도로 표시합니다." : " · Binance USDT is shown separately.")}
            </p>
            <table>
                <caption className="signals-caption">{ko ? "출처별 24시간 등락률" : "24-hour returns by venue"}</caption>
                <thead>
                    <tr>
                        <th scope="col">{ko ? "종목" : "Asset"}</th>
                        {agreement && <th scope="col">{ko ? "달러 중앙값" : "USD median"}</th>}
                        {venues.map((v) => (
                            <th key={v} scope="col">
                                <VenueLink venue={v} /> USD
                            </th>
                        ))}
                        {usdt && (
                            <th scope="col">
                                <VenueLink venue="binance" /> USDT
                            </th>
                        )}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <tr key={row.symbol}>
                            <th scope="row">
                                {row.symbol}
                                {mixed.includes(row.symbol) && <small>{ko ? "방향 차이" : "Mixed"}</small>}
                            </th>
                            {agreement && (
                                <td>
                                    <span>{ko ? "달러 중앙값" : "USD median"}</span>
                                    <Change value={row.value} />
                                </td>
                            )}
                            {row.evidence.map((r) => (
                                <td key={r.venue}>
                                    <span>
                                        <VenueLink venue={r.venue} /> USD
                                    </span>
                                    <Change value={r.day} />
                                </td>
                            ))}
                            {usdt && (
                                <td>
                                    <span>Binance USDT</span>
                                    <Change value={row.usdt} />
                                </td>
                            )}
                        </tr>
                    ))}
                </tbody>
            </table>
        </section>
    );
}

export function SignalBoard({data, stale}: {data: Comparison; stale: boolean}) {
    const ko = useLocale().locale === "ko";
    const rows = signals(data);
    const paired = rows.some((row) => row.contract?.pair);
    const limited = data.unavailable.some((item) => item.venue === "hyperliquid" && item.limited);
    const dollars = [
        ["BTC", data.btc],
        ["ETH", data.eth],
    ] as const;
    return (
        <section className="radar-signals" aria-labelledby="signals-title">
            <header>
                <h2 id="signals-title">{ko ? "현물과 무기한 선물" : "Spot and perpetuals"}</h2>
                {data.checked && (
                    <small>
                        {ko ? "조회 " : "Checked "}
                        <Stamp at={data.checked} time compact />
                    </small>
                )}
                {!stale && data.perps.length > 0 && (
                    <a href="#tools/signals">
                        {ko ? "조건 알림 설정" : "Set signal alerts"} <ArrowRightIcon size={15} aria-hidden="true" />
                    </a>
                )}
            </header>
            {!stale && limited ? (
                <p role="status">
                    {ko
                        ? "Hyperliquid 요청 한도에 도달했습니다. 제한이 풀리면 선물 시세와 펀딩비를 다시 확인합니다."
                        : "Hyperliquid request limit reached. Mark prices and funding will refresh automatically."}
                </p>
            ) : stale || !data.perps.length ? (
                <p role="status">
                    {ko ? "새 시세를 확인할 때까지 선물 비교를 보류합니다." : "Waiting for fresh perpetual data."}
                </p>
            ) : (
                <>
                    <div className="signals-grid">
                        {rows.map((row) => (
                            <section key={row.coin}>
                                <h3>
                                    {row.coin} <small>USDT</small>
                                </h3>
                                <Contract row={row} ko={ko} />
                            </section>
                        ))}
                    </div>
                    <p>
                        {paired
                            ? ko
                                ? "바이낸스 현물 대비 Hyperliquid 표시 가격의 차이입니다."
                                : "Hyperliquid mark relative to Binance spot."
                            : ko
                              ? "5분 이내의 두 시세가 없어 가격 차이는 보류합니다."
                              : "Price comparison needs both quotes within five minutes."}{" "}
                        {ko
                            ? `기본 기준은 가격 차이 ±${signalDefaults[0]}%, 시간당 펀딩비 ±${signalDefaults[1]}%입니다.`
                            : `Default levels are ±${signalDefaults[0]}% for premium and ±${signalDefaults[1]}% for hourly funding.`}
                    </p>
                </>
            )}
            <details>
                <DetailsSummary>
                    {ko ? "출처별 시세와 24시간 등락률" : "Prices and 24h returns by source"} · {data.sources.length}/
                    {data.sources.length + data.unavailable.length}
                </DetailsSummary>
                {stale ? (
                    <p>{ko ? "새로고침해 주세요." : "Refresh for fresh prices."}</p>
                ) : (
                    <>
                        <div className="signals-grid">
                            {dollars.map(([coin, spot]) => {
                                const contract = data.perps.find((p) => p.coin === coin);
                                return (
                                    <section key={coin}>
                                        <h3>
                                            {coin} <small>{ko ? "달러 중앙값" : "USD median"}</small> {price(spot.median)}
                                        </h3>
                                        {spot.prices.map((q) => (
                                            <div className="signals-source" key={q.venue}>
                                                <VenueLink venue={q.venue} />
                                                <span>{price(q.usd)} USD</span>
                                                <Stamp at={q.at} time compact />
                                            </div>
                                        ))}
                                        {contract?.pair && (
                                            <div className="signals-source">
                                                <VenueLink venue="binance" />
                                                <span>{price(contract.pair.price)} USDT</span>
                                                <Stamp at={contract.pair.at} time compact />
                                            </div>
                                        )}
                                        {contract && (
                                            <div className="signals-source">
                                                <VenueLink venue="hyperliquid" />
                                                <span>{price(contract.mark)} USDT</span>
                                                <Stamp at={contract.at} time compact />
                                            </div>
                                        )}
                                    </section>
                                );
                            })}
                        </div>
                        <p>
                            {ko
                                ? "달러 중앙값에는 시차가 5분 이내인 달러 가격 두 개 이상이 필요합니다. USDT 시세는 별도로 비교합니다."
                                : "USD median requires at least two USD prices within five minutes. USDT prices are compared separately."}
                        </p>
                        <MissingVenues data={data} ko={ko} />
                        <Returns data={data} ko={ko} />
                        <VenueCredit data={data} />
                    </>
                )}
            </details>
        </section>
    );
}
