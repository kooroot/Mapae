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
import {GIWA_SEPOLIA_CAIP2, giwaSepolia} from "../../../packages/shared/src/chain";
import {parseFaucetStatus} from "../../../packages/delegation/src/faucet-policy";
import {BRIEFING, type Observation} from "./alerts";
import {briefingChecks} from "./briefing";

export type ProbeKind = "briefing" | "rpc" | "health" | "shops" | "profile" | "ticket" | "faucet" | "page" | "robots" | "sitemap";
interface ProbeTarget {name: string; url: string; kind: ProbeKind; marker?: string}
const sites = ["landing", "app", "marketplace", "faucet", "docs"];
export const MARKET_RPC = "market-giwa-rpc";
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
    {name: MARKET_RPC, url: "https://marketplace.mapae.io/api/marketplace/data", kind: "rpc"},
    {name: BRIEFING, url: "https://marketplace.mapae.io/api/marketplace/briefing", kind: "briefing"},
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

export interface ProbeCheck extends Observation {
    status: number;
    ms: number;
}

const TIMEOUT_MS = 15_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);

export function validProbe(kind: Exclude<ProbeKind, "briefing" | "rpc">, response: Response, value: unknown, target?: ProbeTarget): boolean {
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
    if (kind === "shops") return response.status === 200 && Array.isArray(value.shops) && value.shops.length > 0
        && value.shops.every(shop => isRecord(shop) && typeof shop.slug === "string" && !!shop.slug && !isReleaseCheckShop(shop.slug));
    if (kind === "health") return response.status === 200 && value.ok === true;
    if (response.status !== 402 || !Array.isArray(value.accepts)) return false;
    return value.accepts.some(v => isRecord(v) && v.network === GIWA_SEPOLIA_CAIP2 && v.amount === "1000000"
        && typeof v.asset === "string" && v.asset.toLowerCase() === MOCK_USDC.address.toLowerCase());
}

const DECIMAL = /^\d{1,78}$/;
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

// Exercise the Marketplace Worker's own chain reader without a wallet, signature or RPC credential.
function networkCheck(name: string, data: unknown, now: number): Observation {
    if (!isRecord(data) || data.tool !== "network") return {name, ok: false, detail: "invalid network response"};
    if (data.chainId !== giwaSepolia.id) return {name, ok: false, detail: "expected GIWA Sepolia chain ID " + giwaSepolia.id};
    const {block, timestamp, transactions, gas} = data;
    if (typeof block !== "string" || !/^[1-9]\d{0,19}$/.test(block) || !count(timestamp) || !count(transactions)
        || typeof gas !== "number" || !Number.isFinite(gas) || gas < 0 || gas > 100)
        return {name, ok: false, detail: "invalid latest block"};
    const age = now - timestamp;
    if (age < -60_000) return {name, ok: false, detail: "latest block timestamp in the future"};
    const detail = `block ${block}, ${Math.max(0, Math.round(age / 1000))}s old`;
    return {name, ok: age <= 120_000, detail};
}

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

function measure(observation: Observation, status: number, start: number): ProbeCheck {
    const detail = observation.detail ?? (observation.ok ? undefined
        : status === 0 ? "unreachable or timed out" : status === 200 ? "invalid response body" : `HTTP ${status}`);
    return {...observation, detail, status, ms: Date.now() - start};
}

export async function runProbes(fetcher: Fetcher, metricsKeys?: MetricsKeys, targets = PROBE_TARGETS, clock = Date.now): Promise<ProbeCheck[]> {
    const publicChecks = targets.map(async (target): Promise<ProbeCheck[]> => {
        const {name, url, kind} = target;
        const start = Date.now();
        try {
            const response = await fetchProbe(fetcher, url, kind === "rpc" ? {
                method: "POST",
                headers: {Origin: new URL(url).origin, "Content-Type": "application/json"},
                body: JSON.stringify({tool: "network"}),
            } : {});
            const {status} = response;
            if ((status >= 300 && status < 400) || ((kind === "briefing" || kind === "rpc") && status !== 200)) {
                await response.body?.cancel();
                return [measure({name, ok: false}, status, start)];
            }
            const value: unknown = kind === "page" || kind === "robots" || kind === "sitemap"
                ? await response.text() : await response.json().catch(() => null);
            if (kind === "briefing") return briefingChecks(value, clock()).map(item => measure(item, status, start));
            if (kind === "rpc") return [measure(networkCheck(name, value, clock()), status, start)];
            return [measure({name, ok: validProbe(kind, response, value, target)}, status, start)];
        } catch {
            return [measure({name, ok: false}, 0, start)];
        }
    });
    const metricsChecks = metricsKeys ? METRICS_SERVICES.map(async (service): Promise<ProbeCheck> => {
        const name = `${service}-metrics`, start = Date.now();
        try {
            const response = await fetchProbe(fetcher, `https://${service}.mapae.io/metrics`, {headers: {Authorization: `Bearer ${metricsKeys[service]}`}});
            if (!response.ok) await response.body?.cancel();
            const ok = response.ok && metricsHealthy(service, await response.json().catch(() => null));
            return measure({name, ok}, response.status, start);
        } catch {
            // Secrets and upstream response details are never surfaced.
            return measure({name, ok: false}, 0, start);
        }
    }) : [];
    return (await Promise.all([...publicChecks, ...metricsChecks])).flat();
}
