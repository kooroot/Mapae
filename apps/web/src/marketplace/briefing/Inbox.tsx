import {trackEngagement} from "../../arcade/engagement/client";
import {useMarketChoice} from "./MarketChoice";
import {GiwaWeekChart} from "./GiwaWeek";
import {copy} from "./labels";
import {ArrowRightIcon, BellIcon, NewsIcon, RefreshIcon} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import {useLocale} from "../../lib/locale";
import type {DailyReport} from "./daily";
import {Change, krwPrice, price, QuoteTable, TradeTime} from "./presentation";
import {PriceEvidence} from "./PriceEvidence";
import {Source, Stamp} from "./source-link";
import type {Inbox as Page} from "./store";
import {SOURCES} from "./topics";
import {MAPAE_SOURCE, MARKET_SOURCE, UPBIT_SOURCE, viewLink} from "./watch";

export function Daily({report}: {report: DailyReport}) {
    const {locale} = useLocale(),
        ko = locale === "ko",
        t = copy[locale];
    const {coins, mood, status, stories, fx} = report;
    const {preferKrw} = useMarketChoice();
    const rate = fx && preferKrw ? fx.krw / fx.usd : undefined;
    const hasQuotes = coins.some(({quote}) => !!quote);
    const notice = report[locale];
    const krw = report.source === UPBIT_SOURCE;
    const native = report.source === MAPAE_SOURCE;
    const changes = coins.flatMap(({coin, quote}) => {
        if (!quote || ("check" in quote && quote.check.status === "diverged")) return [];
        const day = "krw" in quote ? quote.close : quote.day;
        return day === null ? [] : [{coin, day}];
    });
    const up = changes.filter((c) => c.day > 0).length,
        down = changes.filter((c) => c.day < 0).length;
    const leader = changes.sort((a, b) => Math.abs(b.day) - Math.abs(a.day))[0];
    return (
        <div className="brief-report">
            <GiwaWeekChart sample={report.giwaWeek} />
            {leader && (
                <p className="brief-insight">
                    {krw ? (ko ? "업비트 전일 대비" : "Upbit vs close") : ko ? "24시간" : "24h"}
                    {rate && (ko ? " · 달러 기준" : " · USD")}
                    {ko ? ` · 상승 ${up}개, 하락 ${down}개 · 최대 변동 ` : ` · ${up} up, ${down} down · Biggest move `}
                    <strong>
                        {leader.coin} <Change value={leader.day} />
                    </strong>
                </p>
            )}
            {hasQuotes ? (
                <QuoteTable coins={coins} krw={krw} mapae={native} rate={rate} />
            ) : coins.length > 0 && (
                <p className="brief-help">
                    {coins.map(({coin})=>coin).join(" · ")} — {ko ? "확인된 시세가 없습니다." : "No verified quotes available."}
                </p>
            )}
            <div className="brief-report-sources">
                {native ? hasQuotes && (
                    <p>
                        {ko ? "MAPAE 상승지수" : "MAPAE Breadth"} · {report.breadth ? <b>{report.breadth.score}/100</b> : t.missing}{" "}
                        {fx && rate && <> · <Source href={SOURCES.ecb}>{ko ? "원화 기준환율" : "KRW reference"} · ECB {fx.date}</Source></>}
                        {report.block && <> · <Source href={SOURCES.blocks + report.block}>Chainlink · OP #{report.block}</Source></>}
                        {report.at && (
                            <>
                                {" "}
                                · <Stamp at={report.at} time />
                            </>
                        )}
                    </p>
                ) : (
                    <p>
                        {t.mood} ·{" "}
                        {mood ? (
                            <b>
                                {mood.score}/100 · {t.sentiment[mood.label]}
                            </b>
                        ) : (
                            t.missing
                        )}{" "}
                        {mood && report.sentimentSource === MARKET_SOURCE && (
                            <>
                                <Source href={SOURCES.sentiment}>{report.sentimentSource}</Source> · <Stamp at={mood.at} time />
                            </>
                        )}
                    </p>
                )}
                <p>
                    {ko ? "GIWA 네트워크" : "GIWA network"} ·{" "}
                    {status ? (
                        <b>
                            {status.value.level === "none" && status.value.network && status.value.network !== "operational"
                                ? t.network[status.value.network]
                                : t.status[status.value.level]}
                        </b>
                    ) : (
                        t.missing
                    )}{" "}
                    · <Source href={SOURCES.status}>GIWA Status</Source>
                    {status && (
                        <>
                            {" "}
                            · <Stamp at={status.checked} time />
                        </>
                    )}
                </p>
                {status?.value.alerts.map((text, i) => (
                    <p key={i}>{text}</p>
                ))}
                {notice && (
                    <p>
                        <Source href={SOURCES[locale]}>{notice.title}</Source> · <Stamp at={notice.at} />
                    </p>
                )}
                {stories.map(({key, path, title, at}) => (
                    <p key={key + path}>
                        <small>
                            {key === "btc" ? "Bitcoin Core" : "Ethereum Foundation"} · <Stamp at={at} />
                        </small>
                        <Source href={SOURCES[key] + path}>
                            <bdi lang="en">{title}</bdi>
                        </Source>
                    </p>
                ))}
                {report.news !== "off" && !stories.length && report.giwaWeek && (
                    <a className="brief-archive" href={viewLink("overview")}>
                        {ko ? "시세와 이전 소식 보기" : "View prices and earlier news"} <ArrowRightIcon size={16} aria-hidden="true" />
                    </a>
                )}
            </div>
        </div>
    );
}

type Props = {
    page: Page;
    pending: boolean;
    read: (id: number) => void;
    more: () => void;
    refresh: () => void;
};

export function Inbox({page, pending, read, more, refresh}: Props) {
    const {locale} = useLocale(),
        ko = locale === "ko",
        t = copy[locale];
    const {messages, unread, seen} = page;
    const count = unread >= 100 ? "99+" : unread;
    return (
        <div className="brief-inbox">
            <div className="brief-heading">
                <div>
                    <h2>{ko ? `읽지 않은 알림 ${count}개` : `${count} unread`}</h2>
                    <p className="brief-help">
                        {ko ? "알림과 리포트는 30일간 보관됩니다." : "Notifications and reports are kept for 30 days."}
                    </p>
                </div>
                <div className="mk-buttons">
                    {unread > 0 && messages[0] && (
                        <button type="button" className="mkt-text-button" disabled={pending} onClick={() => read(messages[0]!.id)}>
                            {ko ? "모두 읽음으로 표시" : "Mark all read"}
                        </button>
                    )}
                    <button type="button" className="mk-refresh" disabled={pending} onClick={refresh}>
                        <RefreshIcon size={15} />
                        {t.refresh}
                    </button>
                </div>
            </div>
            {!messages.length && (
                <div className="brief-empty">
                    <BellIcon aria-hidden="true" size={26} />
                    <p>{ko ? "아직 도착한 알림이 없습니다." : "No notifications yet."}</p>
                    <a className="mkt-text-button" href={viewLink("watch")}>
                        {ko ? "관심 코인과 브리핑 설정" : "Manage your watchlist and briefing"} <ArrowRightIcon size={16} aria-hidden="true" />
                    </a>
                </div>
            )}
            {messages.map(({id, created, content: item}) => (
                <article key={id} className="brief-letter" data-unread={id > seen}>
                    <header>
                        {item.kind === "swing" ? <BellIcon size={17} /> : <NewsIcon size={18} />}
                        <h3>
                            {item.kind === "tools" ? (
                                item.failed ? (
                                    ko ? (
                                        "에이전트 확인 필요"
                                    ) : (
                                        "Agent needs attention"
                                    )
                                ) : ko ? (
                                    "에이전트 결과 도착"
                                ) : (
                                    "Agent report ready"
                                )
                            ) : item.kind === "swing" ? (
                                <>
                                    {item.coin} ·{" "}
                                    {item.period === "close"
                                        ? ko
                                            ? "전일 대비"
                                            : "vs close"
                                        : item.period === "hour"
                                          ? "1h"
                                          : "24h"}{" "}
                                    <Change value={item.change} />
                                </>
                            ) : (
                                <>
                                    {item.date} · {ko ? "매일 브리핑" : "Daily briefing"}
                                </>
                            )}
                        </h3>
                        {id > seen && <small>{ko ? "새 알림" : "New"}</small>}
                        <time dateTime={new Date(created).toISOString()}>
                            {item.kind === "daily"
                                ? new Date(created).toLocaleTimeString("en-GB", {
                                      timeZone: item.zone,
                                      hour: "2-digit",
                                      minute: "2-digit",
                                      hourCycle: "h23",
                                  }) +
                                  " · " +
                                  item.zone
                                : new Date(created).toLocaleString(ko ? "ko-KR" : "en-GB", {
                                      dateStyle: "medium",
                                      timeStyle: "short",
                                  })}
                        </time>
                    </header>
                    {item.kind === "tools" ? (
                        <a href="#tools/agents">{ko ? "내 실행 기록 열기" : "Open run history"}</a>
                    ) : item.kind === "daily" ? (
                        <details className="brief-delivered" onToggle={(event) => {
                            if (event.currentTarget.open) trackEngagement({event: "market_daily_opened", locale});
                        }}>
                            <DetailsSummary>{ko ? "브리핑 펼쳐 보기" : "View briefing"}</DetailsSummary>
                            <Daily report={item} />
                        </details>
                    ) : (
                        <div>
                            <p>
                                {item.period === "close" ? krwPrice(item.krw) : price(item.usd)} ·{" "}
                                {ko
                                    ? `변동률이 ±${item.threshold}% 기준에 도달했습니다.`
                                    : `Change reached your ±${item.threshold}% threshold.`}
                            </p>
                            {item.source === UPBIT_SOURCE && (
                                <div className="brief-source">
                                    <Source href={SOURCES.upbit + item.coin}>Upbit · KRW</Source>
                                    <span>
                                        <TradeTime at={item.at} /> KST
                                    </span>
                                </div>
                            )}
                            {item.source === MAPAE_SOURCE && (
                                <div className="brief-source">
                                    <Source href={SOURCES.blocks + item.block}>MAPAE · USD · OP #{item.block}</Source>
                                </div>
                            )}
                            {item.source === MARKET_SOURCE && <PriceEvidence quotes={[item]} />}
                        </div>
                    )}
                </article>
            ))}
            {page.more && (
                <button type="button" className="mapae-action mapae-action-secondary" disabled={pending} onClick={more}>
                    {ko ? "이전 알림 더 보기" : "Load earlier notifications"}
                </button>
            )}
        </div>
    );
}
