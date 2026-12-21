import {signalDefaults} from "../briefing/signals";
import {recipeSchema, type Plan, type Recipe, type Schedule} from "./model";
import {label, type Tool, type Language} from "./catalog";

export function createPlan(tool: Tool, locale: Language): Plan {
    const target = locale === "ko" ? "en" : "ko";
    return {
        name: label(tool, locale),
        tool,
        locale,
        target,
        steps: [],
        instruction: "",
        inputs: tool === "signals" ? signalDefaults.map(String) : [],
        focus: tool === "outliers" ? "10" : tool === "whales" ? "100" : tool === "giwa" ? "app" : "",
    };
}
export function defaults(): Schedule {
    return {
        cadence: "manual",
        time: "08:00",
        day: 1,
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        notify: "changed",
        push: false,
    };
}
export function starters(locale: Language): Recipe[] {
    const ko = locale === "ko";
    function make(tool: Tool, name: string, steps: Recipe["steps"], instruction: string): Recipe {
        return {name, tool, locale, target: ko ? "en" : "ko", steps, instruction};
    }
    return [
        make(
            "changes",
            ko ? "경쟁사 변경 리포트" : "Competitor change report",
            ["summarize"],
            ko
                ? "각 사이트의 신규 기능과 가격 변경을 정리하고 확인할 점을 남겨 주세요."
                : "For each site report new features, price changes and open questions.",
        ),
        make(
            "jobs",
            ko ? "해외 채용 공고 읽기" : "International job roundup",
            ["summarize", "translate"],
            ko ? "채용 직무와 지원 기한, 근무지를 표기하세요." : "Include roles, deadlines and locations.",
        ),
        make(
            "news",
            ko ? "기사에서 뉴스레터까지" : "News to newsletter",
            ["newsletter"],
            ko ? "보도된 사실과 전망을 명확히 구분하세요." : "Separate reported facts from projections.",
        ),
        make(
            "releases",
            ko ? "릴리스 소식 공유하기" : "Release highlights",
            ["summarize", "social"],
            ko ? "사용자에게 달라진 점 위주로 알려주세요." : "Focus on changes customers will notice.",
        ),
        make(
            "assets",
            ko ? "GIWA 입출금 요약" : "GIWA activity digest",
            ["summarize"],
            ko ? "테스트넷 입출금과 순변동을 설명하세요." : "Explain testnet inflows, outflows and net change.",
        ),
        make(
            "pdf",
            ko ? "자료로 소개 글 작성" : "Document to article",
            ["blog", "localize"],
            ko ? "원문에 나온 수치와 페이지 번호를 보존하세요." : "Keep original figures and page references.",
        ),
    ];
}

// Only these fields ever enter the URL fragment. Inputs, owner, schedule, focus
// (which may be private), permissions and run history are not shareable.
export function shareFragment(recipe: Recipe) {
    const {name, tool, locale, target, steps, instruction} = recipe;
    const value = recipeSchema.parse({name, tool, locale, target, steps, instruction});
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const encoded = btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
    return "#tools/shared/" + encoded;
}
export function fromFragment(fragment: string): Recipe | null {
    const encoded = /^#tools\/shared\/([a-zA-Z0-9_-]{1,5800})$/.exec(fragment)?.[1];
    if (!encoded) return null;
    try {
        const bytes = Uint8Array.from(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")), (ch) => ch.charCodeAt(0));
        const data = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));
        const recipe = recipeSchema.safeParse(data);
        if (!recipe.success || shareFragment(recipe.data) !== fragment) return null;
        return recipe.data;
    } catch {
        return null;
    }
}
