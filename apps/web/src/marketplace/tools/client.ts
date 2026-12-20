import {z} from "zod";
import type {Address} from "viem";
import {MarketError, marketRequest} from "../client";
import {planSchema, scheduleSchema, errors, publicUrl, uuid, ToolError, type Plan, type Schedule} from "./model";

const code = z.enum(errors);
const positive = z.number().int().positive();
const page = z.strictObject({
    at: positive,
    change: z.enum(["changed", "same", "initial"]),
    ai: z.boolean(),
    review: z.enum(["giwa", "orders"]).optional(),
    outputs: z
        .array(
            z.strictObject({
                title: z.string(),
                text: z.string(),
                attentionRows: z.array(z.number().int().nonnegative().max(9)).max(10).optional(),
                rowSummary: z.array(z.string()).max(10).optional(),
                verdict: z.enum(["clear", "review", "unknown"]).optional(),
                summary: z.string().optional(),
                advice: z.string().optional(),
                markdown: z.literal(true).optional(),
                table: z.array(z.array(z.string())).optional(),
                links: z.array(z.strictObject({title: z.string(), url: z.string().refine((v) => !!publicUrl(v))})).optional(),
            }),
        )
        .min(1)
        .max(8),
});
const ref = z.strictObject({id: uuid, revision: uuid});
const library = z.strictObject({
    agents: z.array(
        ref.extend({
            plan: planSchema,
            schedule: scheduleSchema,
            paused: z.boolean(),
            next: positive.nullable(),
            last: positive.nullable(),
            issue: code.nullable(),
        }),
    ),
    runs: z.array(
        z.strictObject({id: positive, agent: uuid, at: positive, changed: z.boolean(), unread: z.boolean(), failure: code.nullable()}),
    ),
    more: z.boolean(),
});

async function call<T>(schema: z.ZodType<T>, body: object, owner?: Address): Promise<T> {
    const value = await marketRequest(owner ? "/agents" : "/tools", {owner, method: "POST", body, timeout: 120000});
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    const issue = z.strictObject({failure: code}).safeParse(value);
    if (issue.success) throw new ToolError(issue.data.failure);
    throw new MarketError("invalid_response");
}
export const preview = (plan: Plan, owner?: Address) => call(page, {action: "preview", plan}, owner);
export const list = (owner: Address, before?: number) => call(library, {action: "list", before}, owner);
export const read = (owner: Address, run: number) =>
    call(z.strictObject({result: page.nullable(), failure: code.nullable()}), {action: "read", run}, owner);
export const save = (owner: Address, plan: Plan, schedule: Schedule, editing?: z.infer<typeof ref>) =>
    call(ref, {action: "save", plan, schedule, editing}, owner);
export const start = (owner: Address, {id, revision}: z.infer<typeof ref>) => call(page, {action: "start", id, revision}, owner);
export const control = (owner: Address, {id, revision}: z.infer<typeof ref>, action: "delete" | "pause" | "resume") =>
    call(z.strictObject({ok: z.literal(true)}), {action, id, revision}, owner);
