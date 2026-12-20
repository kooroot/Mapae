import {Check} from "lucide-react";
import {useId} from "react";
import {useLocale} from "../../lib/locale";
import {krwSymbols, type Coin, type KrwQuote, type Quote} from "./watch";
import {PriceEvidence} from "./PriceEvidence";
import {Source} from "./source-link";
import {SOURCES} from "./topics";

export const usd = new Intl.NumberFormat("en-US", {style: "currency", currency: "USD"});
export const percent = new Intl.NumberFormat("en-US", {
    signDisplay: "exceptZero",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
});
const won = new Intl.NumberFormat("ko-KR", {style: "currency", currency: "KRW", maximumFractionDigits: 8});
const kst = new Intl.DateTimeFormat("en-GB", {timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23"});
const smallPrice = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumSignificantDigits: 4,
    maximumSignificantDigits: 6,
});
export const price = (value: number) => (value < 10 ? smallPrice.format(value) : usd.format(value));
export const krwPrice = (value: number) => won.format(value);

export function TradeTime({at}: {at: number}) {
    const date = new Date(at).toISOString();
    return (
        <time dateTime={date} title={date}>
            {kst.format(at)}
        </time>
    );
}

export function Change({value}: {value?: number}) {
    return value === undefined ? <span>—</span> : <span data-sign={Math.sign(value)}>{percent.format(value)}%</span>;
}

export function MarketCards({
    krw,
    onChange,
    disabled,
    allowKrw = true,
    allowUsd = true,
}: {
    krw: boolean;
    onChange: (krw: boolean) => void;
    disabled?: boolean;
    allowKrw?: boolean;
    allowUsd?: boolean;
}) {
    const ko = useLocale().locale === "ko";
    const name = useId();
    return (
        <div className="brief-basis">
            <div className="brief-markets" role="radiogroup" aria-label={ko ? "시세 기준" : "Price source"}>
                {(["KRW", "USD"] as const).map((currency) => {
                    const local = currency === "KRW";
                    const title = local ? (ko ? "업비트" : "Upbit") : ko ? "글로벌" : "Global";
                    return (
                        <label key={currency} className="brief-market-card">
                            <input
                                type="radio"
                                name={name}
                                value={currency}
                                checked={krw === local}
                                disabled={disabled || (local ? !allowKrw : !allowUsd)}
                                onChange={() => onChange(local)}
                            />
                            <strong>{title}</strong>
                            <span>{currency}</span>
                            <Check size={16} strokeWidth={3} aria-hidden="true" />
                        </label>
                    );
                })}
            </div>
            <small>
                {!allowUsd
                    ? ko
                        ? "현재 글로벌 달러 시세를 제공하지 않습니다."
                        : "Global USD prices are unavailable."
                    : krw
                      ? ko
                          ? "전일 종가 기준 · 오전 9시(KST)"
                          : "Daily close · 09:00 KST"
                      : ko
                        ? "글로벌 거래소 종합 시세"
                        : "Global market prices"}
            </small>
        </div>
    );
}

type Row = {coin: Coin; quote: Quote | KrwQuote | null};

export function QuoteHead({krw}: {krw: boolean}) {
    const ko = useLocale().locale === "ko";
    return (
        <div className="brief-list-head" data-krw={krw}>
            <span>{ko ? "코인" : "Coin"}</span>
            <span>{krw ? "KRW" : "USD"}</span>
            <span>{krw ? (ko ? "전일 대비" : "vs close") : "1h"}</span>
            <span>{krw ? (ko ? "체결 KST" : "KST") : "24h"}</span>
        </div>
    );
}

export function QuoteCells({quote}: Pick<Row, "quote">) {
    if (quote && "krw" in quote)
        return (
            <>
                <span>{krwPrice(quote.krw)}</span>
                <Change value={quote.close} />
                <TradeTime at={quote.at} />
            </>
        );
    return (
        <>
            <span>{quote ? price(quote.usd) : "—"}</span>
            <Change value={quote?.hour} />
            <Change value={quote?.day} />
        </>
    );
}

export function QuoteTable({coins, krw = false}: {coins: Row[]; krw?: boolean}) {
    const ko = useLocale().locale === "ko";
    return (
        <div className="brief-quote-table">
            <QuoteHead krw={krw} />
            {coins.map(({coin, quote}) => (
                <div
                    className="brief-list-row"
                    data-krw={krw}
                    data-price={quote && "check" in quote ? quote.check.status : undefined}
                    key={coin}
                >
                    <strong>{krw && krwSymbols.includes(coin) ? <Source href={SOURCES.upbit + coin}>{coin}</Source> : coin}</strong>
                    <QuoteCells quote={quote} />
                </div>
            ))}
            {krw ? (
                <p className="brief-help">
                    {ko ? "업비트 원화 마켓 · 오전 9시(KST) 전일 종가 갱신" : "Upbit KRW · Daily close at 09:00 KST"}
                </p>
            ) : (
                <PriceEvidence quotes={coins.flatMap(({coin, quote}) => (quote && "check" in quote ? [{coin, ...quote}] : []))} />
            )}
            {coins.some(({quote}) => !quote) && (
                <p className="mkt-quiet">
                    {krw && coins.some(({coin}) => !krwSymbols.includes(coin))
                        ? ko
                            ? "LTC 원화 마켓은 지원하지 않습니다. 글로벌 USD에서 확인하세요."
                            : "LTC has no KRW pair here. Choose Global USD."
                        : ko
                          ? "시세를 확인하지 못한 코인은 —로 표시합니다."
                          : "Missing quotes are marked with a dash."}
                </p>
            )}
        </div>
    );
}
