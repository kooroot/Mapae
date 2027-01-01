import {readSettlementReceipts} from "@mapae/delegation/delegation-status";
import {fromTokenAmount, MOCK_USDC} from "@mapae/shared";
import {useQuery} from "@tanstack/react-query";
import {ArrowRightIcon, ArrowUpRightIcon, RefreshIcon, RevokeIcon} from "../brand/icons";
import {DetailsSummary} from "../components/DetailsSummary";
import {useMemo, useState, type ComponentProps} from "react";
import {isAddressEqual, type Address, type Hex} from "viem";
import {currentBudget, groupAgents, ownedGrants, readPortfolio} from "../lib/agent-portfolio";
import {deployment, publicClient} from "../lib/chain-client";
import {chain, explorerTxUrl, marketplaceUrl} from "../lib/config";
import {shortAddress} from "../lib/dial";
import {derivePayerAccount, type SessionGrant} from "../lib/grant";
import {localizeUrl} from "../lib/i18n";
import {useLocale} from "../lib/locale";
import {AgentGrantList} from "./AgentGrantList";
import {formatTimestamp, grantState} from "./display";
import {RevokeButton} from "./RevokeButton";
import "./agent-center.css";

type CenterProps = Omit<ComponentProps<typeof AgentGrantList>, "statuses" | "children"> & {
    owner?: Address;
    confirmed: Set<Hex>;
    onRevoked: (hash: Hex) => void;
};

export function AgentCenter({owner, grants: library, confirmed, onSelect, onRevoked, ...list}: CenterProps) {
    const grants = library ?? [];
    const {locale} = useLocale();
    const ko = locale === "ko";
    const [queue, setQueue] = useState<Hex[]>();
    const [activity, setActivity] = useState(false);
    const payer = useQuery({
        queryKey: ["studio-payer", chain.id, owner],
        queryFn: () => derivePayerAccount(owner!),
        enabled: !!owner && grants.length > 0,
        staleTime: Infinity,
    });
    const entries = useMemo(() => (payer.data ? ownedGrants(payer.data, grants) : new Map<Hex, never>()), [payer.data, grants]);
    const hashes = Array.from(entries.keys());
    const roots = Array.from(entries.values(), ({root}) => ({...root, signature: "0x" as const}));
    const summary = useQuery({
        queryKey: ["studio-portfolio", chain.id, owner, hashes],
        queryFn: ({signal}) => readPortfolio(roots, signal),
        enabled: hashes.length > 0,
        staleTime: 15_000,
        gcTime: 0,
        retry: 1,
    });
    const data = summary.data;
    const stats = groupAgents(data?.statuses ?? [], confirmed);
    const history = useQuery({
        queryKey: ["studio-receipts", chain.id, hashes, data?.block.toString()],
        queryFn: () =>
            readSettlementReceipts({
                publicClient,
                environment: deployment.environment,
                delegationHash: hashes,
                fromBlock: data!.block >= 49_999n ? data!.block - 49_999n : 0n,
                toBlock: data!.block,
            }),
        enabled: activity && !!data,
        retry: 1,
        staleTime: Infinity,
        gcTime: 0,
    });
    const receipts = history.data?.filter((r) => isAddressEqual(r.token, MOCK_USDC.address)).reverse();
    const incomplete = !!data && hashes.length !== data.statuses.length;
    const pending = queue?.filter((hash) => !confirmed.has(hash) && entries.has(hash));
    const next = pending?.[0];
    const target = next && entries.get(next);
    const tasks = localizeUrl(marketplaceUrl, locale) + "#tasks";
    const failure = payer.isError || summary.isError;
    // Reuse this exact read (including locally confirmed revocations) on the grant cards.
    // The map is render-local. No permission contexts or keys enter the query cache.
    const statuses = new Map<SessionGrant, NonNullable<typeof data>["statuses"][number]>();
    if (!failure) for (const group of stats.groups.values()) {
        for (const status of group.grants) {
            const entry = entries.get(status.delegationHash);
            if (entry) statuses.set(entry.grant, status);
        }
    }
    const panel = library && (
        <section className="studio-center" aria-label={ko ? "에이전트 센터" : "Agent center"}>
            <header>
                <strong>{ko ? "에이전트 센터" : "Agent center"}</strong>
                <a href={tasks} target="_blank" rel="noreferrer">
                    {ko ? "마켓 예약 작업 관리" : "Manage scheduled tasks"} <ArrowUpRightIcon size={15} />
                </a>
                {(!!hashes.length || failure) && (
                    <button
                        type="button"
                        disabled={summary.isFetching || payer.isFetching}
                        onClick={() => void (payer.isError ? payer.refetch() : summary.refetch())}
                    >
                        <RefreshIcon size={14} />
                        {ko ? "새로고침" : "Refresh"}
                    </button>
                )}
            </header>
            {!owner ? (
                <p>
                    {ko
                        ? "소유자 지갑을 연결하면 에이전트별 한도와 활동을 확인하고 여러 권한을 회수할 수 있어요."
                        : "Connect the owner wallet to review agent budgets, activity and revoke multiple grants."}
                </p>
            ) : failure ? (
                <p role="alert">{ko ? "체인 조회에 실패했습니다. 다시 시도하세요." : "Chain read failed. Please refresh."}</p>
            ) : grants.length === 0 || (payer.data && !hashes.length) ? (
                <p>
                    {ko
                        ? "이 지갑으로 만든 권한이 없습니다. 다른 기기에서 결제한 권한은 위에서 복구하세요."
                        : "No local grants for this owner. Recover settled grants from other devices above."}
                </p>
            ) : !data ? (
                <p role="status">{ko ? "체인에서 한도 확인 중…" : "Reading limits on chain…"}</p>
            ) : (
                <>
                    <dl>
                        <div>
                            <dt>{ko ? "에이전트 / 활성 권한" : "Agents / active grants"}</dt>
                            <dd>
                                {stats.groups.size} / {stats.active}
                            </dd>
                        </div>
                        <div>
                            <dt>{ko ? "현재 주기 사용액" : "Spent this period"}</dt>
                            <dd>
                                {fromTokenAmount(stats.spent)} <small>{MOCK_USDC.symbol}</small>
                            </dd>
                        </div>
                        <div>
                            <dt>{ko ? "남은 한도" : "Remaining limits"}</dt>
                            <dd>
                                {fromTokenAmount(stats.available)} <small>{MOCK_USDC.symbol}</small>
                            </dd>
                        </div>
                    </dl>
                    <p>
                        {ko
                            ? "이 지갑의 저장·복구된 활성 권한별 현재 주기 합계입니다. 총한도를 반영하며 계정 잔액은 별도입니다."
                            : "Totals use the current period of each active saved or recovered grant. Remaining limits include lifetime caps. Account balance is separate."}
                    </p>
                    {(incomplete || stats.excluded > 0) && (
                        <p role="alert">
                            {ko
                                ? "조회 실패 또는 지원하지 않는 권한은 합계에서 빠졌습니다."
                                : "Totals exclude missing reads and unsupported limits."}
                        </p>
                    )}
                    {[...stats.groups].map(([delegate, group]) => (
                        <details key={delegate}>
                            <DetailsSummary>
                                <span>
                                    {entries.get(group.grants[0]!.delegationHash)?.grant.name} · {shortAddress(delegate)}
                                </span>
                                <span>
                                    {ko ? "사용" : "Spent"} {fromTokenAmount(group.spent)} · {ko ? "남음" : "Left"}{" "}
                                    {fromTokenAmount(group.available)} {MOCK_USDC.symbol}
                                </span>
                            </DetailsSummary>
                            {group.grants.map((status) => {
                                const hash = status.delegationHash;
                                const entry = entries.get(hash);
                                if (!entry) return null;
                                const budget = currentBudget(status);
                                const state = grantState(status, locale);
                                return (
                                    <button className="studio-center-row" type="button" key={hash} onClick={() => onSelect(entry.grant)}>
                                        <span>
                                            {state} · {entry.grant.name} · {shortAddress(hash)}
                                        </span>
                                        {budget && (
                                            <span>
                                                {ko ? "주기 사용 / 한도" : "Period spent / cap"} {fromTokenAmount(budget.spent)} /{" "}
                                                {fromTokenAmount(budget.cap)} {MOCK_USDC.symbol} <ArrowRightIcon size={15} aria-hidden="true" />
                                            </span>
                                        )}
                                    </button>
                                );
                            })}
                        </details>
                    ))}
                    <footer>
                        <button type="button" aria-expanded={activity} onClick={() => setActivity(!activity)}>
                            {ko ? "전체 결제 내역 · 최근 5만 블록" : "All payments · last 50k blocks"}
                        </button>
                        {!queue && (
                            <button
                                type="button"
                                className="studio-center-revoke"
                                disabled={incomplete || !stats.revocable.length || summary.isFetching}
                                onClick={() => setQueue(stats.revocable)}
                            >
                                <RevokeIcon size={15} />
                                {ko ? "전체 권한 회수" : "Revoke all"} ({stats.revocable.length})
                            </button>
                        )}
                    </footer>
                    {queue && (
                        <div className="studio-center-review">
                            {next && target ? (
                                <>
                                    <strong>
                                        {ko ? "회수할 권한" : "Revoke grant"} {queue.length - pending!.length + 1} / {queue.length} ·{" "}
                                        {target.grant.name} · {shortAddress(next)}
                                    </strong>
                                    <p>
                                        {ko
                                            ? "이 목록의 활성·시작 예정 권한을 하나씩 서명해 회수합니다. 완료된 회수는 되돌릴 수 없습니다."
                                            : "Review and sign each active or upcoming grant in this list. Confirmed revocations are permanent."}
                                    </p>
                                    <RevokeButton
                                        key={next}
                                        delegation={target.root}
                                        permissionContext={target.grant.artifact.permissionContext}
                                        revoked={false}
                                        onRevoked={() => onRevoked(next)}
                                    />
                                </>
                            ) : (
                                <p role="status">{ko ? "목록에 남은 회수 대상이 없습니다." : "No grants left in this review."}</p>
                            )}
                            <button type="button" onClick={() => setQueue(undefined)}>
                                {ko ? "검토 닫기" : "Close review"}
                            </button>
                        </div>
                    )}
                    {activity && (
                        <div className="studio-center-activity">
                            {history.isError ? (
                                <button type="button" onClick={() => void history.refetch()}>
                                    {ko ? "조회 실패 · 다시 시도" : "Read failed · Retry"}
                                </button>
                            ) : !receipts ? (
                                <p role="status">{ko ? "결제 내역 조회 중…" : "Reading payments…"}</p>
                            ) : receipts.length === 0 ? (
                                <p>{ko ? "이 구간에 결제 내역이 없습니다." : "No payments in this window."}</p>
                            ) : (
                                receipts.map((r, index) => (
                                    <a
                                        className="studio-center-row"
                                        key={index}
                                        href={explorerTxUrl(r.transactionHash)}
                                        target="_blank"
                                        rel="noreferrer"
                                    >
                                        <span>
                                            {entries.get(r.delegationHash)?.grant.name} ·{" "}
                                            {formatTimestamp(r.transferTimestamp, locale)}
                                        </span>
                                        <span>
                                            {r.amount === undefined ? (ko ? "주기 누계 " : "Period total ") : ""}
                                            {fromTokenAmount(r.amount ?? r.transferredInCurrentPeriod)} {MOCK_USDC.symbol} <ArrowUpRightIcon size={15} aria-hidden="true" />
                                        </span>
                                    </a>
                                ))
                            )}
                        </div>
                    )}
                </>
            )}
        </section>
    );
    return <AgentGrantList {...list} owner={owner} grants={library} onSelect={onSelect} statuses={statuses}>{panel}</AgentGrantList>;
}
