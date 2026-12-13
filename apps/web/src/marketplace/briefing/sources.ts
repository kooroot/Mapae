import {COINS, symbols, type Market} from "./watch";
import {object} from "../../lib/siwe-session";
import {NETWORK, SENTIMENT, SOURCES, STATUS} from "./topics";

const DAY = 86_400_000;
const plain = (value: unknown): value is string =>
    typeof value === "string" &&
    !!value.trim() &&
    value.length <= 190 &&
    !/[\u0000-\u001f\u007f<>\u200b\u202a-\u202e\u2066-\u2069]/u.test(value);

function number(value: unknown) {
    if (typeof value !== "string" || !/^-?\d{1,14}(?:\.\d{1,25})?(?:[eE]-(?:[1-9]|1[0-8]))?$/.test(value)) throw Error("invalid_number");
    return Number(value);
}

export function quotes(raw: unknown, now: number): Market | null {
    if (!object(raw) || !object(raw.meta) || typeof raw.meta.synced_at !== "string" || !Array.isArray(raw.data)) return null;
    const at = Date.parse(raw.meta.synced_at);
    if (!Number.isFinite(at) || at < now - 15 * 60_000 || at > now + 60_000) return null;
    const coins: Market["coins"] = {};
    const rows: unknown[] = raw.data;
    for (const symbol of symbols) {
        const matching = rows.filter((r) => object(r) && r.id === COINS[symbol]);
        const row = matching[0];
        if (matching.length !== 1 || !object(row) || row.symbol !== symbol) continue;
        try {
            const usd = number(row.price_usd),
                hour = number(row.percent_change_1h),
                day = number(row.percent_change_24h);
            if (usd > 0 && hour >= -100 && day >= -100 && hour <= 100_000 && day <= 100_000) coins[symbol] = {usd, hour, day};
        } catch {
            /* A missing or malformed pair cannot be used for an alert. */
        }
    }
    return Object.keys(coins).length ? {at, coins} : null;
}

export function sentiment(raw: unknown, now: number) {
    if (!object(raw) || !Array.isArray(raw.data)) return null;
    const days = raw.data.slice(0, 7).map((row: unknown) => {
        if (!object(row)) throw Error("invalid_day");
        const at = number(row.timestamp) * 1000,
            score = number(row.value);
        const label = SENTIMENT.find((s) => s === row.value_classification);
        if (!label || !Number.isInteger(score) || score < 0 || score > 100 || !Number.isSafeInteger(at)) throw Error("invalid_index");
        return {at, score, label};
    });
    const latest = days[0];
    if (!latest || latest.at > now + 60_000 || latest.at < now - 2 * DAY) return null;
    // A missing date is a gap. Never draw it as a consecutive daily observation.
    const week = days.length === 7 && days.every((d, i) => latest.at - d.at === i * DAY) ? days.reverse().map((d) => d.score) : [];
    return {...latest, week};
}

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
    const network = object(testnet) ? NETWORK.find((key) => key === testnet.status) : undefined;
    return {level, network: network ?? null, alerts, maintenance: raw.scheduled_maintenances.length};
}

export function giwaNotice(text: string, now: number) {
    const title = /^# ([^\n]+)/m.exec(text)?.[1]?.trim();
    const date = /^> (?:공지일자|Notice date):\s*([^\n]+)/m.exec(text)?.[1]?.trim();
    if (!plain(title) || !date) return null;
    const ko = /^(\d{4})년 (\d{1,2})월 (\d{1,2})일$/.exec(date);
    const at = ko
        ? Date.UTC(Number(ko[1]), Number(ko[2]) - 1, Number(ko[3]))
        : /^[A-Za-z]+ \d{1,2}, \d{4}$/.test(date)
          ? Date.parse(date + " UTC")
          : NaN;
    if (!Number.isFinite(at) || at > now + DAY || at < Date.UTC(2025, 0)) return null;
    if (ko && (new Date(at).getUTCMonth() + 1 !== Number(ko[2]) || new Date(at).getUTCDate() !== Number(ko[3]))) return null;
    return {title, at};
}

export type Headline = {title: string; at: number; path: string; kind: "security" | "release" | "protocol" | "research" | "ecosystem"};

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
