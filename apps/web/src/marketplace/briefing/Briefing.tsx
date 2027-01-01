import {MOCK_USDC} from "@mapae/shared";
import {copy} from "./labels";
import {useQuery} from "@tanstack/react-query";
import {
    ArrowDownIcon,
    ArrowLeftIcon,
    ArrowUpRightIcon,
    ChevronDownIcon,
    RefreshIcon,
    StarIcon,
    TranslateIcon,
} from "../../brand/icons";
import {useState} from "react";
import {useLocale} from "../../lib/locale";
import {NetworkReport} from "../NetworkReport";
import {Activity} from "./NativeActivity";
import {Today} from "./Today";
import {MarketRadar} from "./MarketRadar";
import type {DailyRequest} from "./daily-request";
import {Personal} from "./Personal";
import {krwSymbols, viewLink, type Coin, type BriefView} from "./watch";
import {askAgent} from "../agent";
import {marketRequest} from "../client";
import type {Briefing} from "./api";
import {SOURCES, asksSentiment, priceCurrency, quoteCoins, type Topic} from "./topics";
import "./briefing.css";

import {IndexMethod, wonRate} from "./MapaePrices";
import {MarketComparison} from "./MarketComparison";
import type {Configure} from "../AgentDesk";
import {GiwaExplorer} from "./GiwaExplorer";
import {Giwa, Prices} from "./MarketSummary";
import {UpbitTrends} from "./UpbitTrends";
import {showKrw, useMarketChoice} from "./MarketChoice";
import {Stamp, Source} from "./source-link";
import {MarketCards, QuoteTable} from "./presentation";

function useBriefing(enabled = true) {
    const {locale} = useLocale();
    const query = useQuery({
        enabled,
        queryKey: ["market-briefing"],
        queryFn: async () => (await marketRequest("/briefing", {timeout: 12_000})) as Briefing,
        staleTime: 90_000,
        refetchInterval: 60_000,
        refetchOnWindowFocus: true,
        retry: false,
    });
    return {...query, t: copy[locale]};
}
function KoreanTitle({title}: {title: string}) {
    const {data, isFetching, isError, refetch} = useQuery({
        queryKey: ["brief-title-ko", title],
        queryFn: async ({signal}) => {
            const result = await askAgent({tool: "translate", locale: "ko", prompt: title, candidates: [], previous: ""}, signal);
            if (result.action !== "translate" || !/[가-힣]/u.test(result.answer) || result.answer.length > 300)
                throw Error("no_translation");
            return result.answer;
        },
        enabled: false,
        retry: false,
    });
    if (data)
        return (
            <div className="brief-translation" lang="ko" role="status">
                <small>AI 번역</small> {data}
            </div>
        );
    return (
        <div className="brief-translate">
            <button
                type="button"
                className="mk-refresh"
                disabled={isFetching}
                onClick={() => void refetch()}
                title="제목을 Cloudflare AI로 번역"
                aria-label={title + " 제목 AI 번역"}
            >
                <TranslateIcon size={15} aria-hidden="true" />
                {isFetching ? "번역 중" : isError ? "재시도" : "번역"}
            </button>
            {isError && <small role="status">번역할 수 없어요.</small>}
        </div>
    );
}

const publishers = {btc: "Bitcoin Core", eth: "Ethereum Foundation"};
const chains = ["btc", "eth"] as const;
const filters = ["all", ...chains, "security"] as const;
function Issues({data, topic}: {data: Briefing; topic?: Topic}) {
    const {locale} = useLocale(),
        t = copy[locale];
    const [filter, setFilter] = useState<(typeof filters)[number]>("all");
    const selected = topic ?? filter;
    const sources = chains.filter((key) => (selected !== "btc" && selected !== "eth") || selected === key);
    const news = sources
        .flatMap((key) =>
            (data[key]?.value ?? [])
                .filter((item) => selected !== "security" || item.kind === "security")
                .slice(0, topic === "overview" ? 1 : topic ? 2 : 5)
                .map((item) => ({...item, key})),
        )
        .sort((a, b) => b.at - a.at);
    return (
        <div className="brief-news">
            {!topic && (
                <div className="brief-heading">
                    <h2>{t.issues}</h2>
                    <label className="brief-filter">
                        <select
                            value={filter}
                            aria-label={locale === "ko" ? "소식 필터" : "Filter updates"}
                            onChange={(event) => setFilter(event.target.value as typeof filter)}
                        >
                            {filters.map((option) => (
                                <option key={option} value={option}>
                                    {option === "all" ? t.all : option === "security" ? t.kind.security : option.toUpperCase()}
                                </option>
                            ))}
                        </select>
                        <ChevronDownIcon size={15} aria-hidden="true" />
                    </label>
                </div>
            )}
            {sources.some((key) => !data[key]) && (
                <p role="status" className="brief-missing-feed">
                    {sources
                        .filter((key) => !data[key])
                        .map((key) => (
                            <Source key={key} href={SOURCES[key]}>
                                {publishers[key]}
                            </Source>
                        ))}{" "}
                    {t.missing}
                </p>
            )}
            {!news.length && sources.some((s) => data[s]) && <p role="status">{t.noMatches}</p>}
            <ul>
                {news.map(({title, path, at, key, kind}) => (
                    <li key={key + path}>
                        <span>
                            <strong>{publishers[key]}</strong>
                            <small data-kind={kind}>{t.kind[kind]}</small>
                            <Stamp at={at} />
                        </span>
                        <div className="brief-story">
                            <Source href={SOURCES[key] + path}>
                                <bdi lang="en">{title}</bdi>
                            </Source>
                            {locale === "ko" && !topic && <KoreanTitle title={title} />}
                        </div>
                    </li>
                ))}
            </ul>
            {!topic && <p className="brief-help">{t.providers}</p>}
        </div>
    );
}

export function BriefingReply({topic, request}: {topic: Topic; request: string}) {
    const coins = quoteCoins(request);
    const currency = priceCurrency(request);
    const {preferKrw, choose} = useMarketChoice();
    const [local, setLocal] = useState(currency ? currency === "KRW" : preferKrw);
    const ko = useLocale().locale === "ko";
    const {data, isError, isStale, t} = useBriefing();
    const krw = showKrw(data, local);
    function switchMarket(next: boolean) {
        setLocal(next);
        choose(next);
    }
    const krwCoin = coins.find((coin) => krwSymbols.includes(coin));
    const index = data?.mapae;
    const market = index !== undefined ? index : krw ? data?.upbit?.value : data?.market?.value;
    const upbit = /업비트|\bupbit\b|거래\s*대금|\bturnover\b/i.test(request);
    const cmc = /코인마켓캡|\bcoinmarketcap\b/i.test(request);
    const mood = asksSentiment(request);
    return (
        <div className="brief brief-reply">
            {isError ? (
                <p role="alert">{t.missing}</p>
            ) : !data ? (
                <p role="status">{t.loading}</p>
            ) : (
                <>
                    {isStale && <p role="status">{t.stale}</p>}
                    {(topic === "market" || topic === "overview") &&
                        (index !== undefined && mood ? (
                            <p role="status">
                                <Source href={SOURCES.sentiment}>CoinMarketCap · {t.mood}</Source>
                            </p>
                        ) : currency === "KRW" && data.upbit === undefined && (upbit || !index?.fx) ? (
                            <p role="status">
                                {index !== undefined && !upbit
                                    ? ko
                                        ? "현재 원화로 표시할 수 없습니다. "
                                        : "KRW conversion unavailable. "
                                    : ko
                                      ? "업비트 원화 시세를 확인할 수 없습니다. "
                                      : "Upbit KRW is unavailable. "}
                                <Source href={krwCoin ? SOURCES.upbit + krwCoin : "https://upbit.com/exchange"}>Upbit</Source>
                            </p>
                        ) : (cmc || (currency === "USD" && index === undefined)) && data.market === undefined ? (
                            <p role="status">
                                {ko ? "글로벌 달러 시세를 확인할 수 없습니다. " : "Global USD prices are unavailable. "}
                                <Source href={SOURCES.market}>CoinMarketCap</Source>
                            </p>
                        ) : index && coins.length ? (
                            <>
                                <MarketCards
                                    mapae
                                    delayedAt={index?.delayed ? index.at : undefined}
                                    krw={krw}
                                    allowKrw={!!index.fx}
                                    onChange={switchMarket}
                                />
                                <QuoteTable
                                    mapae
                                    rate={krw ? wonRate(index) : undefined}
                                    coins={coins.map((coin) => ({coin, quote: index.coins[coin] ?? null}))}
                                />
                                <IndexMethod index={index} />
                            </>
                        ) : coins.length && index === undefined ? (
                            <>
                                {data.upbit !== undefined && (
                                    <MarketCards krw={krw} allowUsd={data.market !== undefined} onChange={switchMarket} />
                                )}
                                <QuoteTable krw={krw} coins={coins.map((coin) => ({coin, quote: market?.coins[coin] ?? null}))} />
                            </>
                        ) : (
                            <Prices data={data} krw={krw} onChange={switchMarket} />
                        ))}
                    {(topic === "giwa" || topic === "overview") && <Giwa data={data} />}
                    {topic === "trends" &&
                        (index !== undefined && !upbit ? (
                            <Prices data={data} krw={krw} onChange={switchMarket} />
                        ) : (
                            <UpbitTrends market={data.upbit?.value} reply />
                        ))}
                    {topic === "comparison" &&
                        (data.comparison ? (
                            <MarketComparison data={data.comparison} />
                        ) : (
                            <p role="status">{ko ? "현재 거래소 비교 자료가 없습니다." : "Market comparisons are unavailable."}</p>
                        ))}
                    {topic !== "giwa" && topic !== "market" && topic !== "trends" && topic !== "comparison" && (
                        <Issues data={data} topic={topic} />
                    )}
                </>
            )}
            <a
                className="brief-more"
                href="#briefing"
                onClick={() => {
                    if (topic === "market" || topic === "overview") choose(local);
                    if (topic === "trends" && data?.upbit) choose(true);
                }}
            >
                {t.full} <ArrowUpRightIcon size={16} />
            </a>
        </div>
    );
}

function LoadingPrices({label}: {label: string}) {
    return (
        <div role="status" className="brief-loading">
            <p>{label}</p>
            <div aria-hidden="true" className="brief-loading-quotes">
                <span />
                <span />
                <span />
            </div>
            <div aria-hidden="true" className="brief-loading-rows">
                <span />
                <span />
                <span />
            </div>
        </div>
    );
}

export function BriefingPage({section, request, coin, configure}: {section: BriefView; request?: DailyRequest; coin?: Coin; configure: Configure}) {
    const ko = useLocale().locale === "ko";
    const {preferKrw, choose} = useMarketChoice();
    const overview = section === "overview";
    const daily = section === "daily";
    const radar = section === "radar";
    const explorer = section === "explorer";
    const showQuotes = section !== "flows";
    const {data, isError, isStale, isFetching, refetch, t} = useBriefing(showQuotes);
    const title = {
        overview: t.title,
        daily: ko ? "오늘의 GIWA" : "GIWA Daily",
        explorer: ko ? "GIWA 탐색기" : "GIWA Explorer",
        radar: ko ? "마켓 레이더" : "Market Radar",
        watch: ko ? "관심 코인" : "Watchlist",
        flows: ko ? "자금 흐름" : "Fund flows",
        inbox: ko ? "내 대시보드" : "My dashboard",
    };
    return (
        <section aria-labelledby="brief-title" className="brief brief-page" data-section={section}>
            <div className="brief-top">
                {!overview && (
                    <a href={viewLink("overview")} className="brief-back" aria-label={t.title} title={t.title}>
                        <ArrowLeftIcon size={21} aria-hidden="true" />
                    </a>
                )}
                <h1 id="brief-title">{title[section]}</h1>
                {showQuotes && (
                    <button
                        className="brief-refresh"
                        type="button"
                        title={t.refresh}
                        aria-label={t.refresh}
                        disabled={isFetching}
                        onClick={() => void refetch()}
                    >
                        <RefreshIcon className={isFetching ? "mapae-spinner" : ""} size={17} aria-hidden="true" />
                    </button>
                )}
                {daily && data && (
                    <button className="brief-watch-link today-jump" type="button" onClick={() => {
                        const target = document.getElementById("today-delivery-title");
                        target?.focus({preventScroll:true});
                        target?.scrollIntoView({block:"start"});
                    }}>
                        {ko ? "매일 받기" : "Subscribe"} <ArrowDownIcon size={15} aria-hidden="true" />
                    </button>
                )}
                {(overview || radar || section === "inbox") && (
                    <a className="brief-watch-link" href={viewLink("watch")} aria-label={title.watch} title={title.watch}>
                        <StarIcon size={16} aria-hidden="true" />
                        {title.watch}
                    </a>
                )}
            </div>
            {(section === "watch" || section === "inbox") && (isError || isStale) && <p role="status">{data ? t.stale : t.missing}</p>}
            {section === "flows" ? (
                <div className="brief-flows">
                    <Activity />
                    <h2>{ko ? `주소별 ${MOCK_USDC.symbol} 입출금` : `${MOCK_USDC.symbol} transfers by address`}</h2>
                    <NetworkReport name="flows" />
                </div>
            ) : section === "inbox" || section === "watch" ? (
                !data && isFetching ? (
                    <p role="status">{t.loading}</p>
                ) : (
                    <Personal key={section + (coin ?? "")} section={section} data={data} coin={coin} />
                )
            ) : !data ? (
                isError ? (
                    <div role="alert" className="brief-unavailable">
                        {t.missing}{" "}
                        <button type="button" className="mk-retry" onClick={() => void refetch()}>
                            {t.refresh}
                        </button>
                    </div>
                ) : (
                    <LoadingPrices label={t.loading} />
                )
            ) : explorer ? (
                <GiwaExplorer data={data} stale={isStale || isError} configure={configure} />
            ) : radar ? (
                <MarketRadar data={data} stale={isStale || isError} />
            ) : daily ? (
                <>
                    {(isStale || isError) && <p role="status">{t.stale}</p>}
                    <Today data={data} request={request} stale={isStale || isError} />
                </>
            ) : (
                <>
                    {(isStale || isError) && <p role="status">{t.stale}</p>}
                    <Prices data={data} krw={showKrw(data, preferKrw)} onChange={choose} />
                    <div className="brief-columns">
                        <Giwa data={data} />
                        <Issues data={data} />
                    </div>
                    <div className="brief-note">
                        {data.mapae !== undefined ? (
                            ko ? (
                                "마패 기준가는 시장 흐름을 파악하기 위한 참고값입니다. 실제 거래소 체결가와 차이가 날 수 있습니다."
                            ) : (
                                "MAPAE reference prices track market trends and may differ from exchange trades."
                            )
                        ) : (
                            <>
                                {data.upbit !== undefined && t.upbit} {t.disclosure} {t.freshness}
                            </>
                        )}
                    </div>
                </>
            )}
        </section>
    );
}
