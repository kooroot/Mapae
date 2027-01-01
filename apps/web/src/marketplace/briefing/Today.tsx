import {ArrowRightIcon, ScheduleIcon} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import {useEffect, useState} from "react";
import {trackEngagement} from "../../arcade/engagement/client";
import {useLocale} from "../../lib/locale";
import type {Briefing} from "./api";
import {dailyReport} from "./daily";
import {newWatch, type DailyRequest} from "./daily-request";
import {Daily} from "./Inbox";
import {useMarketChoice} from "./MarketChoice";
import {Personal} from "./Personal";
import {krwSymbols, MAX_WATCH, parseWatch, symbols, viewLink} from "./watch";
import {ZoneSelect} from "./ZoneSelect";
import "./today.css";

export function Today({data, request, stale}: {data: Briefing; request?: DailyRequest; stale: boolean}) {
    const {locale} = useLocale();
    const ko = locale === "ko";
    const {preferKrw} = useMarketChoice();
    const [watch, setWatch] = useState(() => {
        const start = newWatch(data, preferKrw);
        return {
            ...start,
            daily: true,
            coins: request?.checkCoins ? [] : request?.coins.length ? request.coins : start.coins,
            time: request?.checkTime ? "" : (request?.time ?? start.time),
            zone: request?.zone ?? start.zone,
        };
    });
    const [setup, setSetup] = useState(false);
    const [picked, setPicked] = useState(!!request?.coins.length && !request?.checkCoins);
    const [openCoins, setOpenCoins] = useState(
        () =>
            !watch.coins.length ||
            watch.coins.length > MAX_WATCH ||
            (watch.period === "close" && watch.coins.some((c) => !krwSymbols.includes(c))),
    );
    const available = watch.period === "close" ? symbols.filter((c) => krwSymbols.includes(c) || watch.coins.includes(c)) : symbols;
    const valid = !!parseWatch(watch);
    const report = dailyReport(watch, data, Date.now());
    const ready = !stale && !!report.giwaWeek;
    useEffect(() => {
        if (ready) trackEngagement({event: "market_daily_preview", locale});
    }, [ready, locale]);

    const coins = watch.coins;
    return (
        <div className="today-layout">
            <div className="today-issue">
                <Daily report={report} />
            </div>
            <aside className="today-delivery" aria-labelledby="today-delivery-title">
                <h2 id="today-delivery-title" tabIndex={-1}>
                    <ScheduleIcon size={19} aria-hidden="true" />
                    {ko ? "매일 브리핑 받기" : "Get the daily briefing"}
                </h2>
                <p>
                    {ko
                        ? "원하는 시간에 마패 알림함으로 보내드려요. 무료입니다."
                        : "Get a free report in your MAPAE inbox at the time you choose."}
                </p>
                <fieldset disabled={setup}>
                    <label className="today-time">
                        <span>{ko ? "받을 시간" : "Delivery time"}</span>
                        <input type="time" required value={watch.time} onChange={(e) => setWatch({...watch, time: e.target.value})} />
                    </label>
                    {!watch.time && <p role="alert">{ko ? "받을 시간을 선택해 주세요." : "Choose a delivery time."}</p>}
                    <ZoneSelect zone={watch.zone} change={(zone) => setWatch({...watch, zone})} />
                    <details className="today-coins" open={openCoins} onToggle={(event) => setOpenCoins(event.currentTarget.open)}>
                        <DetailsSummary>
                            {ko ? "관심 코인" : "Coins"}
                            <span>{coins.join(" · ") || (ko ? "선택" : "Choose")}</span>
                        </DetailsSummary>
                        <div>
                            {available.map((coin) => {
                                const included = coins.includes(coin);
                                return (
                                    <button
                                        type="button"
                                        key={coin}
                                        aria-pressed={included}
                                        disabled={!included && coins.length >= MAX_WATCH}
                                        onClick={() => {
                                            setPicked(true);
                                            setWatch({...watch, coins: included ? coins.filter((c) => c !== coin) : [...coins, coin]});
                                        }}
                                    >
                                        {coin}
                                    </button>
                                );
                            })}
                        </div>
                    </details>
                    {request?.checkCoins && !picked && (
                        <p role="alert">
                            {ko
                                ? "확인하지 못한 종목이 있어요. 받을 코인을 선택해 주세요."
                                : "We couldn't match every coin. Select the coins to include."}
                        </p>
                    )}
                    {(!coins.length || coins.length > MAX_WATCH) && !(request?.checkCoins && !picked) && (
                        <p role="alert">{ko ? "코인을 1~8개 선택해 주세요." : "Select 1 to 8 coins."}</p>
                    )}
                    {watch.period === "close" && coins.some((c) => !krwSymbols.includes(c)) && (
                        <p role="alert">{ko ? "업비트에서 지원하지 않는 종목이 있어요." : "Some coins are unavailable on Upbit."}</p>
                    )}
                </fieldset>
                {setup ? (
                    <Personal section="daily" data={data} subscription={{watch, picked, back: () => setSetup(false)}} />
                ) : (
                    <button
                        className="mapae-action mapae-action-primary"
                        type="button"
                        disabled={!valid}
                        onClick={() => {
                            setSetup(true);
                            trackEngagement({event: "market_daily_setup", locale});
                        }}
                    >
                        {ko ? "수신 설정 확인" : "Review delivery"} <ArrowRightIcon size={17} aria-hidden="true" />
                    </button>
                )}
                <p className="today-disclosure">
                    {ko ? "시세 알림과 기기 푸시는 " : "Manage price alerts and push in "}
                    <a href={viewLink("watch")}>{ko ? "관심 코인" : "Watchlist"}</a>
                    {ko ? "에서 설정하세요." : "."}
                </p>
            </aside>
        </div>
    );
}
