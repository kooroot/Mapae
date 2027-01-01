import {ArrowRightIcon} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import {useLocale} from "../../lib/locale";
import type {Configure} from "../AgentDesk";
import {NetworkReport} from "../NetworkReport";
import type {Briefing} from "./api";
import {GiwaWeekChart} from "./GiwaWeek";
import {networkMix} from "./giwa-series";
import {Giwa} from "./MarketSummary";
import {Activity} from "./NativeActivity";
import {Source, Stamp} from "./source-link";
import {GIWA_NODE} from "./topics";
import "./explorer.css";

const integer = (n: number) => n.toLocaleString("en-US");
const signed = new Intl.NumberFormat("en-US", {signDisplay: "exceptZero", maximumFractionDigits: 2});

function Mix({data, ko}: {data: Briefing; ko: boolean}) {
    const mix = data.giwaWeek && networkMix(data.giwaWeek.value.days);
    if (!mix) return null;
    return (
        <section className="explorer-mix">
            <header>
                <h2>{ko ? "트랜잭션 구성" : "Transaction mix"}</h2>
                <small>
                    {mix.from} – {mix.through} UTC
                </small>
            </header>
            {mix.share !== null && (
                <svg className="explorer-share" viewBox="0 0 100 9" preserveAspectRatio="none" aria-hidden="true">
                    <rect width={100 * mix.share} height={9} />
                </svg>
            )}
            <div className="explorer-counts">
                <p>
                    {ko ? "L1 기록 제외" : "Excluding L1 data"} <b>{integer(mix.current)}</b>{" "}
                    {mix.share !== null && <span>({(100 * mix.share).toFixed(2)}%)</span>}
                </p>
                <p>
                    {ko ? "L1 정보 기록" : "L1 data records"} <b>{integer(mix.system)}</b>
                </p>
            </div>
            <p>
                {mix.delta !== null &&
                    (ko
                        ? `L1 기록을 제외한 비중은 전주 대비 ${signed.format(mix.delta * 100)}%p입니다. `
                        : `The share excluding L1 records changed by ${signed.format(mix.delta * 100)} percentage points week over week. `)}
                {ko
                    ? "나머지 트랜잭션에도 자동 실행과 실패한 호출이 포함될 수 있습니다."
                    : "Other transactions can include automated and reverted calls."}
            </p>
        </section>
    );
}

export function GiwaExplorer({data, stale, configure}: {data: Briefing; stale: boolean; configure: Configure}) {
    const ko = useLocale().locale === "ko";
    const node = data.nodeRelease?.value;
    return (
        <div className="giwa-explorer">
            <div className="explorer-overview">
                <div>
                    {stale && (
                        <p role="status">
                            {ko
                                ? "마지막으로 확인한 지표입니다. 새로고침해 주세요."
                                : "Showing the last available data. Refresh for new figures."}
                        </p>
                    )}
                    <GiwaWeekChart sample={data.giwaWeek} />
                    <Mix data={data} ko={ko} />
                </div>
                <aside aria-label={ko ? "프로젝트 소식" : "Project updates"}>
                    <Giwa data={data} explorer />
                    <div className="explorer-node">
                        <h2>{ko ? "노드 정식 버전" : "Node release"}</h2>
                        {node ? (
                            <p>
                                <Source href={node.url}>
                                    {GIWA_NODE} · {node.tag}
                                </Source>{" "}
                                <Stamp at={Date.parse(node.published)} />
                            </p>
                        ) : (
                            <p>
                                {ko ? "버전 확인 불가" : "Version unavailable"} ·{" "}
                                <Source href={"https://github.com/" + GIWA_NODE + "/releases"}>GitHub</Source>
                            </p>
                        )}
                        <a href="#tools/releases/giwa">
                            {ko ? "공지와 릴리스 추적" : "Track notices and releases"} <ArrowRightIcon size={16} aria-hidden="true" />
                        </a>
                    </div>
                </aside>
            </div>
            <details className="explorer-live">
                <DetailsSummary>{ko ? "최근 블록과 가스 사용률" : "Latest block and gas usage"}</DetailsSummary>
                <NetworkReport />
            </details>
            <div className="explorer-flows">
                <div>
                    <h2>{ko ? "주소별 테스트 토큰 입출금" : "Test token flows by address"}</h2>
                    <NetworkReport
                        name="flows"
                        actions={(address) => (
                            <div className="explorer-actions">
                                <button type="button" onClick={() => configure("wallet", address)}>
                                    {ko ? "지갑 분석" : "Wallet Analyst"} <ArrowRightIcon size={16} aria-hidden="true" />
                                </button>
                                <button type="button" onClick={() => configure("whales", address)}>
                                    {ko ? "대규모 이체 추적" : "Whale Watch"} <ArrowRightIcon size={16} aria-hidden="true" />
                                </button>
                            </div>
                        )}
                    />
                </div>
                <Activity />
            </div>
        </div>
    );
}
