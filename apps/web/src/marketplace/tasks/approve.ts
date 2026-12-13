import {decodeDelegations} from "@metamask/smart-accounts-kit/utils";
import {privateKeyToAccount, generatePrivateKey} from "viem/accounts";
import {activeWallet, PaymentError, prepareWallet, signRoot, type Buyer} from "../payment";
import {MarketError, marketRequest} from "../client";
import {parseBudget} from "../agent";
import {record} from "../checkout";
import {taskLeaf, taskRoot, typed, type Authorization} from "./authority";
import {eachCost, inHorizon, type Plan} from "./plan";

/** A browser-created agent is discarded immediately after it signs this item's finite schedule. */
async function approve(plan: Plan, buyer: Buyer, onItem: (index: number) => void) {
    const check = await marketRequest("/session", {owner: buyer.owner});
    if (!record(check) || check.owner !== buyer.owner.toLowerCase() || !inHorizon(plan, Date.now())) throw new PaymentError("changed");
    const {payer, balance} = await prepareWallet(buyer);
    if (plan.start <= Date.now() && balance < eachCost(plan.items) + parseBudget(plan.keep)!) throw new PaymentError("funds");
    const approvals: Authorization[] = [];
    for (const [index] of plan.items.entries()) {
        onItem(index);
        const signer = privateKeyToAccount(generatePrivateKey());
        const root = taskRoot(plan, index, payer, signer.address);
        const artifact = await signRoot(buyer, root, plan.start / 1000 - 2);
        const signed = decodeDelegations(artifact.permissionContext)[0]!;
        const leaves: Authorization["leaves"] = [];
        for (let run = 0; run < plan.runs; run++) {
            leaves.push(await signer.signTypedData(typed(taskLeaf(plan, index, run, signed))));
        }
        approvals.push({agent: signer.address, root: signed.signature, leaves});
    }
    await activeWallet(buyer);
    if (!inHorizon(plan, Date.now())) throw new PaymentError("changed");
    buyer.phase("sending");
    // Retry only registration under the original ID. A signed purchase is never resent.
    const register = () =>
        marketRequest("/tasks", {method: "POST", owner: buyer.owner, body: {action: "create", plan, approvals}, timeout: 65_000});
    const result = await register().catch(async (cause) => {
        if (!(cause instanceof MarketError) || cause.code !== "network") throw cause;
        await activeWallet(buyer);
        return register();
    });
    if (!record(result) || result.id !== plan.id) throw new PaymentError("network");
}

export async function approveTask(plan: Plan, buyer: Buyer, onItem: (index: number) => void) {
    if (!navigator.locks) throw new PaymentError("storage");
    await navigator.locks.request(`mapae.market.${buyer.owner.toLowerCase()}`, {ifAvailable: true}, (lock) => {
        if (!lock) throw new PaymentError("pending");
        return approve(plan, buyer, onItem);
    });
}
