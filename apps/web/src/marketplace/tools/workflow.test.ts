import {expect, test} from "bun:test";
import {marketTestDb} from "../market-test-db";
import {fromRequest} from "./draft";
import {toolIntent} from "./intent";
import {planSchema, recipeOf} from "./model";
import {createPlan, fromFragment, shareFragment, starters} from "./templates";
import {tools} from "./catalog";

test("a five-site Korean request becomes a reviewable workflow, free of URLs in the instruction", () => {
    const urls = Array.from({length: 5}, (_, i) => "https://store" + i + ".example.org/prices");
    const text =
        "매일 오전 8시 15분에 경쟁사 5곳의 홈페이지 " +
        urls.join(" ") +
        " 확인하고 가격이나 신규 기능이 변경되면 한국어 보고서로 정리해 줘.";
    const tool = toolIntent(text);
    expect(tool).toBe("changes");
    const {plan, schedule} = fromRequest(tool!, "ko", text);
    expect(plan.inputs).toEqual(urls);
    expect(plan.instruction).not.toContain("example.org");
    expect(plan.steps).toEqual(["summarize"]);
    expect(schedule).toMatchObject({cadence: "daily", time: "08:15", notify: "changed", push: false});
    expect(planSchema.safeParse(plan).success).toBeTrue();
});
test("templates have no authority or inputs and invalid fragments do not load", () => {
    for (const locale of ["ko", "en"] as const) {
        const examples = starters(locale);
        expect(examples.length).toBe(6);
        for (const ex of examples) expect(fromFragment(shareFragment(ex))).toEqual(ex);
        for (const tool of tools) {
            const p = {
                ...createPlan(tool, locale),
                inputs: ["https://example.org/private"],
                focus: "customer name",
                name: "Fresh / 새 🌱",
                owner: "secret",
                schedule: {enabled: true},
            };
            const url = shareFragment(p);
            expect(fromFragment(url)).toEqual(recipeOf(p));
            expect(JSON.stringify(fromFragment(url))).not.toMatch(/private|customer name|secret|schedule/);
        }
    }
    const bad = btoa(JSON.stringify({...createPlan("news", "en"), autoRun: true}));
    for (const tail of ["%", "", bad, "a".repeat(5802), "-//", "e30"]) {
        expect(fromFragment("#tools/shared/" + tail)).toBeNull();
    }
    expect(() => shareFragment({...createPlan("pdf", "ko"), instruction: "private key: abc"})).toThrow();
});
test("chat recognizes workflows without intercepting checkouts, direct GIWA IDs or ordinary shop questions", () => {
    expect(toolIntent("영수증 사진 분석")).toBe("receipt");
    expect(toolIntent("GitHub releases for ethereum/go-ethereum")).toBe("releases");
    expect(toolIntent("Track an API status")).toBe("api");
    expect(toolIntent("PDF 분석 API 구매")).toBeUndefined();
    expect(toolIntent("pay for a blog post")).toBeUndefined();
    expect(toolIntent("트랜잭션 분석")).toBe("transaction");
    expect(toolIntent("거래 분석 0x123456")).toBeUndefined();
    const draft = fromRequest("changes", "ko", "매주 월요일 오후 3시에 웹페이지 변경 시 요약 후 일본어 번역하고 뉴스레터 작성");
    expect(draft.plan.steps).toEqual(["summarize", "translate", "newsletter"]);
    expect(draft.plan.target).toBe("ja");
    expect(draft.schedule).toMatchObject({cadence: "weekly", day: 1, time: "15:00"});
});
test("polling the queue and paging history are indexed and avoid temporary sorts", () => {
    using s = marketTestDb();
    for (const sql of [
        "SELECT id FROM market_tool_agents WHERE next_at IS NOT NULL AND next_at<=1 AND claimed_until<=1 ORDER BY next_at LIMIT 10",
        "SELECT id,agent,changed FROM market_tool_runs WHERE owner='owner' AND created>=123 AND id<999 ORDER BY id DESC LIMIT 31",
        "SELECT id FROM market_tool_runs WHERE created<123 ORDER BY created LIMIT 500",
    ]) {
        const plan = s.sqlite.query("EXPLAIN QUERY PLAN " + sql).all() as {detail: string}[];
        expect(plan.some((x) => x.detail.includes("USING") && x.detail.includes("market_tool_"))).toBeTrue();
        expect(plan.some((x) => /TEMP B-TREE|SCAN market/.test(x.detail))).toBeFalse();
    }
});
