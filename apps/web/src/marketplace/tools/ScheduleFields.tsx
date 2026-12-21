import {useId} from "react";
import type {Schedule as Settings} from "./model";
import {nextCheck} from "./time";
import {when} from "./Report";
import {validZone} from "../briefing/watch";

export function Schedule({
    ko,
    schedule: s,
    change,
    changesOnly,
    firstMatch,
}: {
    ko: boolean;
    schedule: Settings;
    change: (v: Partial<Settings>) => void;
    changesOnly?: boolean;
    firstMatch?: boolean;
}) {
    const id = useId();
    const next = validZone(s.zone) && /^\d\d:\d\d$/.test(s.time) ? nextCheck(s, Date.now()) : null;
    return (
        <>
            <div className="kit-pair">
                <label className="kit-field">
                    {ko ? "실행 주기" : "Schedule"}
                    <select value={s.cadence} onChange={(e) => change({cadence: e.target.value as Settings["cadence"]})}>
                        <option value="manual">{ko ? "직접 실행" : "Manual"}</option>
                        <option value="hourly">{ko ? "매시간" : "Hourly"}</option>
                        <option value="daily">{ko ? "매일" : "Daily"}</option>
                        <option value="weekly">{ko ? "매주" : "Weekly"}</option>
                    </select>
                </label>
                {s.cadence !== "manual" && (
                    <label className="kit-field">
                        {s.cadence === "hourly" ? (ko ? "매시 실행 분" : "Minute of hour") : ko ? "실행 시각" : "Time"}
                        {s.cadence === "hourly" ? (
                            <select value={s.time.slice(-2)} onChange={(e) => change({time: s.time.slice(0, 3) + e.target.value})}>
                                {Array.from({length: 60}, (_, i) => String(i).padStart(2, "0")).map((v) => (
                                    <option key={v}>{v}</option>
                                ))}
                            </select>
                        ) : (
                            <input type="time" value={s.time} required onChange={(e) => change({time: e.target.value})} />
                        )}
                    </label>
                )}
            </div>
            {s.cadence !== "manual" && (
                <>
                    <div className="kit-pair">
                        {s.cadence === "weekly" && (
                            <label className="kit-field">
                                {ko ? "요일" : "Day"}
                                <select value={s.day} onChange={(e) => change({day: Number(e.target.value)})}>
                                    {(ko
                                        ? ["일", "월", "화", "수", "목", "금", "토"]
                                        : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
                                    ).map((d, i) => (
                                        <option key={d} value={i}>
                                            {d}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        )}
                        <label className="kit-field">
                            {ko ? "시간대" : "Time zone"}
                            <input value={s.zone} list={id} onChange={(e) => change({zone: e.target.value})} />
                            <datalist id={id}>
                                {[
                                    "UTC",
                                    "Asia/Seoul",
                                    "Australia/Brisbane",
                                    "America/New_York",
                                    "Europe/London",
                                    Intl.DateTimeFormat().resolvedOptions().timeZone,
                                ]
                                    .filter((z, i, a) => a.indexOf(z) === i)
                                    .map((z) => (
                                        <option key={z}>{z}</option>
                                    ))}
                            </datalist>
                        </label>
                    </div>
                    {!changesOnly && (
                        <label className="kit-field">
                            {ko ? "알림 조건" : "Notify me"}
                            <select value={s.notify} onChange={(e) => change({notify: e.target.value as Settings["notify"]})}>
                                <option value="changed">{ko ? "변경이 있을 때만" : "Only when changed"}</option>
                                <option value="always">{ko ? "매 실행 후" : "After each run"}</option>
                            </select>
                        </label>
                    )}
                    {changesOnly ? (
                        <p className="kit-muted">
                            {ko
                                ? "첫 실행 이후 변경이나 조회 실패·복구가 있을 때만 알립니다."
                                : "The first run sets a baseline. You’ll be notified of changes, outages and recovery."}
                        </p>
                    ) : (
                        s.notify === "changed" && (
                            <p className="kit-muted">
                                {ko
                                    ? firstMatch
                                        ? "첫 실행도 기준에 닿으면 알려드립니다. 이후에는 새 이체나 기준 상태의 변화를 알립니다."
                                        : "첫 실행은 비교 기준으로 저장해요. 변화가 없으면 후속 AI 단계를 건너뛰어요."
                                    : firstMatch
                                      ? "The first run alerts on a match. Later alerts cover new transfers or changes in threshold status."
                                      : "The first run sets the baseline. Unchanged data skips further AI work."}
                            </p>
                        )
                    )}
                    <label className="kit-check">
                        <input type="checkbox" checked={s.push} onChange={(e) => change({push: e.target.checked})} />
                        {ko ? "브리핑 알림함과 연결한 기기에도 알리기" : "Also notify my briefing inbox and linked device"}
                    </label>
                    {(!changesOnly || s.push) && (
                        <p className="kit-muted">
                            {ko
                                ? "기본 알림은 내 에이전트에서 확인하세요. 기기 알림은 "
                                : "New reports appear in My agents. Additional notifications require "}
                            <a href="#briefing/watch" target="_blank" rel="noopener">
                                {ko ? "브리핑 설정" : "Briefing settings"}
                            </a>
                            {ko ? "에서 푸시를 켜야 받을 수 있습니다." : " and push permission on this device."}
                        </p>
                    )}
                    {next ? (
                        <p className="kit-next">
                            {ko ? "첫 예약" : "First run"} · {when(next, ko, s.zone)} · {s.zone}
                        </p>
                    ) : (
                        <p className="mkt-error">{ko ? "시간대와 시각을 확인하세요." : "Check time and zone."}</p>
                    )}
                </>
            )}
        </>
    );
}
