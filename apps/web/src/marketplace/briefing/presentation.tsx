import type {IndexQuote} from "./mapae-index";
import {Bitcoin, Check} from "lucide-react";
import {useId} from "react";
import {useLocale} from "../../lib/locale";
import {krwSymbols, type Coin, type KrwQuote, type Quote} from "./watch";
import {PriceEvidence} from "./PriceEvidence";
import {Source, Stamp} from "./source-link";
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

export function convertedPrice(usd: number, rate?: number) {
    if (!rate) return price(usd);
    const krw = usd * rate;
    return krwPrice(krw >= 100 ? Math.round(krw) : Number(krw.toPrecision(5)));
}

export function CoinMark({symbol}: {symbol: "BTC" | "ETH"}) {
    return (
        <span className="brief-coin-mark" data-coin={symbol} aria-hidden="true">
            {symbol === "BTC" ? (
                <Bitcoin size={20} strokeWidth={2.5} />
            ) : (
                <svg width="20" height="20" viewBox="0 0 20 20" fill="#fff">
                    <path d="m10 1 5.5 9-5.5 3.2L4.5 10Z" />
                    <path d="m10 19 5.5-7.6-5.5 3.2-5.5-3.2Z" />
                    <path d="M10 1v12.2l5.5-3.2Zm0 18v-4.4l5.5-3.2Z" fill="#c4cef9" />
                </svg>
            )}
        </span>
    );
}

export function TradeTime({at}: {at: number}) {
    const date = new Date(at).toISOString();
    return (
        <time dateTime={date} title={date}>
            {kst.format(at)}
        </time>
    );
}

export function Change({value}: {value?: number | null}) {
    return value == null ? <span>—</span> : <span data-sign={Math.sign(value)}>{percent.format(value)}%</span>;
}

export function MarketCards({
    krw,
    onChange,
    disabled,
    allowKrw = true,
    allowUsd = true,
    mapae = false,
    delayedAt,
}: {
    krw: boolean;
    onChange: (krw: boolean) => void;
    disabled?: boolean;
    allowKrw?: boolean;
    allowUsd?: boolean;
    delayedAt?: number;
    mapae?: boolean;
}) {
    const ko = useLocale().locale === "ko";
    const name = useId();
    return (
        <div className="brief-basis" data-mapae={mapae || undefined}>
            <div
                className="brief-markets"
                role="radiogroup"
                aria-label={mapae ? (ko ? "표시 통화" : "Display currency") : ko ? "시세 기준" : "Price source"}
            >
                {(["KRW", "USD"] as const).map((currency) => {
                    const local = currency === "KRW";
                    const title = mapae
                        ? local
                            ? ko
                                ? "원화"
                                : "Won"
                            : ko
                              ? "달러"
                              : "Dollar"
                        : local
                          ? ko
                              ? "업비트"
                              : "Upbit"
                          : ko
                            ? "글로벌"
                            : "Global";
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
            {delayedAt && (
                <small role="status" className="brief-delay">
                    {ko ? "시세 갱신 지연 · 마지막 확인 " : "Update delayed · Last observation "}
                    <Stamp at={delayedAt} time compact />
                </small>
            )}
            <small>
                {mapae
                    ? !allowKrw
                        ? ko
                            ? "환율 확인 불가 · 달러로 표시"
                            : "FX unavailable · USD only"
                        : ko
                          ? (krw ? "ECB 환율 적용 · " : "") + "등락률은 달러 기준 · 5분마다 갱신"
                          : (krw ? "ECB exchange rate · " : "") + "USD changes · Updated every 5 min"
                    : !allowUsd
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

type Row = {coin: Coin; quote: Quote | KrwQuote | IndexQuote | null};

export function QuoteHead({krw, converted}: {krw: boolean; converted?: boolean}) {
    const ko = useLocale().locale === "ko";
    return (
        <div className="brief-list-head" data-krw={krw}>
            <span>{ko ? "코인" : "Coin"}</span>
            <span>{krw || converted ? "KRW" : "USD"}</span>
            <span>{krw ? (ko ? "전일 대비" : "vs close") : "1h"}</span>
            <span>{krw ? (ko ? "체결 KST" : "KST") : "24h"}</span>
        </div>
    );
}

export function QuoteCells({quote, rate}: Pick<Row, "quote"> & {rate?: number}) {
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
            <span>{quote ? convertedPrice(quote.usd, rate) : "—"}</span>
            <Change value={quote?.hour} />
            <Change value={quote?.day} />
        </>
    );
}

export function QuoteTable({
    coins,
    krw = false,
    rate,
    mapae = false,
}: {
    coins: Row[];
    krw?: boolean;
    rate?: number;
    mapae?: boolean;
}) {
    const ko = useLocale().locale === "ko";
    return (
        <div className="brief-quote-table">
            <QuoteHead krw={krw} converted={!!rate} />
            {coins.map(({coin, quote}) => (
                <div
                    className="brief-list-row"
                    data-krw={krw}
                    data-price={quote && "check" in quote ? quote.check.status : undefined}
                    key={coin}
                >
                    <strong>{krw && krwSymbols.includes(coin) ? <Source href={SOURCES.upbit + coin}>{coin}</Source> : coin}</strong>
                    <QuoteCells quote={quote} rate={rate} />
                </div>
            ))}
            {mapae ? null : krw ? (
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
