import {expect, test} from "bun:test";
import {renderToStaticMarkup} from "react-dom/server";
import {Report} from "./Report";

test("AI reports lay out headings, lists and tables without turning model text into live links or embeds", () => {
    const text = [
        "## 변경 사항 [1]",
        "",
        "1. **시각** 변경",
        "2. 오늘 확인",
        "",
        "| 항목 | 이전 | 현재 |",
        "| --- | --- | --- |",
        "| 회차 | 2 | 3 |",
        "",
        "[본문](https://example.org/unverified) ![참고](https://example.org/figure.png)",
        "",
        "<i>원문</i>",
    ].join("\n");
    const html = renderToStaticMarkup(
        <Report
            ko
            result={{
                at: 1000,
                ai: true,
                change: "initial",
                outputs: [
                    {title: "페이지", text: "## 원문 그대로"},
                    {title: "요약", markdown: true, text, links: [{title: "[1] 원본", url: "https://example.org/verified"}]},
                ],
            }}
        />,
    );
    expect(html).toContain("## 원문 그대로");
    expect(html).toContain("<h4>변경 사항 [1]</h4>");
    expect(html).toContain("<strong>시각</strong>");
    expect(html).toContain('<th scope="col">항목</th>');
    expect(html).toContain("<td>3</td>");
    expect(html).toContain("&lt;i&gt;원문&lt;/i&gt;");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("https://example.org/unverified");
    expect(html).toContain('href="https://example.org/verified"');
});
