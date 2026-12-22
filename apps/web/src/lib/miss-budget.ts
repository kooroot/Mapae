import type {RateLimit} from "@cloudflare/workers-types";
import {ipBucket} from "@mapae/shared/net";

/**
 * Edge cache misses a minute that may reach what stands behind the cache: from one network, and from everyone together. Both
 * are Workers Rate Limiting bindings, with their limits in wrangler.jsonc: a count kept in D1 is a write, and anyone could use up
 * the writes all features share in a day. The price is precision. Each Cloudflare location counts for itself, and only roughly.
 */
export type MissBudget = {network?: RateLimit; all?: RateLimit};
/** Nothing can be had right now, and when to come back. */
export class RetryLater extends Error {
    constructor(readonly seconds: number, message = "retry_later") {super(message);}
}
/** The wait asked for when a failure names none. */
export const RETRY_AFTER = 5;
/** The wait asked for when a budget is spent: a whole minute, because a limiter does not say when its own ends. */
export const MISSES_AGAIN = 60;
/** The `Retry-After` of a failed miss. */
export const retryAfter = (cause: unknown): string => String(cause instanceof RetryLater ? cause.seconds : RETRY_AFTER);

/**
 * Spends one cache miss: false when the caller's network has none left. The network is counted first, so a caller past its own
 * minute takes nothing from everyone's. When everyone's is spent, or a limiter is missing or fails, this throws.
 */
export async function spendMiss(request: Request, {network, all}: MissBudget): Promise<boolean> {
    if (!network || !all) throw new Error("no_rate_limiter");
    const ip = request.headers.get("CF-Connecting-IP");
    if (ip && !(await network.limit({key: ipBucket(ip)})).success) return false;
    if (!(await all.limit({key: "all"})).success) throw new RetryLater(MISSES_AGAIN);
    return true;
}
