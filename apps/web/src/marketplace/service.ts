import type {MarketDb} from "./passkey-api";
export type Service = {db?: MarketDb; defer?: (job: Promise<void>) => void; base: string; fetcher: (url: string, init?: RequestInit) => Promise<Response>};

/** The largest honest public answer is a hundred directory rows, or one shelf of thirty items in three-byte script. */
const MAX_RESPONSE_BYTES = 256 * 1024;

export async function boundedJson(response: Response, max = MAX_RESPONSE_BYTES): Promise<unknown> {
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
    // A parse failure here is the service's, not the browser's: never answer it as invalid_json.
    try {return JSON.parse(text + decoder.decode());} catch {throw new Error("upstream_json");}
}
