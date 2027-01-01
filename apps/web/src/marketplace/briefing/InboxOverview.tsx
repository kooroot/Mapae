import {MOCK_USDC} from "@mapae/shared";
import {ArrowRightIcon, PauseIcon, PlayIcon} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import {lazy, Suspense, useEffect, useState, useRef} from "react";
import type {Address} from "viem";
import {useLocale} from "../../lib/locale";
import {control, read} from "../tools/client";
import {issue, failure} from "../tools/messages";
import type {Result} from "../tools/model";
import type {Briefing} from "./api";
import {dailyReport} from "./daily";
import {useMarketChoice} from "./MarketChoice";
import type {Overview} from "./overview";
import {QuoteTable} from "./presentation";
import {Stamp} from "./source-link";
import type {SubscriptionInfo} from "./store";
import {MAPAE_SOURCE, UPBIT_SOURCE, rulePeriod, viewLink, type Watch} from "./watch";
import {WatchEditor} from "./WatchEditor";
import "./dashboard.css";

const Report = lazy(async () => {
    await import("../tools/tools.css");
    return {default: (await import("../tools/Report")).Report};
});

type Props = {
    owner: Address;
    profile: SubscriptionInfo | null;
    overview?: Overview | null;
    data?: Briefing;
    draft: Watch;
    pending: boolean;
    save: (watch: Watch) => void;
    refresh: () => Promise<void>;
    unread: number;
};
type Agent = Overview["agents"][number];

export function InboxOverview({owner, profile, overview, data, draft, pending, save, refresh, unread}: Props) {
    const ko = useLocale().locale === "ko";
    const {preferKrw} = useMarketChoice();
    const details = useRef<HTMLDetailsElement>(null);
    const editor = useRef<HTMLDivElement>(null);
    const panel = useRef<HTMLElement>(null);
    const [editing, setEditing] = useState(false);
    const [working, setWorking] = useState(false),
        [error, setError] = useState("");
    const [report, setReport] = useState<{name: string; result: Result}>();
    useEffect(() => {
        setEditing(false);
    }, [profile?.revision]);
    useEffect(() => {
        const target = report ? panel.current : editing ? editor.current : null;
        target?.focus({preventScroll: true});
        target?.scrollIntoView({block: "start"});
    }, [report, editing]);
    const watch = profile?.watch;
    const summary = watch && data ? dailyReport(watch, data, Date.now()) : null;
    const agents = overview?.agents;
    const active = agents?.filter((a) => a.next !== null).length;
    const spend = overview?.spend;
    const busy = working || pending;
    const alerts = agents?.reduce((n, a) => n + a.unread, 0);
    async function act(agent: Agent, action: "read" | "pause" | "resume") {
        if (busy) return;
        setWorking(true);
        setError("");
        setReport(undefined);
        try {
            if (action === "read" && agent.latest !== null) {
                const answer = await read(owner, agent.latest);
                if (answer.result) setReport({name: agent.name, result: answer.result});
                if (answer.failure) setError(issue(answer.failure, ko));
            } else if (action !== "read") await control(owner, agent, action);
            await refresh();
        } catch (e) {
            setError(failure(e, ko));
        } finally {
            setWorking(false);
        }
    }
    return (
        <div className="my-dashboard">
            <nav className="inbox-overview" aria-label={ko ? "내 활동" : "My activity"}>
                <a href={viewLink("watch")}>
                    <span>{ko ? "관심 코인" : "Watchlist"}</span>
                    <strong>{watch ? watch.coins.join(" · ") : ko ? "관심 코인 선택" : "Choose coins"}</strong>
                    <small>
                        {profile?.next ? (
                            <>
                                {ko ? "다음 발행 " : "Next issue "}
                                <Stamp at={profile.next} time />
                            </>
                        ) : ko ? (
                            "매일 받기 설정"
                        ) : (
                            "Set up delivery"
                        )}
                    </small>
                </a>
                <a href="#tools/agents">
                    <span>{ko ? "내 에이전트" : "My agents"}</span>
                    <strong>
                        {agents
                            ? ko
                                ? `예약 ${active}개 · 전체 ${agents.length}개`
                                : `${active} scheduled · ${agents.length} total`
                            : "—"}
                    </strong>
                    <small>
                        {ko
                            ? `안 읽은 알림 ${unread}개 · 리포트 ${alerts ?? "—"}개`
                            : `Unread · ${unread} alerts · ${alerts ?? "—"} reports`}
                    </small>
                </a>
                <button
                    type="button"
                    disabled={!spend}
                    onClick={() => {
                        if (!details.current) return;
                        details.current.open = true;
                        details.current.querySelector("summary")?.focus({preventScroll: true});
                        details.current.scrollIntoView({block: "center"});
                    }}
                >
                    <span>{ko ? "확정 지출 · 최근 30일" : "Confirmed spend · 30 days"}</span>
                    <strong>{spend ? spend.total + " " + MOCK_USDC.symbol : "—"}</strong>
                    <small>
                        {spend
                            ? ko
                                ? `직접 ${spend.direct.count}건 · 예약 ${spend.scheduled.count}건`
                                : `${spend.direct.count} direct · ${spend.scheduled.count} scheduled`
                            : "—"}
                    </small>
                </button>
            </nav>
            {!overview && (
                <p role="alert">
                    {ko ? "에이전트와 지출을 확인하지 못했습니다." : "Agent and spending data are unavailable."}{" "}
                    <button type="button" onClick={() => void refresh().catch((e) => setError(failure(e, ko)))}>
                        {ko ? "다시 시도" : "Retry"}
                    </button>
                </p>
            )}
            <div className="dashboard-columns">
                <section>
                    <header>
                        <h2>{ko ? "시세와 알림" : "Prices and alerts"}</h2>
                        <button
                            type="button"
                            aria-expanded={editing}
                            disabled={busy}
                            onClick={() => {
                                setReport(undefined);
                                setEditing(!editing);
                            }}
                        >
                            {editing ? (ko ? "편집 닫기" : "Close editor") : ko ? "관심 목록 수정" : "Edit watchlist"}
                        </button>
                    </header>
                    {summary?.coins.some((row) => row.quote) ? (
                        <>
                            <QuoteTable
                                coins={summary.coins}
                                krw={summary.source === UPBIT_SOURCE}
                                mapae={summary.source === MAPAE_SOURCE}
                                rate={summary.fx && preferKrw ? summary.fx.krw / summary.fx.usd : undefined}
                            />
                            <p>
                                {summary.source} · {summary.at && <Stamp at={summary.at} time compact />}
                            </p>
                        </>
                    ) : (
                        <p>
                            {watch
                                ? ko
                                    ? "확인된 시세가 없습니다."
                                    : "No verified prices."
                                : ko
                                  ? "관심 코인을 고르면 여기에서 가격과 변동을 볼 수 있어요."
                                  : "Choose coins to follow their prices here."}
                        </p>
                    )}
                    {watch ? (
                        <div className="dashboard-settings">
                            <div>
                                <span>
                                    {ko ? "등락 알림" : "Price alerts"}{" "}
                                    <small>
                                        {watch.period === "close"
                                            ? ko
                                                ? "전일 대비"
                                                : "vs close"
                                            : rulePeriod(watch.period) === "hour"
                                              ? "1h"
                                              : "24h"}{" "}
                                        · ±{watch.threshold}%
                                    </small>
                                </span>
                                <button
                                    type="button"
                                    role="switch"
                                    aria-label={ko ? "등락 알림" : "Price alerts"}
                                    aria-checked={watch.alerts}
                                    disabled={busy || editing}
                                    onClick={() => save({...watch, alerts: !watch.alerts})}
                                >
                                    {watch.alerts ? (ko ? "켜짐" : "On") : ko ? "꺼짐" : "Off"}
                                </button>
                            </div>
                            <div>
                                <span>
                                    {ko ? "모닝 브리핑" : "Morning Brief"}{" "}
                                    <small>
                                        {watch.time} · {watch.zone}
                                    </small>
                                </span>
                                <button
                                    type="button"
                                    role="switch"
                                    aria-label={ko ? "모닝 브리핑" : "Morning Brief"}
                                    aria-checked={watch.daily}
                                    disabled={busy || editing}
                                    onClick={() => save({...watch, daily: !watch.daily})}
                                >
                                    {watch.daily ? (ko ? "켜짐" : "On") : ko ? "꺼짐" : "Off"}
                                </button>
                            </div>
                        </div>
                    ) : (
                        <a href={viewLink("daily")}>{ko ? "모닝 브리핑 미리보기" : "Preview Morning Brief"} <ArrowRightIcon size={16} aria-hidden="true" /></a>
                    )}
                </section>
                <section>
                    <header>
                        <h2>{ko ? "에이전트 일정" : "Agent schedule"}</h2>
                        <a href="#tools/agents">
                            {ko ? "실행 내역" : "Run history"} <ArrowRightIcon size={15} aria-hidden="true" />
                        </a>
                    </header>
                    {agents?.length === 0 && (
                        <p>
                            {ko ? "저장한 에이전트가 없습니다." : "No saved agents."}{" "}
                            <a href="#market">{ko ? "마켓 둘러보기" : "Browse the market"} <ArrowRightIcon size={16} aria-hidden="true" /></a>
                        </p>
                    )}
                    <ul className="dashboard-agents">
                        {agents?.map((agent) => (
                            <li key={agent.id}>
                                <div>
                                    <a href={"#tools/edit/" + agent.id}>
                                        <bdi>{agent.name}</bdi>
                                    </a>
                                    <small>
                                        {agent.issue ? (
                                            issue(agent.issue, ko)
                                        ) : agent.paused ? (
                                            ko ? (
                                                "일시정지"
                                            ) : (
                                                "Paused"
                                            )
                                        ) : agent.next ? (
                                            <>
                                                {ko ? "다음 " : "Next "}
                                                <Stamp at={agent.next} time compact />
                                            </>
                                        ) : ko ? (
                                            "직접 실행"
                                        ) : (
                                            "Manual"
                                        )}
                                    </small>
                                    {agent.latest !== null && (
                                        <button
                                            type="button"
                                            className="dashboard-last"
                                            disabled={busy}
                                            onClick={() => void act(agent, "read")}
                                        >
                                            {ko ? "최근 결과" : "Last result"}
                                            {agent.last && (
                                                <>
                                                    {" "}
                                                    · <Stamp at={agent.last} time compact />
                                                </>
                                            )}
                                            {agent.unread > 0 && <b>{ko ? `미확인 ${agent.unread}건` : `${agent.unread} unread`}</b>}
                                        </button>
                                    )}
                                </div>
                                {agent.cadence !== "manual" && (
                                    <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void act(agent, agent.paused ? "resume" : "pause")}
                                        aria-label={
                                            agent.name + " · " + (agent.paused ? (ko ? "재개" : "Resume") : ko ? "일시정지" : "Pause")
                                        }
                                    >
                                        {agent.paused ? <PlayIcon size={13} aria-hidden="true" /> : <PauseIcon size={13} aria-hidden="true" />}
                                        {agent.paused ? (ko ? "재개" : "Resume") : ko ? "일시정지" : "Pause"}
                                    </button>
                                )}
                            </li>
                        ))}
                    </ul>
                    {spend && (
                        <details className="dashboard-spend" ref={details}>
                            <DetailsSummary>
                                {ko ? "지출 내역" : "Spending breakdown"} · {MOCK_USDC.symbol}
                            </DetailsSummary>
                            <dl>
                                <div>
                                    <dt>{ko ? "직접 결제" : "Direct"}</dt>
                                    <dd>{spend.direct.amount}</dd>
                                </div>
                                <div>
                                    <dt>{ko ? "예약 결제" : "Scheduled"}</dt>
                                    <dd>{spend.scheduled.amount}</dd>
                                </div>
                            </dl>
                            <p>
                                {ko
                                    ? "GIWA 테스트넷에서 최근 30일간 시작한 결제 중 확인된 금액입니다. 가스 비용은 제외합니다."
                                    : "Confirmed GIWA testnet payments started in the last 30 days, excluding gas."}
                            </p>
                            <a href="#tools/costs">{ko ? "예약 지출 분석" : "Analyze scheduled spend"} <ArrowRightIcon size={16} aria-hidden="true" /></a>
                        </details>
                    )}
                </section>
            </div>
            {error && (
                <p role="alert" className="mkt-error">
                    {error}
                </p>
            )}
            {editing && (
                <div tabIndex={-1} ref={editor} className="dashboard-editor">
                    <WatchEditor initial={watch ?? draft} data={data} next={profile?.next} pending={busy} save={save} />
                </div>
            )}
            {report && (
                <section tabIndex={-1} ref={panel} className="dashboard-report kit">
                    <header>
                        <h2>{report.name}</h2>
                        <button type="button" onClick={() => setReport(undefined)}>
                            {ko ? "결과 닫기" : "Close result"}
                        </button>
                    </header>
                    <Suspense fallback={<p role="status">{ko ? "불러오는 중" : "Loading"}</p>}>
                        <Report result={report.result} ko={ko} />
                    </Suspense>
                </section>
            )}
        </div>
    );
}
