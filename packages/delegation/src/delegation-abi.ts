import {IDelegationManager} from "@metamask/delegation-abis";
import {decodeAbiParameters, encodeAbiParameters, getAbiItem, type Hex} from "viem";

/**
 * The delegation the `DelegationManager` publishes when a payment settles.
 *
 * Emitted once per link, so a single payment writes both the leaf and the root, and the
 * struct is complete — delegate, delegator, authority, caveats, salt *and signature*. That
 * completeness is what makes recovery possible rather than approximate: `permissionContext`
 * is nothing but the ABI encoding of this same tuple array, so a context rebuilt from these
 * logs is byte-identical to the one the browser lost.
 */
export const REDEEMED_DELEGATION_EVENT = getAbiItem({abi: IDelegationManager, name: "RedeemedDelegation"});

/** `DelegationManager.ROOT_AUTHORITY` — the sentinel marking a link as a root. */
export const ROOT_AUTHORITY: Hex = `0x${"f".repeat(64)}`;

// The sponsor takes an ABI-encoded array of the exact tuples emitted by the manager.
// The edge can validate this envelope without loading the signing SDK or a wallet.
const CHAIN = [{...REDEEMED_DELEGATION_EVENT.inputs[2], type: "tuple[]"}] as const;

export function isSignedRootContext(context: Hex): boolean {
    try {
        const [chain] = decodeAbiParameters(CHAIN, context);
        return chain.length === 1 && chain[0]!.signature.length === 132 && chain[0]!.authority === ROOT_AUTHORITY &&
            encodeAbiParameters(CHAIN, [chain]) === context.toLowerCase();
    } catch {return false;}
}
