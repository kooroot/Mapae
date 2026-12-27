import {explorerTxUrl} from "@mapae/shared";
import {ArrowUpRight, ChevronDown, CircleAlert, CircleCheck, CircleHelp} from "lucide-react";
import {useState, type ReactNode} from "react";
import {isHash} from "viem";
import type {Output, Result} from "./model";

function Mark({status, ko}: {status: Output["verdict"]; ko: boolean}) {
    const Icon = status === "clear" ? CircleCheck : status === "review" ? CircleAlert : CircleHelp;
    const label =
        status === "clear"
            ? ko
                ? "확인됨"
                : "Checked"
            : status === "review"
              ? ko
                  ? "확인 필요"
                  : "Review"
              : ko
                ? "미확인"
                : "Unknown";
    return <Icon className="review-mark" data-status={status} size={19} aria-label={label} role="img" />;
}

function GiwaResult({outputs, ko}: {outputs: Output[]; ko: boolean}) {
    const unknown = outputs.filter((o) => o.verdict === "unknown").length;
    const review = outputs.filter((o) => o.verdict === "review").length;
    const advice = outputs.find((o) => o.advice && o.verdict !== "clear")?.advice;
    return (
        <>
            <div className="review-intro" role="status">
                <h3>
                    {unknown
                        ? ko
                            ? `미확인 ${unknown}건`
                            : `${unknown} unverified`
                        : review
                          ? ko
                              ? `${review}건 확인 필요`
                              : `${review} to review`
                          : ko
                            ? "점검 항목 정상"
                            : "Checks passed"}
                </h3>
                {unknown ? (
                    <p>{ko ? "확인하지 못한 항목의 원문을 살펴보세요." : "Open the unverified items and check their sources."}</p>
                ) : (
                    advice && (
                        <p>
                            {ko ? "마패 권장 · " : "Mapae · "}
                            {advice}
                        </p>
                    )
                )}
            </div>
            <div className="review-list">
                {outputs.map((o, index) => (
                    <details className="review-item" key={index}>
                        <summary>
                            <Mark status={o.verdict} ko={ko} />
                            <span>
                                <b dir="auto">{o.title}</b>
                                <span data-status={o.verdict}>{o.summary}</span>
                            </span>
                            <ChevronDown size={17} aria-hidden="true" />
                        </summary>
                        <div className="review-evidence">
                            <p dir="auto">{o.text}</p>
                            {o.table && (
                                <dl className="review-values">
                                    {o.table.slice(1).map(([name, value]) => (
                                        <div key={name}>
                                            <dt>{name}</dt>
                                            <dd>{value}</dd>
                                        </div>
                                    ))}
                                </dl>
                            )}
                            <div className="kit-links">
                                {o.links?.map(({url, title}) => (
                                    <a key={url} href={url} target="_blank" rel="noopener noreferrer nofollow">
                                        {title}
                                        <ArrowUpRight size={13} />
                                    </a>
                                ))}
                            </div>
                        </div>
                    </details>
                ))}
            </div>
        </>
    );
}

function OrderResult({output, ko}: {output: Output; ko: boolean}) {
    const [filtered, filter] = useState(false);
    const {table, attentionRows: attention, rowSummary} = output;
    if (!table || !attention || !rowSummary)
        return (
            <div className="review-intro" role="status">
                <h3>{output.title}</h3>
                <p>{output.text}</p>
            </div>
        );
    const labels = table[0]!;
    const total = table.length - 1;
    return (
        <>
            <div className="review-intro" role="status">
                <h3>
                    {attention.length
                        ? ko
                            ? `${total}건 중 ${attention.length}건 확인 필요`
                            : `${attention.length} of ${total} need review`
                        : ko
                          ? `${total}건 검수 완료`
                          : `${total} checks passed`}
                </h3>
                <p>
                    {ko
                        ? "최근 7일, 최대 10단계 · 미확정 주문은 다시 결제하지 마세요."
                        : "Up to 10 steps in 7 days. Do not repay unconfirmed orders."}
                </p>
            </div>
            {attention.length > 0 && attention.length < total && (
                <label className="kit-check kit-order-filter">
                    <input type="checkbox" checked={filtered} onChange={(event) => filter(event.target.checked)} />
                    {ko ? `확인할 ${attention.length}건만 보기` : `Only show the ${attention.length} needing review`}
                </label>
            )}
            <ol className="review-list kit-orders">
                {table.slice(1).map(([name, ...values], i) => {
                    const status = attention.includes(i) ? "review" : "clear";
                    if (filtered && status === "clear") return null;
                    return (
                        <li key={i}>
                            <details className="review-item">
                                <summary>
                                    <Mark status={status} ko={ko} />
                                    <span>
                                        <b dir="auto">{name}</b>
                                        <span data-status={status}>{rowSummary[i]}</span>
                                    </span>
                                    <strong>{values[1]}</strong>
                                    <ChevronDown size={17} aria-hidden="true" />
                                </summary>
                                <dl className="review-values">
                                    {values.map((value, j) => (
                                        <div key={j}>
                                            <dt>{labels[j + 1]}</dt>
                                            <dd>
                                                {j === values.length - 1 && isHash(value) ? (
                                                    <a
                                                        className="kit-link"
                                                        href={explorerTxUrl(value)}
                                                        aria-label={(ko ? "거래 열기 " : "View transaction ") + value}
                                                        title={value}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                    >
                                                        {value.slice(0, 8)}…{value.slice(-4)} <ArrowUpRight size={14} />
                                                    </a>
                                                ) : (
                                                    value || (ko ? "미확인" : "Unknown")
                                                )}
                                            </dd>
                                        </div>
                                    ))}
                                </dl>
                            </details>
                        </li>
                    );
                })}
            </ol>
        </>
    );
}

export function ReviewReport({result, ko, children, date}: {result: Result; ko: boolean; children: ReactNode; date: string}) {
    const order = result.review === "orders";
    return (
        <div className="kit-report" data-review={result.review}>
            {order ? <OrderResult output={result.outputs[0]!} ko={ko} /> : <GiwaResult outputs={result.outputs} ko={ko} />}
            <div className="review-meta">
                <time dateTime={new Date(result.at).toISOString()}>{date}</time>
                <span>
                    {result.change === "initial"
                        ? ko
                            ? "이전 비교 기록 없음"
                            : "No prior comparison"
                        : result.change === "changed"
                          ? ko
                              ? "변경됨"
                              : "Changed"
                          : ko
                            ? "변화 없음"
                            : "Unchanged"}
                </span>
            </div>
            <details className="review-more">
                <summary>
                    {ko ? "결과 내보내기" : "Export results"}
                    <ChevronDown size={16} />
                </summary>
                {order && <p>{result.outputs[0]?.text}</p>}
                {children}
            </details>
            {order && (
                <div className="mk-buttons">
                    <a className="kit-link review-tasks" href="#orders">
                        {ko ? "내 주문에서 결과 확인 및 복구" : "Recover a result in My orders"} <ArrowUpRight size={15} />
                    </a>
                    <a className="kit-link review-tasks" href="#tasks">
                        {ko ? "작업 관리 열기" : "Open Tasks"} <ArrowUpRight size={15} />
                    </a>
                </div>
            )}
        </div>
    );
}
