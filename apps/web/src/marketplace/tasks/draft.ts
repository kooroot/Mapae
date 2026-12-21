import {toTokenAmount} from "@mapae/shared";
import {units, type Product} from "../agent";
import {MAX_ITEMS, MAX_PAYMENTS, type Action} from "./plan";

/** In memory only. Exclude field values, comparison data, quotes, approvals and signatures. */
export type Draft = {
    products: Product[];
    budget: string;
    every: number;
    runs: number | string;
    action: Action;
    when: string | undefined;
    editing?: {name: string; keep: string; gas: string; watch: boolean};
};

/** Only explicit local clock times prefill the editable schedule. No model output controls it. */
function localStart(text: string, now: Date): string {
    const ko = /(?<!\d)(?:(오전|오후)\s*)?(\d{1,2})\s*시(?!간)(?:\s*(\d{1,2})\s*분)?/.exec(text);
    const en = /\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(text);
    const clock = /(?:^|\s)(\d{1,2}):(\d{2})(?:\s|$)/.exec(text);
    if (!ko && !en?.[2] && !en?.[3] && !clock) return "";
    let hour = Number(ko?.[2] ?? en?.[1] ?? clock?.[1]);
    const minute = Number(ko?.[3] ?? en?.[2] ?? clock?.[2] ?? 0);
    const part = ko?.[1] ?? en?.[3]?.toLowerCase();
    if (minute > 59 || hour > 23 || (part && (hour > 12 || !hour))) return "";
    if (part) hour = (hour % 12) + (part === "pm" || part === "오후" ? 12 : 0);
    const next = new Date(now);
    next.setHours(hour, minute, 0, 0);
    const weekday = [
        /(?:일요일|\bsundays?\b)/i,
        /(?:월요일|\bmondays?\b)/i,
        /(?:화요일|\btuesdays?\b)/i,
        /(?:수요일|\bwednesdays?\b)/i,
        /(?:목요일|\bthursdays?\b)/i,
        /(?:금요일|\bfridays?\b)/i,
        /(?:토요일|\bsaturdays?\b)/i,
    ].findIndex((day) => day.test(text));
    if (weekday >= 0) {
        const distance = (weekday - next.getDay() + 7) % 7;
        next.setDate(next.getDate() + (distance || (next <= now ? 7 : 0)));
    } else if (/내일|\btomorrow\b/i.test(text) || next <= now) next.setDate(next.getDate() + 1);
    return new Date(next.getTime() - next.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function draftFromSearch(prompt: string, matches: Product[], limit: bigint, now = new Date()): Draft {
    let every = /매주|주마다|weekly|every (?:week|(?:sun|mon|tues|wednes|thurs|fri|satur)day)\b/i.test(prompt)
        ? 10080
        : /매일|날마다|하루마다|daily|every day/i.test(prompt)
          ? 1440
          : /매\s*시간|시간마다|hourly|every hour/i.test(prompt)
            ? 60
            : 0;
    const requested = /(\d+)\s*(?:번|회|times?\b)/i.exec(prompt);
    const count = Number(requested?.[1] ?? 2);
    if (count === 1) every = 0;
    const runs = every === 0 ? 1 : Number.isSafeInteger(count) ? count : MAX_PAYMENTS + 1;
    const products: Product[] = [];
    let cost = 0n;
    for (const item of matches) {
        const price = toTokenAmount(item.item.price);
        if ((cost + price) * BigInt(runs) > limit || (products.length + 1) * runs > MAX_PAYMENTS) continue;
        cost += price;
        products.push(item);
        if (products.length === MAX_ITEMS) break;
    }
    // Keep the budget and requested run count visible when no complete schedule fits.
    // Review stays blocked until the owner adjusts the task.
    if (!products.length && matches[0]) products.push(matches[0]);
    const external = products.some((p) => p.shop.kind === "external");
    const action = !external
        ? "collect"
        : /요약|summari[zs]e/i.test(prompt)
          ? "summarize"
          : /번역|translat/i.test(prompt)
            ? "translate"
            : /할 일|action items/i.test(prompt)
              ? "actions"
              : /이메일|e-?mail/i.test(prompt)
                ? "email"
                : /추출|extract/i.test(prompt)
                  ? "extract"
                  : "collect";
    return {products, budget: units(limit), every, runs, action, when: localStart(prompt, now) || undefined};
}
