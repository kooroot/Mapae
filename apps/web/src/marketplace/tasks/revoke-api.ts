import {buildRevocationUserOperation, finalizeRevocationUserOperation, SPONSORED_REVOCATION_GAS} from "@mapae/delegation/revocation";
import {buildRevocationSubmissionBody} from "@mapae/delegation/revocation-submission";
import {giwaSepolia} from "@mapae/shared";
import {MARKETPLACE_FACILITATOR_URL} from "@mapae/shared/marketplace";
import {encodeDelegations} from "@metamask/smart-accounts-kit/utils";
import {isHash, recoverTypedDataAddress, type Address} from "viem";
import {deployment} from "../../lib/chain-client";
import {error, json} from "../../lib/siwe-session";
import {boundedJson, type Service} from "../service";
import {record} from "../checkout";
import {taskRoot, walletSignature} from "./authority";
import {MAX_ITEMS, taskId, type Plan} from "./plan";
import {tag} from "./store";
import type {Runtime} from "./runner";

/** Only revoke a public root from a cancelled task. No leaf, root signature,
 * calldata, recipient or submitter URL is accepted from the browser. */
export async function revokeTaskGrant(rt: Pick<Runtime, "db" | "vault" | "service" | "now">, owner: string, input: Record<string, unknown>) {
    const {id, index, nonce, signature} = input;
    if (
        !taskId(id) ||
        Object.keys(input).length !== 5 ||
        typeof index !== "number" ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= MAX_ITEMS ||
        typeof nonce !== "string" ||
        !/^(0|[1-9]\d{0,19})$/.test(nonce) ||
        BigInt(nonce) >= 1n << 64n ||
        !walletSignature(signature)
    )
        return error("invalid_request", 400);
    const row = await rt.db
        .prepare(
            `SELECT t.payer,t.plan,s.agent FROM market_tasks t JOIN market_steps s ON s.task = t.id
        WHERE t.owner = ? AND t.id = ? AND t.state = 'cancelled' AND t.expires > ? AND s.pos = ?`,
        )
        .bind(owner, id, rt.now(), index)
        .first<{payer: Address; plan: string; agent: Address}>();
    if (!row) return error("not_found", 404);
    const plan = await rt.vault.open<Plan>(tag(owner, id), row.plan);
    if (index >= plan.items.length) return error("not_found", 404);
    const delegation = taskRoot(plan, index, row.payer, row.agent);
    const built = buildRevocationUserOperation({
        delegation,
        entryPoint: deployment.environment.EntryPoint,
        chainId: giwaSepolia.id,
        nonce: BigInt(nonce),
        gas: SPONSORED_REVOCATION_GAS,
    });
    const {domain, types, message} = built.typedData;
    const signer = await recoverTypedDataAddress({domain, types, message, primaryType: "PackedUserOperation", signature}).catch(() => null);
    if (signer?.toLowerCase() !== owner.toLowerCase()) return error("invalid_signature", 403);
    const {packed} = finalizeRevocationUserOperation(built, signature);
    const body = buildRevocationSubmissionBody({packed, permissionContext: encodeDelegations([delegation])});
    return submit(rt.service, body);
}

async function submit(service: Service, request: ReturnType<typeof buildRevocationSubmissionBody>) {
    const response = await service.fetcher(MARKETPLACE_FACILITATOR_URL + "/revoke", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(145_000),
        redirect: "manual",
        credentials: "omit",
        cache: "no-store",
    });
    const data = await boundedJson(response, 8192);
    if (!response.ok || !record(data) || data.success !== true) return error("unavailable", 503);
    return json({success: true, transaction: typeof data.transaction === "string" && isHash(data.transaction) ? data.transaction : undefined});
}
