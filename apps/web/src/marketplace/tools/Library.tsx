import {
    ArrowLeftIcon,
    ArrowRightIcon,
    ChevronDownIcon,
    ClockIcon,
    DeleteIcon,
    PauseIcon,
    PlayIcon,
    RefreshIcon,
} from "../../brand/icons";
import {useCallback, useEffect, useRef, useState} from "react";
import type {Address} from "viem";
import {control, list, read, start} from "./client";
import {isReview} from "./catalog";
import {ReviewDialog} from "./ReviewDialog";
import {Editor} from "./Editor";
import {issue, failure} from "./messages";
import {recipeOf, type Library, type Result, type Run, type SavedAgent} from "./model";
import {Path, Share} from "./Recipe";
import {Report, when} from "./Report";

function cadence(a: SavedAgent, ko: boolean) {
    if (a.paused) return ko ? "일시 정지" : "Paused";
    if (a.schedule.cadence === "manual") return ko ? "직접 실행" : "Manual";
    const names = ko ? {hourly: "매시간", daily: "매일", weekly: "매주"} : {hourly: "Hourly", daily: "Daily", weekly: "Weekly"};
    return names[a.schedule.cadence] + " · " + (a.next ? when(a.next, ko, a.schedule.zone) + " " + a.schedule.zone : "—");
}
type Props = {owner: Address; ko: boolean; edit?: string};
export function Agents({owner, ko, edit}: Props) {
    const [data, set] = useState<Library>(),
        [error, setError] = useState("");
    const [busy, setBusy] = useState(""),
        [confirm, ask] = useState("");
    const [open, show] = useState<{id: string; result: Result | null; failure: string | null}>();
    const current = useRef(0);
    const refresh = useCallback(
        async (before?: number) => {
            const token = ++current.current;
            const next = await list(owner, before);
            if (token !== current.current) return;
            set((old) =>
                before && old
                    ? {...next, runs: [...old.runs.filter((r) => next.agents.some((a) => a.id === r.agent)), ...next.runs]}
                    : next,
            );
        },
        [owner],
    );
    useEffect(() => {
        setError("");
        void refresh().catch((e) => setError(failure(e, ko)));
        return () => {
            current.current++;
        };
    }, [refresh, ko]);
    const Heading = edit ? "h1" : "h2";
    const run = async (id: string, fn: () => Promise<void>) => {
        if (busy) return;
        setBusy(id);
        setError("");
        ask("");
        try {
            await fn();
        } catch (e) {
            setError(failure(e, ko));
        } finally {
            setBusy("");
        }
    };
    const act = (agent: SavedAgent, action: "pause" | "resume" | "start" | "delete") =>
        void run(agent.id, async () => {
            show(undefined);
            if (action === "start") {
                try {
                    const result = await start(owner, agent);
                    show({id: agent.id, result, failure: null});
                } catch (e) {
                    show({id: agent.id, result: null, failure: failure(e, ko)});
                }
            } else await control(owner, agent, action);
            await refresh();
        });
    const view = (r: Run) =>
        void run(String(r.id), async () => {
            if (open?.id === String(r.id)) {
                show(undefined);
                return;
            }
            const item = await read(owner, r.id);
            show({id: String(r.id), result: item.result, failure: item.failure ? issue(item.failure, ko) : null});
            set((old) =>
                old ? {...old, runs: old.runs.map((item) => (item.id === r.id ? {...item, unread: false} : item))} : old,
            );
        });
    const active = data?.agents.find((a) => a.id === edit);
    if (edit && active && !isReview(active.plan.tool))
        return <Editor ko={ko} agent={active} owner={owner} tool={active.plan.tool} />;
    const retry = (
        <button
            className="mapae-action mapae-action-secondary"
            type="button"
            disabled={!!busy}
            onClick={() => {
                show(undefined);
                void run("refresh", () => refresh());
            }}
        >
            <RefreshIcon size={15} className={busy === "refresh" ? "mapae-spinner" : ""} />
            {ko ? "새로고침" : "Refresh"}
        </button>
    );
    const detail = (id: string) =>
        open?.id === id && (
            <div className="kit-detail">
                {open.result ? (
                    <Report result={open.result} ko={ko} />
                ) : (
                    <p role="alert" className="mkt-error">
                        {open.failure}
                    </p>
                )}
            </div>
        );
    return (
        <>
            {edit && data && !active && (
                <p className="mkt-error" role="alert">
                    {issue("stale", ko)}
                </p>
            )}
            {error && (
                <p className="mkt-error" role="alert">
                    {error}
                </p>
            )}
            {!data ? (
                error ? (
                    retry
                ) : (
                    <p role="status">{ko ? "에이전트를 불러오는 중…" : "Loading agents…"}</p>
                )
            ) : (
                <div className="kit-library">
                    {active && isReview(active.plan.tool) && (
                        <ReviewDialog
                            ko={ko}
                            tool={active.plan.tool}
                            agent={active}
                            owner={owner}
                            close={() => location.replace("#tools/agents")}
                        />
                    )}
                    <div className="kit-line">
                        <Heading>
                            {ko ? "저장한 에이전트" : "Saved agents"} <small>{data.agents.length}/12</small>
                        </Heading>
                        {retry}
                    </div>
                    {!data.agents.length ? (
                        <div className="kit-empty">
                            <ClockIcon size={30} />
                            <h2>{ko ? "아직 저장한 에이전트가 없습니다" : "No saved agents yet"}</h2>
                            <p>
                                {ko
                                    ? "자주 쓰는 도구를 에이전트로 저장하면 실행 기록을 비교할 수 있습니다."
                                    : "Choose a tool and save it to collect your reports here."}
                            </p>
                            <a className="mapae-action mapae-action-primary" href="#tools">
                                {ko ? "도구 고르기" : "Choose a tool"} <ArrowRightIcon size={15} />
                            </a>
                        </div>
                    ) : (
                        <>
                            <div className="kit-agent-list">
                                {data.agents.map((a) => (
                                    <article key={a.id}>
                                        <div className="kit-line">
                                            <h2>
                                                <a href={"#tools/edit/" + a.id}>
                                                    <bdi>{a.plan.name}</bdi>
                                                </a>
                                            </h2>
                                            <span className="kit-muted">
                                                <ClockIcon size={14} /> {cadence(a, ko)}
                                            </span>
                                        </div>
                                        <Path recipe={a.plan} ko={ko} />
                                        {a.issue && <p className="mkt-error">{issue(a.issue, ko)}</p>}
                                        <div className="kit-row">
                                            <button
                                                type="button"
                                                disabled={!!busy}
                                                className="mapae-action mapae-action-primary"
                                                onClick={() => act(a, "start")}
                                            >
                                                <PlayIcon size={14} />
                                                {busy === a.id
                                                    ? ko
                                                        ? "처리 중…"
                                                        : "Working…"
                                                    : ko
                                                      ? "실행하고 기록"
                                                      : "Run and record"}
                                            </button>
                                            <a className="mapae-action mapae-action-secondary" href={"#tools/edit/" + a.id}>
                                                {ko ? "수정" : "Edit"}
                                            </a>
                                            {a.schedule.cadence !== "manual" && (
                                                <button
                                                    className="mapae-action mapae-action-secondary"
                                                    disabled={!!busy}
                                                    type="button"
                                                    onClick={() => act(a, a.paused ? "resume" : "pause")}
                                                >
                                                    {a.paused ? <PlayIcon size={14} /> : <PauseIcon size={14} />}
                                                    {a.paused ? (ko ? "예약 재개" : "Resume") : ko ? "예약 정지" : "Pause"}
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                className="kit-link"
                                                disabled={!!busy}
                                                onClick={() => ask(a.id)}
                                            >
                                                <DeleteIcon size={14} />
                                                {ko ? "삭제" : "Delete"}
                                            </button>
                                        </div>
                                        {confirm === a.id && (
                                            <div className="kit-row kit-note">
                                                <span>
                                                    {ko
                                                        ? "에이전트, 예약과 실행 기록을 모두 삭제할까요?"
                                                        : "Delete this agent, schedule and all run history?"}
                                                </span>
                                                <button type="button" className="mapae-action mapae-action-secondary" onClick={() => ask("")}>
                                                    {ko ? "취소" : "Cancel"}
                                                </button>
                                                <button
                                                    type="button"
                                                    className="mapae-action kit-danger"
                                                    onClick={() => act(a, "delete")}
                                                >
                                                    {ko ? "모두 삭제" : "Delete permanently"}
                                                </button>
                                            </div>
                                        )}
                                        <Share recipe={recipeOf(a.plan)} ko={ko} />
                                        {detail(a.id)}
                                    </article>
                                ))}
                            </div>
                            <h2>{ko ? "실행 기록 · 최근 30일" : "Run history · Last 30 days"}</h2>
                            {!data.runs.length && (
                                <p className="kit-muted">
                                    {ko
                                        ? "아직 실행 기록이 없어요. 첫 실행이 다음 비교의 기준이 됩니다."
                                        : "No runs yet. The first sets your comparison baseline."}
                                </p>
                            )}
                            {data.runs.map((r) => (
                                <div className="kit-record" key={r.id}>
                                    <button
                                        type="button"
                                        aria-expanded={open?.id === String(r.id)}
                                        disabled={!!busy}
                                        onClick={() => view(r)}
                                    >
                                        <span>
                                            {r.unread && <em>{ko ? "새 알림" : "New"}</em>}
                                            <bdi>{data.agents.find((a) => a.id === r.agent)?.plan.name}</bdi>
                                        </span>
                                        <span>
                                            {r.failure
                                                ? ko
                                                    ? "확인 필요"
                                                    : "Check"
                                                : r.changed
                                                  ? ko
                                                      ? "변경됨"
                                                      : "Changed"
                                                  : ko
                                                    ? "완료"
                                                    : "Done"}
                                        </span>
                                        <time>{when(r.at, ko)}</time>
                                        <ChevronDownIcon size={16} />
                                    </button>
                                    {detail(String(r.id))}
                                </div>
                            ))}
                            {data.more && (
                                <button
                                    type="button"
                                    className="mapae-action mapae-action-secondary"
                                    disabled={!!busy}
                                    onClick={() => void run("more", () => refresh(data.runs.at(-1)?.id))}
                                >
                                    <ArrowLeftIcon size={14} />
                                    {ko ? "이전 기록 더 보기" : "More history"}
                                </button>
                            )}
                        </>
                    )}
                </div>
            )}
        </>
    );
}
