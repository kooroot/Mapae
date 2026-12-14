import {TZDateMini} from "@date-fns/tz";
import type {Schedule} from "./model";

// Compute the next civil slot. Adding a fixed 24 hours moves local wall time on DST days.
export function nextCheck(s: Schedule, now: number) {
    if (s.cadence === "manual") return null;
    const time = new TZDateMini(now, s.zone);
    const hour = Number(s.time.slice(0, 2)),
        minute = Number(s.time.slice(3));
    if (s.cadence === "hourly") {
        const date = new Date(now);
        date.setUTCSeconds(0, 0);
        const delta = (minute - time.getMinutes() + 60) % 60;
        return +date + (delta || 60) * 60_000;
    }
    const weekly = s.cadence === "weekly";
    if (weekly) time.setDate(time.getDate() + ((s.day - time.getDay() + 7) % 7));
    time.setHours(hour, minute, 0, 0);
    if (+time <= now) {
        time.setDate(time.getDate() + (weekly ? 7 : 1));
        time.setHours(hour, minute, 0, 0);
    }
    if (!Number.isSafeInteger(+time) || +time <= now) throw Error("invalid_time");
    return +time;
}
