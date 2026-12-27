import {hexToBytes, type Hex} from "viem";

// Only the marketplace Worker binds the key. A unique IV and authenticated owner,
// task, position and purpose keep encrypted records from being interchangeable.
const utf8 = new TextEncoder();
export function validVaultKey(secret: unknown): secret is string {
    return typeof secret === "string" && /^[0-9a-f]{64}$/.test(secret);
}

export async function vault(secret: string | undefined) {
    if (!validVaultKey(secret)) throw new Error("missing_task_key");
    const key = await crypto.subtle.importKey("raw", new Uint8Array(hexToBytes(("0x" + secret) as Hex)), "AES-GCM", false, [
        "encrypt",
        "decrypt",
    ]);
    const algorithm = (iv: Uint8Array<ArrayBuffer>, label: string) => ({
        name: "AES-GCM",
        iv,
        additionalData: utf8.encode("mapae.market|" + label),
        tagLength: 128,
    });
    return {
        async seal(label: string, data: unknown) {
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const bytes = new Uint8Array(await crypto.subtle.encrypt(algorithm(iv, label), key, utf8.encode(JSON.stringify(data))));
            let binary = String.fromCharCode(...iv);
            for (let i = 0; i < bytes.length; i += 4096) binary += String.fromCharCode(...bytes.subarray(i, i + 4096));
            return btoa(binary);
        },
        async open<T>(label: string, text: string): Promise<T> {
            const data = Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
            const decoded = await crypto.subtle.decrypt(algorithm(data.slice(0, 12), label), key, data.subarray(12));
            return JSON.parse(new TextDecoder().decode(decoded)) as T;
        },
    };
}
export type Vault = Awaited<ReturnType<typeof vault>>;
