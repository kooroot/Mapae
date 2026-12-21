import {freshAt, MAPAE_INTERVAL, QUOTE_TTL, referenceSlot, validFeedTime, venueNames} from "@mapae/shared/briefing";
import {BRIEFING, type Observation} from "./alerts";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const majors = ["BTC", "ETH"];
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

const core = (detail?: string): Observation => ({name: BRIEFING, ok: !detail, detail});
const component = (part: string, detail?: string): Observation => ({name: BRIEFING + "/" + part, ok: !detail, detail});

function referenceChecks(index: unknown, now: number): Observation[] {
    if (!record(index) || !record(index.coins)) return [core("MAPAE reference prices unavailable")];
    const {at, coins, breadth} = index;
    if (!freshAt(at, now, QUOTE_TTL)) return [core("MAPAE reference expired or invalid (15m limit)")];

    const missing: string[] = [];
    const returns: string[] = [];
    for (const symbol of majors) {
        const quote = coins[symbol];
        if (!record(quote) || !positive(quote.usd) || !validFeedTime(symbol, quote.at, at)) missing.push(symbol);
        else if (!Number.isFinite(quote.day)) returns.push(symbol);
    }
    if (missing.length === majors.length) return [core("BTC and ETH reference prices missing, invalid or stale")];
    const gaps: string[] = [];
    if (missing.length) gaps.push(missing.join("/") + " reference missing, invalid or stale");
    if (returns.length) gaps.push(returns.join("/") + " 24h change missing");
    if (!record(breadth) || !count(breadth.score) || breadth.score > 100) gaps.push("breadth unavailable");
    const delayed = index.delayed === true || at < referenceSlot(now);
    return [
        core(),
        component("freshness", delayed ? "delayed reference, excluded from scheduled alerts and reports" : undefined),
        component("coverage", gaps.join(", ") || undefined),
    ];
}

// A pending UTC close is neither a new incident nor proof that a previous gap is resolved.
function historyIssue(week: unknown, now: number): string | null | undefined {
    const closing = now % DAY < 60 * MINUTE;
    if (closing && week === null) return null;
    if (!record(week) || !freshAt(week.checked, now, 70 * MINUTE) || !record(week.value)) return "GIWA history missing or stale";
    const {days} = week.value;
    if (!Array.isArray(days) || days.length !== 14) return "expected 14 complete UTC days";
    let pending = false;
    for (const [i, day] of days.entries()) {
        if (!record(day) || day.day !== new Date(now - (14 - i) * DAY).toISOString().slice(0, 10)) return "incorrect UTC dates";
        if (!count(day.payments)) return "invalid verified payment count";
        if (!count(day.count) && !(closing && day.count === null)) return "invalid transaction count";
        if (!(closing && day.system === null) && (!count(day.system) || !count(day.count) || day.system > day.count))
            return "invalid L1 record count";
        if (!(closing && day.active === null) && (!count(day.active) || (count(day.count) && day.active > day.count)))
            return "invalid active address count";
        if (day.count === null || day.system === null || day.active === null) pending = true;
    }
    return pending ? null : undefined;
}

function perpetualIssue(perps: unknown, now: number): string | undefined {
    if (!Array.isArray(perps)) return "BTC/ETH perpetuals unavailable";
    const missing = majors.filter(symbol => {
        const matches = perps.filter(p => record(p) && p.coin === symbol);
        const p = matches[0];
        return matches.length !== 1 || !freshAt(p.at, now, 2 * MAPAE_INTERVAL) || !positive(p.mark)
            || !Number.isFinite(p.funding) || !Number.isFinite(p.interest) || p.interest < 0 || !Number.isFinite(p.basis);
    });
    if (missing.length) return missing.join("/") + " perpetuals missing, invalid or stale";
}

type Venue = keyof typeof venueNames;
const known = (name: unknown): name is Venue => typeof name === "string" && Object.hasOwn(venueNames, name);

function venueChecks(comparison: unknown, now: number): Observation[] {
    // Only fixed public names and locally generated descriptions can enter D1 or Telegram.
    const invalid = [component("sources", "market comparison missing or invalid")];
    if (!record(comparison) || !Array.isArray(comparison.sources) || !Array.isArray(comparison.unavailable)) return invalid;
    const enabled = new Map<Venue, "active" | "limited" | "missing">();
    for (const name of comparison.sources) {
        if (!known(name) || enabled.has(name)) return invalid;
        enabled.set(name, "active");
    }
    for (const item of comparison.unavailable) {
        if (!record(item) || !known(item.venue) || enabled.has(item.venue) || typeof item.limited !== "boolean") return invalid;
        enabled.set(item.venue, item.limited ? "limited" : "missing");
    }
    // The deployed radar promises Hyperliquid even when no other comparison is configured.
    if (!enabled.has("hyperliquid")) enabled.set("hyperliquid", "missing");
    const checks = [component("sources")];
    for (const [venue, state] of enabled) {
        let issue: string | undefined;
        if (state !== "active") {
            const impact = venue === "hyperliquid" ? "BTC/ETH perpetuals and funding unavailable" : "spot comparison unavailable";
            issue = state === "limited" ? "HTTP 429 rate limited, " + impact : impact;
        } else if (!freshAt(comparison.checked, now, MAPAE_INTERVAL)) issue = "comparison missing or stale";
        else if (venue === "hyperliquid") issue = perpetualIssue(comparison.perps, now);
        checks.push(component(venueNames[venue], issue));
    }
    return checks;
}

/** One response, independent incident clocks. A transport failure gives no evidence of component recovery. */
export function briefingChecks(value: unknown, now: number): Observation[] {
    if (!record(value) || !Object.hasOwn(value, "mapae")) return [core("invalid briefing response")];
    const {status} = value;
    const network = record(status) && freshAt(status.checked, now, 10 * MINUTE) && record(status.value)
        && typeof status.value.network === "string" && status.value.network.trim().length > 0;
    const history = historyIssue(value.giwaWeek, now);
    return [
        ...referenceChecks(value.mapae, now),
        component("GIWA", network ? undefined : "network status missing or stale"),
        ...(history === null ? [] : [component("GIWA-history", history)]),
        ...venueChecks(value.comparison, now),
    ];
}

/** A valid comparison lists every configured venue, including any that are offline. */
export function retiredVenues(checks: Observation[], previous: ReadonlyMap<string, Observation>): Observation[] {
    if (!checks.some(c => c.name === BRIEFING + "/sources" && c.ok)) return [];
    return Object.values(venueNames).flatMap(venue => {
        const name = BRIEFING + "/" + venue;
        if (previous.get(name)?.ok !== false || checks.some(c => c.name === name)) return [];
        return [{name, ok: true, detail: "no longer configured"}];
    });
}
