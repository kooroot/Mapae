import {expect, test} from "bun:test";
import {MOCK_USDC} from "@mapae/shared";
import {encodeDelegations} from "@metamask/smart-accounts-kit/utils";
import {getAddress, toHex, type Address} from "viem";
import type {DelegationStatus} from "@mapae/delegation/delegation-status";
import type {SessionGrant} from "./grant";
import {currentBudget, groupAgents, ownedGrants} from "./agent-portfolio";

const owner = getAddress(toHex(12, {size: 20})),
    delegate = getAddress(toHex(20, {size: 20}));
function status(id: number, params: Partial<DelegationStatus> = {}): DelegationStatus {
    return {
        delegator: owner,
        delegate,
        delegationHash: toHex(id, {size: 32}),
        currentPeriod: 1n,
        limit: {token: MOCK_USDC.address, periodAmount: 100n, startDate: 1n, periodDuration: 60n},
        remaining: 70n,
        revoked: false,
        expired: false,
        notYetActive: false,
        ...params,
    };
}

test("only active permissions count, actual spend and lifetime headroom stay distinct", () => {
    const statuses = [
        status(1),
        status(2, {lifetimeTotal: {token: MOCK_USDC.address, maxAmount: 200n}, lifetimeRemaining: 2n}),
        status(3, {revoked: true}),
        status(4, {expired: true}),
        status(5, {notYetActive: true}),
        status(6, {delegate: owner}),
    ];
    const totals = groupAgents(statuses, new Set([statuses[5]!.delegationHash]));
    expect(totals).toMatchObject({active: 2, spent: 60n, available: 72n, excluded: 0});
    expect(totals.groups.size).toBe(2);
    expect(totals.groups.get(delegate)?.grants.length).toBe(5);
    expect(totals.revocable).toEqual([statuses[0]!.delegationHash, statuses[1]!.delegationHash, statuses[4]!.delegationHash]);
    expect(currentBudget(status(7, {currentPeriod: 0n, remaining: 0n}))?.spent).toBe(0n);
});

test("an unknown cap or token never inflates the mUSDC budget", () => {
    const other = status(8, {limit: {...status(8).limit!, token: owner}});
    const summary = groupAgents([other, status(9, {remaining: undefined})], new Set());
    expect(summary).toMatchObject({active: 2, excluded: 2, available: 0n, spent: 0n});
    expect(summary.revocable).toHaveLength(2);
});

test("chains with the same root count once and only the derived payer appears", () => {
    const item = (delegator: Address) => ({
        delegator,
        delegate,
        caveats: [],
        signature: "0x" as const,
        salt: toHex(1, {size: 32}),
        authority: toHex(0, {size: 32}),
    });
    const grant = (...items: ReturnType<typeof item>[]) => ({artifact: {permissionContext: encodeDelegations(items)}}) as SessionGrant;
    const unique = ownedGrants(owner, [grant(item(owner)), grant(item(delegate), item(owner)), grant(item(delegate))]);
    expect(unique.size).toBe(1);
    expect(Array.from(unique.values())[0]!.root.delegator.toLowerCase()).toBe(owner.toLowerCase());
});
