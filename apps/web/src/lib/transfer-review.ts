import {decodeTransferAmountTerms, findCaveatTerms, summarizePermissionTerms} from "@mapae/delegation/delegation-status";
import {preparePeriodDelegation} from "@mapae/delegation/policy";
import {buildRootDelegationTypedData, type RootDelegationTypedData} from "@mapae/delegation/signing";
import {MOCK_USDC, fromTokenAmount} from "@mapae/shared";
import type {Delegation} from "@metamask/smart-accounts-kit";
import {getAddress, hashTypedData, toHex, type Address, type TypedDataDefinition} from "viem";
import {deployment} from "./chain-client";

export interface TransferReview {recipient: Address; total: string; expires: number}

/** Show terms only if rebuilding this bounded, recipient-pinned policy reproduces the exact digest about to be signed. */
export function transferReview(typed: TypedDataDefinition): TransferReview | undefined {
    if (typed.primaryType !== "Delegation") return;
    try {
        const {environment} = deployment;
        const link = (typed as RootDelegationTypedData).message as unknown as Delegation;
        const {limit, validity, recipient} = summarizePermissionTerms([link], environment);
        const enforcer = environment.caveatEnforcers.ERC20TransferAmountEnforcer;
        const terms = enforcer && findCaveatTerms(link, getAddress(enforcer));
        if (!terms || !limit || !validity || !recipient || validity.notAfter > 8_640_000_000_000n) return;
        const {token, maxAmount} = decodeTransferAmountTerms(terms);
        if (token !== MOCK_USDC.address || limit.token !== token) return;
        const expected = preparePeriodDelegation({
            environment, delegator: link.delegator, delegate: link.delegate, salt: toHex(BigInt(link.salt)),
            startDate: Number(validity.notBefore), policy: {
                role: "vendor-agent", token, recipient, periodAmount: limit.periodAmount, lifetimeTotalAmount: maxAmount,
                periodDurationSeconds: Number(limit.periodDuration), expiresAfterSeconds: Number(validity.notAfter - validity.notBefore),
            },
        });
        const canonical = buildRootDelegationTypedData(environment.DelegationManager, expected);
        if (hashTypedData(typed) !== hashTypedData(canonical)) return;
        return {recipient, total: fromTokenAmount(maxAmount), expires: Number(validity.notAfter)};
    } catch {return;}
}
