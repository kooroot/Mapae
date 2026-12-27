import {env, waitUntil} from "cloudflare:workers";
import {outingsApi} from "./arcade/profile/outings";
import {profileApi, profileSessionOwner} from "./arcade/profile/api";
import {profileRepository} from "./arcade/profile/repository";
import {cleanupHealth, engagementApi, recordAuthenticatedEngagement} from "./arcade/engagement/api";
import {engagementRepository} from "./arcade/engagement/repository";
import {guardiansApi} from "./arcade/profile/guardians";
import {guardianArtApi} from "./arcade/guardian-art/api";
import {rankingApi} from "./arcade/ranking/api";
import {shareApi} from "./arcade/share/api";
import {faucetApi} from "./faucet/api";
import {marketplaceApi} from "./marketplace/api";
import {marketSettings} from "./marketplace/briefing/venue-settings";
import type {ExecutionContext, MessageBatch, ScheduledController} from "@cloudflare/workers-types";
import {
    createStartHandler,
    defaultStreamHandler,
    defineHandlerCallback,
} from "@tanstack/react-start/server";
import {createServerEntry} from "@tanstack/react-start/server-entry";
import {createContentSecurityPolicy} from "./lib/security";
import {appUrl, faucetUrl, landingUrl, marketplaceUrl, rpcUrl, siteSurface} from "./lib/config";
import {giwaRpcApi} from "./lib/giwa-rpc";
import {crawlFile} from "./lib/crawl";
import {surfaceRedirect} from "./lib/surface-routing";
import {arcadeProductionApi} from "./arcade/production-api";

// One policy for every page: the landing, the arcade and the Studio share an origin,
// so no route may loosen it. Only the nonce varies, per response — and the faucet's own
// origin adds Turnstile, which a local dev server allows on its faucet page alone.
const streamWithSecurityHeaders = defineHandlerCallback((context) => {
    const nonce = context.router.options.ssr?.nonce;
    if (!nonce) {
        throw new Error("SSR router did not provide a CSP nonce");
    }
    const turnstile = siteSurface === "faucet" || (import.meta.env.DEV && /^(\/ko)?\/faucet\/?$/.test(new URL(context.request.url).pathname));

    context.responseHeaders.set(
        "Content-Security-Policy",
        createContentSecurityPolicy(nonce, {turnstile}),
    );
    // A document is valid only with its own nonce, and only alongside the bundles of the deploy that rendered it. Without this,
    // Back after a deploy restored the previous release's page from the browser cache under the new URL scheme.
    context.responseHeaders.set("Cache-Control", "no-store");
    return defaultStreamHandler(context);
});

const start = createStartHandler(streamWithSecurityHeaders);

const entry = createServerEntry({fetch: (request, options) => {
    // Ahead of the redirect: the faucet and the marketplace send every other path to mapae.io.
    const crawl = crawlFile(siteSurface, request, {landing: landingUrl, app: appUrl, faucet: faucetUrl, marketplace: marketplaceUrl});
    if (crawl) return crawl;
    const url = new URL(request.url), path = url.pathname;
    if (path === rpcUrl) return giwaRpcApi(request, {
        rpcUrl: env.GIWA_SEPOLIA_RPC_URL, collection: env.ARCADE_GUARDIAN_ADDRESS,
        budget: {network: env.GIWA_RPC_NETWORK_MISSES, all: env.GIWA_RPC_ALL_MISSES},
        sessionOwner: () => profileSessionOwner(request, profileRepository(env.ARCADE_DB)),
    });
    const elsewhere = surfaceRedirect(siteSurface, url, {landingUrl, faucetUrl, marketplaceUrl});
    if (elsewhere) return elsewhere;
    if (path.startsWith("/api/arcade/guardians/")) return guardianArtApi(request, {
        collection: env.ARCADE_GUARDIAN_ADDRESS, rpcUrl: env.GIWA_SEPOLIA_RPC_URL, assets: env.ASSETS, cache: caches.open("mapae-guardian-art"),
        misses: {network: env.GUARDIAN_ART_NETWORK_MISSES, all: env.GUARDIAN_ART_ALL_MISSES},
    });
    if (siteSurface === "landing" && path === "/api/arcade/engagement/health" && request.method === "GET") {
        return cleanupHealth(engagementRepository(env.ARCADE_DB), Date.now(), caches.open("mapae-cleanup-health"));
    }
    if (path === "/api/marketplace/engagement") return engagementApi(request, engagementRepository(env.ARCADE_DB), {
        development: import.meta.env.DEV,
    });
    if (path === "/api/arcade/engagement") return engagementApi(request, engagementRepository(env.ARCADE_DB), {
        development: import.meta.env.DEV, resolveOwner: r => profileSessionOwner(r, profileRepository(env.ARCADE_DB)),
    });
    if (path.startsWith("/api/arcade/ranking/")) return rankingApi(request, {
        receiptToken: env.ARCADE_RECEIPT_TOKEN, cache: caches.open("mapae-ranking"), misses: {network: env.RANKING_NETWORK_MISSES, all: env.RANKING_ALL_MISSES},
    });
    if (path.startsWith("/api/arcade/share/") || /^(\/ko)?\/share\//.test(path)) return shareApi(request, {
        receiptToken: env.ARCADE_RECEIPT_TOKEN, cache: caches.open("mapae-share"),
        pageMisses: {network: env.RANKING_NETWORK_MISSES, all: env.RANKING_ALL_MISSES}, cardMisses: {network: env.CARD_NETWORK_MISSES, all: env.CARD_ALL_MISSES},
    });
    // Every surface routes it; only the faucet origin (or a loopback dev server) is answered.
    if (path.startsWith("/api/faucet/")) return faucetApi(request, {
        repo: profileRepository(env.ARCADE_DB), development: import.meta.env.DEV, cache: caches.open("mapae-faucet"),
        serviceToken: env.FAUCET_SERVICE_TOKEN, ipSalt: env.FAUCET_IP_SALT, turnstileSecret: env.TURNSTILE_SECRET_KEY, siteKey: env.TURNSTILE_SITE_KEY,
        // After the answer: the tokens are already on their way, and a slow database must not hold the reply past the page's timeout.
        onClaimed: (r, owner, kind, now) => waitUntil(recordAuthenticatedEngagement(r, engagementRepository(env.ARCADE_DB), owner, kind === "eth" ? "faucet_eth_claimed" : "faucet_musdc_claimed", now).catch(() => undefined)),
    });
    // Every surface routes it; only the marketplace origin (or a loopback dev server) is answered.
    if (path.startsWith("/api/marketplace/")) return marketplaceApi(request, {
        repo: profileRepository(env.ARCADE_DB), development: import.meta.env.DEV, cache: caches.open("mapae-marketplace"),
        db: env.ARCADE_DB, taskKey: env.MARKET_TASK_KEY, jobs: env.MARKET_JOBS, rpcUrl: env.GIWA_SEPOLIA_RPC_URL,
        ...marketSettings(env),
        defer: job => waitUntil(job), ai: env.AI, serviceToken: env.MARKETPLACE_SERVICE_TOKEN, devUpstream: env.MARKETPLACE_DEV_UPSTREAM,
    });
    if (path.startsWith("/api/arcade/profile")) {
        const profiles = profileRepository(env.ARCADE_DB);
        return profileApi(request, profiles, {
            development: import.meta.env.DEV,
            guardians: (r, owner, input) => guardiansApi(r, owner, input, {receiptToken: env.ARCADE_RECEIPT_TOKEN}),
            onAuthenticated: (r, owner, now) => recordAuthenticatedEngagement(r, engagementRepository(env.ARCADE_DB), owner, "profile_authenticated", now),
            outings: (r, owner, input) => outingsApi(r, owner, input, {receiptToken: env.ARCADE_RECEIPT_TOKEN}),
        });
    }
    return path.startsWith("/api/arcade/") ? arcadeProductionApi(request) : start(request, options);
}});

function marketJobs(context: ExecutionContext) {
    return {
        db: env.ARCADE_DB, repo: profileRepository(env.ARCADE_DB), ai: env.AI, taskKey: env.MARKET_TASK_KEY,
        ...marketSettings(env),
        jobs: env.MARKET_JOBS, rpcUrl: env.GIWA_SEPOLIA_RPC_URL, defer: (job: Promise<void>) => context.waitUntil(job),
    };
}

export default {
    ...entry,
    scheduled(event: ScheduledController, _bindings: unknown, context: ExecutionContext) {
        if (siteSurface !== "marketplace") return;
        // One trigger for the shared database. These independent jobs must not block each other.
        const clock = new Date(event.scheduledTime);
        if (clock.getUTCHours() === 15 && clock.getUTCMinutes() === 17) {
            context.waitUntil(engagementRepository(env.ARCADE_DB).cleanup(Date.now()));
        }
        context.waitUntil(import("./marketplace/tools/schedule").then(({dispatchTools}) =>
            dispatchTools(marketJobs(context),event.scheduledTime)));
        context.waitUntil(import("./marketplace/briefing/schedule").then(({scheduleBriefings}) =>
            scheduleBriefings(marketJobs(context), event.scheduledTime)));
        context.waitUntil(import("./marketplace/tasks/api").then(({scheduledMarket}) =>
            scheduledMarket(marketJobs(context), event.scheduledTime)));
    },
    async queue(batch: MessageBatch<unknown>, _bindings: unknown, context: ExecutionContext) {
        if (siteSurface !== "marketplace" || batch.messages.length !== 1) throw new Error("invalid_task_batch");
        const message = batch.messages[0]!.body;
        if (typeof message === "string" && message.startsWith("tools:")) {
            const {consumeTools} = await import("./marketplace/tools/schedule");
            await consumeTools({...marketJobs(context), cache:caches.open("mapae-marketplace")},message);
            return;
        }
        if (typeof message === "string" && message.startsWith("brief:")) {
            const {runBriefing} = await import("./marketplace/briefing/schedule");
            await runBriefing({...marketJobs(context), cache:caches.open("mapae-marketplace")},message);
            return;
        }
        const {consumeMarket} = await import("./marketplace/tasks/api");
        await consumeMarket(marketJobs(context), message);
    },
};
