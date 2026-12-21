import {MOCK_USDC} from "@mapae/shared";
import {catalog, isAI, isReview, type Language, type Tool, type FollowUp} from "./catalog";
import {walletIn} from "./intent";
import {createPlan, defaults} from "./templates";
import type {Plan, Schedule} from "./model";

const transferThreshold = new RegExp(String.raw`\b(\d+(?:\.\d{1,6})?)\s*(?:${MOCK_USDC.symbol}|tUSDC)\b`, "i");

export type Draft = {plan: Plan; schedule: Schedule};

// Suggest settings locally. The user reviews all fields; even a fully populated
// draft has no authority to run a step or save a recurring schedule.
export function fromRequest(tool: Tool, locale: Language, message: string): Draft {
    const plan = createPlan(tool, locale);
    const schedule = defaults();
    const input = catalog[tool].input;
    const words = message.replace(/https?:\/\/[^\s<>"'()]+/gi, " ").trim();
    if (input === "page" || input === "sources") {
        plan.inputs = [...message.matchAll(/https:\/\/[^\s<>"'()]+/gi)].map((m) => m[0].replace(/[.,!?，。]+$/, ""));
    }
    if (input === "repository") {
        const match =
            /https:\/\/github\.com\/([a-z0-9_-]+\/[a-z0-9_.-]+)\b/i.exec(message) ?? /\b([a-z0-9_-]+\/[a-z0-9_.-]+)\b/i.exec(words);
        if (match) plan.inputs = [match[1]!];
        const notice = message.match(/https:\/\/(?!github\.com\/)[^\s<>"'()]+/i)?.[0]?.replace(/[.,!?，。]+$/, "");
        if (notice) plan.focus = notice;
    }
    if (tool === "wallet" || tool === "whales") {
        const address = walletIn(message);
        if (address) plan.inputs = [address];
        const amount = words.match(transferThreshold);
        if (tool === "whales" && amount) plan.focus = amount[1]!;
    }
    if (input === "text") plan.inputs = [message];
    if (/매일|아침마다|daily|every (morning|day)/i.test(words)) schedule.cadence = "daily";
    else if (/매주|weekly|every week/i.test(words)) schedule.cadence = "weekly";
    else if (/매시간|한 시간마다|hourly|every hour/i.test(words)) schedule.cadence = "hourly";
    const time = /(?:(오전|오후)\s*)?(\d{1,2})(?:시(?:\s*(\d\d?)분)?|:(\d\d))\s*(am|pm)?/i.exec(words);
    if (time) {
        let hour = Number(time[2]);
        const minute = Number(time[3] ?? time[4] ?? 0);
        const period = time[1] ?? time[5]?.toLowerCase();
        if (hour <= 12 && period) hour = (hour % 12) + (period === "pm" || period === "오후" ? 12 : 0);
        if (hour < 24 && minute < 60) schedule.time = String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
    }
    const days = ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"];
    const weekday = days.findIndex((d) => words.includes(d));
    if (weekday >= 0) schedule.day = weekday;
    if (isReview(tool)) {
        if (tool === "giwa" && /노드|\bnode\b/i.test(words)) plan.focus = "node";
        return {plan, schedule};
    }
    schedule.notify =
        tool === "whales" || tool === "signals" || tool === "releases" || /바뀌|변경|변동|변화|changed|changes?|only when/i.test(words)
            ? "changed"
            : "always";
    const intents: [FollowUp, RegExp][] = [
        ["summarize", /요약|보고서|정리|summari[zs]e|digest|report/i],
        ["translate", /번역|translate/i],
        ["newsletter", /뉴스레터|newsletter/i],
        ["social", /\bSNS\b|social post/i],
        ["blog", /블로그|blog post/i],
        ["localize", /다국어|locali[sz]e/i],
        ["description", /상품 설명|product copy/i],
    ];
    const requested = intents
        .map(([key, r]) => ({key, at: words.search(r)}))
        .filter(
            ({key, at}) =>
                at >= 0 && key !== tool && !(key === "summarize" && isAI(tool)) && !(tool === "translation" && key === "translate"),
        );
    plan.steps = requested
        .sort((a, b) => a.at - b.at)
        .slice(0, 3)
        .map((a) => a.key);
    const language = (
        [
            ["ja", /일본어|japanese/i],
            ["ko", /한국어|한글|korean/i],
            ["en", /영어|영문|english/i],
            ["zh", /중국어|chinese/i],
        ] as const
    ).find(([, r]) => r.test(words))?.[0];
    if (language) {
        if (plan.steps.includes("translate") || tool === "translation" || tool === "localize") plan.target = language;
        else if (language === "ko" || language === "en") plan.locale = language;
    }
    if (isAI(tool) || plan.steps.length)
        plan.instruction =
            input === "text"
                ? ""
                : words
                      .replace(/\b0x[0-9a-f]{40}\b/gi, " ")
                      .trim()
                      .slice(0, 600);
    return {plan, schedule};
}
