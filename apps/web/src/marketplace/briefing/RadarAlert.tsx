import {Dialog} from "@base-ui/react/dialog";
import {useRef, useState} from "react";
import {trackEngagement} from "../../arcade/engagement/client";
import {MarketDialog} from "../../components/MarketDialog";
import {useLocale} from "../../lib/locale";
import type {Briefing} from "./api";
import {Personal} from "./Personal";
import {percent} from "./presentation";
import {alertReady, type RadarPeriod} from "./radar";
import {QUOTE_TTL, validThreshold, type Coin} from "./watch";
import {Stamp} from "./source-link";

type Props = {data: Briefing; coin: Coin; period: RadarPeriod; minimum: number; delayed: boolean; close: () => void};

export function RadarAlert({data, coin, period: initial, minimum, delayed, close}: Props) {
    const {locale} = useLocale();
    const ko = locale === "ko";
    const [period, setPeriod] = useState(initial);
    const [limit, setLimit] = useState(String(minimum || 5));
    const [review, setReview] = useState(false);
    const [busy, setBusy] = useState(false);
    const threshold = Number(limit);
    const valid = validThreshold(threshold);
    const index = data.mapae;
    const quote = index?.coins[coin];
    const value = quote?.[period];
    const ready = !delayed && index && alertReady(index, coin, period);
    const label = period === "hour" ? (ko ? "1시간" : "1h") : ko ? "24시간" : "24h";
    const content = useRef<HTMLDivElement>(null);
    function change(review: boolean) {
        if (review) trackEngagement({event: "market_radar_review", locale});
        setReview(review);
        content.current?.focus({preventScroll: true});
        content.current?.closest(".mk-dialog")?.scrollTo(0, 0);
    }
    return (
        <MarketDialog className="radar-alert" title={ko ? coin + " 급등락 알림" : coin + " price alert"} busy={busy} close={close}>
            <div className="mk-dialog-body" tabIndex={-1} ref={content}>
                <Dialog.Description className="radar-description">
                    {ko
                        ? "MAPAE 달러 기준가의 변동률이 설정한 폭만큼 오르거나 내릴 때 알림함에 한 번 알려드립니다."
                        : "Get an inbox alert when the MAPAE USD move crosses your threshold in either direction."}
                </Dialog.Description>
                {!review ? (
                    <form
                        className="radar-form"
                        onSubmit={(e) => {
                            e.preventDefault();
                            if (valid) change(true);
                        }}
                    >
                        <div className="radar-pick" role="group" aria-label={ko ? "알림 기간" : "Alert period"}>
                            {(["hour", "day"] as const).map((key) => (
                                <button key={key} type="button" aria-pressed={period === key} onClick={() => setPeriod(key)}>
                                    {key === "hour" ? (ko ? "1시간" : "1 hour") : ko ? "24시간" : "24 hours"}
                                </button>
                            ))}
                        </div>
                        <label className="radar-limit">
                            <span>{ko ? "알림 변동폭" : "Alert threshold"}</span>
                            <span>
                                ±
                                <input
                                    type="number"
                                    required
                                    min={0.1}
                                    max={100}
                                    step={0.1}
                                    inputMode="decimal"
                                    value={limit}
                                    onChange={(e) => setLimit(e.target.value)}
                                    aria-label={ko ? "알림 변동폭 (%)" : "Alert threshold (%)"}
                                />
                                %
                            </span>
                        </label>
                        {!valid && (
                            <p role="alert">{ko ? "0.1~100% 사이를 0.1 단위로 입력하세요." : "Choose 0.1–100% in steps of 0.1."}</p>
                        )}
                        <p aria-live="polite" className="radar-status">
                            {ready && value != null ? (
                                <>
                                    {ko ? `현재 ${label} 변동률 ` : `Current ${label} move `}
                                    <b>{percent.format(value)}%</b>
                                    {valid &&
                                        Math.abs(value) >= threshold &&
                                        (ko
                                            ? " · 이미 기준에 도달했습니다. 다음에 다시 기준을 넘을 때 알려드립니다."
                                            : " · Already at or beyond the threshold. The next crossing will trigger an alert.")}
                                </>
                            ) : (
                                <>
                                    {quote && (
                                        <>
                                            {ko ? "시세 갱신 " : "Feed updated "}
                                            <Stamp at={quote.at} time compact /> ·{" "}
                                        </>
                                    )}
                                    {ko
                                        ? `알림은 ${QUOTE_TTL / 60_000}분 이내의 시세로 계산한 등락률이 두 번 연속 확인되면 시작됩니다.`
                                        : `Alerts start after two consecutive returns from prices no more than ${QUOTE_TTL / 60_000} minutes old.`}
                                </>
                            )}
                        </p>
                        <button className="mapae-action mapae-action-primary" type="submit" disabled={!valid}>
                            {ko ? "알림 조건 확인" : "Review alert"}
                        </button>
                    </form>
                ) : (
                    <>
                        <div className="radar-recap">
                            <strong>
                                {coin} · {label} ±{threshold}%
                            </strong>
                            <button type="button" disabled={busy} onClick={() => change(false)}>
                                {ko ? "수정" : "Edit"}
                            </button>
                        </div>
                        <Personal
                            section="radar"
                            data={data}
                            coin={coin}
                            radar={{request: {coin, period, threshold}, onPending: setBusy}}
                        />
                    </>
                )}
            </div>
        </MarketDialog>
    );
}
