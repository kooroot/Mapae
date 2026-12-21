import {error, json} from "../../lib/siwe-session";
import type {Service} from "../service";
import {giwaNotice, giwaStatus, headlines} from "./sources";
import {readGiwaWeek} from "./giwa-week";
import {readRelease} from "../tools/github";
import {cachedSnapshot, snapshot} from "./snapshot";
import {mapaeIndex} from "./mapae-index";
import {compareMarkets, type Comparison} from "./comparison";
import {readVenues} from "./venues";
import type {VenueAccess} from "./venue-settings";
import {emptyMetrics, marketMetrics, usesMapae, type BriefingMode, type MarketAccess} from "./metrics";
import {GIWA_NODE, SOURCES} from "./topics";

export const feeds = {
    status: SOURCES.status + "/api/v2/summary.json",
    ko: SOURCES.ko + "/giwa-chain/readme.md",
    en: SOURCES.en + "/giwa-chain/readme.md",
    btc: SOURCES.btc + "/en/rss.xml",
    eth: SOURCES.eth + "/en/feed.xml",
};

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
    const [metrics, mapae, status, ko, en, btc, eth, giwaWeek] = await Promise.all([
        marketMetrics(access, fetcher, now, mode).catch(() => emptyMetrics(access)),
        native ? mapaeIndex(access, fetcher, now, mode).catch(() => null) : null,
        read("status", 120, (body) => giwaStatus(JSON.parse(body))),
        read("ko", 1800, (body) => giwaNotice(body, now)),
        read("en", 1800, (body) => giwaNotice(body, now)),
        read("btc", 1800, (body) => headlines(body, "btc", now)),
        read("eth", 1800, (body) => headlines(body, "eth", now)),
        mode === "alerts" ? null : readGiwaWeek(url, fetcher, now, access.db, cache),
    ]);
    return {...metrics, ...(native && {mapae}), status, ko, en, btc, eth, giwaWeek};
}

export type Briefing = Awaited<ReturnType<typeof briefing>> & {
    comparison?: Comparison;
    nodeRelease?: {checked: number; value: {tag: string; published: string; url: string}};
};

export async function briefingApi(
    url: URL,
    fetcher: Service["fetcher"],
    now: number,
    deps: MarketAccess & {cache?: Promise<Cache>; comparison?: VenueAccess; local?: boolean},
) {
    const {comparison, db} = deps;
    const cache = await deps.cache?.catch(() => undefined);
    const [base, samples, nodeRelease] = await Promise.all([
        briefing(url, fetcher, now, deps, cache),

        comparison?.sources.length && db && usesMapae(deps)
            ? readVenues(db, fetcher, now, comparison, deps.local === true).catch(() => [])
            : null,
        cachedSnapshot(url, now, cache, "giwa-node", 3600, async () => {
            const {tag, published, url} = await readRelease(fetcher, GIWA_NODE);
            return Date.parse(published) <= now + 60000 ? {tag, published, url} : null;
        }),
    ]);
    const detail = comparison && samples ? compareMarkets(comparison.sources, samples, base.mapae) : undefined;
    if (!Object.values(base).some(Boolean) && !detail?.checked) return error("unavailable", 503);
    return json({...base, comparison: detail, nodeRelease: nodeRelease ?? undefined});
}
