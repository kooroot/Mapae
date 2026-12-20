import {ClipboardList, Plus} from "lucide-react";
import {useEffect, useState} from "react";
import {useLocale} from "../../lib/locale";
import {Account} from "../Account";
import type {Draft} from "./draft";
import {TaskEditor} from "./TaskEditor";
import {TaskHistory} from "./TaskHistory";

export function TasksPage({draft}: {draft?: Draft}) {
    const ko = useLocale().locale === "ko";
    const [initial, setInitial] = useState(draft);
    const [history, showHistory] = useState(false);
    const [created, saved] = useState<string>();
    useEffect(() => {
        if (!created) return;
        const handle = window.setTimeout(() => saved(undefined), 6000);
        return () => window.clearTimeout(handle);
    }, [created]);
    const [busy, setBusy] = useState(false);
    return (
        <section className="mk-space">
            <header className="mk-space-head">
                <div>
                    <p className="mkt-eyebrow">
                        <span />
                        MAPAE · GIWA SEPOLIA
                    </p>
                    <h1>{ko ? "작업 관리" : "Tasks"}</h1>
                    <a className="mkt-text-button" href="#tools/orders">
                        {ko ? "최근 7일 예약 주문 검수" : "Review the last 7 days of orders"}
                    </a>
                    <p>
                        {ko
                            ? "상품을 묶고 총예산을 정하세요. 한 번 실행하거나 정기적으로 구매할 수 있어요."
                            : "Group purchases under one budget. Run once or on a schedule."}
                    </p>
                </div>
                <div className="mk-switch">
                    <button type="button" disabled={busy} aria-pressed={!history} onClick={() => showHistory(false)}>
                        <Plus size={16} />
                        {ko ? "새 작업" : "New task"}
                    </button>
                    <button type="button" disabled={busy} aria-pressed={history} onClick={() => showHistory(true)}>
                        <ClipboardList size={16} />
                        {ko ? "실행 내역" : "Activity"}
                    </button>
                </div>
            </header>
            {history ? (
                <div className="mk-paper">
                    {created && (
                        <p role="status" className="mk-success">
                            {ko
                                ? "작업을 등록했어요. 각 회차의 결과와 정산을 여기에서 확인하세요."
                                : "Task created. Track results and settlements below."}
                        </p>
                    )}
                    <Account>{(account, refresh) => <TaskHistory key={account.owner} account={account} refresh={refresh} />}</Account>
                </div>
            ) : (
                <TaskEditor
                    draft={initial}
                    setBusy={setBusy}
                    saved={(id) => {
                        setInitial(undefined);
                        saved(id);
                        showHistory(true);
                        window.scrollTo({top: 0});
                    }}
                />
            )}
        </section>
    );
}
