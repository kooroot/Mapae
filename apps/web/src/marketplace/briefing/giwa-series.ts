import type {DailyReport} from "./daily";

type Day = NonNullable<DailyReport["giwaWeek"]>["value"]["days"][number];
export const metrics = ["count", "system", "active", "payments"] as const;
export type GiwaMetric = (typeof metrics)[number];

export function weeklySeries(days: Day[], metric: GiwaMetric) {
    const values = days.map((row) => row[metric]);
    if (values.length !== 14 || !values.every((n) => typeof n === "number")) return null;
    const sum = (from: number) => values.slice(from, from + 7).reduce((a, b) => a + b, 0);
    const previous = sum(0);
    const current = sum(7);
    // The same sender can be active on several days. Compare mean daily
    // addresses, never a sum presented as distinct weekly accounts.
    const divisor = metric === "active" ? 7 : 1;
    const max = Math.max(...values);
    const recent = values.slice(7);
    const peak = Math.max(...recent);
    const at = recent.indexOf(peak);
    return {
        values,
        max,
        previous: previous / divisor,
        current: current / divisor,
        change: previous ? (current - previous) / previous : null,
        average: current / 7,
        peak: at === recent.lastIndexOf(peak) ? {day: days[at + 7]!.day, value: peak} : null,
    };
}

// Compute the ratio from weekly totals. A daily percentage average would overweight quiet days.
export function networkMix(days: Day[]) {
    const total = weeklySeries(days, "count");
    const l1 = weeklySeries(days, "system");
    if (!total || !l1 || days.some((day) => day.system! > day.count!)) return null;
    const rate = (n: number, base: number) => (base > 0 ? n / base : null);
    const current = total.current - l1.current,
        previous = total.previous - l1.previous;
    const priorShare = rate(previous, total.previous);
    const share = rate(current, total.current);
    return {
        current,
        previous,
        share,
        delta: share === null || priorShare === null ? null : share - priorShare,
        system: l1.current,
        total: total.current,
        from: days[7]!.day,
        through: days[13]!.day,
    };
}
