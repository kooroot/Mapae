import {MOCK_USDC} from "../../../packages/shared/src/token";
import {referenceSlot} from "@mapae/shared/briefing";

export const ticket = {accepts: [{network: "eip155:91342", amount: "1000000", asset: MOCK_USDC.address}]};
export function healthyBriefing(now: number) {
    const at = referenceSlot(now);
    const price = {at, usd: 13, day: -2};
    const days = Array.from({length: 14}, (_, i) => ({
        day: new Date(now - (14 - i) * 86_400_000).toISOString().slice(0, 10),
        count: 0, system: 0, active: 0, payments: 0,
    }));
    return {
        mapae: {at, delayed: false, coins: {BTC: price, ETH: price}, breadth: {score: 0}},
        status: {checked: now, value: {network: "operational"}},
        giwaWeek: {checked: now, value: {days}},
        comparison: {checked: now, sources: ["hyperliquid"], unavailable: [],
            perps: ["BTC", "ETH"].map(coin => ({coin, at: now, mark: 13, funding: 0, interest: 1, basis: -1}))},
    };
}

export const healthyResponse = (url: string, now = Date.now()): Response => {
    if (url.endsWith("/marketplace/briefing")) return Response.json(healthyBriefing(now));
    if (url.endsWith("/marketplace/data")) return Response.json({tool: "network", chainId: 91342,
        timestamp: now - 1000, block: "45022221", transactions: 21, gas: 8.39});
    if (url.endsWith("/health")) return Response.json({ok: true});
    if (url.endsWith("/profile/session")) return Response.json({error: {code: "login_required"}}, {status: 401});
    if (url.endsWith("/marketplace/shops")) return Response.json({shops: [{slug: "demo-cafe"}]});
    if (url.endsWith("/stamp")) return Response.json(ticket, {status: 402});
    if (url.endsWith("/faucet/status")) return Response.json({
        musdc: {enabled: true, targetBase: "1000000000", windowMs: 86_400_000, missions: ["x_follow_mapae"]},
        eth: {enabled: true, amountWei: "500000000000000", windowMs: 604_800_000, missions: ["x_follow_mapae"]},
        siteKey: "0x4AAAAAAA-site",
    });
    if (url.endsWith("seller.mapae.io/metrics")) return Response.json({orders: {}});
    if (url.endsWith("facilitator.mapae.io/metrics")) return Response.json({budget: {remainingWei: "50", limitWei: "100"}, last24h: {failed: 1, total: 30}});
    const {origin, hostname} = new URL(url);
    if (url.endsWith("/robots.txt")) return new Response(`Sitemap: ${origin}/sitemap.xml\n`);
    if (url.endsWith("/sitemap.xml")) {
        const locale = hostname === "docs.mapae.io" ? "readme.ko" : "ko";
        return new Response(`<urlset><loc>${origin}/</loc><loc>${origin}/${locale}</loc></urlset>`);
    }
    return new Response('<html><body>arc-room-cabinet home-hero studio-shell mkt-workspace fct-workspace <main id="content" class="doc"></main></body></html>');
};
