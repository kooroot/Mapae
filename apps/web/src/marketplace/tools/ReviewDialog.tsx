import {Dialog} from "@base-ui/react/dialog";
import {ArrowLeftIcon, CheckIcon, SpinnerIcon} from "../../brand/icons";
import {useEffect, useRef, useState} from "react";
import type {Address} from "viem";
import {shortAddress} from "../../lib/dial";
import {Account} from "../Account";
import {MarketDialog} from "../../components/MarketDialog";
import {preview, save} from "./client";
import {fromRequest} from "./draft";
import {failure, issue} from "./messages";
import {planSchema, scheduleSchema, type Recipe, type Result, type SavedAgent} from "./model";
import {Report} from "./Report";
import {GiwaFields, OrderFields} from "./ReviewFields";
import {Schedule} from "./ScheduleFields";
import {createPlan, defaults} from "./templates";
import "./tools.css";
import "./review.css";

type Props = {
    ko: boolean;
    tool: "giwa" | "orders";
    listing?: string;
    owner?: Address;
    request?: string;
    shared?: Recipe;
    agent?: SavedAgent;
    close: () => void;
};

export function ReviewDialog(props: Props) {
    const {ko, tool, owner, close} = props;
    const [saving, setSaving] = useState(false);
    const title = tool === "giwa" ? (ko ? "GIWA 점검" : "GIWA check") : ko ? "예약 주문 검수" : "Order review";
    return (
        <MarketDialog title={title} close={close} busy={saving} className="mk-review">
            <div className="kit review">
                {tool === "orders" && !owner ? (
                    <Account
                        prompt={
                            ko
                                ? "최근 7일간 내 예약 주문을 보려면 로그인하세요. 결제는 진행되지 않습니다."
                                : "Sign in to review your scheduled orders from the last 7 days. Sign-in does not authorize a payment."
                        }
                    >
                        {(user) => <ReviewSteps key={user.owner} {...props} owner={user.owner} setSaving={setSaving} />}
                    </Account>
                ) : (
                    <ReviewSteps {...props} setSaving={setSaving} />
                )}
            </div>
        </MarketDialog>
    );
}

function ReviewSteps({ko, tool, listing, request, agent, shared, owner, setSaving}: Props & {setSaving: (busy: boolean) => void}) {
    const locale = ko ? "ko" : "en";
    const [draft, update] = useState(() => {
        if (agent) return {plan: agent.plan, schedule: agent.schedule};
        if (request) return fromRequest(tool, locale, request);
        const plan = {...createPlan(tool, locale), ...shared, inputs: listing ? [listing] : []};
        return {plan, schedule: defaults()};
    });
    const {plan, schedule} = draft;
    const [name, setName] = useState(plan.name);
    const [result, setResult] = useState<Result>();
    const [stage, setStage] = useState<"setup" | "report" | "schedule" | "saved">("setup");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const top = useRef<HTMLDivElement>(null);
    const order = tool === "orders";
    const scheduling = stage === "schedule";

    useEffect(() => {
        const el = top.current;
        if (!el) return;
        el.closest(".mk-dialog")?.scrollTo(0, 0);
        el.focus({preventScroll: true});
    }, [stage]);

    function show(next: typeof stage) {
        setError("");
        setStage(next);
    }

    async function submit(account?: Address) {
        if (busy || (order && !owner)) return;
        const parsed = planSchema.safeParse(account ? {...plan, name} : plan);
        if (!parsed.success) {
            setError(
                !name.trim() ? (ko ? "이름을 입력하세요." : "Enter a name.") : issue(parsed.error.issues[0]?.message ?? "", ko),
            );
            return;
        }
        if (account && !scheduleSchema.safeParse(schedule).success) {
            setError(ko ? "시간과 시간대를 확인하세요." : "Check the time and time zone.");
            return;
        }
        setBusy(true);
        setError("");
        if (account) setSaving(true);
        try {
            if (account) {
                const ref = agent && {id: agent.id, revision: agent.revision};
                await save(account, parsed.data, schedule, ref);
                show("saved");
            } else {
                setResult(await preview(parsed.data, order ? owner : undefined));
                show("report");
            }
        } catch (e) {
            setError(failure(e, ko));
        } finally {
            setBusy(false);
            if (account) setSaving(false);
        }
    }

    const saveAction = (account: Address) => (
        <div className="mk-dialog-actions">
            <p className="review-note">
                {shortAddress(account)} ·{" "}
                {ko ? "설정은 암호화하고 결과는 30일간 보관합니다." : "Settings are encrypted. Results are kept for 30 days."}
            </p>
            <button className="mapae-action mapae-action-primary" type="button" disabled={busy} onClick={() => void submit(account)}>
                {busy
                    ? ko
                        ? "저장 중…"
                        : "Saving…"
                    : schedule.cadence === "manual"
                      ? ko
                          ? "저장"
                          : "Save"
                      : ko
                        ? "예약 저장"
                        : "Save schedule"}
            </button>
        </div>
    );

    return (
        <>
            <div className="mk-dialog-body" ref={top} tabIndex={-1}>
                {stage === "setup" && (
                    <fieldset disabled={busy}>
                        {shared && (
                            <p className="review-note">
                                {ko
                                    ? "공유받은 설정입니다. 실행 전 내용을 확인하세요."
                                    : "Check these shared settings before running."}
                            </p>
                        )}
                        {order ? (
                            <OrderFields ko={ko} owner={owner!} />
                        ) : (
                            <GiwaFields
                                ko={ko}
                                role={plan.focus}
                                source={plan.inputs[0] ?? ""}
                                select={(key) => update({...draft, plan: {...plan, inputs: key ? [key] : []}})}
                                setRole={(focus) => update({...draft, plan: {...plan, focus}})}
                            />
                        )}
                    </fieldset>
                )}
                {stage === "report" && result && <Report result={result} ko={ko} />}
                {scheduling && (
                    <fieldset className="review-schedule" disabled={busy}>
                        <button type="button" className="review-back" onClick={() => show(result ? "report" : "setup")}>
                            <ArrowLeftIcon size={16} /> {ko ? "돌아가기" : "Back"}
                        </button>
                        <label className="kit-field">
                            {ko ? "이름" : "Name"}
                            <input type="text" maxLength={56} value={name} onChange={(e) => setName(e.target.value)} />
                        </label>
                        <Schedule
                            ko={ko}
                            changesOnly
                            schedule={schedule}
                            change={(v) => update({...draft, schedule: {...schedule, ...v}})}
                        />
                        {agent && (
                            <p className="review-note">
                                {ko ? "수정 후 첫 실행이 새 비교 기준이 됩니다." : "The next run sets a new baseline."}
                            </p>
                        )}
                    </fieldset>
                )}
                {stage === "saved" && (
                    <div className="review-saved" role="status">
                        <CheckIcon size={28} />
                        <h3>
                            {schedule.cadence === "manual" ? (ko ? "저장했습니다" : "Saved") : ko ? "예약했습니다" : "Scheduled"}
                        </h3>
                        <p>{name}</p>
                    </div>
                )}
                {error && (
                    <p role="alert" className="mkt-error">
                        {error}
                    </p>
                )}
            </div>
            {scheduling ? (
                owner ? (
                    saveAction(owner)
                ) : (
                    <Account
                        prompt={
                            ko
                                ? "이 설정을 저장하려면 로그인하세요. 로그인 서명은 결제를 승인하지 않습니다."
                                : "Sign in to save these settings. Sign-in does not authorize a payment."
                        }
                    >
                        {(a) => saveAction(a.owner)}
                    </Account>
                )
            ) : stage === "saved" ? (
                <div className="mk-dialog-actions">
                    <a href="#tools/agents" className="mapae-action mapae-action-primary">
                        {ko ? "내 에이전트 보기" : "View my agents"}
                    </a>
                </div>
            ) : (
                <div className="mk-dialog-actions">
                    {stage === "setup" ? (
                        <button className="mapae-action mapae-action-primary" type="button" onClick={() => void submit()} disabled={busy} aria-busy={busy}>
                            {busy && <SpinnerIcon size={18} className="mapae-spinner" />}
                            {busy
                                ? ko
                                    ? "확인 중…"
                                    : "Checking…"
                                : order
                                  ? ko
                                      ? "주문 확인"
                                      : "Check orders"
                                  : ko
                                    ? "점검하기"
                                    : "Run check"}
                        </button>
                    ) : (
                        <Dialog.Close className="mapae-action mapae-action-primary" type="button">
                            {ko ? "완료" : "Done"}
                        </Dialog.Close>
                    )}
                    <div className="review-options">
                        {stage === "report" && (
                            <button
                                type="button"
                                onClick={() => {
                                    setResult(undefined);
                                    show("setup");
                                }}
                            >
                                {order ? (ko ? "검수 조건" : "Review scope") : ko ? "조건 변경" : "Edit check"}
                            </button>
                        )}
                        <button type="button" disabled={busy} onClick={() => show("schedule")}>
                            {agent ? (ko ? "설정 수정" : "Edit schedule") : ko ? "저장 및 예약" : "Save or schedule"}
                        </button>
                    </div>
                </div>
            )}
        </>
    );
}
