import {RETRY_AFTER, RetryLater} from "../../lib/miss-budget";

/** The seller's ranking reader; every public board, standing and share card is a validated copy of one of its answers. */
export const UPSTREAM = "https://seller.mapae.io/arcade/ranking";
const MAX_RESPONSE_BYTES = 64 * 1024;
/** The longest wait the seller may name. */
const MAX_RETRY_AFTER = 300;

export type UpstreamDependencies = {
    receiptToken?: string;
    fetcher?: (url: string, init?: RequestInit) => Promise<Response>;
    now?: number;
};

export const hasReceiptToken = (deps: UpstreamDependencies): boolean => !!deps.receiptToken && deps.receiptToken.length >= 32;

/** A reader answer other than 200 or 404: the error carries the status for the one caller that reads it, and the wait asked for. */
export class UpstreamError extends RetryLater {
    constructor(readonly status: number, seconds: number) {super(seconds, `upstream ${status}`);}
}
/** One bearer call to the reader at `path`: its parsed body, or `found: false` on its 404. Any other failure throws. */
export async function upstreamJson(path: string, deps: UpstreamDependencies): Promise<{found: true; value: unknown} | {found: false}> {
    const response = await call(path, "application/json", deps);
    if (!response) return {found: false};
    return {found: true, value: JSON.parse(new TextDecoder().decode(await boundedBytes(response, MAX_RESPONSE_BYTES)))};
}
/**
 * One bearer call to the reader for a binary body: the bytes and the reader's headers when the body is of `type` and within
 * `maxBytes`, or `found: false` on its 404. Another type, a larger body or any other failure throws.
 */
export async function upstreamBytes(path: string, deps: UpstreamDependencies, limit: {type: string; maxBytes: number}): Promise<{found: true; bytes: Uint8Array<ArrayBuffer>; headers: Headers} | {found: false}> {
    const response = await call(path, limit.type, deps);
    if (!response) return {found: false};
    if (response.headers.get("Content-Type")?.split(";")[0]?.trim() !== limit.type) {await response.body?.cancel(); throw new Error("wrong_type");}
    return {found: true, bytes: await boundedBytes(response, limit.maxBytes), headers: response.headers};
}

/** The reader's response, or null for its 404; a status other than 200 or 404 throws with the status and the wait it asks for. */
async function call(path: string, accept: string, deps: UpstreamDependencies): Promise<Response | null> {
    const response = await (deps.fetcher ?? fetch)(`${UPSTREAM}${path}`, {
        method: "GET", headers: {Authorization: `Bearer ${deps.receiptToken}`, Accept: accept}, redirect: "manual", signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 404) {await response.body?.cancel(); return null;}
    if (!response.ok) {
        await response.body?.cancel();
        const seconds = Number(response.headers.get("Retry-After"));
        throw new UpstreamError(response.status, Number.isInteger(seconds) && seconds > 0 && seconds <= MAX_RETRY_AFTER ? seconds : RETRY_AFTER);
    }
    return response;
}
async function boundedBytes(response: Response, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
    const advertised = response.headers.get("Content-Length");
    if (advertised && Number(advertised) > maxBytes) {await response.body?.cancel(); throw new Error("too_large");}
    const reader = response.body?.getReader(); if (!reader) throw new Error("empty");
    const chunks: Uint8Array[] = []; let size = 0;
    for (;;) {
        const next = await reader.read(); if (next.done) break;
        size += next.value.byteLength;
        if (size > maxBytes) {await reader.cancel(); throw new Error("too_large");}
        chunks.push(next.value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) {bytes.set(chunk, offset); offset += chunk.byteLength;}
    return bytes;
}
