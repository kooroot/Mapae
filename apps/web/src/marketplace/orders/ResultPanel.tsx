import {useQuery, useQueryClient} from "@tanstack/react-query";
import {DownloadIcon, RefreshIcon} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import {useState} from "react";
import type {Address, Hex} from "viem";
import {useLocale} from "../../lib/locale";
import {CopyButton} from "../Browse";
import {marketRequest, MarketError} from "../client";
import {ERROR_COPY} from "../copy";
import {ticketCode} from "../checkout";
import {parseChecked, type CheckedOrder} from "./model";
import {actions, reason} from "./copy";
import "./orders.css";

import {Evidence, Terms, proofLabel} from "./OrderEvidence";

function saveText(text: string, tx: string) {
    const url = URL.createObjectURL(new Blob([text], {type: "text/plain;charset=utf-8"}));
    const a = document.createElement("a");
    a.download = "mapae-" + tx.slice(2, 14) + ".txt";
    a.href = url;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Content({order}: {order: CheckedOrder}) {
    const {locale} = useLocale(),
        ko = locale === "ko";
    const {tx, result} = order;
    if (!result?.text) return null;
    const code = order.check === "ticket" ? ticketCode(result.text, order, tx) : null;
    return (
        <>
            {code && (
                <div className="mk-ticket">
                    {ko ? "주문 코드" : "Order code"}
                    <strong>{code}</strong>
                    <CopyButton value={code} label={ko ? "코드 복사" : "Copy code"} locale={locale} />
                </div>
            )}
            {result.analysis && (
                <>
                    <b>{ko ? "분석 결과" : "Analysis"}</b>
                    <pre dir="auto">{result.analysis}</pre>
                    <CopyButton value={result.analysis} label={ko ? "분석 복사" : "Copy analysis"} locale={locale} />
                </>
            )}
            {result.analysisUnavailable && (
                <p>{ko ? "분석을 완료하지 못했습니다. 원본을 확인해 주세요." : "Analysis unavailable. Review the original."}</p>
            )}
            {code ? (
                <details>
                    <DetailsSummary>{ko ? "상세 내역" : "Details"}</DetailsSummary>
                    <pre dir="auto">{result.text}</pre>
                </details>
            ) : (
                <pre dir="auto">{result.text}</pre>
            )}
            <div className="mk-buttons">
                <CopyButton value={result.text} label={ko ? "결과 복사" : "Copy result"} locale={locale} />
                <button
                    type="button"
                    className="mapae-action mapae-action-secondary mapae-action-small"
                    onClick={() => saveText(result.text!, tx)}
                >
                    <DownloadIcon size={14} aria-hidden="true" />
                    {ko ? "파일 저장" : "Save file"}
                </button>
            </div>
        </>
    );
}

type Action = "request" | "receive" | "restore";
export function ResultPanel({owner, tx}: {owner: Address; tx: Hex}) {
    const client = useQueryClient();
    const {locale} = useLocale(),
        ko = locale === "ko",
        i = ko ? 0 : 1;
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string>();
    const query = useQuery({
        queryKey: ["order-check", owner, tx],
        gcTime: 0,
        retry: false,
        refetchOnWindowFocus: false,
        queryFn: async () =>
            parseChecked(await marketRequest("/orders", {owner, method: "POST", body: {action: "read", tx}, timeout: 45_000}), tx),
    });
    const order = query.data;
    const wait = busy || query.isFetching;
    async function change(action: Action) {
        if (!order || wait) return;
        setBusy(true);
        setFailure(undefined);
        try {
            await marketRequest("/orders", {owner, method: "POST", body: {action, tx, revision: order.revision}, timeout: 45_000});
        } catch (error) {
            setFailure(
                error instanceof MarketError && error.code === "ticket_unavailable"
                    ? ERROR_COPY.ticket_unavailable[locale]
                    : ko
                      ? "변경 여부를 확인하지 못했습니다. 최신 상태를 확인해 주세요."
                      : "Could not confirm the update. Check the latest status.",
            );
        } finally {
            void client.invalidateQueries({queryKey: ["buyer-orders", owner]});
            await query.refetch();
            setBusy(false);
        }
    }
    const reload = (
        <button
            className="mk-refresh"
            type="button"
            disabled={wait}
            onClick={() => {
                setFailure(undefined);
                void query.refetch();
            }}
        >
            <RefreshIcon size={14} aria-hidden="true" />
            {ko ? "다시 확인" : "Refresh"}
        </button>
    );
    if (query.isPending)
        return (
            <p className="mkt-quiet" role="status">
                {ko ? "정산과 결과를 확인하고 있습니다." : "Checking settlement and delivery…"}
            </p>
        );
    if (query.isError || !order)
        return (
            <div className="mk-order-error" role="alert">
                <p>
                    {query.error instanceof MarketError && query.error.code === "login_required"
                        ? ko
                            ? "로그인 시간이 지났습니다. 다시 로그인해 주세요."
                            : "Sign in again to view this order."
                        : ko
                          ? "주문 기록을 불러오지 못했습니다. 다시 결제하지 말고 잠시 후 확인해 주세요."
                          : "Cannot load this order. Check again later without paying again."}
                </p>
                {reload}
            </div>
        );
    const matched = order.proof === "matched";
    const received = order.received !== null;
    const waiting = order.requested !== null;
    const external = order.kind === "external";
    const reference = order.slug + "/" + order.key + " · " + tx;
    const date = (ms: number) => new Date(ms).toLocaleString(ko ? "ko-KR" : "en-GB", {dateStyle: "medium", timeStyle: "short"});
    return (
        <section className="mk-order-panel" aria-busy={wait} aria-label={ko ? "결과 확인" : "Order result"}>
            <div className="mk-line">
                <strong role="status" data-hold={!matched || undefined}>
                    {matched ? (ko ? "주문 검증" : "Order verification") : proofLabel[order.proof][i]}
                </strong>
                {reload}
            </div>
            {!matched ? (
                <p className="mk-warning">
                    {ko
                        ? "원거래를 확인한 뒤에만 결과를 열 수 있습니다. 다시 결제하지 마세요."
                        : "Verify the original transaction before opening the result. Do not pay again."}
                </p>
            ) : (
                <>
                    <Evidence order={order} />
                    <Terms terms={order} />
                    <Content order={order} />
                    {waiting && (
                        <p role="status">
                            {ko ? "판매자에게 재전달을 요청했습니다." : "Redelivery requested."} {date(order.requested!)}
                        </p>
                    )}
                    {order.kind === "unknown" && (
                        <p className="mkt-quiet">
                            {ko
                                ? "구매 당시 판매처 정보가 없습니다. 발급된 티켓만 원장에서 찾을 수 있습니다."
                                : "The original endpoint is unknown. Only an issued ticket can be retrieved."}
                        </p>
                    )}
                    {!received && order.result && (
                        <p className="mkt-quiet">
                            {ko
                                ? "수령을 확인하면 이 주문의 재전달 요청이 마감됩니다. 내용이 맞는지 먼저 확인해 주세요."
                                : "Confirming receipt closes redelivery requests. Check the content first."}
                        </p>
                    )}
                    {!received && (
                        <div className="mk-order-actions">
                            {order.result && order.kind !== "unknown" && (
                                <button
                                    className="mapae-action mapae-action-primary"
                                    type="button"
                                    disabled={wait}
                                    onClick={() => void change("receive")}
                                >
                                    {ko ? "결과를 받았어요" : "Confirm receipt"}
                                </button>
                            )}
                            {external && !waiting && order.check !== "untimed" && (
                                <button
                                    type="button"
                                    className={"mapae-action " + (order.result ? "mapae-action-secondary" : "mapae-action-primary")}
                                    disabled={wait}
                                    onClick={() => void change("request")}
                                >
                                    {ko ? "판매자에게 재전달 요청" : "Request redelivery"}
                                </button>
                            )}
                            {!external && order.check !== "ticket" && (
                                <button
                                    type="button"
                                    className="mapae-action mapae-action-primary"
                                    disabled={wait}
                                    onClick={() => void change("restore")}
                                >
                                    {ko ? "기존 티켓 다시 받기" : "Retrieve issued ticket"}
                                </button>
                            )}
                        </div>
                    )}
                    {!received && (
                        <small>
                            {ko ? "결과 확인과 재전달에는 추가 결제가 없습니다." : "Checking or restoring an order never charges you."}
                        </small>
                    )}
                    {order.history.length > 0 && (
                        <details className="mk-order-history">
                            <DetailsSummary>{ko ? "처리 이력 · 최근 12건까지" : "Recent activity · up to 12 entries"}</DetailsSummary>
                            <ol>
                                {order.history.map((e) => (
                                    <li key={e.revision}>
                                        <span>
                                            {actions[e.action][i]} · {reason[e.reason][i]}
                                        </span>
                                        <time dateTime={new Date(e.at).toISOString()}>{date(e.at)}</time>
                                    </li>
                                ))}
                            </ol>
                        </details>
                    )}
                </>
            )}
            {failure && (
                <p role="alert" className="mkt-error">
                    {failure}
                </p>
            )}
            {(!matched || !order.result) && (
                <div className="mk-order-contact">
                    <CopyButton value={reference} label={ko ? "문의용 주문 번호 복사" : "Copy order reference"} locale={locale} />
                </div>
            )}
        </section>
    );
}

export function OrderToggle({owner, tx}: {owner: Address; tx: Hex}) {
    const ko = useLocale().locale === "ko";
    const [open, setOpen] = useState(false);
    return (
        <details className="mk-delivery" onToggle={(e) => setOpen(e.currentTarget.open)}>
            <DetailsSummary>{ko ? "결과 확인 및 복구" : "Check or recover result"}</DetailsSummary>
            {open && <ResultPanel key={tx} owner={owner} tx={tx} />}
        </details>
    );
}
