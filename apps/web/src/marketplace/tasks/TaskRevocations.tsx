import {DetailsSummary} from "../../components/DetailsSummary";
import {isDelegationRevoked} from "@mapae/delegation/revocation";
import {hashDelegation} from "@metamask/smart-accounts-kit/utils";
import {useQuery} from "@tanstack/react-query";
import {useState} from "react";
import {type Address} from "viem";
import {RevokeButton} from "../../dapp/RevokeButton";
import {deployment, publicClient} from "../../lib/chain-client";
import {shortAddress} from "../../lib/dial";
import {useLocale} from "../../lib/locale";
import {record} from "../checkout";
import {marketRequest} from "../client";
import {taskRoot} from "./authority";
import type {Task} from "./model";

type Props = {task: Task; owner: Address};

function Grant({task, owner, index}: Props & {index: number}) {
    const ko = useLocale().locale === "ko";
    const {plan, payer} = task;
    const agent = task.steps[index]!.agent;
    const root = taskRoot(plan, index, payer, agent);
    const hash = hashDelegation(root);
    const [confirmed, setConfirmed] = useState(false);
    const check = useQuery({
        queryKey: ["market-revoked", hash],
        enabled: !confirmed,
        retry: 1,
        queryFn: () => isDelegationRevoked({publicClient, delegationManager: deployment.environment.DelegationManager, delegation: root}),
    });
    return (
        <div className="mk-task-line">
            <strong>
                {index + 1}. {plan.items[index]!.listing.name}
            </strong>
            <p>
                {ko ? "에이전트" : "Agent"} <code>{shortAddress(agent)}</code> · {ko ? "권한" : "Grant"}{" "}
                <code title={hash}>{shortAddress(hash)}</code>
            </p>
            {confirmed || check.data ? (
                <p role="status" className="mk-success">
                    {ko ? "체인에서 회수됨" : "Revoked on chain"}
                </p>
            ) : check.isError ? (
                <button type="button" className="mk-retry" onClick={() => void check.refetch()}>
                    {ko ? "권한 다시 확인" : "Check again"}
                </button>
            ) : check.isPending ? (
                <p role="status">{ko ? "권한 확인 중…" : "Checking grant…"}</p>
            ) : (
                <RevokeButton
                    delegation={root}
                    revoked={false}
                    onRevoked={() => setConfirmed(true)}
                    submit={async ({nonce, signature}) => {
                        const response = await marketRequest("/tasks", {
                            owner,
                            method: "POST",
                            timeout: 155_000,
                            body: {action: "revoke", id: plan.id, index, nonce: nonce.toString(), signature},
                        });
                        if (!record(response) || response.success !== true)
                            throw new Error(ko ? "체인에서 다시 확인하세요." : "Check the on-chain state again.");
                        return {transaction: typeof response.transaction === "string" ? response.transaction : undefined};
                    }}
                />
            )}
        </div>
    );
}

/** Cancellation deletes every unsent permission. The owner may also invalidate the roots on chain. */
export function TaskRevocations({task, owner}: Props) {
    const ko = useLocale().locale === "ko";
    const [open, toggle] = useState(false);
    return (
        <details className="mk-steps mk-task-revoke" onToggle={(e) => toggle(e.currentTarget.open)}>
            <DetailsSummary>{ko ? "체인에서도 결제 권한 회수" : "Revoke permissions on chain"}</DetailsSummary>
            <p>
                {ko
                    ? "남은 예약 결제는 취소됐습니다. 체인에서도 권한을 영구히 없애려면 각 상품에 대해 소유자 지갑으로 서명하세요. 이미 전송된 결제는 정산될 수 있습니다."
                    : "Future charges are cancelled. To permanently revoke each grant on chain, sign with the owner wallet. A payment already submitted may still settle."}
            </p>
            {open && task.plan.items.map((_, index) => <Grant key={index} index={index} task={task} owner={owner} />)}
        </details>
    );
}
