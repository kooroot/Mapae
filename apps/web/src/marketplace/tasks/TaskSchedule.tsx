import {ChevronDown} from "lucide-react";
import {useState} from "react";
import {MOCK_USDC} from "@mapae/shared";
import {useLocale} from "../../lib/locale";
import {parseBudget} from "../agent";
import {INTERVALS, MAX_PAYMENTS} from "./plan";

export const times = {
    ko: ["한 번", "매시간", "매일", "매주"],
    en: ["Once", "Hourly", "Daily", "Weekly"],
};

type Schedule = {
    every: number;
    runs: string;
    when: string | undefined;
    keep: string;
    gas: string;
};

export function TaskSchedule({value, change, limit}: {value: Schedule; change: (next: Schedule) => void; limit: number}) {
    const {locale} = useLocale();
    const ko = locale === "ko";
    const {every, runs, when, keep, gas} = value;
    const custom = keep !== "0" || gas !== "100";
    const [expanded, expand] = useState(custom);
    const invalidReserve = parseBudget(keep) === null;
    return (
        <>
            <h2 id="mk-schedule">{ko ? "실행 일정" : "Schedule"}</h2>
            <div className="mk-period">
                <div className="mk-switch" role="group" aria-labelledby="mk-schedule">
                    {INTERVALS.map((interval, i) => (
                        <button
                            type="button"
                            key={interval}
                            aria-pressed={interval === every}
                            onClick={() =>
                                change({
                                    ...value,
                                    every: interval,
                                    runs: interval === 0 ? "1" : String(Math.max(2, Number(runs) || 2)),
                                })
                            }
                        >
                            {times[locale][i]}
                        </button>
                    ))}
                </div>
                {every !== 0 && (
                    <label className="mk-runs">
                        {ko ? "실행 횟수" : "Runs"}
                        <input
                            type="number"
                            min="2"
                            max={limit}
                            value={runs}
                            onChange={(e) => change({...value, runs: e.target.value})}
                            required
                        />
                    </label>
                )}
            </div>
            <div className="mk-start" role="radiogroup" aria-labelledby="mk-start-label">
                <span id="mk-start-label">{ko ? "첫 실행" : "Start"}</span>
                <label>
                    <input
                        type="radio"
                        name="start"
                        checked={when === undefined}
                        onChange={() => change({...value, when: undefined})}
                    />
                    {ko ? "승인 직후" : "After approval"}
                </label>
                <label>
                    <input type="radio" name="start" checked={when !== undefined} onChange={() => change({...value, when: ""})} />
                    {ko ? "시간 지정" : "Set a time"}
                </label>
            </div>
            {when !== undefined && (
                <label>
                    {ko ? "시작 날짜와 시간" : "Start date and time"} · {Intl.DateTimeFormat().resolvedOptions().timeZone}
                    <input
                        type="datetime-local"
                        value={when}
                        required
                        onChange={(e) => change({...value, when: e.target.value})}
                    />
                </label>
            )}
            {(every !== 0 || when !== undefined) && (
                <p className="mkt-quiet">
                    {ko
                        ? `90일 이내에 최대 ${MAX_PAYMENTS}건까지 결제할 수 있습니다. 정기 작업은 첫 실행부터 같은 간격으로 반복합니다.`
                        : `Up to ${MAX_PAYMENTS} payments within 90 days. Recurring runs use fixed intervals from the start time.`}
                </p>
            )}
            <details
                className="mk-conditions"
                open={expanded}
                onToggle={(e) => expand(e.currentTarget.open)}
                onInvalid={() => expand(true)}
            >
                <summary>
                    <span>{ko ? "실행 조건" : "Run conditions"}</span>
                    <small>
                        {custom
                            ? `${keep || "—"} ${MOCK_USDC.symbol} · ${gas || "—"}%`
                            : ko
                              ? "최소 잔액과 네트워크 혼잡도"
                              : "Balance and network usage"}
                    </small>
                    <ChevronDown size={17} aria-hidden="true" />
                </summary>
                <div className="mk-input-pair">
                    <label>
                        {ko ? "남겨둘 최소 잔액" : "Balance to keep"} · {MOCK_USDC.symbol}
                        <input
                            value={keep}
                            onChange={(e) => change({...value, keep: e.target.value})}
                            inputMode="decimal"
                            aria-invalid={invalidReserve}
                            required
                        />
                    </label>
                    <label>
                        {ko ? "최대 블록 가스 사용률" : "Max block gas usage"} · %
                        <input
                            type="number"
                            min="1"
                            max="100"
                            required
                            value={gas}
                            onChange={(e) => change({...value, gas: e.target.value})}
                        />
                    </label>
                </div>
                <p className="mkt-quiet">
                    {ko
                        ? "결제 후 최소 잔액이 남지 않거나 블록 가스 사용률이 한도를 넘으면 해당 회차를 건너뜁니다."
                        : "A run is skipped if it would dip into your reserve or if block gas usage exceeds the limit."}
                </p>
            </details>
        </>
    );
}
