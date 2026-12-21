/**
 * The public probes, shared by the Worker cron and `scripts/ops/check.ts`.
 *
 * Runtime-neutral on purpose: it touches nothing but `fetch`, so the Worker and the CLI
 * judge "healthy" with one piece of code. A check that exists twice drifts, and the copy
 * that drifted is always the one paging you. Local-disk space stays in the CLI — a Worker
 * has no disk, and the remote server's disk is not something an outside probe can see.
 */
import {isReleaseCheckShop} from "../../../packages/shared/src/marketplace";
import {MOCK_USDC} from "../../../packages/shared/src/token";
import {GIWA_SEPOLIA_CAIP2} from "../../../packages/shared/src/chain";
import {parseFaucetStatus} from "../../../packages/delegation/src/faucet-policy";

export type ProbeKind = "briefing" | "health" | "shops" | "profile" | "ticket" | "faucet" | "page" | "robots" | "sitemap";
interface ProbeTarget {name: string; url: string; kind: ProbeKind; marker?: string}
const sites = ["landing", "app", "marketplace", "faucet", "docs"];
const searchFiles = sites.flatMap((site): ProbeTarget[] => {
    const origin = site === "landing" ? "https://mapae.io" : `https://${site}.mapae.io`;
    return [
        {name: `${site}-robots`, url: `${origin}/robots.txt`, kind: "robots"},
        {name: `${site}-sitemap`, url: `${origin}/sitemap.xml`, kind: "sitemap"},
    ];
});

export const PROBE_TARGETS: readonly ProbeTarget[] = [
    {name: "web", url: "https://mapae.io/ko/arcade", kind: "page", marker: "arc-room-cabinet"},
    {name: "engagement-cleanup", url: "https://mapae.io/api/arcade/engagement/health", kind: "health"},
    {name: "landing", url: "https://mapae.io/ko", kind: "page", marker: "home-hero"},
    {name: "studio", url: "https://app.mapae.io/ko", kind: "page", marker: "studio-shell"},
    {name: "marketplace", url: "https://marketplace.mapae.io/ko", kind: "page", marker: "mkt-workspace"},
    {name: "market-scheduler", url: "https://marketplace.mapae.io/api/marketplace/health", kind: "health"},
    {name: "market-briefing", url: "https://marketplace.mapae.io/api/marketplace/briefing", kind: "briefing"},
    {name: "public-shops", url: "https://marketplace.mapae.io/api/marketplace/shops", kind: "shops"},
    // The web directory filters fixtures itself, so it cannot verify the seller's own list.
    {name: "seller-shops", url: "https://seller.mapae.io/marketplace/shops", kind: "shops"},
    {name: "faucet-page", url: "https://faucet.mapae.io/ko", kind: "page", marker: "fct-workspace"},
    {name: "docs", url: "https://docs.mapae.io/operations/seller-guide", kind: "page", marker: 'id="content" class="doc"'},
    ...searchFiles,
    {name: "seller", url: "https://seller.mapae.io/health", kind: "health"},
    {name: "facilitator", url: "https://facilitator.mapae.io/health", kind: "health"},
    {name: "profile-auth", url: "https://mapae.io/api/arcade/profile/session", kind: "profile"},
    {name: "ticket", url: "https://mapae.io/api/arcade/giwa/stamp", kind: "ticket"},
    {name: "faucet", url: "https://faucet.mapae.io/api/faucet/status", kind: "faucet"},
];

export const METRICS_SERVICES = ["seller", "facilitator"] as const;
export type MetricsKeys = Record<(typeof METRICS_SERVICES)[number], string>;

/** Narrower than `typeof fetch`, so a test double does not have to fake Bun's extras. */
export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export interface ProbeCheck {
    name: string;
    ok: boolean;
    status: number;
    ms: number;
}

const TIMEOUT_MS = 15_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);

export function validProbe(kind: ProbeKind, response: Response, value: unknown, target?: ProbeTarget): boolean {
    if (kind === "page" || kind === "robots" || kind === "sitemap") {
        if (response.status !== 200 || typeof value !== "string" || !target) return false;
        if (kind === "page") {
            const body = value.indexOf("<body");
            return body >= 0 && !!target.marker && value.includes(target.marker, body);
        }
        const origin = new URL(target.url).origin;
        if (kind === "robots") return value.split(/\r?\n/).includes(`Sitemap: ${origin}/sitemap.xml`);
        const links = [...value.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]!);
        const second = origin === "https://docs.mapae.io" ? "/readme.ko" : "/ko";
        return value.includes("<urlset") && links.includes(origin + "/") && links.includes(origin + second)
            && new Set(links).size === links.length && links.every(link => link.startsWith(origin + "/"));
    }
    // A faucet tab the service turned off (an empty wallet, a broken mint) is red.
    if (kind === "faucet") {
        if (response.status !== 200) return false;
        try {
            const status = parseFaucetStatus(value);
            return status.musdc.enabled && status.eth.enabled;
        } catch {return false;}
    }
    // The profile endpoint must refuse an anonymous caller; a 200 here means private data is public.
    if (kind === "profile") return response.status === 401 && isRecord(value) && JSON.stringify(value.error) === '{"code":"login_required"}';
    if (!isRecord(value)) return false;
    if (kind === "briefing") return response.status === 200 && briefingHealthy(value, Date.now());
    if (kind === "shops") return response.status === 200 && Array.isArray(value.shops) && value.shops.length > 0
        && value.shops.every(shop => isRecord(shop) && typeof shop.slug === "string" && !!shop.slug && !isReleaseCheckShop(shop.slug));
    if (kind === "health") return response.status === 200 && value.ok === true;
    if (response.status !== 402 || !Array.isArray(value.accepts)) return false;
    return value.accepts.some(v => isRecord(v) && v.network === GIWA_SEPOLIA_CAIP2 && v.amount === "1000000"
        && typeof v.asset === "string" && v.asset.toLowerCase() === MOCK_USDC.address.toLowerCase());
}

/** Check the deployed MAPAE + Hyperliquid feed, including valid zero scores and zero funding. */
export function briefingHealthy(value: Record<string, unknown>, now: number): boolean {
    const minute = 60_000, day = 1440 * minute;
    const fresh = (at: unknown, minutes: number) =>
        typeof at === "number" && at >= now - minutes * minute && at <= now + minute;
    const {mapae, comparison, giwaWeek, status} = value;
    if (!isRecord(mapae) || !fresh(mapae.at, 15) || !isRecord(mapae.coins)
        || !isRecord(mapae.breadth) || !Number.isFinite(mapae.breadth.score)) return false;
    if (!isRecord(comparison) || !fresh(comparison.checked, 15) || !Array.isArray(comparison.sources)
        || !comparison.sources.includes("hyperliquid") || !Array.isArray(comparison.unavailable)
        || comparison.unavailable.length || !Array.isArray(comparison.perps)) return false;
    for (const symbol of ["BTC", "ETH"]) {
        const price = mapae.coins[symbol];
        const perp: unknown = comparison.perps.find((v: unknown) => isRecord(v) && v.coin === symbol);
        if (!isRecord(price) || typeof price.usd !== "number" || !Number.isFinite(price.usd) || price.usd <= 0
            || !fresh(price.at, 21) || !Number.isFinite(price.day) || !isRecord(perp)
            || !Number.isFinite(perp.funding) || !Number.isFinite(perp.interest) || !Number.isFinite(perp.basis)) return false;
    }
    if (!isRecord(status) || !fresh(status.checked, 10) || !isRecord(status.value) || !status.value.network) return false;
    // Blockscout closes yesterday's bucket after 00:00 UTC. Do not page during the first hour.
    const closing = now % day < 60 * minute;
    if (closing && giwaWeek === null) return true;
    if (!isRecord(giwaWeek) || !fresh(giwaWeek.checked, 70) || !isRecord(giwaWeek.value)) return false;
    const {days} = giwaWeek.value;
    return Array.isArray(days) && days.length === 14 && days.every((d: unknown, i) =>
        isRecord(d) && d.day === new Date(now - (14 - i) * day).toISOString().slice(0, 10)
        && count(d.payments)
        && (count(d.count) || (closing && d.count === null))
        && (count(d.system) && count(d.count) && d.system <= d.count || (closing && d.system === null))
        && (count(d.active) && (!count(d.count) || d.active <= d.count) || (closing && d.active === null)));
}

const DECIMAL = /^\d{1,78}$/;
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * Seller: the orders section exists. Facilitator: more than 10% of the relayer's daily gas
 * budget remains, and fewer than 20% of the last day's attempts failed once there are at
 * least 20 (below that, two rejected requests would read as an incident).
 */
export function metricsHealthy(service: (typeof METRICS_SERVICES)[number], value: unknown): boolean {
    if (!isRecord(value)) return false;
    if (service === "seller") return value.orders !== undefined && value.orders !== null;
    const {budget, last24h} = value;
    if (!isRecord(budget) || !isRecord(last24h)) return false;
    if (typeof budget.remainingWei !== "string" || typeof budget.limitWei !== "string" || !DECIMAL.test(budget.remainingWei) || !DECIMAL.test(budget.limitWei)) return false;
    if (!count(last24h.failed) || !count(last24h.total)) return false;
    return BigInt(budget.remainingWei) > BigInt(budget.limitWei) / 10n
        && (last24h.total < 20 || last24h.failed / last24h.total < .2);
}

/**
 * Redirects are never followed and a 3xx is a failure. Following one would forward the
 * metrics bearer token to wherever it points, and a probe that lands on a login page or a
 * parked domain is not a healthy service. `manual` rather than `error` because it behaves
 * the same in Bun and workerd; the explicit 3xx check makes the outcome identical.
 */
const fetchProbe = (fetcher: Fetcher, url: string, init: RequestInit = {}) =>
    fetcher(url, {...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS)});

async function judge(name: string, response: Response, start: number, decide: () => Promise<boolean>): Promise<ProbeCheck> {
    const ok = response.status >= 300 && response.status < 400 ? (await response.body?.cancel(), false) : await decide();
    return {name, ok, status: response.status, ms: Date.now() - start};
}

export async function runProbes(fetcher: Fetcher, metricsKeys?: MetricsKeys, targets = PROBE_TARGETS): Promise<ProbeCheck[]> {
    const publicChecks = targets.map(async (target): Promise<ProbeCheck> => {
        const {name, url, kind} = target;
        const start = Date.now();
        try {
            const response = await fetchProbe(fetcher, url);
            return await judge(name, response, start, async () => {
                // A non-JSON body (a proxy's HTML 503) fails the probe but keeps its status for the alert.
                const value: unknown = kind === "page" || kind === "robots" || kind === "sitemap"
                    ? await response.text() : await response.json().catch(() => null);
                return validProbe(kind, response, value, target);
            });
        } catch {
            return {name, ok: false, status: 0, ms: Date.now() - start};
        }
    });
    const metricsChecks = metricsKeys ? METRICS_SERVICES.map(async (service): Promise<ProbeCheck> => {
        const name = `${service}-metrics`, start = Date.now();
        try {
            const response = await fetchProbe(fetcher, `https://${service}.mapae.io/metrics`, {headers: {Authorization: `Bearer ${metricsKeys[service]}`}});
            return await judge(name, response, start, async () => response.ok ? metricsHealthy(service, await response.json().catch(() => null)) : (await response.body?.cancel(), false));
        } catch {
            // Secrets and upstream response details are never surfaced.
            return {name, ok: false, status: 0, ms: Date.now() - start};
        }
    }) : [];
    return Promise.all([...publicChecks, ...metricsChecks]);
}
