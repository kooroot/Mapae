import type {Address, Hex} from "viem";
import type {Payload} from "@mapae/shared/delivery";
import {record} from "../checkout";
import {parsePlan, type Plan} from "./plan";

export const STATES = ["active", "paused", "cancelled", "done"] as const;
export const STEP_STATES = ["ready", "sent", "paid", "skipped", "failed", "cancelled"] as const;
export type TaskState = (typeof STATES)[number];
export type StepState = (typeof STEP_STATES)[number];
export type TaskRow = {
    id: string;
    owner: string;
    payer: Address;
    plan: string;
    created: number;
    expires: number;
    budget: number;
    state: TaskState;
    next_at: number | null;
    lease: string | null;
    claimed_until: number;
};
export type StepRow = {
    task: string;
    pos: number;
    agent: Address;
    leaf: Hex;
    pay_to: Address;
    price: number;
    due: number;
    expires: number;
    permit: string | null;
    state: StepState;
    reason: string | null;
    started: number | null;
    block_start: string | null;
    checked: number | null;
    tx: Hex | null;
    result: string | null;
};
export type Result = Payload & {analysis?: string; analysisUnavailable?: boolean};
export type TaskStep = Pick<StepRow, "pos" | "agent" | "price" | "state" | "reason" | "due" | "started" | "tx"> & {available: boolean};
export type Task = {plan: Plan; payer: Address; created: number; state: TaskState; next: number | null; steps: TaskStep[]};
export type Control = "pause" | "resume" | "cancel" | "stop-all";
export type TaskPage = {tasks: Task[]; more: boolean};

export function parseTasks(value: unknown): TaskPage {
    if (!record(value) || !Array.isArray(value.tasks) || value.tasks.length > 20 || typeof value.more !== "boolean")
        throw new Error("task_response");
    for (const row of value.tasks) {
        const plan = record(row) && parsePlan(row.plan);
        if (
            !plan ||
            !STATES.some((s) => s === row.state) ||
            typeof row.payer !== "string" ||
            !Number.isSafeInteger(row.created) ||
            !Array.isArray(row.steps) ||
            row.steps.length !== plan.items.length * plan.runs
        )
            throw new Error("task_response");
        for (const [pos, step] of row.steps.entries()) {
            if (
                !record(step) ||
                step.pos !== pos ||
                !STEP_STATES.some((s) => s === step.state) ||
                typeof step.agent !== "string" ||
                !Number.isSafeInteger(step.due) ||
                !Number.isSafeInteger(step.price) ||
                typeof step.available !== "boolean" ||
                !(step.tx === null || (typeof step.tx === "string" && /^0x[\da-f]{64}$/i.test(step.tx)))
            )
                throw new Error("task_response");
        }
    }
    return {tasks: value.tasks, more: value.more};
}
