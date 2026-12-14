import {Bell, Newspaper, RefreshCw} from "lucide-react";
import {useLocale} from "../../lib/locale";
import type {DailyReport} from "./daily";
import {Change, copy, price, Source, Stamp, QuoteTable} from "./presentation";
import type {Inbox as Page} from "./store";
import {SOURCES} from "./topics";
import {viewLink} from "./watch";

export function Daily({report}: {report: DailyReport}) {
    const {locale} = useLocale(),
        ko = locale === "ko",
        t = copy[locale];
    const {at, coins, mood, status, stories} = report;
    const notice = report[locale];
    const changes = coins.flatMap(({coin, quote}) => (quote ? [{coin, day: quote.day}] : []));
    const up = changes.filter((c) => c.day > 0).length,
        down = changes.filter((c) => c.day < 0).length;
    const leader = changes.sort((a, b) => Math.abs(b.day) - Math.abs(a.day))[0];
    return (
        <div className="brief-report">
            {leader && (
                <p className="brief-insight">
                    {ko ? `24시간 · 상승 ${up}개, 하락 ${down}개 · 최대 변동 ` : `24h · ${up} up, ${down} down · Biggest move `}
                    <strong>
                        {leader.coin} <Change value={leader.day} />
                    </strong>
                </p>
            )}
            <QuoteTable coins={coins} at={at} />
            <div className="brief-report-sources">
                <p>
                    {t.mood} ·{" "}
                    {mood ? (
                        <b>
                            {mood.score}/100 · {t.sentiment[mood.label]}
                        </b>
                    ) : (
                        t.missing
                    )}{" "}
                    <Source href={SOURCES.sentiment}>Alternative.me</Source>
                </p>
                <p>
                    GIWA · {status ? <b>{t.status[status.value.level]}</b> : t.missing} <Source href={SOURCES.status}>GIWA Status</Source>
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
                {report.news !== "off" && !stories.length && <p className="mkt-quiet">{t.noMatches}</p>}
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
                    <h2>{ko ? `알림함 · 안 읽은 알림 ${count}개` : `Inbox · ${count} unread`}</h2>
                    <p>{ko ? "급등락 알림과 매일 브리핑을 30일간 보관합니다." : "Alerts and daily briefings are kept for 30 days."}</p>
                </div>
                <div className="mk-buttons">
                    {unread > 0 && messages[0] && (
                        <button type="button" className="mkt-text-button" disabled={pending} onClick={() => read(messages[0]!.id)}>
                            {ko ? "모두 읽음으로 표시" : "Mark all read"}
                        </button>
                    )}
                    <button type="button" className="mk-refresh" disabled={pending} onClick={refresh}>
                        <RefreshCw size={15} />
                        {t.refresh}
                    </button>
                </div>
            </div>
            {!messages.length && (
                <div className="brief-empty">
                    <Bell aria-hidden="true" size={26} />
                    <p>{ko ? "아직 도착한 알림이 없습니다." : "No notifications yet."}</p>
                    <a className="mkt-text-button" href={viewLink("watch")}>
                        {ko ? "관심 코인과 브리핑 설정" : "Manage your watchlist and briefing"} →
                    </a>
                </div>
            )}
            {messages.map(({id, created, content: item}) => (
                <article key={id} className="brief-letter" data-unread={id > seen}>
                    <header>
                        {item.kind === "swing" ? <Bell size={17} /> : <Newspaper size={18} />}
                        <h3>
                            {item.kind === "tools" ? (item.failed ? (ko?"에이전트 확인 필요":"Agent needs attention") : (ko?"에이전트 결과 도착":"Agent report ready")) : item.kind === "swing" ? (
                                <>
                                    {item.coin} · {item.period === "hour" ? "1h" : "24h"} <Change value={item.change} />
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
                                : new Date(created).toLocaleString(ko ? "ko-KR" : "en-GB", {dateStyle: "medium", timeStyle: "short"})}
                        </time>
                    </header>
                    {item.kind === "tools" ? <a href="#tools/agents">{ko?"내 실행 기록 열기":"Open run history"}</a> : item.kind === "daily" ? (
                        <Daily report={item} />
                    ) : (
                        <div>
                            <p>
                                {price(item.usd)} ·{" "}
                                {ko
                                    ? `변동률이 ±${item.threshold}% 기준에 도달했습니다.`
                                    : `Change reached your ±${item.threshold}% threshold.`}
                            </p>
                            <div className="brief-source">
                                <Source href={SOURCES.market}>CoinLore</Source>
                                <Stamp at={item.at} time />
                            </div>
                        </div>
                    )}
                </article>
            ))}
            {page.more && (
                <button type="button" className="mkt-action mkt-action-secondary" disabled={pending} onClick={more}>
                    {ko ? "이전 알림 더 보기" : "Load earlier notifications"}
                </button>
            )}
        </div>
    );
}
