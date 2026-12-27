import {GIWA_QUICKNODE_HOST, giwaSepolia, giwaServiceHttp, isLoopbackHost} from "@mapae/shared";
import {http, type HttpTransportConfig, type Transport} from "viem";

/**
 * The public GIWA Sepolia RPC rejects bursts of roughly ten concurrent reads with a
 * JSON-RPC `over rate limit` error rather than an HTTP 429, so viem's own retry never
 * engages. Verifying one deployment means reading 39 transactions, 39 receipts, and 38
 * runtime codes, which is far past that ceiling.
 *
 * This serializes every request through one paced queue and retries only rate-limit
 * responses. Any other failure is a real verification failure and propagates
 * immediately — a verifier that silently swallowed errors would be worse than a slow
 * one.
 */
export interface ThrottledHttpOptions {
    /** Delay inserted after each successful request. Defaults to {@link defaultPaceMs}. */
    paceMs?: number;
    /** Attempts per request before giving up. */
    maxAttempts?: number;
    /** Upper bound on exponential backoff between attempts. */
    maxBackoffMs?: number;
    /**
     * Requests that may wait behind the one in flight; one more fails at once. Unlimited
     * unless set: a verifier has to finish, however long its line. A service answering
     * callers that give up after a while sets it, so overload is an error and not a delay.
     */
    maxWaiting?: number;
}

const PUBLIC_PACE_MS = 400;
const DEFAULT_MAX_ATTEMPTS = 8;
const DEFAULT_MAX_BACKOFF_MS = 15_000;
const PUBLIC_GIWA_HOST = new URL(giwaSepolia.rpcUrls.default.http[0]).hostname;

/**
 * The pace exists for the public endpoint's burst ceiling, so it follows the endpoint.
 *
 * Loopback keeps it too: a local Anvil is usually a fork, and every cache miss it takes is
 * forwarded to the public RPC upstream. A dedicated endpoint (a provider URL set in
 * `GIWA_SEPOLIA_RPC_URL`) runs unpaced — requests stay serialized, and an occasional
 * rate-limit response still goes through the retry ladder below.
 */
export function defaultPaceMs(url: string): number {
    const {hostname} = new URL(url);
    return hostname === PUBLIC_GIWA_HOST || isLoopbackHost(hostname) ? PUBLIC_PACE_MS : 0;
}

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * `429` only counts as a status code, never as a bare number.
 *
 * Matching it loosely made `insufficient funds: have 429000000000000000` and
 * `execution reverted for tx 0x…429…` look like rate limits, so a starved relayer
 * or a caveat rejection burned the full retry ladder — about a minute of backoff —
 * before surfacing, which is the opposite of what this file promises.
 */
const RATE_LIMIT_PATTERN =
    /rate.?limit|too many requests|\b(?:http|status|code)\s*:?\s*429\b/i;

/** Rate-limit signals arrive as a message, a `details` field, or a nested cause. */
export function isRateLimitError(error: unknown): boolean {
    const parts: string[] = [];
    let throttled = false;
    let current: unknown = error;
    let depth = 0;
    while (current instanceof Error && depth < 8) {
        // A revert reason can contain the words "rate limit". JSON-RPC code
        // 3 is execution failure, even when a wrapper rephrases the cause.
        if ("code" in current && current.code === 3) return false;
        if ("status" in current && current.status === 429) throttled = true;
        parts.push(current.message);
        const details = (current as {details?: unknown}).details;
        if (typeof details === "string") parts.push(details);
        current = (current as {cause?: unknown}).cause;
        depth += 1;
    }
    const message = parts.join(" ");
    return !/\bexecution reverted\b/i.test(message) && (throttled || RATE_LIMIT_PATTERN.test(message));
}

export function throttledHttp(
    url: string,
    options: ThrottledHttpOptions = {},
    httpConfig?: HttpTransportConfig,
): Transport {
    const paceMs = options.paceMs ?? defaultPaceMs(url);
    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    const maxWaiting = options.maxWaiting ?? Infinity;
    // SDK callers can supply their own node. Managed services validate the URL at startup.
    const inner = GIWA_QUICKNODE_HOST.test(new URL(url).hostname)
        ? giwaServiceHttp(url, httpConfig)
        : http(url, httpConfig);

    return (config) => {
        const transport = inner(config);
        // Requests are chained rather than run concurrently; the queue is the throttle.
        let queue: Promise<unknown> = Promise.resolve();
        // The one in flight and those behind it.
        let held = 0;

        // `options` is how viem says that one request must not be repeated: it sends every
        // transaction with `retryCount: 0`. Dropped here, a 502 after the node took one would
        // post it again, and once it is mined the second post is answered `nonce too low`, a
        // refusal of a transaction that went through. `postSigned` is where a second post belongs:
        // it does not take that answer for one. A rate-limited post was not processed, so the
        // ladder below repeats that one all the same.
        const send = async (...[args, options]: Parameters<typeof transport.request>) => {
            let lastError: unknown;
            for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
                if (attempt > 0) {
                    await delay(Math.min(500 * 2 ** attempt, maxBackoffMs));
                }
                try {
                    const result = await transport.request(args, options);
                    if (paceMs > 0) await delay(paceMs);
                    return result;
                } catch (error) {
                    lastError = error;
                    if (!isRateLimitError(error)) throw error;
                }
            }
            throw lastError;
        };

        return {
            ...transport,
            request: ((...request: Parameters<typeof transport.request>) => {
                if (held > maxWaiting) return Promise.reject(new Error("RPC queue is full"));
                held += 1;
                const run = () => send(...request);
                const next = queue.then(run, run);
                const leave = () => {
                    held -= 1;
                };
                // Keep the chain alive after a rejection so later reads still run.
                queue = next.then(leave, leave);
                return next;
            }) as typeof transport.request,
        };
    };
}
