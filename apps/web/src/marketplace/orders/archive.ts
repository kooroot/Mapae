import {redactBearerSecrets} from "@mapae/delegation/payment-client";
import {decodePaymentHeader, readPaymentIdentifier} from "@mapae/shared";
import {ARCHIVE_BYTES, type Payload} from "@mapae/shared/delivery";
import {decodeDelegations} from "@metamask/smart-accounts-kit/utils";
import type {Hex} from "viem";
import type {MarketDb} from "../passkey-api";
import {vault} from "../tasks/vault";

export const label = (payer: string, leaf: Hex, role: "original" | "reply") => "order|" + payer.toLowerCase() + "|" + leaf + "|" + role;

/** Never persist a raw relay response. In particular, a seller can echo the buyer's authorization
 * inside JSON. Decode before redacting. Do not retain malformed JSON or partial UTF-8 fragments. */
export function archivePayload(raw: Uint8Array, json: boolean, signature: string): Payload {
    if (raw.byteLength > ARCHIVE_BYTES) return {truncated: true};
    if (!raw.byteLength) return {};
    const payment = decodePaymentHeader(signature);
    if (!("permissionContext" in payment.payload)) return {};
    const permission = payment.payload.permissionContext;
    const id = readPaymentIdentifier(payment);
    const secrets = [signature, permission, ...decodeDelegations(permission).map((d) => d.signature)];
    if (id.kind === "present") secrets.push(id.id);
    const text = new TextDecoder("utf-8", {fatal: true}).decode(raw);
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        if (json) return {invalid: true};
    }
    // Preserve the original spelling of numbers and whitespace. A result containing
    // a bearer value is unusable and must never become an order attachment.
    if (redactBearerSecrets(text, secrets) !== text || (parsed !== undefined && redactBearerSecrets(parsed, secrets) !== parsed))
        return {invalid: true};
    return {text, truncated: false};
}

export async function keepCheckout(
    db: MarketDb,
    key: string,
    sale: {leaf: Hex; payer: Hex},
    status: number,
    body?: Payload,
    at = Date.now(),
) {
    const sealed = body ? await (await vault(key)).seal(label(sale.payer, sale.leaf, "original"), body) : null;
    await db
        .prepare(
            `UPDATE market_deliveries SET http_status=?, http_at=coalesce(http_at,?), original=?, revision=revision+1
        WHERE leaf=? AND source='checkout' AND original IS NULL AND reply IS NULL AND received IS NULL`,
        )
        .bind(status, at, sealed, sale.leaf)
        .run();
}
