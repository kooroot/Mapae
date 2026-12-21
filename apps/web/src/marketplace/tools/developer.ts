import type {Execution} from "./execute";
import {label} from "./catalog";
import {monitor} from "./monitor";
import {outgoing, publicReader} from "./public-web";
import {GIWA_NODE} from "../briefing/topics";
import {ToolError, type Plan, type Sample} from "./model";
import {readNodeRelease, readRelease} from "./github";

async function releases(ctx: Execution, repo: string, ko: boolean): Promise<Sample> {
    const fetcher = outgoing(ctx.deps);
    const snapshot =
        repo.toLowerCase() === GIWA_NODE
            ? await readNodeRelease(fetcher, ctx.at, await ctx.deps.cache?.catch(() => undefined))
            : {checked: ctx.at, value: await readRelease(fetcher, repo)};
    if (!snapshot) throw new ToolError("fetch");
    const {tag, published, notes, url} = snapshot.value;
    return {
        id: repo,
        checked: snapshot.checked,
        lines: [tag, published, notes],
        output: {
            title: repo + " · " + tag,
            markdown: true,
            text: (ko ? "정식 출시일 · " : "Published · ") + published.slice(0, 10) + "\n" + notes,
            links: [{title: "GitHub", url}],
        },
    };
}
export async function developer(plan: Plan, ctx: Execution): Promise<Sample[]> {
    const reader = publicReader(ctx.deps, ctx.at),
        ko = plan.locale === "ko",
        value = plan.inputs[0]!;
    if (plan.tool === "pricing") return monitor(plan, reader);
    if (plan.tool === "releases") {
        if (!plan.focus) return [await releases(ctx, value, ko)];
        const [release, notice] = await Promise.allSettled([
            releases(ctx, value, ko),
            monitor({...plan, tool: "changes", inputs: [plan.focus], focus: ""}, reader),
        ]);
        if (release.status === "rejected" && notice.status === "rejected") throw release.reason;
        const unavailable = (id: string, title: string): Sample => ({
            id,
            lines: [],
            unavailable: true,
            output: {
                title,
                text: ko
                    ? "이 출처를 읽지 못했습니다. 기존 비교 기준은 유지합니다."
                    : "Check failed. Last confirmed observation is preserved.",
            },
        });
        return [
            release.status === "fulfilled" ? release.value : unavailable(value, value),
            notice.status === "fulfilled"
                ? {...notice.value[0]!, id: plan.focus, checked: ctx.at}
                : unavailable(plan.focus, ko ? "프로젝트 공지" : "Project announcements"),
        ];
    }
    const answer = await reader(value, plan.tool === "api" ? "api" : "headers");
    const {url, status, type, ms} = answer,
        ok = status >= 200 && status < 300;
    const title = label(plan.tool, plan.locale) + " · " + new URL(url).hostname;
    const lines = ["HTTP " + status];
    const links = [{title: new URL(url).hostname, url}];
    const availability = ok
        ? ko
            ? "정상 응답"
            : "Reachable"
        : status >= 300 && status < 400
          ? ko
              ? "주소 이동 요청"
              : "Redirect"
          : ko
            ? "정상 응답 없음"
            : "Non-success response";
    let text = availability + " · HTTP " + status + " · " + ms + " ms";
    if (plan.tool === "api") {
        let shape = ko ? "JSON 아님" : "Non-JSON";
        if (answer.text) {
            try {
                const data: unknown = JSON.parse(answer.text);
                shape = Array.isArray(data) ? "JSON · Array" : data === null ? "JSON · null" : "JSON · " + typeof data;
            } catch {
                shape = ko ? "유효한 JSON 아님" : "Invalid JSON";
            }
        }
        lines.push(type, shape);
        text += "\n" + (type || "—") + " · " + shape;
    }
    if (plan.tool === "latency") {
        const all = [answer, await reader(url, "headers"), await reader(url, "headers")];
        const times = all.map((x) => x.ms).sort((a, b) => a - b);
        const median = times[1]!;
        const band = Math.floor(median / 100);
        const text =
            (ko ? "응답 헤더까지 중앙값 " : "Median time to headers ") +
            median +
            " ms · " +
            times[0] +
            "–" +
            times[2] +
            " ms\n" +
            (ko
                ? "마패 서버에서 측정해요. 100ms 구간이나 응답 코드가 바뀌면 변화로 기록해요."
                : "Measured from the Worker. A change in the 100 ms band or a status code counts as a change.");
        return [
            {
                id: url,
                lines: [band * 100 + "–" + (band + 1) * 100 + " ms", all.map((r) => r.status).join(" / ")],
                output: {
                    title,
                    links,
                    text,
                    table: [
                        [ko ? "측정" : "Sample", "HTTP", "ms"],
                        ...all.map((r, i) => [String(i + 1), String(r.status), String(r.ms)]),
                    ],
                },
            },
        ];
    }
    return [{id: url, lines, output: {title, text, links}}];
}
