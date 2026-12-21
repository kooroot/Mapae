import {error, json} from "../../lib/siwe-session";
import {boundedText, type Service} from "../service";
import {giwaNotice, giwaStatus, headlines} from "./sources";
import {mapaeIndex} from "./mapae-index";
import {compareMarkets, type Comparison} from "./comparison";
import {readVenues} from "./venues";
import type {VenueAccess} from "./venue-settings";
import {emptyMetrics, marketMetrics, usesMapae, type BriefingMode, type MarketAccess} from "./metrics";
import {SOURCES} from "./topics";

export const feeds = {
    status: SOURCES.status + "/api/v2/summary.json",
    ko: SOURCES.ko + "/giwa-chain/readme.md",
    en: SOURCES.en + "/giwa-chain/readme.md",
    btc: SOURCES.btc + "/en/rss.xml",
    eth: SOURCES.eth + "/en/feed.xml",
};

type Snapshot<T> = {checked: number; value: T} | null;

// Each source has its own freshness horizon. No incoming headers, URLs or wallet details cross to publishers.
export async function snapshot<T>(
    url: URL,
    fetcher: Service["fetcher"],
    now: number,
    cache: Cache | undefined,
    key: string,
    source: string,
    seconds: number,
    limit: number,
    parse: (body: string) => T | null | Promise<T | null>,
): Promise<Snapshot<T>> {
    const slot = new Request(url.origin + "/api/marketplace/briefing/" + key);
    const hit = await cache?.match(slot).catch(() => undefined);
    if (hit) {
        const saved = await hit.json<Snapshot<T>>().catch(() => undefined);
        if (saved === null || (saved && now >= saved.checked && now - saved.checked < seconds * 1000)) return saved;
    }
    let result: Snapshot<T> = null;
    try {
        const response = await fetcher(source, {redirect: "manual", signal: AbortSignal.timeout(5500)});
        if (response.status === 200) {
            const value = await parse(await boundedText(response, limit));
            if (value !== null) result = {checked: now, value};
        } else await response.body?.cancel();
    } catch {
        /* An unavailable publisher cannot make the others look unavailable. */
    }
    await cache
        ?.put(slot, Response.json(result, {headers: {"Cache-Control": "public, max-age=" + (result ? seconds : 30)}}))
        .catch(() => undefined);
    return result;
}

export async function briefing(
    url: URL,
    fetcher: Service["fetcher"],
    now: number,
    access: MarketAccess,
    cache?: Cache,
    mode: BriefingMode = "page",
) {
    function read<T>(key: keyof typeof feeds, seconds: number, parse: (body: string) => T | null | Promise<T | null>) {
        if (mode === "alerts") return null;
        return snapshot(
            url,
            fetcher,
            now,
            cache,
            key,
            feeds[key],
            seconds,
            key === "btc" || key === "eth" ? 1024 * 1024 : 64 * 1024,
            parse,
        );
    }
    const native = usesMapae(access);
    const [metrics, mapae, status, ko, en, btc, eth] = await Promise.all([
        marketMetrics(access, fetcher, now, mode).catch(() => emptyMetrics(access)),
        native ? mapaeIndex(access, fetcher, now, mode).catch(() => null) : null,
        read("status", 120, (body) => giwaStatus(JSON.parse(body))),
        read("ko", 1800, (body) => giwaNotice(body, now)),
        read("en", 1800, (body) => giwaNotice(body, now)),
        read("btc", 1800, (body) => headlines(body, "btc", now)),
        read("eth", 1800, (body) => headlines(body, "eth", now)),
    ]);
    return {...metrics, ...(native && {mapae}), status, ko, en, btc, eth};
}

export type Briefing = Awaited<ReturnType<typeof briefing>> & {comparison?: Comparison};

export async function briefingApi(
    url: URL,
    fetcher: Service["fetcher"],
    now: number,
    deps: MarketAccess & {cache?: Promise<Cache>; comparison?: VenueAccess; local?: boolean},
) {
    const {comparison, db} = deps;
    const [base, samples] = await Promise.all([
        briefing(url, fetcher, now, deps, await deps.cache?.catch(() => undefined)),
        comparison?.sources.length && db && usesMapae(deps)
            ? readVenues(db, fetcher, now, comparison, deps.local === true).catch(() => [])
            : null,
    ]);
    const detail = comparison && samples ? compareMarkets(comparison.sources, samples, base.mapae) : undefined;
    if (!Object.values(base).some(Boolean) && !detail?.checked) return error("unavailable", 503);
    return json({...base, comparison: detail});
}
