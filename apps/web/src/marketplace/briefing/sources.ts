import {giwaNetworkStates} from "@mapae/shared/briefing";
import {z} from "zod";
import {object} from "../../lib/siwe-session";
import {SOURCES, STATUS} from "./topics";

const calendarDate = z.iso.date();
const DAY = 86_400_000;
const plain = (value: unknown): value is string =>
    typeof value === "string" &&
    !!value.trim() &&
    value.length <= 190 &&
    !/[\u0000-\u001f\u007f<>\u200b\u202a-\u202e\u2066-\u2069]/u.test(value);

export function giwaStatus(raw: unknown) {
    if (
        !object(raw) ||
        !object(raw.page) ||
        raw.page.url !== SOURCES.status ||
        !object(raw.status) ||
        !Array.isArray(raw.incidents) ||
        !Array.isArray(raw.scheduled_maintenances)
    )
        return null;
    const status = raw.status;
    const level = STATUS.find((s) => s === status.indicator);
    if (!level) return null;
    const incidents = raw.incidents.length;
    if (incidents && level === "none") return null;
    const alerts = [...raw.incidents, ...raw.scheduled_maintenances]
        .slice(0, 3)
        .flatMap((r: unknown) => (object(r) && plain(r.name) ? [r.name] : []));
    const testnet =
        Array.isArray(raw.components) &&
        raw.components.find((item: unknown) => object(item) && item.name === "Testnet" && item.group === true);
    const network = object(testnet) ? giwaNetworkStates.find((key) => key === testnet.status) : undefined;
    return {level, network: network ?? null, alerts, maintenance: raw.scheduled_maintenances.length};
}

// Parse both publication and deployment dates without rolling an invalid day into the next month.
export function giwaDate(date: string) {
    const ko = /^(\d{4})년 (\d{1,2})월 (\d{1,2})일$/.exec(date);
    const en = /^([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(date);
    if (!ko && !en) return null;
    const year = Number(ko?.[1] ?? en?.[3]);
    const day = Number(ko?.[3] ?? en?.[2]);
    const months = "january february march april may june july august september october november december".split(" ");
    const month = ko ? Number(ko[2]) - 1 : months.indexOf(en![1]!.toLowerCase());
    const at = new Date(Date.UTC(year, month, day));
    if (year < 2025 || at.getUTCMonth() !== month || at.getUTCDate() !== day) return null;
    return at.getTime();
}

export function giwaNotice(text: string, now: number) {
    const title = /^# ([^\n]+)/m.exec(text)?.[1]?.trim();
    const date = /^> (?:공지일자|Notice date):[ \t]*([^\n]+)/m.exec(text)?.[1]?.trim();
    if (!plain(title) || !date) return null;
    const at = giwaDate(date);
    if (at === null || at > now + DAY) return null;
    return {title, at};
}

export type Headline = {
    title: string;
    at: number;
    path: string;
    kind: "security" | "release" | "protocol" | "research" | "ecosystem";
};

/** Both publishers use permalink GUIDs in RSS 2.0. Read only heading metadata, never the article HTML. */
export async function headlines(xml: string, publisher: "btc" | "eth", now: number) {
    const rows: Record<string, string>[] = [];
    let row: Record<string, string> | undefined;
    const reader = new HTMLRewriter().on("item", {
        element() {
            row = rows.length < 20 ? {} : undefined;
            if (row) rows.push(row);
        },
    });
    for (const key of ["title", "guid", "pubDate", "category"]) {
        reader.on("item " + key, {
            text(chunk) {
                if (row && (row[key]?.length ?? 0) < 300) row[key] = (row[key] ?? "") + chunk.text;
            },
        });
    }
    await reader.transform(new Response(xml)).text();
    const unique = new Map<string, Headline>();
    for (const row of rows) {
        const title = row.title
            ?.trim()
            .replace(/^<!\[CDATA\[(.*)\]\]>$/u, "$1")
            .replaceAll("&amp;", "&")
            .replaceAll("&#39;", "'")
            .replaceAll("&quot;", '"')
            .trim();
        const at = Date.parse(row.pubDate ?? "");
        if (!plain(title) || !Number.isFinite(at) || at > now + 60_000 || at < now - 365 * DAY) continue;
        const guid = row.guid?.trim() ?? "";
        if (!guid.startsWith(SOURCES[publisher] + "/")) continue;
        const path = guid.slice(SOURCES[publisher].length);
        if (!/^\/en\/\d{4}\/\d{2}\/\d{2}\/[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,179}\/?$/.test(path)) continue;
        if (!calendarDate.safeParse(path.slice(4, 14).replaceAll("/", "-")).success) continue;
        const kind = /security|^CVE-\d|\/disclose-/i.test([title, row.category, path].join(" "))
            ? "security"
            : publisher === "btc" && /released$/i.test(title)
              ? "release"
              : row.category === "Protocol Announcements"
                ? "protocol"
                : row.category?.startsWith("Research")
                  ? "research"
                  : "ecosystem";
        unique.set(path, {title, at, path, kind});
    }
    const items = [...unique.values()].sort((a, b) => b.at - a.at).slice(0, 5);
    return items.length ? items : null;
}
