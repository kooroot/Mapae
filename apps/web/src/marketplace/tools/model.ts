import {z} from "zod";
import {isAddress, isHash, zeroAddress} from "viem";
import {parsePublicOrigin} from "@mapae/shared/marketplace";
import {sensitiveInput} from "../agent";
import {validZone} from "../briefing/watch";
import {productRef} from "../checkout";
import {catalog, chainSteps, isAI, isReview, isTool, languages, limit, type Tool} from "./catalog";

// Browser validation runs under a nonce-only CSP. Skip Zod's dynamic code generation probe.
if (typeof window !== "undefined") z.config({jitless: true});

const clean = (max: number) =>
    z
        .string()
        .trim()
        .max(max)
        .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]*$/u);
const name = clean(56)
    .min(1)
    .refine((s) => !sensitiveInput(s), "sensitive")
    .regex(/^[^\r\n]+$/);
export const recipeSchema = z
    .strictObject({
        name,
        tool: z.custom<Tool>(isTool),
        locale: z.enum(["ko", "en"]),
        target: z.enum(Object.keys(languages) as (keyof typeof languages)[]),
        steps: z.array(z.enum(chainSteps)).max(limit.steps),
        instruction: clean(600).refine((s) => !sensitiveInput(s), "sensitive"),
    })
    .refine((r) => !isReview(r.tool) || (!r.steps.length && !r.instruction), "invalid_request");
export type Recipe = z.infer<typeof recipeSchema>;

// A recipe deliberately has no input, schedule, owner or execution flags.
export function recipeOf(plan: Plan): Recipe {
    const {name, tool, locale, target, steps, instruction} = plan;
    return {name, tool, locale, target, steps, instruction};
}
export const scheduleSchema = z.strictObject({
    cadence: z.enum(["manual", "hourly", "daily", "weekly"]),
    zone: z.string().refine(validZone),
    time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    day: z.number().int().min(0).max(6),
    notify: z.enum(["always", "changed"]),
    push: z.boolean(),
});
export type Schedule = z.infer<typeof scheduleSchema>;
export function listingRef(value: string) {
    const parts = value.split("/");
    return parts.length === 2 ? productRef({slug: parts[0], key: parts[1]}) : null;
}
export const planSchema = recipeSchema
    .safeExtend({
        inputs: z.array(clean(limit.text).min(1)).max(limit.sources),
        focus: clean(120).regex(/^[^\r\n]+$|^$/),
    })
    .superRefine((v, ctx) => {
        const problem = (message: string) => ctx.addIssue({code: "custom", message});
        if (!isTool(v.tool)) return;
        const type = catalog[v.tool].input;
        if (sensitiveInput(v.focus) || (type !== "transaction" && type !== "address" && v.inputs.some(sensitiveInput)))
            problem("sensitive");
        const n = v.inputs.length;
        const first = v.inputs[0] ?? "";
        const min =
            type === "account" || type === "listing"
                ? 0
                : type === "pair" || type === "market" || ["evidence", "competitors", "products", "trends"].includes(v.tool)
                  ? 2
                  : 1;
        const max =
            type === "listing" ? 1 : type === "sources" || (type === "page" && catalog[v.tool].group === "web") ? limit.sources : min;
        if (n < min || n > max) problem("count");
        if (type === "listing" && ((n && !listingRef(first)) || !["app", "node"].includes(v.focus))) problem("invalid_request");
        if (v.tool === "orders" && v.focus) problem("invalid_request");
        if (type === "sources" || type === "page") {
            const all = v.inputs.map(publicUrl);
            if (all.includes(null) || new Set(all).size !== n) problem("url");
        }
        if (type === "repository" && !/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(first)) problem("repository");
        if (v.tool === "releases" && v.focus && !publicUrl(v.focus)) problem("url");
        if (
            type === "market" &&
            (v.focus ||
                v.inputs.some((n) => !/^(?:0|[1-9]\d{0,2})(?:\.\d{1,6})?$/.test(n) || Number(n) <= 0) ||
                Number(first) > 100 ||
                Number(v.inputs[1]) > 0.5)
        )
            problem("signal_threshold");
        if (type === "repository" && /^.+\/\.+$/.test(first)) problem("repository");
        if (type === "address" && (!isAddress(first) || first.toLowerCase() === zeroAddress)) problem("address");
        if (type === "transaction" && !isHash(first)) problem("hash");
        if (
            (v.tool === "outliers" || v.tool === "whales") &&
            (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(v.focus) || Number(v.focus) <= 0)
        )
            problem("threshold");
        if (v.inputs.join("").length > limit.text) problem("length");
        if (v.instruction && !isAI(v.tool) && !v.steps.length) problem("add_ai");
    });
export type Plan = z.infer<typeof planSchema>;
export const uuid = z.uuid();
export const errors = [
    "blocked",
    "fetch",
    "size",
    "unsupported",
    "redirect",
    "empty",
    "no_price",
    "no_release",
    "offline",
    "ai_offline",
    "citation",
    "rate_limited",
    "agent_limit",
    "stale",
    "login_required",
    "invalid_request",
    "timeout",
    "table",
    "truncated",
    "no_schedule",
    "sensitive",
] as const;
export type Failure = (typeof errors)[number];
export class ToolError extends Error {
    constructor(readonly code: Failure) {
        super(code);
    }
}
export const failureOf = (e: unknown): Failure => (e instanceof ToolError ? e.code : "offline");
export type Output = {
    title: string;
    text: string;
    markdown?: true;
    table?: string[][];
    links?: {title: string; url: string}[];
    attentionRows?: number[];
    rowSummary?: string[];
    verdict?: "clear" | "review" | "unknown";
    summary?: string;
    advice?: string;
};
export type Result = {
    at: number;
    outputs: Output[];
    change: "initial" | "changed" | "same";
    ai: boolean;
    review?: "orders" | "giwa";
};
export type SavedAgent = {
    id: string;
    revision: string;
    plan: Plan;
    schedule: Schedule;
    next: number | null;
    last: number | null;
    paused: boolean;
    issue: Failure | null;
};
export type Run = {id: number; agent: string; at: number; changed: boolean; unread: boolean; failure: Failure | null};
export type Library = {agents: SavedAgent[]; runs: Run[]; more: boolean};
type Observation = {
    id: string;
    lines: string[];
    checked?: number;
    unavailable?: true;
    listedPrice?: string;
    throughBlock?: string;
    matched?: true;
};
export type Snapshot = Observation & {digest: string};
export type Sample = Observation & {output: Output};

export function publicUrl(value: string) {
    if (value.length > 1024 || /[\s\\#\x00-\x1f\x7f]/.test(value) || /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(value)) return null;
    const host = /^https:\/\/[^/?]+/i.exec(value)?.[0];
    const origin = parsePublicOrigin(host);
    if (!origin) return null;
    try {
        const u = new URL(value);
        if (
            u.origin !== origin ||
            u.username ||
            u.password ||
            u.href.length > 1400 ||
            /(?:^|\.)(?:localdomain|invalid|home\.arpa|onion|nip\.io|sslip\.io|localtest\.me|lvh\.me|localhost\.direct)$/i.test(
                u.hostname,
            )
        )
            return null;
        // Only public filtering parameters. Never pass credentials or signed download URLs.
        if (
            [...u.searchParams].some(
                ([k, v]) =>
                    !/^(?:q|query|page|p|lang|locale|id|category|sort|limit|offset|tag|type|product|item|sku|variant|format|symbol|currency|from|to|date|search|v)$/i.test(
                        k,
                    ) ||
                    v.length > 110 ||
                    /[\\/@:\x00-\x1f]/.test(v),
            )
        )
            return null;
        return u.href;
    } catch {
        return null;
    }
}
