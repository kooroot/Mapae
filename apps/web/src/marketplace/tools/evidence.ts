import {ToolError, type Plan, type Sample} from "./model";
import {research} from "./research";
import type {PublicReader} from "./public-web";

// Treat repeated wording as an index into the evidence. Two sites using the same word
// need not agree, and several translations of one document are only one publisher.
const common = new Set(
    "this that here there from with about when have will into more using their your also which only some after what where read page home navigation http https html www org com docs page 하단에서 these those they them each other been would could must should 메뉴 전체 자세히 바로가기 있습니다 합니다 대한 위한 있는".split(
        " ",
    ),
);
function terms(line: string) {
    const words =
        line
            .normalize("NFKC")
            .toLowerCase()
            .match(/[\p{L}][\p{L}\p{N}_-]{1,35}/gu) ?? [];
    return [...new Set(words.filter((word) => !common.has(word) && (word.length > 2 || /[가-힣]/.test(word))))];
}
const references = (indices: number[]) => indices.map((i) => "[" + (i + 1) + "]").join("");
const figures = (line: string) =>
    line.match(
        /(?<![\p{L}\p{N}_])(?:[₩$€][\d,.]+|[+-]?\d+(?:[.,]\d+)*[ \t]?(?:%|USD[TC]?\b|ETH\b|BTC\b|gwei\b|KRW\b|원|건|개|초)|\d{4}-\d\d-\d\d|v\d+\.\d+(?:\.\d+)?)/giu,
    ) ?? [];

export async function evidence(plan: Plan, reader: PublicReader): Promise<Sample[]> {
    const sources = await research(plan, reader);
    const ko = plan.locale === "ko";
    const domains = sources.map((s) => new URL(s.id).hostname);
    if (new Set(sources.map((s) => s.id)).size !== sources.length) throw new ToolError("invalid_request");
    const focus = plan.focus.trim().normalize("NFKC").toLowerCase();
    const pages = sources.map(({lines}) =>
        lines.filter((s) => s.trim().length >= 4 && (!focus || s.normalize("NFKC").toLowerCase().includes(focus))),
    );
    const hits = new Map<string, number[]>();
    for (const [i, lines] of pages.entries()) {
        for (const word of new Set(lines.flatMap(terms))) {
            const ids = hits.get(word) ?? [];
            ids.push(i);
            hits.set(word, ids);
        }
    }
    const shared = [...hits]
        .filter(([, ids]) => ids.length > 1)
        .sort(([a, x], [b, y]) => y.length - x.length || b.length - a.length || a.localeCompare(b, "en"))
        .slice(0, 6);
    const labels = shared.map(([word, refs]) => word + " " + references(refs)).join(" · ");
    const score = (s: string) => {
        const words = terms(s);
        return (
            words.filter((word) => shared.some(([key]) => key === word)).length * 3 +
            Math.min(figures(s).length, 2) +
            Number(s.length >= 32 && s.length < 360)
        );
    };
    // Score each sentence once. Keep numbers beside their original reference and avoid
    // presenting a fee, market price, or projection as directly comparable to another.
    const chosen = pages.map(
        (lines) =>
            lines
                .flatMap((s) => s.split(/(?<=[.?!。])\s+/u))
                .filter((s) => !focus || s.normalize("NFKC").toLowerCase().includes(focus))
                .map((line) => ({line, score: score(line)}))
                .sort((a, b) => b.score - a.score)[0]?.line ?? "",
    );
    const values = chosen.flatMap((line, i) => {
        const numbers = [...new Set(figures(line))].slice(0, 3);
        return numbers.length ? [references([i]) + " " + numbers.join(" · ")] : [];
    });
    const table = chosen.map((line, i) => {
        const short = line.split(/\s+/).slice(0, 22).join(" ").slice(0, 175);
        return [
            references([i]) + " " + domains[i],
            short ? short + (short.length < line.length ? "…" : "") : ko ? "검색어 없음" : "No keyword match",
        ];
    });
    const count = pages.filter((p) => p.length).length;
    const hosts = new Set(domains).size;
    const header = ko
        ? `문서 ${pages.length}건 · 도메인 ${hosts}곳` + (focus ? ` · ‘${plan.focus}’ 포함 ${count}건` : "")
        : `${pages.length} pages · ${hosts} distinct hosts` + (focus ? ` · ${count} matching “${plan.focus}”` : "");
    const text = [
        header,
        count < 2
            ? ko
                ? "조건에 맞는 문서가 두 개 미만입니다. 검색어를 넓혀 보세요."
                : "Fewer than two pages match. Try a broader keyword."
            : labels
              ? (ko ? "여러 문서에 나온 표현\n" : "Terms across pages\n") + labels
              : ko
                ? "문서 사이에서 공통 표현을 찾지 못했습니다."
                : "No shared terms found.",
        values.length
            ? (ko ? "근거 문장의 수치 · 날짜 · 버전\n" : "Numbers, dates and versions in the evidence\n") + values.join("\n")
            : "",
        hosts === 1
            ? ko
                ? "모든 문서가 같은 도메인에 있습니다. 다른 발행처와도 대조해 보세요."
                : "All pages share a domain. Check another publisher for corroboration."
            : "",
    ]
        .filter(Boolean)
        .join("\n\n");
    const links = sources.map((s, i) => ({title: references([i]) + " " + s.output.title, url: s.id}));
    return [
        {
            id: "evidence",
            lines: sources.flatMap((s, i) => [s.id, s.output.title, ...pages[i]!]),
            output: {
                title: ko ? "출처별 근거" : "Source evidence",
                text,
                table: [[ko ? "출처" : "Source", ko ? "원문 발췌" : "Excerpt"], ...table],
                links,
            },
        },
    ];
}
