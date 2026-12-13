import {parseListingPrice} from "@mapae/shared/marketplace";
import {type Address} from "viem";
import {parseBudget, sensitiveInput, units} from "../agent";
import {parseFacilitators, parseListing, record, type Listing} from "../checkout";
import {parseWatch, type Watch} from "./condition";
import {parseValues, type Values} from "../inputs";

export const MINUTE = 60_000;
export const INTERVALS = [0, 60, 1440, 10080] as const;
export const MAX_ITEMS = 4;
export const MAX_PAYMENTS = 24;
export const WINDOW = 15 * MINUTE;
export const HORIZON = 90 * 1440 * MINUTE;
export const HOUR = 60 * MINUTE;
export const ACTIONS = ["collect", "summarize", "translate", "actions", "email", "extract"] as const;
export type Action = (typeof ACTIONS)[number];
export type TaskItem = {listing: Listing; values: Values};
export type Plan = {
    id: string;
    name: string;
    locale: "ko" | "en";
    budget: string;
    start: number;
    every: number;
    runs: number;
    keep: string;
    maxGas: number;
    action: Action;
    watch?: Watch;
    facilitators: Address[];
    items: TaskItem[];
};
export const taskId = (id: unknown): id is string =>
    typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
export const due = (plan: Plan, run: number) => plan.start + run * plan.every * MINUTE;
export const ends = (plan: Plan) => due(plan, plan.runs - 1) + WINDOW;
export const eachCost = (items: TaskItem[]) => items.reduce((total, i) => total + parseListingPrice(i.listing.price)!, 0n);
export const totalCost = (plan: Plan) => eachCost(plan.items) * BigInt(plan.runs);

/** Rebuild in a fixed order. The digest of these fields is part of each signed root. */
export function parsePlan(raw: unknown): Plan | null {
    if (
        !record(raw) ||
        !taskId(raw.id) ||
        typeof raw.name !== "string" ||
        !raw.name.trim() ||
        raw.name.length > 60 ||
        /[\p{Cc}\p{Cf}]/u.test(raw.name) ||
        sensitiveInput(raw.name) ||
        (raw.locale !== "ko" && raw.locale !== "en") ||
        typeof raw.start !== "number" ||
        !Number.isSafeInteger(raw.start) ||
        raw.start < 1 ||
        raw.start > 4_000_000_000_000 ||
        raw.start % 1000 ||
        typeof raw.every !== "number" ||
        !INTERVALS.some((i) => i === raw.every) ||
        typeof raw.runs !== "number" ||
        !Number.isInteger(raw.runs) ||
        raw.runs < 1 ||
        (raw.every === 0) !== (raw.runs === 1) ||
        typeof raw.keep !== "string" ||
        typeof raw.budget !== "string" ||
        typeof raw.maxGas !== "number" ||
        !Number.isInteger(raw.maxGas) ||
        raw.maxGas < 1 ||
        raw.maxGas > 100 ||
        !ACTIONS.some((a) => a === raw.action) ||
        !Array.isArray(raw.items) ||
        raw.items.length < 1 ||
        raw.items.length > MAX_ITEMS ||
        raw.items.length * raw.runs > MAX_PAYMENTS
    )
        return null;
    const keep = parseBudget(raw.keep),
        budget = parseBudget(raw.budget);
    const facilitators = parseFacilitators(raw.facilitators);
    if (keep === null || !budget || !facilitators || new Set(facilitators).size !== facilitators.length) return null;
    const items: TaskItem[] = [];
    for (const entry of raw.items) {
        const listing = record(entry) && parseListing(entry.listing);
        if (!listing) return null;
        const values = parseValues(listing.fields ?? [], entry.values);
        if (
            !values ||
            items.some(
                (i) => i.listing.slug === listing.slug && i.listing.key === listing.key && JSON.stringify(i.values) === JSON.stringify(values),
            )
        )
            return null;
        items.push({listing, values});
    }
    // Hosted tickets are private redemption codes and stay out of the AI path.
    if (raw.action !== "collect" && !items.some((i) => i.listing.external)) return null;
    const plan: Plan = {
        id: raw.id,
        name: raw.name.trim(),
        locale: raw.locale,
        budget: units(budget),
        start: raw.start,
        every: raw.every,
        runs: raw.runs,
        keep: units(keep),
        maxGas: raw.maxGas,
        action: raw.action as Action,
        facilitators,
        items,
    };
    if (raw.watch !== undefined) {
        const watch = parseWatch(raw.watch);
        if (!watch || items.length < 2 || !items[0]!.listing.external) return null;
        plan.watch = watch;
    }
    return totalCost(plan) <= budget ? plan : null;
}

export function inHorizon(plan: Plan, now: number) {
    return plan.start >= now - 5 * MINUTE && ends(plan) <= now + HORIZON;
}

export function shouldRun(
    plan: Plan,
    run: number,
    clock: {now: number; gasUsed: bigint; gasLimit: bigint; balance: bigint},
    remaining: bigint,
) {
    if (clock.now < due(plan, run) || clock.now + MINUTE >= due(plan, run) + WINDOW) return "window";
    if (clock.gasLimit <= 0n || clock.gasUsed * 100n > BigInt(plan.maxGas) * clock.gasLimit) return "gas";
    const cost = eachCost(plan.items);
    if (clock.balance < cost + parseBudget(plan.keep)!) return "balance";
    if (remaining < cost) return "budget";
    return "go";
}
