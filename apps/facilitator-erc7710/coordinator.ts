/**
 * Settlement as the routes call it: what `/verify` and `/settle` ask of the chain, and which
 * limit each answers to. `index.ts` cannot be imported by a test, so the wiring of those
 * limits is here, over a transport a test can fake.
 */
import {isBroadcastRefusal, postSigned, type Erc7710SettleResponse, type ValidatedDelegatedPayment} from "@mapae/delegation";
import {MOCK_USDC, giwaSepolia, redactForLog} from "@mapae/shared";
import type {MapaeStore, SettlementEventInput} from "@mapae/store";
import {
    TransactionReceiptNotFoundError,
    createPublicClient,
    createWalletClient,
    publicActions,
    type Address,
    type PrivateKeyAccount,
    type Transport,
} from "viem";
import {
    CallerGasShare,
    InFlightLimit,
    SettlementBroadcastRefused,
    beforeBroadcast,
    describeFailure,
    limitRejection,
    type Caller,
} from "./guards.js";
import type {RelayerLimits} from "./limits.js";
import {SettlementRecovery} from "./recovery.js";
import {encodeRedemption, estimateRedemption, simulateRedemption, type RedemptionCall} from "./redemption.js";
import {receiptFailure, settlementResponse, transferFailure, verifyKnownSettlement} from "./settlement.js";

// Simulations /verify may have running or waiting at once, in all and for one address. Each
// is work on the RPC that the caller chose and pays nothing for.
export const VERIFY_IN_FLIGHT = 24;
export const VERIFY_IN_FLIGHT_PER_ADDRESS = 8;
// A claim left open this long is no longer some settle call's to finish: the receipt wait
// is 25 s and a seller's own call gives up at 35 s.
const SETTLEMENT_STALE_MS = 90_000;

/** Requests on one client run one after another, so work that must not wait for other work has its own. */
export function createSettlementClients(relayer: PrivateKeyAccount, transport: () => Transport) {
    return {
        read: createPublicClient({chain: giwaSepolia, transport: transport()}),
        redeem: createWalletClient({account: relayer, chain: giwaSepolia, transport: transport()}).extend(publicActions),
        // On a shared queue a line of verifications would stand in front of every settlement.
        verify: createPublicClient({chain: giwaSepolia, transport: transport()}),
        broadcast: createWalletClient({account: relayer, chain: giwaSepolia, transport: transport()}),
    };
}

export interface CoordinatorConfig {
    store: Pick<MapaeStore, "settlements" | "ledger">;
    relayer: Address;
    manager: Address;
    limits: RelayerLimits;
    maxRedemptionGas: bigint;
    receiptTimeoutMs: number;
    clients: ReturnType<typeof createSettlementClients>;
    relayerBalance: () => Promise<bigint>;
}

/** Owns the signer: one per process. */
export class SettlementCoordinator {
    readonly #recovery: SettlementRecovery;
    readonly #verifying = new InFlightLimit(VERIFY_IN_FLIGHT, VERIFY_IN_FLIGHT_PER_ADDRESS);

    constructor(private readonly config: CoordinatorConfig) {
        const {store, relayer, limits} = config;
        this.#recovery = new SettlementRecovery(store.settlements, relayer, giwaSepolia.id,
            {total: limits.dailyWei, payer: limits.payerDailyWei, open: limits.open}, Date.now, new CallerGasShare(limits.ipDailyWei));
    }

    /** Pre-broadcast refusals are best-effort diagnostics; terminal accounting is atomic in the journal. */
    #recordRejection(event: SettlementEventInput): void {
        try {this.config.store.ledger.record(event);}
        catch (error) {console.error(`[ledger] rejection not recorded — ${redactForLog(error)}`);}
    }

    #redemption(payment: ValidatedDelegatedPayment): RedemptionCall {
        return {from: this.config.relayer, to: this.config.manager, data: encodeRedemption(payment), gas: this.config.maxRedemptionGas};
    }

    /**
     * Simulate the redemption against live state. Nothing in here can broadcast and nothing
     * is priced: `/settle` prices, right before it reserves. A throw charged nobody and is a
     * genuine rejection, on `/settle` too, with one exception: the RPC failing to answer, or
     * erring itself, is no verdict, and `beforeBroadcast` raises it as
     * `RpcUnreachableBeforeBroadcast` — answered not-ready, recorded nowhere.
     */
    async simulate(payment: ValidatedDelegatedPayment, caller: Caller): Promise<void> {
        // A retry resolves the original transaction in /settle. Re-simulation would
        // reject an already consumed or expired leaf before its receipt can be recovered
        // — unless the row already says the attempt failed on chain, which is a verdict.
        const known = this.#recovery.known(payment.paymentIntentId);
        if (known) return verifyKnownSettlement(known);
        const call = this.#redemption(payment);
        try {
            await this.#verifying.run(caller.address, () =>
                beforeBroadcast(() => simulateRedemption(this.config.clients.verify, call, payment)));
        } catch (error) {
            // A seller verifies before it settles, so a payment the delegation's limits
            // refuse stops here and `/settle` never sees it. This row is the only trace
            // that a limit held. Nothing else `/verify` refuses is recorded: the ledger
            // is a record of settlements, and this is the one verdict it would otherwise
            // have no way to count.
            const limit = limitRejection(error);
            if (limit) this.#recordRejection({kind: "verify", payer: payment.payer, payTo: payment.paymentRequirements.payTo,
                amountBase: payment.amount, at: Date.now(), outcome: "rejected", errorCode: limit});
            throw error;
        }
    }

    async settle(payment: ValidatedDelegatedPayment, caller: Caller): Promise<Erc7710SettleResponse> {
        const {relayer, clients: {read, redeem, broadcast}} = this.config;
        try {
            const {record, replayed} = await this.#recovery.settle({paymentIntentId: payment.paymentIntentId,
                payer: payment.payer, payTo: payment.paymentRequirements.payTo, amountBase: payment.amount}, {
                pendingNonce: () => beforeBroadcast(() => read.getTransactionCount({address: relayer, blockTag: "pending"})),
                prepare: async (nonce) => {
                    const call = this.#redemption(payment);
                    const gas = await beforeBroadcast(async () => {
                        await simulateRedemption(redeem, call, payment);
                        return estimateRedemption(redeem, call);
                    });
                    const fees = await beforeBroadcast(() => read.estimateFeesPerGas());
                    // A relayer that cannot cover the envelope is refused by the node after
                    // the nonce is claimed. Seeing it here costs nothing; a balance that
                    // could not be read decides nothing, and the node's own refusal is
                    // still handled below.
                    const balance = await this.config.relayerBalance().catch(() => undefined);
                    if (balance !== undefined && balance < gas * fees.maxFeePerGas) throw new SettlementBroadcastRefused();
                    // Signing is a step on the node too: viem reads the chain id before it signs.
                    return beforeBroadcast(() => this.#sign(payment, {nonce, gas, ...fees}));
                },
                restore: (envelope) => this.#sign(payment, envelope),
                receipt: async (hash) => {
                    try {return await read.getTransactionReceipt({hash});}
                    catch (error) {if (error instanceof TransactionReceiptNotFoundError) return null; throw error;}
                },
                send: (serializedTransaction) => postSigned(() => broadcast.sendRawTransaction({serializedTransaction})),
                refused: isBroadcastRefusal,
                // A wait that gives up is the recovery's to classify: the claim is durable
                // and the hash is known, so it surfaces as `SettlementPending`, never as a
                // rejection that would assert the payer was not charged.
                wait: (hash) => read.waitForTransactionReceipt({hash, confirmations: 1, timeout: this.config.receiptTimeoutMs}),
                failure: (receipt) => receiptFailure(receipt, payment),
            }, caller);
            return settlementResponse(record, replayed);
        } catch (error) {
            const failure = describeFailure(error, "settle");
            if (failure.outcome === "rejected") this.#recordRejection({kind: "settle", payer: payment.payer,
                payTo: payment.paymentRequirements.payTo, amountBase: payment.amount, at: Date.now(),
                outcome: "rejected", errorCode: limitRejection(error) ?? failure.errorCode});
            throw error;
        }
    }

    /** See `SettlementRecovery.sweep`. Never throws: an unread chain is tried again next time. */
    async sweep(): Promise<void> {
        const {relayer, clients: {read, redeem}} = this.config;
        try {
            const swept = await this.#recovery.sweep({
                pendingNonce: () => read.getTransactionCount({address: relayer, blockTag: "pending"}),
                receipt: async (hash) => {
                    try {return await read.getTransactionReceipt({hash});}
                    catch (error) {if (error instanceof TransactionReceiptNotFoundError) return null; throw error;}
                },
                failure: (receipt, record) => transferFailure(receipt, {asset: MOCK_USDC.address, payer: record.payer,
                    payTo: record.payTo, amount: record.amountBase}),
                // Fees are the claim's own, doubled: a pure function of the row, so the hash
                // can be recomputed on any later pass, and enough to replace the claim's
                // transaction where a node does hold it. Signing is RFC 6979 deterministic.
                filler: (envelope) => redeem.signTransaction({to: relayer, value: 0n, type: "eip1559",
                    chainId: giwaSepolia.id, nonce: envelope.nonce, gas: 21_000n, maxFeePerGas: envelope.maxFeePerGas * 2n,
                    maxPriorityFeePerGas: envelope.maxPriorityFeePerGas * 2n}),
                // A filler the node will not take is tried again next pass; nothing depends on this send.
                send: async (serializedTransaction) => {
                    try {await redeem.sendRawTransaction({serializedTransaction}); return true;}
                    catch (error) {console.error(`[sweep] filler not accepted — ${redactForLog(error)}`); return false;}
                },
            }, SETTLEMENT_STALE_MS);
            if (swept.finished + swept.released + swept.filled > 0) {
                console.log(`[sweep] finished ${swept.finished}, released ${swept.released}, filled ${swept.filled}`);
            }
        } catch (error) {
            console.error(`[sweep] open settlements not resolved — ${redactForLog(error)}`);
        }
    }

    async #sign(payment: ValidatedDelegatedPayment, envelope: {nonce: number; gas: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint}) {
        return this.config.clients.redeem.signTransaction({to: this.config.manager, data: encodeRedemption(payment), type: "eip1559", chainId: giwaSepolia.id,
            nonce: envelope.nonce, gas: envelope.gas, maxFeePerGas: envelope.maxFeePerGas,
            maxPriorityFeePerGas: envelope.maxPriorityFeePerGas});
    }
}
