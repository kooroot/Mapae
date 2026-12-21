import {TZDateMini} from "@date-fns/tz";
import type {Briefing} from "./api";
import type {IndexQuote} from "./mapae-index";
import {type Coin, type KrwQuote, type Quote, isMapaePeriod, MARKET_SOURCE, QUOTE_TTL, watchSource, type Watch} from "./watch";

export function localDay(at: number, zone: string) {
    const d = new TZDateMini(at, zone);
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

/** Recompute civil time on the next date, including short and long DST days. */
export function nextDaily(watch: Watch, now: number, lastDay: string | null) {
    if (!watch.daily) return null;
    const clock = new TZDateMini(now, watch.zone);
    const hour = Number(watch.time.slice(0, 2)),
        minute = Number(watch.time.slice(3));
    clock.setHours(hour, minute, 0, 0);
    if (+clock <= now || localDay(+clock, watch.zone) === lastDay) {
        clock.setDate(clock.getDate() + 1);
        clock.setHours(hour, minute, 0, 0);
    }
    if (!Number.isSafeInteger(+clock) || +clock <= now) throw Error("invalid_daily_clock");
    return +clock;
}

export function dailyReport(watch: Watch, data: Briefing, issuedAt: number) {
    const date = localDay(issuedAt, watch.zone);
    const recent = ({at}: {at: number}) => at <= issuedAt && issuedAt - at < 86_400_000;
    const notice = (value: Briefing["ko"]) => (value && recent(value.value) ? value : null);
    const krw = watch.period === "close";
    const native = isMapaePeriod(watch.period);
    const prices = native ? data.mapae : krw ? data.upbit?.value : data.market?.value;
    const market =
        prices && prices.at >= issuedAt - QUOTE_TTL && prices.at <= issuedAt + 60_000 && !(native && data.mapae?.delayed)
            ? prices
            : null;
    const index = native && market ? data.mapae : null;
    const yesterday = new Date(issuedAt - 86_400_000).toISOString().slice(0, 10);
    const coins: {coin: Coin; quote: IndexQuote | Quote | KrwQuote | null}[] = watch.coins.map((coin) => ({
        coin,
        quote: market?.coins[coin] ?? null,
    }));
    const stories = (["btc", "eth"] as const)
        .flatMap((key) => {
            if (watch.news === "off" || (watch.news === "all" && !watch.coins.includes(key === "btc" ? "BTC" : "ETH"))) return [];
            return (data[key]?.value ?? [])
                .filter((item) => recent(item) && (watch.news === "all" || item.kind === "security"))
                .slice(0, 2)
                .map((item) => ({...item, key}));
        })
        .sort((a, b) => b.at - a.at);
    return {
        kind: "daily" as const,
        source: watchSource(watch.period),
        ...(native && {breadth: index?.breadth ?? null, block: index?.block, fx: index?.fx}),
        sentimentSource: MARKET_SOURCE,
        date,
        zone: watch.zone,
        at: market?.at ?? null,
        coins,
        stories,
        mood: data.mood?.value ?? null,
        status: data.status && Math.abs(data.status.checked - issuedAt) <= 10 * 60_000 ? data.status : null,
        giwaWeek: data.giwaWeek?.value.days.at(-1)?.day === yesterday ? data.giwaWeek : null,
        ko: notice(data.ko)?.value ?? null,
        en: notice(data.en)?.value ?? null,
        news: watch.news,
    };
}

export type DailyReport = ReturnType<typeof dailyReport>;
