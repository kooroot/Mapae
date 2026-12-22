import {readFileSync} from "node:fs";
import type {RateLimit} from "@cloudflare/workers-types";
import type {MissBudget} from "./miss-budget";

type Site = {ratelimits?: {name: string; namespace_id: string; simple: {limit: number; period: number}}[]; queues?: {consumers: {max_concurrency: number}[]}};
export const wranglerConfig = Bun.JSONC.parse(readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8")) as Site & {env: Record<string, Site>};

/** One minute of a Workers Rate Limiting binding, counted exactly: the real one counts roughly. */
export function rateLimiter(limit: number): RateLimit & {counts: Map<string, number>} {
    const counts = new Map<string, number>();
    return {counts, limit: async ({key}) => {const n = (counts.get(key) ?? 0) + 1; counts.set(key, n); return {success: n <= limit};}};
}
/** The limiters mapae.io is given, with the limits it is given them with. */
export const siteLimiters = () => Object.fromEntries((wranglerConfig.env.landing?.ratelimits ?? []).map(({name, simple}) => [name, rateLimiter(simple.limit)]));
export function siteBudget(name: "GUARDIAN_ART" | "RANKING" | "CARD") {
    const limiters = siteLimiters();
    return {network: limiters[`${name}_NETWORK_MISSES`]!, all: limiters[`${name}_ALL_MISSES`]!} satisfies MissBudget;
}
