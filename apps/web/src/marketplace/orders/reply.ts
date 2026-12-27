import {MOCK_USDC} from "@mapae/shared";
import {sensitiveInput} from "../agent";

// A payment confirmation may repeat this exact public transaction and token.
// Other credentials, long keys and control characters have no place in a reply.
export function unsafeReply(text: string, tx: string) {
    const publicValues = new Set([tx.toLowerCase(), MOCK_USDC.address.toLowerCase()]);
    const unsafe = (value: string) =>
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value) ||
        sensitiveInput(value.replace(/\b0x[a-f0-9]{40,}\b/gi, (match) => (publicValues.has(match.toLowerCase()) ? "" : match)));
    if (unsafe(text)) return true;
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return false;
    }
    try {
        return unsafe(JSON.stringify(value));
    } catch {
        return true;
    }
}
