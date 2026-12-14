import type {Execution} from "./execute";
import {label} from "./catalog";
import {monitor} from "./monitor";
import {outgoing, publicReader} from "./public-web";
import {ToolError, type Plan, type Sample} from "./model";
import {boundedJson} from "../service";
import {object} from "../../lib/siwe-session";

async function releases(ctx: Execution, repo: string, ko: boolean): Promise<Sample> {
    const path = "https://api.github.com/repos/" + repo + "/releases/latest";
    const r = await outgoing(ctx.deps)(path, {
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
        headers: {
            "User-Agent": "MapaeBot/1.0",
            Accept: "application/vnd.github+json",
        },
    });
    if (!r.ok) {
        await r.body?.cancel();
        throw new ToolError(r.status === 404 ? "no_release" : r.status === 403 || r.status === 429 ? "rate_limited" : "fetch");
    }
    const data = await boundedJson(r, 256_000);
    if (
        !object(data) ||
        typeof data.tag_name !== "string" ||
        data.tag_name.length > 240 ||
        typeof data.published_at !== "string" ||
        !Number.isFinite(Date.parse(data.published_at))
    )
        throw new ToolError("unsupported");
    const notes =
        typeof data.body === "string"
            ? data.body
                  .slice(0, 4200)
                  .replace(/<!--[\s\S]*?-->/g, "")
                  .trim()
                  .slice(0, 2100)
            : "";
    return {
        id: repo,
        lines: [data.tag_name, data.published_at],
        output: {
            title: repo + " · " + data.tag_name,
            text: (ko ? "정식 출시일 · " : "Published · ") + data.published_at.slice(0, 10) + "\n" + notes,
            links: [{title: "GitHub", url: "https://github.com/" + repo + "/releases/tag/" + encodeURIComponent(data.tag_name)}],
        },
    };
}
export async function developer(plan: Plan, ctx: Execution): Promise<Sample[]> {
    const reader = publicReader(ctx.deps, ctx.at),
        ko = plan.locale === "ko",
        value = plan.inputs[0]!;
    if (plan.tool === "pricing") return monitor(plan, reader);
    if (plan.tool === "releases") return [await releases(ctx, value, ko)];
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
                    table: [[ko ? "측정" : "Sample", "HTTP", "ms"], ...all.map((r, i) => [String(i + 1), String(r.status), String(r.ms)])],
                },
            },
        ];
    }
    return [{id: url, lines, output: {title, text, links}}];
}
