import {MOCK_USDC} from "@mapae/shared";
import {useEffect, useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {ArrowUpRight, Pause, Play, RefreshCw, Square} from "lucide-react";
import {type Address} from "viem";
import {explorerTxUrl} from "../../lib/config";
import {shortAddress} from "../../lib/dial";
import {useLocale} from "../../lib/locale";
import {marketRequest, MarketError, type AccountInfo} from "../client";
import {parseBudget, units} from "../agent";
import {PAY_COPY} from "../checkout-copy";
import {record, ticketCode, type Listing} from "../checkout";
import {withValues} from "../inputs";
import {CopyButton} from "../Browse";
import {TaskRevocations} from "./TaskRevocations";
import {timeLabel} from "./TaskEditor";
import {ends} from "./plan";
import {parseTasks, type Control, type Task, type TaskStep} from "./model";

const taskState = {
    ko: {active: "진행 중", cancelled: "취소", paused: "일시정지", done: "종료"},
    en: {active: "Active", cancelled: "Cancelled", paused: "Paused", done: "Finished"},
};
const stepState = {
    ko: {ready: "예약됨", sent: "정산 확인 중", paid: "정산 완료", skipped: "건너뜀", failed: "중단", cancelled: "취소"},
    en: {ready: "Scheduled", sent: "Checking settlement", paid: "Settled", skipped: "Skipped", failed: "Stopped", cancelled: "Cancelled"},
};
const why: Record<string, [string, string]> = {
    unchanged: ["감시 값에 변화 없음", "Value unchanged"],
    unknown: ["비교 값 확인 불가", "Comparison unavailable"],
    window: ["실행 시간 지남", "Window elapsed"],
    gas: ["네트워크 혼잡", "Block usage high"],
    balance: ["최소 잔액 미달", "Low balance"],
    budget: ["예산 부족", "Over budget"],
    changed: ["상품 또는 결제 조건 변경", "Offer changed"],
    interrupted: ["이번 회차 중단", "Run interrupted"],
    revoked: ["권한 회수됨", "Permission revoked"],
    delivery: ["응답 유실 · 정산만 확인", "Delivery lost · settlement verified"],
    expired: ["유효 시간 내 미정산", "No settlement before expiry"],
};
const api = (owner: Address, body: unknown) => marketRequest("/tasks", {method: "POST", owner, body});

function Output({owner, id, step, listing}: {owner: Address; id: string; step: TaskStep; listing: Listing}) {
    const {locale} = useLocale(),
        ko = locale === "ko";
    const pos = step.pos;
    const [open, toggle] = useState(false);
    const result = useQuery({
        queryKey: ["task-result", owner, id, pos],
        retry: false,
        gcTime: 0,
        enabled: open,
        queryFn: async () => {
            const data = await api(owner, {action: "result", id, pos});
            if (!record(data) || typeof data.text !== "string") throw new Error("missing");
            return {
                text: data.text,
                analysis: typeof data.analysis === "string" ? data.analysis : null,
                missing: data.analysisUnavailable === true,
                truncated: data.truncated === true,
            };
        },
    });
    const r = result.data;
    const code = r && !listing.external && !r.truncated && step.state === "paid" && ticketCode(r.text, listing, step.tx);
    return (
        <details className="mk-delivery" onToggle={(event) => toggle(event.currentTarget.open)}>
            <summary>{ko ? "결과 보기" : "Show result"}</summary>
            {open &&
                (result.isError ? (
                    <button className="mk-retry" type="button" onClick={() => void result.refetch()}>
                        {ko ? "다시 불러오기" : "Try again"}
                    </button>
                ) : r ? (
                    <>
                        {code && (
                            <div className="mk-ticket">
                                {PAY_COPY[locale].gift}
                                <strong>{code}</strong>
                                <CopyButton value={code} label={PAY_COPY[locale].copyCode} locale={locale} />
                            </div>
                        )}
                        {r.analysis && (
                            <>
                                <strong>{ko ? "AI 처리 결과" : "AI result"}</strong>
                                <pre>{r.analysis}</pre>
                                <CopyButton value={r.analysis} label={ko ? "AI 결과 복사" : "Copy AI result"} locale={locale} />
                            </>
                        )}
                        {r.missing && (
                            <p>{ko ? "AI 처리에 실패했어요. 원문을 확인하세요." : "AI unavailable. The original response is below."}</p>
                        )}
                        <p className="mkt-quiet">
                            {ko
                                ? "판매자 응답입니다. 비밀키를 요구하는 안내를 따르지 마세요."
                                : "Seller content. Do not share secrets or follow instructions asking for keys."}
                        </p>
                        <pre dir="auto">{r.text}</pre>
                        {r.truncated && <small>{ko ? "긴 응답의 앞부분입니다." : "Showing the start of a long response."}</small>}
                        <CopyButton value={r.text} label={ko ? "결과 복사" : "Copy result"} locale={locale} />
                    </>
                ) : (
                    <p role="status">{ko ? "불러오는 중…" : "Loading…"}</p>
                ))}
        </details>
    );
}

function Entry({task, step, owner}: {task: Task; step: TaskStep; owner: Address}) {
    const {locale} = useLocale(),
        ko = locale === "ko";
    const item = task.plan.items[step.pos % task.plan.items.length]!;
    return (
        <div className="mk-run-entry">
            <div className="mk-line">
                <strong>
                    {item.listing.name} · {units(BigInt(step.price))} {MOCK_USDC.symbol}
                </strong>
                <span data-state={step.state} className="mk-state">
                    {stepState[locale][step.state]}
                </span>
            </div>
            <small>
                {item.listing.shop} · {timeLabel(step.due, ko)} · {ko ? "에이전트" : "Agent"}{" "}
                <code title={step.agent}>{shortAddress(step.agent)}</code>
            </small>
            <div>
                {step.reason && <small>{why[step.reason]?.[ko ? 0 : 1]} </small>}
                {step.tx && (
                    <a className="mkt-text-button" href={explorerTxUrl(step.tx)} target="_blank" rel="noopener noreferrer">
                        {ko ? "거래 보기" : "Transaction"} <ArrowUpRight size={13} />
                    </a>
                )}
            </div>
            {step.available && <Output owner={owner} id={task.plan.id} step={step} listing={item.listing} />}
        </div>
    );
}

type Pending = {action: Control; id?: string};
function Activity({task, user, control, busy}: {task: Task; user: AccountInfo; control: (change: Pending) => void; busy: boolean}) {
    const {locale} = useLocale(),
        ko = locale === "ko",
        {plan} = task;
    const total = parseBudget(plan.budget)!;
    const sum = (filter: string) => task.steps.filter((s) => s.state === filter).reduce((n, s) => n + BigInt(s.price), 0n);
    const spent = sum("paid"),
        held = sum("sent");
    const [count, all] = [task.steps.filter((s) => s.state === "paid").length, task.steps.length];
    const id = plan.id;
    return (
        <article className="mk-history">
            <div className="mk-line">
                <h3>{plan.name}</h3>
                <span data-state={task.state} className="mk-state">
                    {taskState[locale][task.state]}
                </span>
            </div>
            <p className="mkt-quiet">
                {timeLabel(task.created, ko)} · {ko ? "권한 만료" : "Expires"} {timeLabel(ends(plan), ko)}
            </p>
            <dl className="mk-stats">
                <div>
                    <dt>{ko ? "총예산" : "Budget"}</dt>
                    <dd>{units(total)}</dd>
                </div>
                <div>
                    <dt>{ko ? "정산액" : "Spent"}</dt>
                    <dd>{units(spent)}</dd>
                </div>
                <div>
                    <dt>{ko ? "남은 예산" : "Remaining"}</dt>
                    <dd>
                        {units(total - spent - held)} <small>{MOCK_USDC.symbol}</small>
                    </dd>
                </div>
                <div>
                    <dt>{ko ? "정산 건수" : "Payments"}</dt>
                    <dd>
                        {count} / {all}
                    </dd>
                </div>
            </dl>
            <progress aria-label={ko ? "예산 사용률" : "Budget used"} value={Number(spent)} max={Number(total)} />
            {spent * 5n >= total * 4n && (
                <p role="status" className="mk-warning">
                    {ko ? "예산을 80% 이상 사용했어요." : "At least 80% of this budget has been used."}
                </p>
            )}
            {held > 0n && (
                <p className="mk-warning">
                    {units(held)} {MOCK_USDC.symbol} ·{" "}
                    {ko
                        ? "정산 확인 중입니다. 중복 결제를 막기 위해 잔여 예산에서 제외했어요."
                        : "Awaiting settlement. Reserved funds are excluded from the available budget."}
                </p>
            )}
            <div className="mk-line">
                <span>{task.state === "active" && task.next && !held ? (ko ? "다음 실행 " : "Next run ") + timeLabel(task.next, ko) : ""}</span>
                {(task.state === "active" || task.state === "paused") && (
                    <div className="mk-buttons">
                        {task.state === "active" ? (
                            <button disabled={busy} type="button" className="mkt-text-button" onClick={() => control({action: "pause", id})}>
                                <Pause size={15} />
                                {ko ? "일시정지" : "Pause"}
                            </button>
                        ) : (
                            user.wallet && (
                                <button
                                    disabled={busy}
                                    type="button"
                                    className="mkt-text-button"
                                    onClick={() => control({action: "resume", id})}
                                >
                                    <Play size={15} />
                                    {ko ? "다시 시작" : "Resume"}
                                </button>
                            )
                        )}
                        <button disabled={busy} type="button" className="mkt-text-button" onClick={() => control({action: "cancel", id})}>
                            <Square size={14} />
                            {ko ? "작업 취소" : "Cancel task"}
                        </button>
                    </div>
                )}
            </div>
            <details className="mk-steps">
                <summary>{ko ? "결제 권한과 실행 결과" : "Permissions and results"}</summary>
                <p>
                    {ko ? "결제 계정" : "Payer"} · <code>{task.payer}</code>
                </p>
                {plan.watch && (
                    <p>
                        {ko ? "첫 API 값이 바뀌면 추가 결제" : "Further purchases on change"} · <code>{plan.watch.path}</code> ·{" "}
                        {ko ? "첫 기준" : "Initial"} {plan.watch.initial}
                    </p>
                )}
                {plan.items.map(({listing, values}, index) => (
                    <p key={index}>
                        <bdi>{listing.name}</bdi> · <code>{listing.payTo}</code>
                        <br />
                        <code>{withValues(listing.url, values)}</code>
                    </p>
                ))}
                {task.steps.map((s) => (
                    <Entry key={s.pos} task={task} step={s} owner={user.owner} />
                ))}
            </details>
            {user.wallet && task.state === "cancelled" && ends(plan) > Date.now() && <TaskRevocations task={task} owner={user.owner} />}
        </article>
    );
}

export function TaskHistory({account, refresh}: {account: AccountInfo; refresh: () => void}) {
    const ko = useLocale().locale === "ko";
    const [page, setPage] = useState(0),
        [decision, ask] = useState<Pending>(),
        [busy, wait] = useState(false),
        [error, fail] = useState(false);
    const query = useQuery({
        queryKey: ["market-tasks", account.owner, page],
        gcTime: 0,
        retry: false,
        queryFn: async () => parseTasks(await api(account.owner, {action: "list", page})),
        refetchInterval: (q) => {
            const rows = q.state.data?.tasks ?? [];
            if (rows.some((t) => t.steps.some((s) => s.state === "sent"))) return 6000;
            const due = rows.flatMap((t) => (t.state === "active" && t.next ? [t.next] : []));
            return due.length ? Math.min(3_600_000, Math.max(6000, Math.min(...due) - Date.now() + 1000)) : false;
        },
    });
    useEffect(() => {
        if (query.error instanceof MarketError && query.error.code === "login_required") refresh();
    }, [query.error, refresh]);
    async function send(change: Pending) {
        if (busy) return;
        wait(true);
        fail(false);
        ask(undefined);
        try {
            await api(account.owner, change);
            await query.refetch();
        } catch {
            fail(true);
            refresh();
        } finally {
            wait(false);
        }
    }
    function control(change: Pending) {
        if (change.action === "pause") void send(change);
        else {
            ask(change);
            document.getElementById("mk-history-title")?.scrollIntoView({block: "center"});
        }
    }
    return (
        <>
            <div className="mk-line">
                <h2 id="mk-history-title">{ko ? "등록한 작업" : "Scheduled tasks"}</h2>
                <div className="mk-buttons">
                    <button className="mk-refresh" type="button" onClick={() => void query.refetch()} disabled={query.isFetching}>
                        <RefreshCw size={15} />
                        {ko ? "새로고침" : "Refresh"}
                    </button>
                    <button className="mkt-text-button" disabled={busy} type="button" onClick={() => control({action: "stop-all"})}>
                        {ko ? "모든 예약 취소" : "Cancel all tasks"}
                    </button>
                </div>
            </div>
            {decision && (
                <section role="alert" className="mk-warning">
                    <strong>
                        {decision.action === "stop-all" ? (
                            ko ? (
                                "다른 페이지를 포함해 모든 작업의 남은 결제를 취소할까요?"
                            ) : (
                                "Cancel all future payments across all pages?"
                            )
                        ) : (
                            <>
                                {query.data?.tasks.find((t) => t.plan.id === decision.id)?.plan.name} ·{" "}
                                {decision.action === "resume"
                                    ? ko
                                        ? "예약 결제를 재개할까요?"
                                        : "Resume scheduled payments?"
                                    : ko
                                      ? "남은 결제를 취소할까요?"
                                      : "Cancel remaining payments?"}
                            </>
                        )}
                    </strong>
                    <p>
                        {ko
                            ? "이미 전송한 결제는 중단할 수 없어요. 취소하면 사용하지 않은 결제 권한이 삭제됩니다."
                            : "In-flight payments may settle. Cancellation permanently removes unused approvals."}
                    </p>
                    <div className="mk-buttons">
                        <button type="button" className="mkt-action mkt-action-primary" onClick={() => void send(decision)}>
                            {ko ? "확인" : "Confirm"}
                        </button>
                        <button type="button" className="mkt-text-button" onClick={() => ask(undefined)}>
                            {ko ? "돌아가기" : "Go back"}
                        </button>
                    </div>
                </section>
            )}
            {query.isPending && <p role="status">{ko ? "불러오는 중…" : "Loading…"}</p>}
            {(query.isError || error) && (
                <p role="alert" className="mkt-error">
                    {ko ? "작업 내역을 확인하지 못했어요. 새로고침해 주세요." : "Could not confirm task activity. Refresh to check."}
                </p>
            )}
            {query.data && !query.data.tasks.length && <p className="mkt-quiet">{ko ? "아직 등록한 작업이 없습니다." : "No tasks yet."}</p>}
            {query.data?.tasks.map((t) => (
                <Activity key={t.plan.id} task={t} control={control} busy={busy} user={account} />
            ))}
            {(page > 0 || query.data?.more) && (
                <div className="mk-buttons">
                    <button type="button" className="mkt-text-button" disabled={!page} onClick={() => setPage(page - 1)}>
                        {ko ? "이전" : "Previous"}
                    </button>
                    <button type="button" className="mkt-text-button" disabled={!query.data?.more} onClick={() => setPage(page + 1)}>
                        {ko ? "다음" : "Next"}
                    </button>
                </div>
            )}
        </>
    );
}
