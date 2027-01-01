import {ArrowRightIcon} from "../../brand/icons";
import {useLocale} from "../../lib/locale";
import {radarWatch, type AlertRequest} from "./radar";
import {isMapaePeriod, rulePeriod, viewLink, type Watch} from "./watch";

type Props = {
    request: AlertRequest;
    draft: Watch;
    existing?: Watch;
    pending: boolean;
    saved: boolean;
    save: (watch: Watch) => void;
};

export function RadarReview({request, draft, existing, pending, saved, save}: Props) {
    const ko = useLocale().locale === "ko";
    const next = radarWatch(existing ?? draft, request);
    const settings = (
        <a className="radar-settings" href={viewLink("watch")}>
            {ko ? "관심 코인 설정 열기" : "Open watchlist settings"} <ArrowRightIcon size={16} aria-hidden="true" />
        </a>
    );
    if (saved && existing)
        return (
            <div className="radar-receipt">
                <p>{ko ? "저장된 조건" : "Saved rule"}</p>
                <strong>
                    {rulePeriod(existing.period) === "hour" ? (ko ? "1시간" : "1h") : ko ? "24시간" : "24h"} ±{existing.threshold}%
                </strong>
                <p>{existing.coins.join(" · ")}</p>
                {settings}
            </div>
        );
    if (!next)
        return (
            <>
                <p role="alert">
                    {!isMapaePeriod((existing ?? draft).period)
                        ? ko
                            ? "현재 관심 목록은 다른 시세 기준을 씁니다. 관심 코인 설정에서 기준을 먼저 확인하세요."
                            : "Your watchlist uses a different price source. Review it in watchlist settings first."
                        : ko
                          ? "관심 코인은 최대 8개입니다. 기존 목록에서 한 종목을 빼고 다시 시도하세요."
                          : "Your watchlist is full. Remove a coin before adding another."}
                </p>
                {settings}
            </>
        );
    const {coin} = request;
    const added = existing && !existing.coins.includes(coin);
    const changed = existing?.alerts && (existing.period !== next.period || existing.threshold !== next.threshold);
    if (existing?.alerts && !changed && !added)
        return (
            <>
                <p role="status">{ko ? "이미 같은 조건으로 알림을 받고 있습니다." : "This alert is already active."}</p>
                {settings}
            </>
        );
    return (
        <div className="radar-review">
            <p>{ko ? "알림을 받을 종목" : "Coins covered by this alert"}</p>
            <strong>{next.coins.join(" · ")}</strong>
            {next.coins.length > 1 && <p>{ko ? "모든 관심 코인에 같은 조건이 적용됩니다." : "All watched coins share one rule."}</p>}
            {changed && (
                <p className="radar-warning">
                    {ko ? "변경 전" : "Current rule"} ·{" "}
                    {rulePeriod(existing.period) === "hour" ? (ko ? "1시간" : "1h") : ko ? "24시간" : "24h"} ±{existing.threshold}%
                </p>
            )}
            {existing?.daily && (
                <p>
                    {ko ? "매일 브리핑" : "Daily briefing"} · {existing.time} {existing.zone}
                    {added && (ko ? ` · ${coin} 추가` : ` · adds ${coin}`)}
                </p>
            )}
            <button className="mapae-action mapae-action-primary" type="button" disabled={pending} onClick={() => save(next)}>
                {changed
                    ? ko
                        ? `${next.coins.length}종 알림 조건 변경`
                        : "Update the shared alert rule"
                    : ko
                      ? "알림 저장"
                      : "Save alert"}
            </button>
            {changed && added && (
                <button className="radar-keep" type="button" disabled={pending} onClick={() => save({...existing, coins: next.coins})}>
                    {ko ? `기존 조건으로 ${coin}만 추가` : `Add ${coin} and keep my rule`}
                </button>
            )}
        </div>
    );
}
