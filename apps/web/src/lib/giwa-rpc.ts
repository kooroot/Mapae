import {guardianAbi} from "@mapae/arcade/guardian-abi";
import {GUARDIAN_ENTROPY} from "@mapae/arcade/guardians";
import {LOG_SPAN_BLOCKS} from "@mapae/delegation/delegation-status";
import {giwaRpcEndpoint, giwaSepolia} from "@mapae/shared/chain";
import {MOCK_USDC} from "@mapae/shared/token";
import {decodeFunctionData, isAddressEqual, keccak256, parseTransaction, recoverTransactionAddress, toFunctionSelector, type Address, type Hex, type TransactionSerialized} from "viem";
import {z} from "zod";
import {entropyRecoveryAbi} from "../arcade/nft/recovery";
import {deployment} from "./chain-client";
import {MISSES_AGAIN, retryAfter, spendMiss, type MissBudget} from "./miss-budget";
import {body, error, json, object} from "./siwe-session";

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const hash = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const quantity = z.string().regex(/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/);
const block = z.union([quantity, z.enum(["latest", "safe", "finalized", "pending"])]);
const bytes = z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/);
const call = z.strictObject({
    to: address, from: address.optional(), data: bytes, value: quantity.optional(),
    nonce: quantity.optional(), gas: quantity.optional(), gasPrice: quantity.optional(),
    maxFeePerGas: quantity.optional(), maxPriorityFeePerGas: quantity.optional(), type: quantity.optional(),
});
const logs = z.strictObject({
    address, fromBlock: quantity, toBlock: quantity,
    topics: z.array(z.union([hash, z.array(hash).min(1).max(128), z.null()])).min(1).max(4),
}).refine(({fromBlock, toBlock, topics}) => {
    const span = BigInt(toBlock) - BigInt(fromBlock);
    return typeof topics[0] === "string" && span >= 0n && span < LOG_SPAN_BLOCKS;
});
const noParams = z.tuple([]);
const atBlock = z.tuple([address, block]);
const byHash = z.tuple([hash]);
// One viem request per budget unit. In particular no batch, overrides, traces or arbitrary wallet methods.
const methods = new Map<string, z.ZodType>([
    ["eth_chainId", noParams], ["eth_blockNumber", noParams], ["eth_gasPrice", noParams],
    ["eth_maxPriorityFeePerGas", noParams], ["eth_getBalance", atBlock], ["eth_getCode", atBlock],
    ["eth_getTransactionCount", atBlock], ["eth_getTransactionByHash", byHash], ["eth_getTransactionReceipt", byHash],
    ["eth_getBlockByNumber", z.tuple([block, z.boolean()])], ["eth_getLogs", z.tuple([logs])],
    ["eth_call", z.tuple([call, block])], ["eth_estimateGas", z.union([z.tuple([call]), z.tuple([call, block])])],
    ["eth_sendRawTransaction", z.tuple([bytes])],
]);
const envelope = z.strictObject({
    jsonrpc: z.literal("2.0"), id: z.number().int().nonnegative(), method: z.string(), params: z.array(z.unknown()).max(2).default([]),
});

type Dependencies = {
    rpcUrl?: string;
    budget: MissBudget;
    collection?: string;
    sessionOwner: () => Promise<string | null>;
    fetcher?: (url: string, init: RequestInit) => Promise<Response>;
};

const {EntryPoint, DelegationManager, SimpleFactory, caveatEnforcers} = deployment.environment;
const contracts = new Set([
    MOCK_USDC.address, EntryPoint, DelegationManager, SimpleFactory, caveatEnforcers.ERC20PeriodTransferEnforcer,
    caveatEnforcers.ERC20TransferAmountEnforcer, GUARDIAN_ENTROPY,
].map(value => value?.toLowerCase()));
const accountReads = new Set([toFunctionSelector("owner()"), toFunctionSelector("isValidSignature(bytes32,bytes)")]);

function allowedTarget(method: string, input: unknown, collection?: string) {
    if (method !== "eth_call" && method !== "eth_estimateGas" && method !== "eth_getLogs") return true;
    if (!object(input)) return false;
    const target = String(input.to ?? input.address).toLowerCase();
    if (target === collection?.toLowerCase() || target === GUARDIAN_ENTROPY.toLowerCase()) return true;
    if (method === "eth_estimateGas") return false;
    // Payer accounts vary per wallet. Only ownership and signature queries need a dynamic target.
    return contracts.has(target) || (method === "eth_call" && accountReads.has(String(input.data).slice(0, 10) as Hex));
}

// The in-page key signs locally. Only signed Guardian actions from that Arcade session may be broadcast.
async function guardianTransaction(raw: Hex, deps: Dependencies) {
    if (!deps.collection || !address.safeParse(deps.collection).success) return false;
    try {
        const tx = parseTransaction(raw);
        if (tx.chainId !== giwaSepolia.id || !tx.to || !tx.data || !tx.r || !tx.s ||
            (tx.type !== "eip1559" && tx.type !== "legacy")) return false;
        if (isAddressEqual(tx.to, deps.collection as Address)) {
            const {functionName} = decodeFunctionData({abi: guardianAbi, data: tx.data});
            if (functionName !== "mint" && functionName !== "claim") return false;
        } else if (!isAddressEqual(tx.to, GUARDIAN_ENTROPY) ||
            decodeFunctionData({abi: entropyRecoveryAbi, data: tx.data}).functionName !== "revealWithCallback") return false;
        const owner = await deps.sessionOwner();
        return !!owner && isAddressEqual(await recoverTransactionAddress({serializedTransaction: raw as TransactionSerialized}), owner as Address);
    } catch {
        return false;
    }
}

const unavailable = (seconds = retryAfter(undefined)) => {
    const response = error("unavailable", 503);
    response.headers.set("Retry-After", seconds);
    return response;
};

export async function giwaRpcApi(request: Request, deps: Dependencies): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "POST") return error("method_not_allowed", 405);
    if (url.search || request.headers.get("Origin") !== url.origin ||
        (request.headers.get("Sec-Fetch-Site") ?? "same-origin") !== "same-origin") return error("forbidden", 403);
    if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return error("invalid_request", 415);
    const input = envelope.safeParse(await body(request, 64 * 1024).catch(() => null));
    if (!input.success) return error("invalid_request", 400);
    const {method, params, id} = input.data;
    if (!methods.get(method)?.safeParse(params).success || !allowedTarget(method, params[0], deps.collection))
        return error("invalid_request", 400);
    try {
        if (!await spendMiss(request, deps.budget)) {
            const response = error("rate_limited", 429);
            response.headers.set("Retry-After", String(MISSES_AGAIN));
            return response;
        }
        const signed = method === "eth_sendRawTransaction" ? params[0] as Hex : undefined;
        if (signed && !await guardianTransaction(signed, deps)) return error("forbidden", 403);
        const upstream = giwaRpcEndpoint(deps.rpcUrl);
        const response = await (deps.fetcher ?? fetch)(upstream.url, {
            method: "POST", redirect: "manual", signal: AbortSignal.timeout(6500),
            headers: {"Content-Type": "application/json", ...upstream.headers}, body: JSON.stringify(input.data),
        });
        if (!response.ok) {await response.body?.cancel(); return unavailable();}
        const payload = await body(response, 4 * 1024 * 1024);
        if (!object(payload) || payload.jsonrpc !== "2.0" || payload.id !== id) return unavailable();
        // Never forward provider messages, extra fields, headers, or a reflected token.
        const token = upstream.headers["x-token"];
        if (token && JSON.stringify(payload).includes(token)) return unavailable();
        if ("error" in payload) {
            const revert = object(payload.error) && payload.error.code === 3;
            const data = revert && object(payload.error) && bytes.safeParse(payload.error.data).success ? payload.error.data : undefined;
            return json({jsonrpc: "2.0", id, error: revert
                ? {code: 3, message: "execution reverted", data}
                : {code: -32000, message: "GIWA request failed"}});
        }
        if (!("result" in payload) || (signed && payload.result !== keccak256(signed))) return unavailable();
        return json({jsonrpc: "2.0", id, result: payload.result});
    } catch (cause) {
        return unavailable(retryAfter(cause));
    }
}
