import {useLocale} from "../../lib/locale";
import type {Coin, Quote} from "./watch";
import {SOURCES} from "./topics";
import {ArrowUpRight} from "lucide-react";
import type {ReactNode} from "react";
export const usd = new Intl.NumberFormat("en-US", {style: "currency", currency: "USD"});
export const percent = new Intl.NumberFormat("en-US", {signDisplay: "exceptZero", minimumFractionDigits: 2, maximumFractionDigits: 2});

export const copy = {
    ko: {
        title: "크립토 브리핑",
        full: "브리핑 전체 보기",
        refresh: "새로고침",
        loading: "공개 자료를 확인하고 있어요.",
        missing: "자료를 불러오지 못했어요.",
        retry: "잠시 후 다시 시도해 주세요.",
        day: "24시간",
        mood: "공포·탐욕 지수",
        week: "최근 7일",
        checked: "상태 확인",
        notice: "기와 공지",
        planned: "예정된 점검",
        issues: "블록체인 이슈",
        all: "전체",
        noMatches: "가져온 글 중 이 조건에 맞는 글이 없습니다.",
        providers: "발표일순입니다. AI 번역을 누르면 해당 제목만 Cloudflare AI에 보냅니다.",
        disclosure: "시세는 미국 달러 기준입니다. 시장 심리 지수는 매매 신호가 아닙니다.",
        freshness: "시세와 기와 상태는 최대 2분, 공지와 지수는 최대 30분 동안 같은 조회 결과를 사용합니다.",
        stale: "이전 조회 결과입니다. 최신 정보는 새로고침해 주세요.",
        network: {
            operational: "정상",
            degraded_performance: "성능 저하",
            partial_outage: "부분 장애",
            major_outage: "장애",
            under_maintenance: "점검 중",
        },
        status: {none: "서비스 정상", minor: "일부 성능 저하", major: "서비스 장애", critical: "심각한 장애", maintenance: "점검 중"},
        sentiment: {"Extreme Fear": "극심한 공포", Fear: "공포", Neutral: "중립", Greed: "탐욕", "Extreme Greed": "극심한 탐욕"},
        kind: {security: "보안", release: "출시", protocol: "프로토콜", research: "연구", ecosystem: "생태계"},
    },
    en: {
        title: "Crypto briefing",
        full: "Open full briefing",
        refresh: "Refresh",
        loading: "Checking public sources…",
        missing: "Data unavailable.",
        retry: "Try again shortly.",
        day: "24h",
        mood: "Fear & Greed Index",
        week: "Last 7 days",
        checked: "Status checked",
        notice: "GIWA notice",
        planned: "Scheduled maintenance",
        issues: "Blockchain updates",
        all: "All",
        noMatches: "No matching items in the available posts.",
        providers: "Official announcements by publication date.",
        disclosure: "Prices are in US dollars. The sentiment index is not a trading signal.",
        freshness: "Quotes and GIWA status are cached for up to 2 minutes, announcements and the index for up to 30 minutes.",
        stale: "Earlier snapshot. Refresh to check for changes.",
        network: {
            operational: "Operational",
            degraded_performance: "Degraded",
            partial_outage: "Partial outage",
            major_outage: "Major outage",
            under_maintenance: "Maintenance",
        },
        status: {
            none: "All systems operational",
            minor: "Degraded service",
            major: "Service disruption",
            critical: "Critical outage",
            maintenance: "Under maintenance",
        },
        sentiment: {"Extreme Fear": "Extreme fear", Fear: "Fear", Neutral: "Neutral", Greed: "Greed", "Extreme Greed": "Extreme greed"},
        kind: {security: "Security", release: "Release", protocol: "Protocol", research: "Research", ecosystem: "Ecosystem"},
    },
};

export function Source({href, children}: {href: string; children: ReactNode}) {
    return (
        <a href={href} target="_blank" rel="noopener noreferrer">
            {children}
            <ArrowUpRight size={13} aria-hidden="true" />
        </a>
    );
}
export function Stamp({at, time = false}: {at: number; time?: boolean}) {
    const iso = new Date(at).toISOString();
    return (
        <time dateTime={iso}>
            {iso.slice(0, 10)}
            {time && " " + iso.slice(11, 16) + " UTC"}
        </time>
    );
}

const smallPrice = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumSignificantDigits: 4,
    maximumSignificantDigits: 6,
});
export const price = (value: number) => (value < 10 ? smallPrice.format(value) : usd.format(value));

export function Change({value}: {value?: number}) {
    return value === undefined ? <span>—</span> : <span data-sign={Math.sign(value)}>{percent.format(value)}%</span>;
}

export function QuoteTable({coins, at}: {coins: {coin: Coin; quote: Quote | null}[]; at: number | null}) {
    const ko = useLocale().locale === "ko";
    return (
        <div className="brief-quote-table">
            <div className="brief-list-head">
                <span>{ko ? "코인" : "Coin"}</span>
                <span>USD</span>
                <span>1h</span>
                <span>24h</span>
            </div>
            {coins.map(({coin, quote}) => (
                <div className="brief-list-row" key={coin}>
                    <strong>{coin}</strong>
                    <span>{quote ? price(quote.usd) : "—"}</span>
                    <Change value={quote?.hour} />
                    <Change value={quote?.day} />
                </div>
            ))}
            <div className="brief-source">
                <Source href={SOURCES.market}>CoinLore</Source>
                {at && <Stamp at={at} time />}
            </div>
            {coins.some(({quote}) => !quote) && (
                <p className="mkt-quiet">{ko ? "시세를 확인하지 못한 코인은 —로 표시했어요." : "Missing quotes are marked with a dash."}</p>
            )}
        </div>
    );
}
