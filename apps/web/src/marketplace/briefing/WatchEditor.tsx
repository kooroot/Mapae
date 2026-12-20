import {Bell, CalendarClock, Check, Plus, X} from "lucide-react";
import {useMemo, useRef, useState, type ReactNode} from "react";
import {useLocale} from "../../lib/locale";
import {ERROR_COPY} from "../copy";
import type {Briefing} from "./api";
import {dailyReport, localDay} from "./daily";
import {Daily} from "./Inbox";
import {IndexMethod, wonRate} from "./MapaePrices";
import {useMarketChoice} from "./MarketChoice";
import {MarketCards, QuoteCells, QuoteHead} from "./presentation";
import {PriceEvidence} from "./PriceEvidence";
import {isMapaePeriod, rulePeriod, krwSymbols, MAX_WATCH, parseWatch, symbols, type Coin, type Watch} from "./watch";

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
    // Guest previews update initial on every edit. Keep rows in their starting order until the editor is reopened.
    const [coinOrder] = useState(() => [...new Set([...initial.coins, ...symbols])]);
    const [limit, setLimit] = useState(String(watch.threshold));
    const usdPeriod = useRef<"hour" | "day">("day");
    const {choose, preferKrw} = useMarketChoice();
    const native = isMapaePeriod(watch.period);
    const index = data?.mapae;
    const rate = native && preferKrw ? wonRate(index) : undefined;
    const krw = watch.period === "close";
    const usdEnabled = data?.market !== undefined;
    const alertsEnabled = native ? index !== undefined : krw ? data?.upbit !== undefined : usdEnabled;
    const market = native ? index : krw ? data?.upbit?.value : data?.market?.value;
    const available = krw ? krwSymbols : symbols;
    const allowKrw = watch.coins.every((s) => krwSymbols.includes(s));
    const zones = useMemo(
        () => [...new Set([initial.zone, "Asia/Seoul", "Australia/Brisbane", "UTC", ...Intl.supportedValuesOf("timeZone")])],
        [initial.zone],
    );
    const order = coinOrder.filter((coin) => available.includes(coin));
    function update(patch: Partial<Watch>) {
        const draft = {...watch, ...patch};
        setWatch(draft);
        preview?.(draft);
    }
    function switchMarket(local: boolean) {
        if (watch.period !== "close") usdPeriod.current = rulePeriod(watch.period);
        choose(local);
        update({period: local ? "close" : usdPeriod.current});
    }
    function pick(coin: Coin) {
        const {coins} = watch;
        if (coins.includes(coin)) update({coins: coins.filter((c) => c !== coin)});
        else if (coins.length < MAX_WATCH) update({coins: [...coins, coin]});
    }
    const valid = (alertsEnabled || (!native && !krw && !watch.alerts)) && parseWatch(watch);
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
                    <h2>{ko ? "코인 선택" : "Choose coins"}</h2>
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
                          ? `${available.length}종 중 최대 ${MAX_WATCH}개까지 선택할 수 있습니다.`
                          : `Select up to ${MAX_WATCH} of ${available.length} coins.`}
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
                            {coin} <X aria-hidden="true" size={14} />
                        </button>
                    ))}
                    {!watch.coins.length && (
                        <span role="alert">{ko ? "한 개 이상 선택해 주세요." : "Select at least one coin."}</span>
                    )}
                </div>
                {native && index !== undefined && (
                    <MarketCards
                        mapae
                        delayedAt={index?.delayed ? index.at : undefined}
                        krw={!!rate}
                        disabled={pending}
                        allowKrw={!!index?.fx}
                        onChange={choose}
                    />
                )}
                {index !== undefined && !native && (
                    <button
                        type="button"
                        className="mkt-action mkt-action-secondary"
                        disabled={pending}
                        onClick={() => update({period: rulePeriod(watch.period) === "hour" ? "mapae1h" : "mapae24h"})}
                    >
                        {ko ? "마패 기준가로 변경" : "Switch to MAPAE prices"}
                    </button>
                )}
                {index === undefined && (data?.upbit !== undefined || krw) && (
                    <>
                        <MarketCards
                            krw={krw}
                            disabled={pending}
                            allowKrw={allowKrw && data?.upbit !== undefined}
                            allowUsd={usdEnabled}
                            onChange={switchMarket}
                        />
                        {!allowKrw && (
                            <p className="brief-help">
                                {ko ? "LTC를 해제하면 업비트 원화를 선택할 수 있습니다." : "Remove LTC to select Upbit KRW."}
                            </p>
                        )}
                        {krw && data?.upbit === undefined && (
                            <p role="status">{ko ? "업비트 시세를 사용할 수 없습니다." : "Upbit is unavailable."}</p>
                        )}
                    </>
                )}
                <QuoteHead krw={krw} converted={!!rate} />
                <div className="brief-coin-list" role="group" aria-label={ko ? "코인 선택" : "Select coins"}>
                    {order.map((coin) => {
                        const selected = watch.coins.includes(coin),
                            quote = market?.coins[coin];
                        return (
                            <button
                                type="button"
                                className="brief-list-row"
                                data-krw={krw}
                                data-price={quote && "check" in quote ? quote.check.status : undefined}
                                key={coin}
                                aria-pressed={selected}
                                disabled={pending || (!selected && full)}
                                onClick={() => pick(coin)}
                            >
                                <strong>
                                    {selected ? <Check aria-hidden="true" size={15} /> : <Plus aria-hidden="true" size={15} />}
                                    {coin}
                                </strong>
                                <QuoteCells quote={quote ?? null} rate={rate} />
                            </button>
                        );
                    })}
                </div>
                {native && index && <IndexMethod index={index} />}
                {!krw && !native && (
                    <PriceEvidence
                        quotes={order.flatMap((coin) => {
                            const q = data?.market?.value.coins[coin];
                            return q ? [{coin, ...q}] : [];
                        })}
                    />
                )}
                {(!market || available.some((coin) => !market.coins[coin])) && (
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
                            disabled={pending || (!alertsEnabled && !watch.alerts)}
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
                    {alertsEnabled ? (
                        <p className="brief-help">
                            {native
                                ? ko
                                    ? "5분마다 마패 달러 기준가로 확인합니다. 마지막 피드 갱신 후 15분이 지난 종목은 알림에서 제외합니다."
                                    : "We check MAPAE USD changes every 5 minutes. Alerts skip feeds older than 15 minutes."
                                : krw
                                  ? ko
                                      ? "업비트 원화 마켓의 전일 대비 변동률을 5분마다 확인합니다."
                                      : "We check Upbit KRW against the previous close every 5 minutes."
                                  : ko
                                    ? "CoinMarketCap 달러 변동률을 5분마다 확인합니다."
                                    : "We check CoinMarketCap USD changes every 5 minutes."}
                            {ko ? " 설정한 기준을 넘을 때 한 번 알려드립니다." : " We notify you once per threshold crossing."}
                        </p>
                    ) : (
                        !krw && (
                            <p className="brief-help" role="status">
                                {!data
                                    ? ko
                                        ? "시세를 새로고침해 주세요."
                                        : "Refresh prices to check availability."
                                    : watch.alerts
                                      ? ERROR_COPY.usd_alerts_unavailable[locale]
                                      : ko
                                        ? "현재 달러 시세 알림을 사용할 수 없습니다."
                                        : "USD price alerts are unavailable."}
                            </p>
                        )
                    )}
                    {watch.alerts && alertsEnabled && (
                        <div className="brief-fields">
                            {!krw && (
                                <label>
                                    {ko ? "변동 기간" : "Change over"}
                                    <select
                                        disabled={pending}
                                        value={watch.period}
                                        onChange={(e) => update({period: e.target.value as Watch["period"]})}
                                    >
                                        <option value={native ? "mapae1h" : "hour"}>{ko ? "1시간" : "1 hour"}</option>
                                        <option value={native ? "mapae24h" : "day"}>{ko ? "24시간" : "24 hours"}</option>
                                    </select>
                                </label>
                            )}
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
                        {native
                            ? ko
                                ? "관심 코인의 달러 기준가와 마패 상승지수, 기와 소식을 받아보세요."
                                : "Get your watchlist in USD, MAPAE Breadth and GIWA news in your inbox."
                            : ko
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
                                        <option value="all">
                                            {ko ? "관심 목록에 있는 BTC·ETH 소식" : "Followed BTC and ETH news"}
                                        </option>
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
                {save && (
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
                )}
                {children}
            </div>
        </form>
    );
}
