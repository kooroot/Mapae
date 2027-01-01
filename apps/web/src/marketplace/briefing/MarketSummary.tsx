import {
    ActivityIcon,
    ArrowUpRightIcon,
    CalendarIcon,
    ChecklistIcon,
    ChevronRightIcon,
    GaugeIcon,
    SwapIcon,
} from "../../brand/icons";
import {useLocale} from "../../lib/locale";
import type {Briefing} from "./api";
import {GiwaScene} from "./GiwaScene";
import {copy} from "./labels";
import {MapaePrices} from "./MapaePrices";
import {CoinMark, krwPrice, MarketCards, percent, TradeTime, usd} from "./presentation";
import {Source, Stamp} from "./source-link";
import {PriceEvidence} from "./PriceEvidence";
import {PriceLine} from "./TrendPanel";
import {TurnoverLeader, UpbitTrends} from "./UpbitTrends";
import {SOURCES} from "./topics";
import {MARKET_SOURCE, viewLink} from "./watch";

function Week({scores, label, through}: {scores: number[]; label: string; through: number}) {
    const low = Math.min(...scores),
        high = Math.max(...scores);
    const y = (score: number) => 36 - (32 * (score - low + 1)) / (high - low + 2);
    const points = scores.map((score, i) => 4 + i * 18 + "," + y(score)).join(" ");
    return (
        <div
            className="brief-week"
            title={
                new Date(through - 6 * 86400000).toISOString().slice(0, 10) +
                " – " +
                new Date(through).toISOString().slice(0, 10) +
                " UTC"
            }
        >
            <svg viewBox="0 0 116 42" role="img" aria-label={label + " · " + scores.join(", ")}>
                <polygon points={"4,40 " + points + " 112,40"} fill="currentColor" fillOpacity=".08" />
                <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
                <circle cx="112" cy={y(scores[6]!)} r="3.2" fill="currentColor" />
            </svg>
            <small>
                {label}
                <span>
                    {" "}
                    · {low}
                    {low === high ? "" : "–" + high}
                </span>
            </small>
        </div>
    );
}

export function Prices({data, krw, onChange}: {data: Briefing; krw: boolean; onChange: (krw: boolean) => void}) {
    const available = data.upbit !== undefined;
    const {locale} = useLocale();
    const t = copy[locale],
        ko = locale === "ko";
    if (data.mapae !== undefined) return <MapaePrices index={data.mapae} krw={krw} onChange={onChange} comparison={data.comparison} />;
    const market = krw ? data.upbit?.value : data.market?.value,
        mood = data.mood?.value;
    const names = ko ? {BTC: "비트코인", ETH: "이더리움"} : {BTC: "Bitcoin", ETH: "Ethereum"};
    const hasQuotes = market?.coins.BTC || market?.coins.ETH;
    const leader = krw && !mood && data.upbit?.value.trends?.turnover[0];
    if (!available && !hasQuotes && !mood)
        return (
            <div role="status" className="brief-unavailable">
                <p>{ko ? "현재 시세와 심리 지수는 원문에서 확인해 주세요." : "Check prices and sentiment at the source."}</p>
                <div className="brief-source">
                    <Source href={SOURCES.upbit + "BTC"}>{ko ? "업비트" : "Upbit"} BTC/KRW</Source>
                    <Source href={SOURCES.upbit + "ETH"}>{ko ? "업비트" : "Upbit"} ETH/KRW</Source>
                    <Source href={SOURCES.trends}>{ko ? "업비트 코인동향" : "Upbit Trends"}</Source>
                    <Source href={SOURCES.sentiment}>CoinMarketCap · {t.mood}</Source>
                </div>
            </div>
        );
    return (
        <div className="brief-prices">
            {available && <MarketCards krw={krw} onChange={onChange} allowUsd={data.market !== undefined} />}
            <div className="brief-coins">
                {(["BTC", "ETH"] as const).map((symbol) => {
                    const coin = market?.coins[symbol];
                    const change = coin && ("krw" in coin ? coin.close : coin.day);
                    const performance = krw && data.upbit?.value.periods?.[symbol];
                    return (
                        <div
                            className="brief-coin"
                            data-price={!krw && coin && "check" in coin ? coin.check.status : undefined}
                            key={symbol}
                        >
                            <div className="brief-label">
                                <CoinMark symbol={symbol} />
                                <strong>
                                    {krw ? <Source href={SOURCES.upbit + symbol}>{names[symbol]}</Source> : names[symbol]}
                                </strong>
                                <small>{symbol}</small>
                            </div>
                            {coin && change !== undefined ? (
                                <>
                                    <b>
                                        <span>{"krw" in coin ? krwPrice(coin.krw) : usd.format(coin.usd)}</span>
                                    </b>
                                    <div className="brief-change">
                                        <span data-sign={Math.sign(change)}>{percent.format(change)}%</span>
                                        <small>{krw ? (ko ? "전일 대비" : "vs close") : t.day}</small>
                                    </div>
                                    {krw && (
                                        <small className="brief-trade">
                                            <TradeTime at={coin.at} /> KST
                                        </small>
                                    )}
                                    {performance && <PriceLine performance={performance} />}
                                </>
                            ) : (
                                <p role="status">{ko ? "시세 확인 불가" : "Price unavailable"}</p>
                            )}
                        </div>
                    );
                })}
            </div>
            {leader ? (
                <TurnoverLeader leader={leader} />
            ) : (
                <div className="brief-mood">
                    <div className="brief-label">
                        <GaugeIcon size={21} aria-hidden="true" />
                        <strong>
                            <Source href={SOURCES.sentiment}>{t.mood}</Source>
                        </strong>
                        {mood && <Stamp at={mood.at} time compact />}
                    </div>
                    {mood ? (
                        <>
                            <div className="brief-score">
                                <b>{mood.score}</b>
                                <small>/ 100</small>
                            </div>
                            <span>{t.sentiment[mood.label]}</span>
                            {mood.week.length === 7 && mood.through ? (
                                <Week scores={mood.week} label={t.week} through={mood.through} />
                            ) : (
                                <div className="brief-week">
                                    <small>{ko ? "7일 이력 확인 불가" : "7-day history unavailable"}</small>
                                </div>
                            )}
                        </>
                    ) : (
                        <p role="status">{ko ? "지수를 불러오지 못했습니다." : "Index unavailable."}</p>
                    )}
                </div>
            )}
            {krw && <UpbitTrends market={data.upbit?.value} />}
            {krw ? (
                <div className="brief-credits brief-krw-source">
                    <span>
                        <Source href={SOURCES.trends}>{ko ? "업비트 코인동향" : "Upbit Trends"}</Source>
                        {data.upbit && (
                            <span>
                                {ko ? "조회" : "Checked"} <TradeTime at={data.upbit.checked} /> KST
                            </span>
                        )}
                    </span>
                    {(mood || leader) && (
                        <Source href={SOURCES.sentiment}>{mood ? (ko ? "지수" : "Index") : t.mood} · CoinMarketCap</Source>
                    )}
                </div>
            ) : hasQuotes ? (
                <PriceEvidence
                    quotes={(["BTC", "ETH"] as const).flatMap((coin) => {
                        const q = data.market?.value.coins[coin];
                        return q ? [{coin, ...q}] : [];
                    })}
                />
            ) : (
                <div className="brief-source">
                    <Source href={SOURCES.market}>{MARKET_SOURCE}</Source>
                </div>
            )}
        </div>
    );
}

export function Giwa({data,explorer}: {data: Briefing;explorer?:boolean}) {
    const {locale} = useLocale();
    const t = copy[locale],
        ko = locale === "ko";
    const status = data.status?.value,
        notice = data[locale]?.value;
    const networkIssue = status?.network && status.network !== "operational" ? t.network[status.network] : undefined;
    const networkNote = status?.level !== "none" && networkIssue;
    const label = status && (status.level === "none" && networkIssue ? networkIssue : t.status[status.level]);
    return (
        <section className="brief-giwa" aria-label="GIWA">
            <div className="brief-giwa-head">
                <GiwaScene />
                <h2>GIWA {status?.network && <span>Sepolia</span>}</h2>
                {status ? (
                    <a
                        className="brief-status"
                        data-ok={status.level === "none" && !networkIssue}
                        href={SOURCES.status}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        {label}
                        <ArrowUpRightIcon aria-hidden="true" size={14} />
                    </a>
                ) : (
                    <p role="status">{ko ? "서비스 상태 확인 불가" : "Status unavailable"}</p>
                )}
                {data.status && (
                    <small className="brief-checked">
                        {!ko && t.checked + " "}
                        <Stamp at={data.status.checked} time compact />
                        {ko && " " + t.checked}
                    </small>
                )}
            </div>
            {status && (networkNote || status.maintenance > 0 || status.alerts.length > 0) && (
                <div className="brief-advisory">
                    {networkNote && (
                        <p>
                            {ko ? "네트워크" : "Network"} · {networkNote}
                        </p>
                    )}
                    {!!status.maintenance && (
                        <p>
                            {t.planned} · {status.maintenance}
                        </p>
                    )}
                    {status.alerts.map((label, i) => (
                        <p key={i}>{label}</p>
                    ))}
                </div>
            )}
            <div className="brief-giwa-notice">
                <div>
                    {t.notice}
                    {notice && <Stamp at={notice.at} />}
                </div>
                {notice ? (
                    <Source href={SOURCES[locale]}>{notice.title}</Source>
                ) : (
                    <p role="status">
                        {ko ? "공지를 불러오지 못했습니다. " : "Notice unavailable. "}
                        <Source href={SOURCES[locale]}>GIWA Docs</Source>
                    </p>
                )}
            </div>
            <div className="brief-giwa-links">
                <a href="#briefing/daily">
                    <CalendarIcon size={18} aria-hidden="true" />
                    {ko ? "오늘의 GIWA" : "GIWA Daily"}
                    <ChevronRightIcon size={16} aria-hidden="true" />
                </a>
                <a href="#tools/giwa">
                    <ChecklistIcon size={18} aria-hidden="true" />
                    {ko ? "GIWA 점검" : "GIWA check"}
                    <ChevronRightIcon size={16} aria-hidden="true" />
                </a>
                {!explorer && <a href={viewLink("explorer")}>
                    <ActivityIcon size={18} aria-hidden="true" />
                    {ko ? "GIWA 탐색기" : "GIWA Explorer"}
                    <ChevronRightIcon size={16} aria-hidden="true" />
                </a>}
                <a href={viewLink("flows")}>
                    <SwapIcon size={18} aria-hidden="true" />
                    {ko ? "자금 흐름" : "Fund flows"}
                    <ChevronRightIcon size={16} aria-hidden="true" />
                </a>
            </div>
        </section>
    );
}
