import {Bell, CalendarClock, Check, Plus, Star} from "lucide-react";
import {useMemo, useState, type ReactNode} from "react";
import {useLocale} from "../../lib/locale";
import type {Briefing} from "./api";
import {dailyReport, localDay} from "./daily";
import {Daily} from "./Inbox";
import {Change, price, Source, Stamp} from "./presentation";
import {SOURCES} from "./topics";
import {MAX_WATCH, parseWatch, symbols, type Coin, type Watch} from "./watch";

type Props = {
    data?: Briefing;
    initial: Watch;
    pending?: boolean;
    next?: number | null;
    save?: (draft: Watch) => void;
    preview?: (draft: Watch) => void;
    children?: ReactNode;
};

export function WatchEditor({data, initial, pending, next, save, preview, children}: Props) {
    const {locale} = useLocale(),
        ko = locale === "ko";
    const [watch, setWatch] = useState(initial);
    const [limit, setLimit] = useState(String(watch.threshold));
    const market = data?.market?.value;
    const zones = useMemo(
        () => [...new Set([initial.zone, "Asia/Seoul", "Australia/Brisbane", "UTC", ...Intl.supportedValuesOf("timeZone")])],
        [initial.zone],
    );
    const order = useMemo(() => [...initial.coins, ...symbols.filter((c) => !initial.coins.includes(c))], []);
    function update(patch: Partial<Watch>) {
        const draft = {...watch, ...patch};
        setWatch(draft);
        preview?.(draft);
    }
    function pick(coin: Coin) {
        const {coins} = watch;
        if (coins.includes(coin)) update({coins: coins.filter((c) => c !== coin)});
        else if (coins.length < MAX_WATCH) update({coins: [...coins, coin]});
    }
    const valid = parseWatch(watch);
    const full = watch.coins.length >= MAX_WATCH;
    return (
        <form
            className="brief-watch"
            onSubmit={(e) => {
                e.preventDefault();
                if (valid && !pending) save?.(valid);
            }}
        >
            <div className="brief-pick">
                <div className="brief-subhead">
                    <h2>
                        <Star size={18} />
                        {ko ? "관심 코인" : "Watchlist"}
                    </h2>
                    <b>
                        {watch.coins.length} / {MAX_WATCH}
                    </b>
                </div>
                <p className="brief-help">
                    {full
                        ? ko
                            ? "다른 코인을 고르려면 선택한 코인을 먼저 해제하세요."
                            : "Deselect a coin to add a different one."
                        : ko
                          ? "20종 중 최대 8개를 선택하세요."
                          : "Choose up to 8 of 20 coins."}
                </p>
                <div className="brief-picks">
                    {watch.coins.map((coin) => (
                        <button
                            key={coin}
                            type="button"
                            onClick={() => pick(coin)}
                            disabled={pending}
                            aria-label={ko ? coin + " 선택 해제" : "Remove " + coin}
                        >
                            {coin} ×
                        </button>
                    ))}
                    {!watch.coins.length && <span role="alert">{ko ? "한 개 이상 선택해 주세요." : "Select at least one coin."}</span>}
                </div>
                <div className="brief-list-head">
                    <span>{ko ? "코인" : "Coin"}</span>
                    <span>USD</span>
                    <span>1h</span>
                    <span>24h</span>
                </div>
                <div className="brief-coin-list" role="group" aria-label={ko ? "코인 선택" : "Select coins"}>
                    {order.map((coin) => {
                        const selected = watch.coins.includes(coin),
                            quote = market?.coins[coin];
                        return (
                            <button
                                type="button"
                                className="brief-list-row"
                                key={coin}
                                aria-pressed={selected}
                                disabled={pending || (!selected && full)}
                                onClick={() => pick(coin)}
                            >
                                <strong>
                                    {selected ? <Check aria-hidden="true" size={15} /> : <Plus aria-hidden="true" size={15} />}
                                    {coin}
                                </strong>
                                <span>{quote ? price(quote.usd) : "—"}</span>
                                <Change value={quote?.hour} />
                                <Change value={quote?.day} />
                            </button>
                        );
                    })}
                </div>
                <div className="brief-source">
                    <Source href={SOURCES.market}>CoinLore</Source>
                    {market && <Stamp at={market.at} time />}
                </div>
                {(!market || symbols.some((coin) => !market.coins[coin])) && (
                    <p className="brief-help">
                        {ko
                            ? "시세를 확인할 수 없는 코인은 —로 표시하며 알림 계산에서 제외합니다."
                            : "Quotes marked with a dash are unavailable and excluded from alerts."}
                    </p>
                )}
            </div>
            <div className="brief-config">
                <div className="brief-rule">
                    <label className="brief-toggle">
                        <Bell size={18} />
                        {ko ? "급등락 알림" : "Price alerts"}
                        <input
                            type="checkbox"
                            role="switch"
                            checked={watch.alerts}
                            disabled={pending}
                            onChange={(e) => {
                                if (
                                    !e.target.checked &&
                                    !(watch.threshold >= 0.1 && watch.threshold <= 100 && Number.isInteger(10 * watch.threshold))
                                ) {
                                    setLimit("5");
                                    update({alerts: false, threshold: 5});
                                } else update({alerts: e.target.checked});
                            }}
                        />
                    </label>
                    <p className="brief-help">
                        {ko
                            ? "5분마다 확인합니다. 변동률이 설정한 기준에 새로 도달할 때 알림을 보냅니다."
                            : "Checked every 5 minutes. Alerts fire when a move crosses your threshold in either direction."}
                    </p>
                    {watch.alerts && (
                        <div className="brief-fields">
                            <label>
                                {ko ? "변동 기간" : "Change over"}
                                <select
                                    disabled={pending}
                                    value={watch.period}
                                    onChange={(e) => update({period: e.target.value as Watch["period"]})}
                                >
                                    <option value="hour">{ko ? "1시간" : "1 hour"}</option>
                                    <option value="day">{ko ? "24시간" : "24 hours"}</option>
                                </select>
                            </label>
                            <label>
                                {ko ? "변동률 (±%)" : "Threshold (±%)"}
                                <input
                                    type="number"
                                    inputMode="decimal"
                                    required
                                    min="0.1"
                                    max="100"
                                    step="0.1"
                                    value={limit}
                                    disabled={pending}
                                    onChange={(e) => {
                                        setLimit(e.target.value);
                                        update({threshold: Number(e.target.value)});
                                    }}
                                />
                            </label>
                        </div>
                    )}
                </div>
                <div className="brief-rule">
                    <label className="brief-toggle">
                        <CalendarClock size={18} />
                        {ko ? "매일 브리핑" : "Daily briefing"}
                        <input
                            type="checkbox"
                            role="switch"
                            checked={watch.daily}
                            disabled={pending}
                            onChange={(e) => update({daily: e.target.checked, time: watch.time || "08:00"})}
                        />
                    </label>
                    <p className="brief-help">
                        {ko
                            ? "원하는 시간에 관심 코인 시세와 시장 심리, 기와 소식을 알림함에서 받으세요."
                            : "Get watchlist prices, market sentiment and GIWA news in your inbox at your chosen time."}
                    </p>
                    {watch.daily && (
                        <>
                            <div className="brief-fields brief-time">
                                <label>
                                    {ko ? "수신 시각" : "Delivery time"}
                                    <input
                                        type="time"
                                        required
                                        value={watch.time}
                                        disabled={pending}
                                        onChange={(e) => update({time: e.target.value})}
                                    />
                                </label>
                                <label>
                                    {ko ? "시간대" : "Time zone"}
                                    <select value={watch.zone} disabled={pending} onChange={(e) => update({zone: e.target.value})}>
                                        {zones.map((zone) => (
                                            <option key={zone}>{zone}</option>
                                        ))}
                                    </select>
                                </label>
                                <label>
                                    {ko ? "추가 이슈" : "Extra headlines"}
                                    <select
                                        value={watch.news}
                                        disabled={pending}
                                        onChange={(e) => update({news: e.target.value as Watch["news"]})}
                                    >
                                        <option value="all">{ko ? "관심 목록에 있는 BTC·ETH 소식" : "Followed BTC and ETH news"}</option>
                                        <option value="security">{ko ? "BTC·ETH 보안 이슈만" : "BTC and ETH security only"}</option>
                                        <option value="off">{ko ? "받지 않음" : "None"}</option>
                                    </select>
                                </label>
                            </div>
                            {data && valid && (
                                <details className="brief-preview">
                                    <summary>{ko ? "현재 자료로 미리 보기" : "Preview with current data"}</summary>
                                    <Daily report={dailyReport(watch, data, localDay(Date.now(), watch.zone))} />
                                </details>
                            )}
                        </>
                    )}
                </div>
                {save ? (
                    <>
                        <button className="mkt-action mkt-action-primary" type="submit" disabled={pending || !valid}>
                            {ko ? "관심 코인과 알림 저장" : "Save watchlist and alerts"}
                        </button>
                        {next && (
                            <p className="brief-help">
                                {ko ? "다음 브리핑" : "Next briefing"} ·{" "}
                                {new Date(next).toLocaleString(ko ? "ko-KR" : "en-GB", {
                                    timeZone: initial.zone,
                                    dateStyle: "medium",
                                    timeStyle: "short",
                                })}{" "}
                                ({initial.zone})
                            </p>
                        )}
                    </>
                ) : (
                    <p className="brief-notice">
                        {ko
                            ? "미리보기입니다. 위에서 로그인한 후 저장하면 브라우저를 닫아도 알림함에 쌓입니다."
                            : "Preview only. Sign in above and save to receive inbox alerts while away."}
                    </p>
                )}
                {children}
            </div>
        </form>
    );
}
