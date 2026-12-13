import {readDelegationStatus, type DelegationStatus} from "@mapae/delegation/delegation-status";
import {MOCK_USDC} from "@mapae/shared";
import type {Delegation} from "@metamask/smart-accounts-kit";
import {hashDelegation} from "@metamask/smart-accounts-kit/utils";
import {getAddress, isAddressEqual, type Address, type Hex} from "viem";
import {deployment, publicClient} from "./chain-client";
import {parsePermissionContext} from "./permission";
import type {SessionGrant} from "./grant";

/** The query cache receives only unsigned public terms. Never cache a grant, its context or its key. */
export function ownedGrants(payer: Address, grants: SessionGrant[]) {
    const roots = new Map<Hex, {grant: SessionGrant; root: Delegation}>();
    for (const grant of grants) {
        const parsed = parsePermissionContext(grant.artifact.permissionContext);
        if (parsed.kind !== "ok" || !isAddressEqual(getAddress(parsed.root.delegator), payer)) continue;
        const hash = hashDelegation(parsed.root);
        if (!roots.has(hash)) roots.set(hash, {grant, root: parsed.root});
    }
    return roots;
}

export async function readPortfolio(roots: Delegation[], signal: AbortSignal) {
    const head = await publicClient.getBlock();
    const statuses: DelegationStatus[] = [];
    for (let i = 0; i < roots.length; i += 3) {
        signal.throwIfAborted();
        const reads = await Promise.allSettled(
            roots
                .slice(i, i + 3)
                .map((delegation) =>
                    readDelegationStatus({publicClient, environment: deployment.environment, delegation, now: head.timestamp}),
                ),
        );
        for (const read of reads) if (read.status === "fulfilled") statuses.push(read.value);
    }
    return {statuses, block: head.number};
}

/** Period usage stays separate from an additional lifetime constraint and the shared wallet balance. */
export function currentBudget(status: DelegationStatus) {
    const {limit, lifetimeTotal, lifetimeRemaining} = status;
    if (!limit || !isAddressEqual(limit.token, MOCK_USDC.address)) return;
    if (lifetimeTotal && (!isAddressEqual(lifetimeTotal.token, limit.token) || lifetimeRemaining === undefined)) return;
    const remaining = status.currentPeriod === 0n ? limit.periodAmount : status.remaining;
    if (remaining === undefined || remaining > limit.periodAmount) return;
    const available = lifetimeRemaining !== undefined && lifetimeRemaining < remaining ? lifetimeRemaining : remaining;
    return {cap: limit.periodAmount, remaining, spent: limit.periodAmount - remaining, available};
}

export function groupAgents(statuses: DelegationStatus[], confirmed: Set<Hex>) {
    const groups = new Map<Address, {grants: DelegationStatus[]; spent: bigint; available: bigint; active: number}>();
    const revocable: Hex[] = [];
    let spent = 0n,
        available = 0n,
        active = 0,
        excluded = 0;
    for (const record of statuses) {
        const status = confirmed.has(record.delegationHash) ? {...record, revoked: true} : record;
        const key = getAddress(status.delegate);
        const group = groups.get(key) ?? {grants: [], spent: 0n, available: 0n, active: 0};
        groups.set(key, group);
        group.grants.push(status);
        if (status.revoked || status.expired) continue;
        revocable.push(status.delegationHash);
        if (status.notYetActive || status.currentPeriod === 0n) continue;
        active++;
        group.active++;
        const budget = currentBudget(status);
        if (!budget) {
            excluded++;
            continue;
        }
        group.spent += budget.spent;
        group.available += budget.available;
        spent += budget.spent;
        available += budget.available;
    }
    return {groups, revocable, active, spent, available, excluded};
}
