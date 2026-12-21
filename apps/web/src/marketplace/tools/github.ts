import {ToolError} from "./model";
import {boundedJson, type Service} from "../service";
import {object} from "../../lib/siwe-session";

export async function readRelease(fetcher: Service["fetcher"], repo: string) {
    const path = "https://api.github.com/repos/" + repo + "/releases/latest";
    const r = await fetcher(path, {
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
        data.draft === true ||
        data.prerelease === true ||
        typeof data.tag_name !== "string" ||
        !data.tag_name.trim() ||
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
        tag: data.tag_name,
        published: data.published_at,
        notes,
        url: "https://github.com/" + repo + "/releases/tag/" + encodeURIComponent(data.tag_name),
    };
}
