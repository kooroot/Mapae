import {ReceiptIcon} from "../../brand/icons";
import {Activity, useEffect, useState} from "react";
import {useLocale} from "../../lib/locale";
import {Account} from "../Account";
import type {Draft} from "./draft";
import {TaskEditor} from "./TaskEditor";
import {TaskHistory} from "./TaskHistory";
import "./tasks.css";

export function TasksPage({draft, remember}: {draft?: Draft; remember: (draft?: Draft) => void}) {
    const ko = useLocale().locale === "ko";
    const [history, showHistory] = useState(false);
    const [created, saved] = useState<string>();
    const [notice, showNotice] = useState(false);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (!notice) return;
        const handle = window.setTimeout(() => showNotice(false), 6000);
        return () => window.clearTimeout(handle);
    }, [notice]);
    return (
        <section className="mk-space mk-tasks">
            <header className="mk-space-head">
                <h1>{ko ? "작업 관리" : "Tasks"}</h1>
                <a
                    className="mk-head-link"
                    href="#tools/orders"
                    title={ko ? "최근 7일간의 예약 주문 확인" : "Check the last 7 days of orders"}
                >
                    <ReceiptIcon size={16} aria-hidden="true" />
                    {ko ? "예약 주문 검수" : "Review orders"}
                </a>
            </header>
            <div className="mk-subnav" role="group" aria-label={ko ? "작업 보기" : "Task view"}>
                <button
                    type="button"
                    disabled={busy}
                    aria-pressed={!history}
                    onClick={() => {
                        showNotice(false);
                        showHistory(false);
                    }}
                >
                    {ko ? "새 작업" : "New task"}
                </button>
                <button type="button" disabled={busy} aria-pressed={history} onClick={() => showHistory(true)}>
                    {ko ? "실행 내역" : "Activity"}
                </button>
            </div>
            <Activity mode={history ? "hidden" : "visible"} key={created}>
                <TaskEditor
                    draft={created ? undefined : draft}
                    remember={remember}
                    setBusy={setBusy}
                    saved={(id) => {
                        remember();
                        saved(id);
                        showNotice(true);
                        showHistory(true);
                        window.scrollTo({top: 0});
                    }}
                />
            </Activity>
            {history && (
                <div className="mk-task-history">
                    {notice && (
                        <p role="status" className="mk-success">
                            {ko
                                ? "작업을 등록했습니다. 실행 결과는 여기에 표시됩니다."
                                : "Task created. Results will appear here."}
                        </p>
                    )}
                    <Account
                        illustration="timeWindow"
                        guestIntro={
                            <div>
                                <h2 className="mkt-panel-title">{ko ? "내 작업과 결제 내역" : "Your tasks and payments"}</h2>
                                <p className="mkt-quiet">
                                    {ko
                                        ? "로그인하면 실행 결과와 남은 예산을 확인하고 다음 결제를 중단할 수 있습니다."
                                        : "Sign in to see results, check your remaining budget or stop future purchases."}
                                </p>
                            </div>
                        }
                    >
                        {(account, refresh) => <TaskHistory key={account.owner} account={account} refresh={refresh} />}
                    </Account>
                </div>
            )}
        </section>
    );
}
