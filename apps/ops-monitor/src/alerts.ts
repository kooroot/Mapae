/**
 * Persist the observation even when we wait to page. A failed row with no notification
 * time has not been announced, so a quick recovery needs no Telegram message.
 */
export const REMINDER_MS = 60 * 60_000;
const CONFIRM_MS = 10 * 60_000;
const FEED_REMINDER_MS = 6 * REMINDER_MS;
/**
 * Cron ticks are not exactly five minutes apart. Without slack an hourly reminder due at
 * 60:00 lands on the tick at 64:59 or, when that tick ran a second early, at 69:59.
 */
const REMINDER_SLACK_MS = 60_000;

export interface AlertRow {
    name: string;
    ok: boolean;
    /** When the current state began. */
    since: number;
    /** When this state was last announced. Null while a warning awaits confirmation. */
    lastNotified: number | null;
}

export type AlertEvent = "failed" | "still_failing" | "recovered";

export interface Observation {
    name: string;
    ok: boolean;
    /** A short operator-facing description. Never a secret, a URL with a key, or a raw error. */
    detail?: string;
    /** A missing external feed can recover between ticks. Only applies to WARN. */
    confirm?: true;
}

// Each component has its own binary incident and recovery clock in alert_state.
// A total failure of the endpoint never closes a component we could not observe.
export const BRIEFING = "market-briefing";
export function checkLevel(check: Observation) {
    if (check.ok) return "OK";
    return check.name.startsWith(BRIEFING + "/") ? "WARN" : "FAIL";
}

export function overallLevel(checks: Observation[]) {
    const levels = checks.map(checkLevel);
    return levels.includes("FAIL") ? "FAIL" : levels.includes("WARN") ? "WARN" : "OK";
}

export interface Transition {
    row: AlertRow;
    /** Null when nothing changed that anyone needs to hear about. */
    event: AlertEvent | null;
    detail?: string;
}

export function transition(previous: AlertRow | null, observed: Observation, now: number): Transition {
    const {name, ok, detail} = observed;
    if (ok) {
        if (previous?.ok) return {row: previous, event: null};
        if (!previous || previous.lastNotified === null)
            return {row: {name, ok, since: now, lastNotified: null}, event: null};
        return {row: {name, ok, since: now, lastNotified: now}, event: "recovered", detail};
    }
    const confirm = observed.confirm && checkLevel(observed) === "WARN";
    const incident = previous && !previous.ok ? previous : {name, ok, since: now, lastNotified: null};
    if (incident.lastNotified === null) {
        if (confirm && now - incident.since < CONFIRM_MS - REMINDER_SLACK_MS)
            return {row: incident, event: null};
        return {row: {...incident, lastNotified: now}, event: "failed", detail};
    }
    if (now - incident.lastNotified >= (confirm ? FEED_REMINDER_MS : REMINDER_MS) - REMINDER_SLACK_MS)
        return {row: {...incident, lastNotified: now}, event: "still_failing", detail};
    return {row: incident, event: null};
}

function duration(ms: number): string {
    const minutes = Math.max(0, Math.round(ms / 60_000));
    return minutes < 120 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${minutes % 60 ? `${minutes % 60}m` : ""}`;
}

/** One message per tick, however many checks moved, so an outage is one notification. */
export function alertMessage(transitions: Transition[], previous: Map<string, AlertRow>, now: number): string | null {
    const lines = transitions.flatMap(({row, event, detail}) => {
        if (!event) return [];
        const before = previous.get(row.name);
        const age = event === "still_failing" ? ` for ${duration(now - row.since)}`
            : event === "recovered" && before ? ` after ${duration(now - before.since)}` : "";
        const level = checkLevel(row);
        const label = event === "recovered" ? "RECOVERED" : event === "still_failing" && level === "FAIL" ? "STILL FAILING" : level;
        return [`${label} ${row.name}${age}${detail ? ` — ${detail}` : ""}`];
    });
    return lines.length ? `[mapae ops]\n${lines.join("\n")}` : null;
}

export const COLLECTOR_KINDS = ["hourly", "daily"] as const;
export type CollectorKind = (typeof COLLECTOR_KINDS)[number];

/** One missed run plus slack: an hourly job is late at 2h, a daily one at 26h. */
export const HEARTBEAT_MAX_AGE_MS: Record<CollectorKind, number> = {hourly: 2 * 60 * 60_000, daily: 26 * 60 * 60_000};

/**
 * A stopped collector cannot report a missed run. The Worker detects a missing heartbeat.
 *
 * A kind with no heartbeat at all yields no observation: before the collector's first
 * ingest there is nothing to be late against, and alerting from deploy time would page
 * about a collector that was never installed. The cost is that a collector which never
 * starts is not noticed here — the first successful ingest is what arms this alarm.
 */
export function heartbeatObservations(heartbeats: ReadonlyMap<CollectorKind, number>, now: number): Observation[] {
    return COLLECTOR_KINDS.flatMap(kind => {
        const at = heartbeats.get(kind);
        if (at === undefined) return [];
        const age = now - at;
        return [{name: `collector-heartbeat-${kind}`, ok: age <= HEARTBEAT_MAX_AGE_MS[kind], detail: age > HEARTBEAT_MAX_AGE_MS[kind] ? `last ${kind} ingest ${duration(age)} ago` : undefined}];
    });
}
