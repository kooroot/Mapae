import {DetailsSummary} from "../../components/DetailsSummary";
import type {OutputTerms} from "@mapae/shared/delivery";
import {useQuery} from "@tanstack/react-query";
import {useState} from "react";
import type {Address} from "viem";
import {useLocale} from "../../lib/locale";
import {marketRequest} from "../client";
import {observation, type OrderObservation} from "./model";
import {reason} from "./copy";
import "./orders.css";

export const proofLabel = {
    matched: ["정산 확인", "Settlement verified"],
    unavailable: ["네트워크 조회 불가", "Network unavailable"],
    mismatch: ["정산 기록 불일치", "Settlement mismatch"],
    ambiguous: ["여러 전송 발견", "Multiple transfers found"],
    unconfirmed: ["정산 확정 대기", "Awaiting confirmation"],
};

const storage = {
    full: ["본문 전체", "Full response"],
    partial: ["일부 응답 · 원문 없음", "Partial response · no full copy"],
    unreadable: ["저장본 열기 실패", "Cannot open saved copy"],
    unknown: ["확인 대기", "Not checked"],
    none: ["원문 없음", "No saved text"],
};

export function Terms({terms}: {terms: Partial<OutputTerms>}) {
    const ko = useLocale().locale === "ko";
    if (!terms.required?.length) return null;
    const {timing} = terms;
    return (
        <p className="mkt-quiet mk-order-terms">
            {ko ? "결과 필수 항목" : "Required result fields"} · <bdi>{terms.required.join(", ")}</bdi>
            {timing && (
                <span>
                    <bdi>{timing.field}</bdi> ·{" "}
                    {ko ? "정산 시각 전후 " + timing.minutes + "분 이내" : "within " + timing.minutes + " min of settlement"}
                </span>
            )}
        </p>
    );
}

export function Evidence({order, utc = false}: {order: OrderObservation; utc?: boolean}) {
    const ko = useLocale().locale === "ko",
        i = ko ? 0 : 1;
    const when = (ms: number | null) =>
        ms === null ? null : (
            <time dateTime={new Date(ms).toISOString()} title={new Date(ms).toISOString()}>
                {utc
                    ? new Date(ms).toISOString().slice(0, 19).replace("T", " ") + " UTC"
                    : new Date(ms).toLocaleString(ko ? "ko-KR" : "en-GB", {dateStyle: "short", timeStyle: "medium", hourCycle: "h23"})}
            </time>
        );
    const missing = ko ? "미확인" : "Not confirmed";
    return (
        <dl className="mk-order-evidence">
            <dt>{ko ? "정산" : "Payment"}</dt>
            <dd>
                {proofLabel[order.proof][i]}
                {when(order.settledAt)}
            </dd>
            <dt>{ko ? "첫 응답" : "First response"}</dt>
            <dd>
                {order.http ? "HTTP " + order.http : order.responded ? (ko ? "응답 성공" : "HTTP success") : missing}
                {when(order.respondedAt)}
            </dd>
            <dt>{ko ? "보관" : "Saved copy"}</dt>
            <dd>
                {storage[order.storage][i]}
                {order.replied !== null && (
                    <>
                        {ko ? " · 판매자 재전달" : " · Redelivered"}
                        {when(order.replied)}
                    </>
                )}
            </dd>
            <dt>{ko ? "검수" : "Validation"}</dt>
            <dd>
                {order.proof !== "matched"
                    ? missing
                    : order.check === "review"
                      ? ko
                          ? "내용 직접 확인 필요"
                          : "Manual review needed"
                      : reason[order.check][i]}
            </dd>
            <dt>{ko ? "수령" : "Receipt"}</dt>
            <dd className={order.received !== null ? "mk-received" : undefined}>
                {order.received !== null ? (ko ? "구매자 확인" : "Acknowledged") : missing}
                {when(order.received)}
            </dd>
        </dl>
    );
}

function SaleEvidence({owner, tx}: {owner: Address; tx: string}) {
    const ko = useLocale().locale === "ko";
    const query = useQuery({
        queryKey: ["seller-order-check", owner, tx],
        retry: false,
        gcTime: 0,
        refetchOnWindowFocus: false,
        queryFn: async () => {
            const data = await marketRequest("/report", {method: "POST", owner, body: {action: "inspect", tx}, timeout: 45_000});
            if (!observation(data, tx)) throw new Error("invalid_observation");
            return data;
        },
    });
    if (query.isPending) return <small role="status">{ko ? "기록을 대조하고 있습니다." : "Checking records…"}</small>;
    return (
        <>
            {query.isError ? (
                <small role="alert">
                    {ko ? "이 상점에서 확인할 수 있는 주문 기록을 찾지 못했습니다." : "Could not verify this shop’s record."}
                </small>
            ) : (
                <Evidence order={query.data} utc />
            )}
            <button className="mkt-text-button" type="button" disabled={query.isFetching} onClick={() => void query.refetch()}>
                {ko ? "다시 확인" : "Refresh"}
            </button>
        </>
    );
}

export function SaleCheck({owner, tx}: {owner: Address; tx: string}) {
    const ko = useLocale().locale === "ko";
    const [open, toggle] = useState(false);
    return (
        <details className="mk-sale-check" onToggle={(e) => toggle(e.currentTarget.open)}>
            <DetailsSummary>{ko ? "응답·결과 검수" : "Check response and result"}</DetailsSummary>
            {open && <SaleEvidence owner={owner} tx={tx} />}
        </details>
    );
}
