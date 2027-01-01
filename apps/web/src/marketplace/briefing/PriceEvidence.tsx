import {AttentionIcon, ChevronDownIcon, ShieldCheckIcon, ShieldQuestionIcon} from "../../brand/icons";
import {useId, useState} from "react";
import {useLocale} from "../../lib/locale";
import {SOURCES} from "./topics";
import {MARKET_SOURCE, MAX_PRICE_GAP, MAX_TIME_GAP, QUOTE_TTL, type Coin, type PriceCheck} from "./watch";
import {Source, Stamp} from "./source-link";

type Observed = {coin: Coin; at: number; check: PriceCheck};
const age = QUOTE_TTL / 60_000;
const skew = MAX_TIME_GAP / 60_000;

function statusText(check: PriceCheck, ko: boolean) {
    if (check.status === "unavailable") return ko ? "대조 자료 없음" : "No reference";
    if (check.status === "delayed") return ko ? "시각 차이로 대조 보류" : "Timestamps too far apart";
    const difference =
        check.status === "diverged" && check.gap < MAX_PRICE_GAP + 0.005
            ? ">" + MAX_PRICE_GAP + "%"
            : check.gap > 0 && check.gap < 0.01
              ? "<0.01%"
              : check.gap.toFixed(2) + "%";
    if (check.status === "diverged") return (ko ? "차이 큼 · " : "Large difference · ") + difference;
    return (ko ? "일치 · 차이 " : "Matched · gap ") + difference;
}

export function PriceEvidence({quotes}: {quotes: Observed[]}) {
    const ko = useLocale().locale === "ko";
    const [open, setOpen] = useState(false);
    const id = useId();
    if (!quotes.length) return null;
    const count = quotes.filter(({check}) => check.status === "matched").length;
    const disputed = quotes.filter(({check}) => check.status === "diverged").map(({coin}) => coin);
    const missing = quotes.every(({check}) => check.status === "unavailable");
    const verified = count === quotes.length;
    const Icon = disputed.length ? AttentionIcon : verified ? ShieldCheckIcon : ShieldQuestionIcon;
    const label = disputed.length
        ? ko
            ? "차이 큼"
            : "Mismatch"
        : missing
          ? ko
              ? "대조 불가"
              : "Unavailable"
          : !count
            ? ko
                ? "대조 보류"
                : "Delayed"
            : count + "/" + quotes.length + (ko ? " 일치" : " matched");
    const first = Math.min(...quotes.map(({at}) => at));
    const same = quotes.every(({at}) => Math.floor(at / 60_000) === Math.floor(first / 60_000));
    return (
        <div className="brief-evidence">
            <div className="brief-credits">
                <span>
                    <Source href={SOURCES.market}>{MARKET_SOURCE}</Source>
                    {same && <Stamp at={first} time compact />}
                </span>
                <button
                    type="button"
                    className="brief-proof"
                    aria-expanded={open}
                    aria-controls={id}
                    data-state={disputed.length ? "diverged" : verified ? "matched" : undefined}
                    onClick={() => setOpen(!open)}
                >
                    <Icon size={15} aria-hidden="true" />
                    Chainlink · {label}
                    <ChevronDownIcon size={14} aria-hidden="true" />
                </button>
            </div>
            {!!disputed.length && (
                <p className="brief-dispute" role="status">
                    {disputed.join(", ")} ·{" "}
                    {ko ? "두 가격의 차이가 커서 알림에서 제외했습니다." : "Price discrepancy. Excluded from alerts."}
                </p>
            )}
            <div hidden={!open} id={id} className="brief-proof-body">
                <p>
                    {ko ? "CoinMarketCap의 달러 시세를 " : "Mapae compares CoinMarketCap prices with "}
                    <Source href={SOURCES.oracle}>Chainlink · OP Mainnet</Source>
                    {ko
                        ? ` 시세와 비교합니다. 두 시세 모두 조회 전 ${age}분 이내이고 시각 차이가 ${skew}분 이내일 때, 가격 차이가 ${MAX_PRICE_GAP}% 이하면 일치로 표시합니다.`
                        : `. Both prices must be at most ${age} minutes old at retrieval and within ${skew} minutes of one another. A gap of up to ${MAX_PRICE_GAP}% counts as a match.`}
                </p>
                {quotes.map(({coin, at, check}) => (
                    <div key={coin} className="brief-proof-entry" data-state={check.status}>
                        <strong>{coin}</strong>
                        <span>{statusText(check, ko)}</span>
                        <small>
                            <span>
                                CoinMarketCap <Stamp at={at} time compact />
                            </span>
                            {check.status !== "unavailable" && (
                                <Source href={SOURCES.blocks + check.block}>
                                    Chainlink <Stamp at={check.at} time compact />
                                </Source>
                            )}
                        </small>
                    </div>
                ))}
            </div>
        </div>
    );
}
