import {type DelegatedPaymentResult} from "@mapae/delegation/payment-client";
import {assembleRootPermission, buildRootDelegationTypedData, prepareRootPermissionSigningRequest} from "@mapae/delegation/signing";
import {createMapaeDelegationProvider} from "@mapae/delegation/x402";
import type {PeriodPolicy} from "@mapae/delegation/policy";
import {giwaSepolia, MOCK_USDC, PAYMENT_SIGNATURE_HEADER} from "@mapae/shared";
import type {OutputTerms} from "@mapae/shared/delivery";
import {parseListingPrice} from "@mapae/shared/marketplace";
import type {Delegation} from "@metamask/smart-accounts-kit";
import {getAddress, type Address} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import type {Config, Connector} from "wagmi";
import {getAccount, switchChain} from "wagmi/actions";
import {giwaWalletError, requestGiwaSignature, waitForWallet} from "../arcade/giwa-wallet";
import {generateAgentSessionKey} from "../lib/agent-key";
import {deployment, publicClient} from "../lib/chain-client";
import {derivePayerAccount, readPayerBalance, requestSponsoredBootstrap, verifyPermissionArtifact} from "../lib/grant";
import type {Locale} from "../lib/i18n";
import {requestProduct} from "./charge";
import {checkoutPost, GRANT_SECONDS, RESOURCE_BYTES, type Quote} from "./checkout";
import {checkOrderStorage, lastOrder, saveOrder, type Order} from "./purchase-store";
import {verifyOrder, type Evidence} from "./settlement";

export type PaymentPhase = "offer" | "chain" | "balance" | "signature" | "bootstrap" | "sending" | "verifying";
export type PaymentErrorCode = "offer" | "changed" | "wallet" | "cancelled" | "funds" | "bootstrap" | "network" | "storage" | "pending" | "budget";
export class PaymentError extends Error {
    constructor(readonly code: PaymentErrorCode) {super(code);}
}
export type Delivery = Partial<OutputTerms> & {text: string; truncated: boolean; hosted: boolean};
export type PaymentOutcome = {order: Order; delivery?: Delivery; proof?: Evidence};
export type Buyer = {config: Config; connector: Connector; owner: Address; locale: Locale; signal: AbortSignal; phase: (step: PaymentPhase) => void};

export function purchasePolicy(quote: Quote, remaining: bigint): PeriodPolicy {
    const amount = parseListingPrice(quote.listing.price);
    if (amount === null || amount > remaining) throw new PaymentError("budget");
    return {
        role: "vendor-agent", token: MOCK_USDC.address, recipient: quote.listing.payTo,
        periodAmount: amount, lifetimeTotalAmount: amount, periodDurationSeconds: 60, expiresAfterSeconds: GRANT_SECONDS,
    };
}

export async function buyerBalance(owner: Address) {
    const payer = await derivePayerAccount(owner);
    const balance = await readPayerBalance(payer);
    if (balance === undefined) throw new PaymentError("network");
    return {payer, balance};
}

function sameWallet(buyer: Buyer): void {
    const live = getAccount(buyer.config);
    if (buyer.signal.aborted || live.connector?.uid !== buyer.connector.uid || live.address?.toLowerCase() !== buyer.owner.toLowerCase()) throw new PaymentError("changed");
}

export async function activeWallet(buyer: Buyer) {
    sameWallet(buyer);
    const [accounts, chain] = await waitForWallet(Promise.all([buyer.connector.getAccounts(), buyer.connector.getChainId()]), AbortSignal.timeout(15_000));
    if (chain !== giwaSepolia.id || accounts[0]?.toLowerCase() !== buyer.owner.toLowerCase()) throw new PaymentError("changed");
    sameWallet(buyer);
}

export async function prepareWallet(buyer: Buyer) {
    sameWallet(buyer);
    const {owner, config, connector, phase} = buyer;
    phase("chain");
    if (await waitForWallet(connector.getChainId(), AbortSignal.timeout(15_000)) !== giwaSepolia.id) {
        sameWallet(buyer);
        await waitForWallet(switchChain(config, {connector, chainId: giwaSepolia.id}), AbortSignal.timeout(90_000));
    }
    await activeWallet(buyer);
    phase("balance");
    return buyerBalance(owner);
}

export async function signRoot(buyer: Buyer, root: Delegation, startDate: number) {
    const {owner, config, connector, phase, locale} = buyer;
    const payer = getAddress(root.delegator);
    const typedData = buildRootDelegationTypedData(deployment.environment.DelegationManager, root);
    await activeWallet(buyer);
    const signature = await requestGiwaSignature({
        config, connector, owner, typedData,
        signal: AbortSignal.any([buyer.signal, AbortSignal.timeout(90_000)]), onRequest: () => phase("signature"),
    });
    await activeWallet(buyer);
    const artifact = assembleRootPermission({role: "vendor-agent", unsignedDelegation: root, signature, createdAt: startDate});
    await verifyPermissionArtifact(artifact, locale);
    const code = await publicClient.getCode({address: payer});
    if (!code || code === "0x") {
        await activeWallet(buyer);
        phase("bootstrap");
        try {await requestSponsoredBootstrap("/api/marketplace", artifact, locale);}
        catch {throw new PaymentError("bootstrap");}
    }
    await activeWallet(buyer);
    return artifact;
}

async function authorize(buyer: Buyer, quote: Quote, policy: PeriodPolicy) {
    const {owner} = buyer;
    const {balance, payer} = await prepareWallet(buyer);
    if (balance < policy.periodAmount) throw new PaymentError("funds");
    const head = await publicClient.getBlock();
    const startDate = Number(head.timestamp) - 1;
    const agent = generateAgentSessionKey();
    const signing = prepareRootPermissionSigningRequest({
        environment: deployment.environment, accountOwnerSmartAccount: payer, delegate: agent.address, policy, startDate,
    });
    const artifact = await signRoot(buyer, signing.unsignedDelegation, startDate);
    const expires = startDate + GRANT_SECONDS;
    if (Number((await publicClient.getBlock()).timestamp) + 20 >= expires) throw new PaymentError("wallet");
    await activeWallet(buyer);
    const order: Order = {
        owner, payer, agent: agent.address, payTo: quote.listing.payTo, slug: quote.listing.slug, key: quote.listing.key,
        price: quote.listing.price, startBlock: String(head.number), expires, state: "pending",
    };
    // This closure is the sole owner of the ephemeral key. Neither it nor the root is retained after the one leaf.
    const provider = createMapaeDelegationProvider({
        account: privateKeyToAccount(agent.privateKey), environment: deployment.environment,
        parentPermissionContext: artifact.permissionContext, facilitatorAddresses: quote.facilitators,
    });
    return {order, provider};
}

function paymentError(error: unknown) {
    if (error instanceof PaymentError) return error;
    const wallet = giwaWalletError(error);
    if (wallet?.code === "rejected") return new PaymentError("cancelled");
    return new PaymentError(wallet ? "wallet" : "network");
}

function delivery(result: DelegatedPaymentResult, listing: Quote["listing"]): Delivery | undefined {
    if (!result.ok) return undefined;
    try {
        const text = typeof result.resource === "string" ? result.resource : JSON.stringify(result.resource, null, 2);
        if (!text) return undefined;
        return {hosted: !listing.external, required: listing.required, timing: listing.timing, text: text.slice(0, RESOURCE_BYTES), truncated: !!result.truncated || text.length > RESOURCE_BYTES};
    } catch {return undefined;}
}

async function payLocked(quote: Quote, policy: PeriodPolicy, buyer: Buyer): Promise<PaymentOutcome> {
    sameWallet(buyer);
    try {checkOrderStorage(buyer.owner);}
    catch (e) {throw new PaymentError(e instanceof Error && e.message === "order_pending" ? "pending" : "storage");}
    const attempt: {prepared?: Order; submitted?: Order; error?: PaymentError} = {};
    // The x402 client turns provider and transport exceptions into a generic refusal.
    // Preserve a typed error for the local UI without forwarding it to the seller.
    function stop(error: PaymentError): never {
        attempt.error = error;
        throw error;
    }
    buyer.phase("offer");
    const transport = (async (_target, init) => {
        const signature = new Headers(init?.headers).get(PAYMENT_SIGNATURE_HEADER);
        if (signature) {
            if (!attempt.prepared || attempt.submitted) throw new PaymentError("offer");
            try {await activeWallet(buyer);} catch (e) {stop(paymentError(e));}
            try {
                if (lastOrder(buyer.owner)?.state === "pending") throw new PaymentError("pending");
                saveOrder(attempt.prepared);
            } catch (e) {stop(e instanceof PaymentError ? e : new PaymentError("storage"));}
            attempt.submitted = attempt.prepared;
            buyer.phase("sending");
        }
        return checkoutPost("purchase", {listing: quote.listing, signature, values: quote.values}, init?.signal ?? buyer.signal);
    }) as typeof fetch;
    let result: DelegatedPaymentResult | undefined;
    try {
        result = await requestProduct(quote, async offer => {
            try {
                const {order, provider} = await authorize(buyer, quote, policy);
                attempt.prepared = order;
                return await provider(offer);
            } catch (e) {return stop(paymentError(e));}
        }, transport);
    } catch { /* Once submitted, every ambiguous outcome is recoverable, never retried. */ }
    if (!attempt.submitted) throw attempt.error ?? new PaymentError("offer");
    let order = attempt.submitted;
    let proof: Evidence | undefined;
    if (result?.transaction) {
        buyer.phase("verifying");
        proof = await verifyOrder(order, result.transaction).catch(() => null) ?? undefined;
        order = {...order, transaction: result.transaction, state: proof ? "settled" : "pending"};
        try {saveOrder(order);} catch { /* The earlier pending reference still allows recovery. */ }
    }
    return {order, proof, delivery: result && delivery(result, quote.listing)};
}

export async function purchase(quote: Quote, remaining: bigint, buyer: Buyer): Promise<PaymentOutcome> {
    const policy = purchasePolicy(quote, remaining);
    if (!navigator.locks) throw new PaymentError("storage");
    return navigator.locks.request(`mapae.market.${buyer.owner.toLowerCase()}`, {ifAvailable: true}, lock => {
        if (!lock) throw new PaymentError("pending");
        return payLocked(quote, policy, buyer);
    });
}
