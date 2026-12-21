import ipaddr from "ipaddr.js";
import robotsParser from "robots-parser";
import type {MarketplaceApiDependencies} from "../api";
import {boundedJson, boundedText, type Service} from "../service";
import {tokenHash} from "../../lib/siwe-session";
import {publicUrl, ToolError} from "./model";

const agent = "MapaeBot";
const ua = agent + "/1.0 (+https://docs.mapae.io/tech/02-payment-flows)";
const deadline = 8000;
export type PageResponse = {url: string; status: number; ms: number; type: string; text: string};
export const outgoing = (deps: MarketplaceApiDependencies): Service["fetcher"] => deps.fetcher ?? ((url, init) => fetch(url, init));

// Reject non-public records, including mixed public/private answers. Production traffic
// also stays on the Worker's public HTTPS fetch path, never a socket or service binding.
async function publicHost(fetcher: Service["fetcher"], name: string) {
    const addresses = await Promise.all(
        ["A", "AAAA"].map(async (type) => {
            const url = "https://cloudflare-dns.com/dns-query?name=" + name + "&type=" + type;
            const r = await fetcher(url, {
                headers: {Accept: "application/dns-json"},
                redirect: "manual",
                signal: AbortSignal.timeout(4000),
            });
            if (!r.ok) {
                await r.body?.cancel();
                throw new ToolError("fetch");
            }
            const data = (await boundedJson(r, 32_768)) as {Status?: number; Answer?: Array<{type: number; data: string}>};
            if (data.Status !== 0) throw new ToolError("fetch");
            return (data.Answer ?? []).filter((a) => a.type === 1 || a.type === 28).map((a) => a.data);
        }),
    );
    const ips = addresses.flat();
    if (!ips.length) throw new ToolError("fetch");
    if (ips.some((ip) => !ipaddr.isValid(ip) || ipaddr.parse(ip).range() !== "unicast")) throw new ToolError("blocked");
}

async function read(response: Response, max: number) {
    try {
        return await boundedText(response, max);
    } catch (e) {
        throw new ToolError(e instanceof Error && e.message === "too_large" ? "size" : "fetch");
    }
}

async function accessPolicy(deps: MarketplaceApiDependencies, origin: string, now: number) {
    const minute = Math.floor(now / 60000);
    if (!(await deps.repo.rateLimit("tools-origin:" + (await tokenHash(origin)) + ":" + minute, (minute + 1) * 60000, 12)))
        throw new ToolError("rate_limited");
    const fetcher = outgoing(deps);
    await publicHost(fetcher, new URL(origin).hostname);
    const robots = origin + "/robots.txt";
    const r = await fetcher(robots, {
        redirect: "manual",
        headers: {"User-Agent": ua, Accept: "text/plain"},
        signal: AbortSignal.timeout(deadline),
    });
    if (r.status === 404 || r.status === 410 || r.status === 204) {
        await r.body?.cancel();
        return null;
    }
    if (!r.ok) {
        await r.body?.cancel();
        throw new ToolError(r.status >= 500 ? "fetch" : "blocked");
    }
    const rules = await read(r, 512_000);
    if (/^\s*(?:<!doctype html|<html)/i.test(rules)) throw new ToolError("blocked");
    return robotsParser(robots, rules);
}

export function publicReader(deps: MarketplaceApiDependencies, now: number) {
    const policies = new Map<string, ReturnType<typeof accessPolicy>>();
    const fetcher = outgoing(deps);
    return async (value: string, mode: "page" | "headers" | "api" = "page"): Promise<PageResponse> => {
        const url = publicUrl(value);
        if (!url) throw new ToolError("blocked");
        const {origin} = new URL(url);
        try {
            if (!policies.has(origin)) policies.set(origin, accessPolicy(deps, origin, now));
            const rules = await policies.get(origin);
            if (rules && rules.isAllowed(url, agent) !== true) throw new ToolError("blocked");
            const delay = rules?.getCrawlDelay(agent) ?? 0;
            if (delay > 0) {
                if (mode === "headers" || delay > 5) throw new ToolError("blocked");
                await new Promise((resolve) => setTimeout(resolve, 1000 * delay));
            }
            const start = Date.now();
            const response = await fetcher(url, {
                method: "GET",
                redirect: "manual",
                signal: AbortSignal.timeout(deadline),
                headers: {
                    "User-Agent": ua,
                    Accept:
                        mode === "api"
                            ? "application/json"
                            : "text/html, text/plain, text/markdown, application/json, application/xml, application/rss+xml",
                },
            });
            const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
            const page = {url, status: response.status, ms: Math.max(0, Date.now() - start), type, text: ""};
            if (mode === "headers" || !response.ok || response.status === 204) {
                await response.body?.cancel();
                if (mode === "page") throw new ToolError(response.status >= 300 && response.status < 400 ? "redirect" : "fetch");
                return page;
            }
            if (!/^(?:text\/(?:plain|markdown|html|xml|csv)|application\/(?:json|xml|[a-z\d.-]+\+(?:json|xml)))$/.test(type)) {
                await response.body?.cancel();
                if (mode === "api") return page;
                throw new ToolError("unsupported");
            }
            page.text = await read(response, mode === "api" || type === "text/markdown" ? 128 * 1024 : 768 * 1024);
            return page;
        } catch (e) {
            if (e instanceof ToolError) throw e;
            throw new ToolError(e instanceof Error && /Abort|Timeout/.test(e.name) ? "timeout" : "fetch");
        }
    };
}
export type PublicReader = ReturnType<typeof publicReader>;
