import {DetailsSummary} from "../../components/DetailsSummary";
import {useState} from "react";
import {useLocale} from "../../lib/locale";
import type {DailyReport} from "./daily";
import {metrics, weeklySeries, type GiwaMetric} from "./giwa-series";
import {Source} from "./source-link";
import {SOURCES} from "./topics";
import "./giwa-week.css";

const count = (n: number) => n.toLocaleString("en-US", {maximumFractionDigits: 1});
const label = (day: string) => day.slice(5).replace("-", "/");
const percent = new Intl.NumberFormat("en-US", {style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 2});
const names = {
    ko: {count: "일일 트랜잭션", system: "시스템 · L1 기록", active: "활성 주소", payments: "MAPAE 결제"},
    en: {count: "Daily transactions", system: "System · L1 data", active: "Active addresses", payments: "MAPAE payments"},
};

export function GiwaWeekChart({sample}: {sample: DailyReport["giwaWeek"]}) {
    const {locale} = useLocale();
    const ko = locale === "ko";
    const [metric, setMetric] = useState<GiwaMetric>("count");
    const explorer = <Source href={SOURCES.explorer + "/stats"}>GIWA Explorer</Source>;
    if (!sample)
        return (
            <p className="brief-source giwa-week-missing">
                {ko
                    ? "GIWA 탐색기에서 최근 14일 통계를 확인할 수 없습니다."
                    : "The last 14 days of GIWA Explorer data are unavailable."}{" "}
                {explorer}
            </p>
        );
    const {days} = sample.value;
    const last = days[13]!;
    const series = weeklySeries(days, metric);
    const unit = (key: GiwaMetric) => (ko ? (key === "active" ? "개" : "건") : "");
    const caption = names[locale][metric];
    const range = (index: number) => label(days[index]!.day) + " – " + label(days[index + 6]!.day);
    const nonL1 = typeof last.count === "number" && typeof last.system === "number" ? count(last.count - last.system) : null;
    const note = {
        count: ko ? "시스템 트랜잭션과 실패한 호출도 포함합니다." : "Includes system transactions and reverted transactions.",
        system: ko
            ? "이더리움 L1 정보를 GIWA에 기록한 시스템 트랜잭션만 셉니다."
            : "Counts only system transactions that record Ethereum L1 data on GIWA.",
        active: ko
            ? "하루 동안 트랜잭션을 보낸 주소를 한 번씩 셉니다. 봇과 시스템 주소도 포함됩니다."
            : "Each sending address counts once per day, including bots and system addresses.",
        payments: ko
            ? "MAPAE에서 영수증을 확인한 테스트넷 x402 결제입니다. 데모 상점도 포함합니다."
            : "Testnet x402 payments with receipts verified by MAPAE, including demo shops.",
    }[metric];
    const definition = {
        count: ko
            ? "GIWA 탐색기가 UTC 기준으로 블록에 포함된 트랜잭션을 집계합니다. 블록 제안 자체는 세지 않습니다."
            : "GIWA Explorer counts transactions included in blocks by UTC day. Proposing a block adds no separate transaction.",
        system: ko
            ? "탐색기의 전체 건수와 L1 기록 제외 건수의 차이입니다. 블록 제안 자체는 세지 않습니다. L1 기록을 뺀 수치에도 봇과 실패한 호출이 포함됩니다."
            : "We subtract the explorer’s count excluding L1 attributes from the total. Proposing a block adds no separate transaction. Other calls can include bots and failed executions.",
        active: ko
            ? "한 사람이 여러 주소를 쓸 수 있습니다. 같은 주소가 여러 날 활동할 수 있어 7일 비교에는 일평균을 씁니다."
            : "One person can use many addresses. We compare daily averages because the same address can appear on multiple days.",
        payments: ko
            ? "주문일(UTC) 기준입니다. 바로 구매와 예약 구매에서 결제 영수증이 확인된 건만 셉니다. 서명만 한 주문과 배포 검증용 상점은 제외합니다."
            : "Grouped by UTC order date. Direct and scheduled purchases count once after receipt verification. Orders with only a signature and release checks are excluded.",
    }[metric];
    return (
        <section className="giwa-week" aria-label={ko ? "GIWA 테스트넷 활동" : "GIWA testnet activity"}>
            <div className="giwa-week-head">
                <strong>GIWA Sepolia</strong>
                <span>
                    {ko ? "테스트넷" : "Testnet"} · {last.day} UTC
                </span>
            </div>
            <div className="giwa-week-stats" role="group" aria-label={ko ? "추이를 볼 지표" : "Chart metric"}>
                {metrics.map((key) => (
                    <button type="button" key={key} aria-pressed={key === metric} onClick={() => setMetric(key)}>
                        <span>{names[locale][key]}</span>
                        <strong>
                            {typeof last[key] !== "number" ? (
                                "—"
                            ) : (
                                <>
                                    {count(last[key])}
                                    {ko && <small>{unit(key)}</small>}
                                </>
                            )}
                        </strong>
                    </button>
                ))}
            </div>
            <div aria-live="polite" aria-atomic="true">
                {series ? (
                    <>
                        <div className="giwa-week-summary">
                            <span>
                                {metric === "active"
                                    ? ko
                                        ? "최근 7일 일평균"
                                        : "7-day daily average"
                                    : ko
                                      ? "최근 7일 합계"
                                      : "7-day total"}{" "}
                                <b>
                                    {count(series.current)}
                                    {unit(metric)}
                                </b>
                            </span>
                            <span>
                                {ko ? "직전 7일 대비" : "vs prior 7 days"}{" "}
                                <b>{series.change === null ? (ko ? "비교 불가" : "No baseline") : percent.format(series.change)}</b>
                            </span>
                        </div>
                        {series.max > 0 ? (
                            <>
                                <svg className="giwa-week-plot" viewBox="0 0 700 120" aria-hidden="true" preserveAspectRatio="none">
                                    {series.values.map((value, i) => {
                                        const height = (120 * value) / series.max;
                                        return (
                                            <rect
                                                key={days[i]!.day}
                                                x={i * 49 + (i >= 7 ? 22 : 0)}
                                                y={120 - height}
                                                width="41"
                                                height={height}
                                                rx="2"
                                            >
                                                <title>
                                                    {days[i]!.day} · {count(value)}
                                                </title>
                                            </rect>
                                        );
                                    })}
                                </svg>
                                <div className="giwa-week-legend">
                                    <span>{range(0)}</span>
                                    <span>{range(7)}</span>
                                </div>
                            </>
                        ) : (
                            <p className="giwa-week-empty">
                                {ko ? "최근 14일 모두 0" + unit(metric) + "입니다." : "Zero on all 14 days."}
                            </p>
                        )}
                    </>
                ) : (
                    <p className="giwa-week-empty">
                        {ko ? "이 지표의 14일치 자료를 확인할 수 없습니다." : "No complete 14-day series for this metric."}
                    </p>
                )}
                <p className="giwa-week-note">
                    {note}{" "}
                    {nonL1 !== null && (metric === "system" || metric === "count") && (
                        <span>{ko ? "L1 기록 제외 " + nonL1 + "건" : nonL1 + " excluding L1 records"}</span>
                    )}
                </p>
            </div>
            <div className="giwa-week-footer">
                <details>
                    <DetailsSummary>{ko ? "날짜별 수치와 집계 기준" : "Daily figures and method"}</DetailsSummary>
                    <p className="giwa-week-definition">{definition}</p>
                    {series && (
                        <>
                            {series.max > 0 && (
                                <p className="giwa-week-detail">
                                    {ko
                                        ? "최근 7일 하루 평균 " + count(series.average) + unit(metric)
                                        : "Daily average over 7 days " + count(series.average)}
                                    {series.peak && (
                                        <span>
                                            {" "}
                                            · {ko ? "최고" : "Peak"} {label(series.peak.day)} ({count(series.peak.value)}
                                            {unit(metric)})
                                        </span>
                                    )}
                                </p>
                            )}
                            <table>
                                <thead>
                                    <tr>
                                        <th scope="col">UTC</th>
                                        <th scope="col">{caption}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {days.toReversed().map((row) => (
                                        <tr key={row.day}>
                                            <th scope="row">{row.day}</th>
                                            <td>{count(row[metric]!)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                                <tfoot>
                                    <tr>
                                        <th scope="row">
                                            {metric === "active"
                                                ? ko
                                                    ? "직전 7일 일평균"
                                                    : "Prior daily average"
                                                : ko
                                                  ? "직전 7일 합계"
                                                  : "Prior 7 days"}
                                        </th>
                                        <td>{count(series.previous)}</td>
                                    </tr>
                                </tfoot>
                            </table>
                        </>
                    )}
                </details>
                {metric === "payments" ? <span>MAPAE · x402</span> : explorer}
            </div>
        </section>
    );
}
