import {createOpenDelegation, ScopeType, type Delegation} from "@metamask/smart-accounts-kit";
import {createCaveatBuilder, encodeDelegations} from "@metamask/smart-accounts-kit/utils";
import {isCanonicalSignature, ownerPayerAccount} from "@mapae/delegation/account-bootstrap";
import {preparePeriodDelegation, withDelegationSignature} from "@mapae/delegation/policy";
import {buildRootDelegationTypedData} from "@mapae/delegation/signing";
import {MOCK_USDC, toTokenAmount} from "@mapae/shared";
import {parseListingAddress} from "@mapae/shared/marketplace";
import {concatHex, getAddress, keccak256, pad, recoverTypedDataAddress, toHex, type Address, type Hex} from "viem";
import {deployment} from "../../lib/chain-client";
import {record} from "../checkout";
import {due, ends, WINDOW, type Plan} from "./plan";

const {environment} = deployment;
export type Authorization = {agent: Address; root: Hex; leaves: Hex[]};
export type Permit = {delegator: Address; delegationManager: Address; permissionContext: Hex};
export const typed = (d: Delegation) => buildRootDelegationTypedData(environment.DelegationManager, d);
export const fingerprint = (plan: Plan) => keccak256(toHex(JSON.stringify(plan)));

/** One vendor-bound root per item. Each off-chain condition, payload and slot is committed by its salt. */
export function taskRoot(plan: Plan, index: number, payer: Address, agent: Address) {
    const {listing} = plan.items[index]!;
    const amount = toTokenAmount(listing.price);
    const startDate = Math.floor(plan.start / 1000) - 2;
    return preparePeriodDelegation({
        environment,
        delegator: payer,
        delegate: agent,
        startDate,
        salt: keccak256(concatHex([fingerprint(plan), toHex(index, {size: 32})])),
        policy: {
            role: "vendor-agent",
            token: MOCK_USDC.address,
            recipient: listing.payTo,
            periodAmount: amount,
            periodDurationSeconds: 60,
            lifetimeTotalAmount: amount * BigInt(plan.runs),
            expiresAfterSeconds: ends(plan) / 1000 - startDate,
        },
    });
}

/** A fresh, exact transfer per slot. A stolen leaf cannot be moved earlier or repurposed for a smaller transfer. */
export function taskLeaf(plan: Plan, index: number, run: number, root: Delegation) {
    const {listing} = plan.items[index]!;
    const amount = toTokenAmount(listing.price);
    const at = due(plan, run) / 1000;
    const caveats = createCaveatBuilder(environment)
        .addCaveat("timestamp", {afterThreshold: at - 1, beforeThreshold: at + WINDOW / 1000})
        .addCaveat("redeemer", {redeemers: plan.facilitators})
        .addCaveat("allowedCalldata", {startIndex: 4, value: concatHex([pad(listing.payTo, {size: 32}), toHex(amount, {size: 32})])});
    return createOpenDelegation({
        environment,
        from: root.delegate,
        parentDelegation: root,
        caveats,
        salt: keccak256(concatHex([fingerprint(plan), toHex(index, {size: 32}), toHex(run, {size: 32})])),
        scope: {type: ScopeType.Erc20TransferAmount, tokenAddress: MOCK_USDC.address, maxAmount: amount},
    });
}

export const walletSignature = (value: unknown): value is Hex =>
    typeof value === "string" && /^0x[\da-f]{130}$/i.test(value) && isCanonicalSignature(value as Hex);
async function checkSigner(unsigned: Delegation, signature: unknown, signer: Address): Promise<Delegation> {
    if (!walletSignature(signature) || (await recoverTypedDataAddress({...typed(unsigned), signature})) !== getAddress(signer))
        throw new Error("bad_approval");
    return withDelegationSignature(unsigned, signature);
}

/** The Worker accepts only fixed-width signatures, never a browser-supplied caveat chain or an agent key. */
export async function validateApprovals(plan: Plan, owner: Address, raw: unknown) {
    if (!Array.isArray(raw) || raw.length !== plan.items.length) throw new Error("bad_approval");
    const {address: payer} = await ownerPayerAccount(environment, owner);
    const permits: Permit[] = [],
        agents: Address[] = [];
    for (const [i, approval] of raw.entries()) {
        if (!record(approval) || Object.keys(approval).length !== 3 || !Array.isArray(approval.leaves) || approval.leaves.length !== plan.runs)
            throw new Error("bad_approval");
        const agent = parseListingAddress(approval.agent);
        if (!agent || agents.includes(agent) || agent === getAddress(owner) || agent === payer) throw new Error("bad_approval");
        agents.push(agent);
        const root = await checkSigner(taskRoot(plan, i, payer, agent), approval.root, owner);
        for (let run = 0; run < plan.runs; run++) {
            const leaf = await checkSigner(taskLeaf(plan, i, run, root), approval.leaves[run], agent);
            permits[run * plan.items.length + i] = {
                delegator: payer,
                delegationManager: environment.DelegationManager,
                permissionContext: encodeDelegations([leaf, root]),
            };
        }
    }
    return {payer, permits, agents};
}
