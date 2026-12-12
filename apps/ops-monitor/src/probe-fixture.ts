import {MOCK_USDC} from "../../../packages/shared/src/token";

export const ticket = {accepts: [{network: "eip155:91342", amount: "1000000", asset: MOCK_USDC.address}]};
export const healthyResponse = (url: string): Response => {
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
