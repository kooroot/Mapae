import {giwaSepolia, parseNodeRpcUrl} from "@mapae/shared";
import {createPublicClient, http} from "viem";
import {publicClient} from "../lib/chain-client";
import type {MarketDb} from "./passkey-api";
// The dedicated endpoint is a Worker secret. Only local tests and development use the public client.
export function marketReader(rpcUrl?: string) {
    if (!rpcUrl) return publicClient;
    return createPublicClient({
        chain: giwaSepolia,
        transport: http(parseNodeRpcUrl(rpcUrl), {
            retryCount: 2,
            retryDelay: 200,
            timeout: 5000,
            // workerd supports manual redirects. viem rejects every non-2xx response.
            fetchOptions: {redirect: "manual"},
        }),
    });
}

export type Service = {db?: MarketDb; taskKey?: string; rpcUrl?: string; defer?: (job: Promise<void>) => void; base: string; fetcher: (url: string, init?: RequestInit) => Promise<Response>};

/** The largest honest public answer is a hundred directory rows, or one shelf of thirty items in three-byte script. */
const MAX_RESPONSE_BYTES = 256 * 1024;

export async function boundedText(response: Response, max: number): Promise<string> {
    const advertised = response.headers.get("Content-Length");
    if (advertised && Number(advertised) > max) {await response.body?.cancel(); throw new Error("too_large");}
    const reader = response.body?.getReader(); if (!reader) throw new Error("empty");
    const decoder = new TextDecoder(); let size = 0, text = "";
    for (;;) {
        const next = await reader.read(); if (next.done) break;
        size += next.value.byteLength;
        if (size > max) {await reader.cancel(); throw new Error("too_large");}
        text += decoder.decode(next.value, {stream: true});
    }
    return text + decoder.decode();
}

export async function boundedJson(response: Response, max = MAX_RESPONSE_BYTES): Promise<unknown> {
    const text = await boundedText(response, max);
    // A parse failure here is the service's, not the browser's: never answer it as invalid_json.
    try {return JSON.parse(text);} catch {throw new Error("upstream_json");}
}
