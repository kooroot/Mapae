import {freshAt, giwaExplorerLines, giwaNetworkStates, MAPAE_INTERVAL, QUOTE_TTL, referenceSlot, validFeedTime, venueNames} from "@mapae/shared/briefing";
import {BRIEFING, type Observation} from "./alerts";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
// Blockscout's active_accounts_group runs at 04:00 UTC. Only allow a pending
// final day when the preceding 13 days have already passed all checks.
// https://github.com/blockscout/blockscout-rs/blob/main/stats/config/blockscout_instance/update_groups.json
const ACTIVE_CLOSE = 4 * 60 * MINUTE;
const majors = ["BTC", "ETH"];
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

const core = (detail?: string): Observation => ({name: BRIEFING, ok: !detail, detail});
const component = (part: string, detail?: string): Observation => ({name: BRIEFING + "/" + part, ok: !detail, detail});
const missingFeed = (part: string, detail: string): Observation => ({...component(part, detail), confirm: true});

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
        delayed ? missingFeed("freshness", "delayed reference on OP, excluded from scheduled alerts and reports") : component("freshness"),
        component("coverage", gaps.join(", ") || undefined),
    ];
}

function statusCheck(status: unknown, now: number): Observation {
    if (!record(status) || !record(status.value)) return missingFeed("GIWA", "GIWA status page unavailable");
    if (!freshAt(status.checked, now, 10 * MINUTE)) return missingFeed("GIWA", "GIWA status page snapshot stale");
    const network = status.value.network;
    const state = giwaNetworkStates.find(s => s === network);
    if (!state) return missingFeed("GIWA", "GIWA status page missing Testnet state");
    return component("GIWA", state === "operational" ? undefined : "GIWA status page reports Testnet " + state);
}

// A pending UTC close is neither a new incident nor proof that a previous gap is resolved.
function historyCheck(week: unknown, now: number): Observation | null {
    const name = "GIWA-history";
    const closing = now % DAY < 60 * MINUTE;
    if (closing && week === null) return null;
    if (!record(week) || !freshAt(week.checked, now, 70 * MINUTE) || !record(week.value))
        return missingFeed(name, "GIWA explorer history missing or stale");
    const {days, rejected} = week.value;
    if (!Array.isArray(days) || days.length !== 14) return component(name, "expected 14 complete UTC days");
    if (rejected !== undefined) {
        const series = giwaExplorerLines.filter(id => Array.isArray(rejected) && rejected.includes(id));
        return component(name, series.length ? "rejected GIWA explorer series " + series.join(", ") : "invalid GIWA explorer metadata");
    }
    const gaps = new Set<string>();
    let pendingActive = false;
    for (const [i, day] of days.entries()) {
        if (!record(day) || day.day !== new Date(now - (14 - i) * DAY).toISOString().slice(0, 10)) return component(name, "incorrect UTC dates");
        if (!count(day.payments)) return component(name, "invalid verified payment count");
        if (day.count === null) gaps.add("transactions");
        else if (!count(day.count)) return component(name, "invalid transaction count");
        if (day.system === null) gaps.add("L1 records");
        else if (!count(day.system) || !count(day.count) || day.system > day.count) return component(name, "invalid L1 record count");
        if (day.active === null && i === 13 && now % DAY < ACTIVE_CLOSE) pendingActive = true;
        else if (day.active === null) gaps.add("active addresses");
        else if (!count(day.active) || (count(day.count) && day.active > day.count)) return component(name, "invalid active address count");
    }
    if (gaps.size) return closing ? null : missingFeed(name, "GIWA explorer missing " + [...gaps].join(", "));
    return pendingActive ? null : component(name);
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
    const history = historyCheck(value.giwaWeek, now);
    return [
        ...referenceChecks(value.mapae, now),
        statusCheck(value.status, now),
        ...(history ? [history] : []),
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
