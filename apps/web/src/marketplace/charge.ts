import {payForDelegatedResource, type DelegatedLeafProvider} from "@mapae/delegation/payment-client";
import {toTokenAmount} from "@mapae/shared";
import {getAddress} from "viem";
import {deployment} from "../lib/chain-client";
import {RESOURCE_BYTES, type Quote} from "./checkout";

/** The seller never receives a delegation before a live offer, explicit consent and an exact price check. */
export function requestProduct(quote: Quote, provider: DelegatedLeafProvider, transport: typeof fetch) {
    const {listing, facilitators} = quote;
    const price = toTokenAmount(listing.price);
    return payForDelegatedResource(new URL(listing.url), {
        delegationManager: deployment.environment.DelegationManager,
        trustedFacilitators: facilitators,
        expected: {payTo: listing.payTo, maxAmount: price},
        maxResourceBytes: RESOURCE_BYTES,
        timeoutMs: 65_000,
        preflight: async (offer) =>
            BigInt(offer.amount) === price && getAddress(offer.payTo) === listing.payTo
                ? {ok: true}
                : {ok: false, code: "SPEND_POLICY_REFUSED", detail: "listing changed"},
        provider,
        fetchImpl: transport,
    });
}
