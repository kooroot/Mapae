import {useQuery} from "@tanstack/react-query";
import {ArrowUpRight, Globe2, RefreshCw} from "lucide-react";
import {useState} from "react";
import {useLocale} from "../../lib/locale";
import {NetworkReport} from "../NetworkReport";
import {Activity} from "./NativeActivity";
import {Personal} from "./Personal";
import {viewLink, type BriefView} from "./watch";
import {askAgent} from "../agent";
import {marketRequest} from "../client";
import type {Briefing} from "./api";
import {SOURCES, quoteCoins, type Topic} from "./topics";
import "./briefing.css";

import {copy, usd, percent, Stamp, Source, QuoteTable} from "./presentation";

function useBriefing(enabled = true) {
    const {locale} = useLocale();
    const query = useQuery({
        enabled,
        queryKey: ["market-briefing"],
        queryFn: async () => (await marketRequest("/briefing", {timeout: 12_000})) as Briefing,
        staleTime: 120_000,
        retry: false,
    });
    return {...query, t: copy[locale]};
}
function Week({scores, label}: {scores: number[]; label: string}) {
    const low = Math.min(...scores),
        high = Math.max(...scores);
    const y = (n: number) => 34 - (26 * (n - low + 1)) / (high - low + 2);
    return (
        <div className="brief-week">
            <svg viewBox="0 0 116 42" role="img" aria-label={label + " · " + scores.join(", ")}>
                <path d="M0 4H116M0 21H116M0 38H116" stroke="currentColor" strokeDasharray="2 4" opacity=".35" />
                <polyline
                    points={scores.map((n, i) => i * 18 + 4 + "," + y(n)).join(" ")}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                />
                {scores.map((n, i) => (
                    <circle key={i} cx={i * 18 + 4} cy={y(n)} r={i === 6 ? 3.5 : 2.4} fill={i === 6 ? "var(--red)" : "currentColor"} />
                ))}
            </svg>
            <small>
                {label} · {low}
                {low === high ? "" : "–" + high}
            </small>
        </div>
    );
}

function Prices({data}: {data: Briefing}) {
    const t = copy[useLocale().locale],
        quote = data.market?.value,
        mood = data.mood?.value;
    return (
        <div className="brief-prices">
            <div className="brief-coins">
                {quote ? (
                    (["BTC", "ETH"] as const).map((symbol) => {
                        const item = quote.coins[symbol];
                        if (!item)
                            return (
                                <div key={symbol} className="brief-coin">
                                    <strong>{symbol}</strong>
                                    <p>{t.missing}</p>
                                </div>
                            );
                        const {usd: price, day} = item;
                        return (
                            <div className="brief-coin" key={symbol}>
                                <strong>
                                    {symbol} <small>USD</small>
                                </strong>
                                <b>{usd.format(price)}</b>
                                <span data-sign={Math.sign(day)}>
                                    {percent.format(day)}% <small>{t.day}</small>
                                </span>
                            </div>
                        );
                    })
                ) : (
                    <p role="status">BTC · ETH — {t.missing}</p>
                )}
                <div className="brief-source">
                    <Source href={SOURCES.market}>CoinLore</Source>
                    {quote && <Stamp at={quote.at} time />}
                </div>
            </div>
            <div className="brief-mood">
                <strong>{t.mood}</strong>
                {mood ? (
                    <>
                        <div>
                            <b>
                                {mood.score}
                                <small> / 100</small>
                            </b>{" "}
                            <span>{t.sentiment[mood.label]}</span>
                        </div>
                        {!!mood.week.length && <Week scores={mood.week} label={t.week} />}
                    </>
                ) : (
                    <p role="status">{t.missing}</p>
                )}
                <div className="brief-source">
                    <Source href={SOURCES.sentiment}>Alternative.me</Source>
                    {mood && <Stamp at={mood.at} />}
                </div>
            </div>
        </div>
    );
}

function Giwa({data}: {data: Briefing}) {
    const {locale} = useLocale(),
        t = copy[locale],
        status = data.status,
        notice = data[locale]?.value;
    return (
        <div className="brief-giwa">
            <div>
                <strong>GIWA</strong>
                {status ? (
                    <>
                        <b data-ok={status.value.level === "none"}>{t.status[status.value.level]}</b>
                        {status.value.network && <small>GIWA Sepolia · {t.network[status.value.network]}</small>}
                        {!!status.value.maintenance && (
                            <small>
                                {t.planned} · {status.value.maintenance}
                            </small>
                        )}
                        {status.value.alerts.map((label, i) => (
                            <small key={i}>{label}</small>
                        ))}
                    </>
                ) : (
                    <p role="status">{t.missing}</p>
                )}
                <div className="brief-source">
                    <Source href={SOURCES.status}>GIWA Status</Source>
                    {status && (
                        <span>
                            {t.checked} · <Stamp at={status.checked} time />
                        </span>
                    )}
                </div>
            </div>
            <div>
                <strong>{t.notice}</strong>
                {notice ? <b>{notice.title}</b> : <p role="status">{t.missing}</p>}
                <div className="brief-source">
                    <Source href={SOURCES[locale]}>GIWA Docs</Source>
                    {notice && <Stamp at={notice.at} />}
                </div>
            </div>
        </div>
    );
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
                aria-label={title + " 제목 AI 번역"}
            >
                {isFetching ? "번역 중…" : isError ? "다시 번역" : "AI 번역"}
            </button>
            {isError && <small role="status">번역할 수 없어요.</small>}
        </div>
    );
}

const publishers = {btc: "Bitcoin Core", eth: "Ethereum Foundation"};
const chains = ["btc", "eth"] as const;
function Issues({data, topic}: {data: Briefing; topic?: Topic}) {
    const {locale} = useLocale(),
        t = copy[locale];
    const [filter, setFilter] = useState<"all" | "btc" | "eth" | "security">("all");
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
                    <div>
                        <h2>{t.issues}</h2>
                        <p>{t.providers}</p>
                    </div>
                    <div className="mk-filter" role="group" aria-label={t.issues}>
                        {(["all", "btc", "eth", "security"] as const).map((option) => (
                            <button type="button" key={option} aria-pressed={filter === option} onClick={() => setFilter(option)}>
                                {option === "all" ? t.all : option === "security" ? t.kind.security : option.toUpperCase()}
                            </button>
                        ))}
                    </div>
                </div>
            )}
            {sources
                .filter((s) => !data[s])
                .map((s) => (
                    <p key={s} role="status">
                        <Source href={SOURCES[s]}>{publishers[s]}</Source> · {t.missing}
                    </p>
                ))}
            {!news.length && sources.some((s) => data[s]) && <p role="status">{t.noMatches}</p>}
            <ul>
                {news.map(({title, path, at, key, kind}) => (
                    <li key={key + path}>
                        <span>
                            <Stamp at={at} />
                            <strong>{publishers[key]}</strong>
                            <small data-kind={kind}>{t.kind[kind]}</small>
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
        </div>
    );
}

export function BriefingReply({topic, request}: {topic: Topic; request: string}) {
    const coins = quoteCoins(request);
    const {data, isError, isStale, t} = useBriefing();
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
                        (coins.length ? (
                            <QuoteTable
                                coins={coins.map((coin) => ({coin, quote: data.market?.value.coins[coin] ?? null}))}
                                at={data.market?.value.at ?? null}
                            />
                        ) : (
                            <Prices data={data} />
                        ))}
                    {(topic === "giwa" || topic === "overview") && <Giwa data={data} />}
                    {topic !== "giwa" && topic !== "market" && <Issues data={data} topic={topic} />}
                </>
            )}
            <a className="brief-more" href="#briefing">
                {t.full} <ArrowUpRight size={16} />
            </a>
        </div>
    );
}

export function BriefingPage({section}: {section: BriefView}) {
    const ko = useLocale().locale === "ko";
    const tabs = ko
        ? {overview: "시황·이슈", watch: "관심 코인", flows: "자금 흐름", inbox: "알림함"}
        : {overview: "Overview", watch: "Watchlist", flows: "Flows", inbox: "Inbox"};
    const overview = section === "overview" || section === "watch";
    const {data, isError, isStale, isFetching, refetch, t} = useBriefing(overview);
    return (
        <section aria-labelledby="brief-title" className="brief brief-page">
            <div className="brief-top">
                <div>
                    <p className="mkt-eyebrow">
                        <Globe2 size={16} aria-hidden="true" />
                        MAPAE · GIWA
                    </p>
                    <h1 id="brief-title">{t.title}</h1>
                </div>
                {overview && (
                    <button className="mk-refresh" type="button" disabled={isFetching} onClick={() => void refetch()}>
                        <RefreshCw className={isFetching ? "mapae-spinner" : ""} size={15} aria-hidden="true" />
                        {t.refresh}
                    </button>
                )}
            </div>
            <nav className="brief-tabs" aria-label={t.title}>
                {(["overview", "watch", "flows", "inbox"] as const).map((name) => (
                    <a key={name} aria-current={section === name ? "page" : undefined} href={viewLink(name)}>
                        {tabs[name]}
                    </a>
                ))}
            </nav>
            {section === "flows" ? (
                <div className="brief-flows">
                    <Activity />
                    <h2>{ko ? "주소별 tUSDC 입출금" : "tUSDC transfers by address"}</h2>
                    <NetworkReport name="flows" />
                </div>
            ) : section !== "overview" ? (
                <Personal section={section} data={data} />
            ) : isError ? (
                <p role="alert">
                    {t.missing} {t.retry}
                </p>
            ) : !data ? (
                <p role="status">{t.loading}</p>
            ) : (
                <>
                    {isStale && <p role="status">{t.stale}</p>}
                    <Prices data={data} />
                    <Giwa data={data} />
                    <Issues data={data} />
                    <div className="brief-note">
                        {t.disclosure} {t.freshness}
                    </div>
                </>
            )}
        </section>
    );
}
