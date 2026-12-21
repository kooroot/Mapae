import {Lexer, type Token} from "marked";
import {decodeHTML} from "entities";
import {publicUrl} from "./model";
import type {PageResponse} from "./public-web";

export type Entry = {title: string; url: string};
type Page = {title: string; lines: string[]; entries: Entry[]; prices: string[]; availability: string[]};
const normalize = (s: string) =>
    decodeHTML(s)
        .replace(/[\s\u200b]+/gu, " ")
        .trim();
const blocks = new Set(
    "address article aside blockquote br caption dd div dl dt fieldset figcaption footer form h1 h2 h3 h4 h5 h6 header hr li main ol option p pre section table tr ul item entry".split(
        " ",
    ),
);
const voids = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
const skipped = new Set(["style", "script", "noscript", "svg", "template", "iframe", "nav", "footer"]);
function structured(value: unknown, result: Page, depth = 0) {
    if (!value || typeof value !== "object" || depth > 6) return;
    if (Array.isArray(value)) {
        for (const row of value.slice(0, 100)) structured(row, result, depth + 1);
        return;
    }
    const data = value as Record<string, unknown>;
    const currency = typeof data.priceCurrency === "string" ? data.priceCurrency.slice(0, 8) : "";
    for (const key of ["price", "lowPrice", "highPrice"]) {
        const text = String(typeof data[key] === "number" || typeof data[key] === "string" ? data[key] : "");
        if (/^\d[\d.,]{0,23}$/.test(text)) result.prices.push((currency + " " + text).trim());
    }
    if (typeof data.availability === "string") result.availability.push(data.availability.split("/").at(-1)!.slice(0, 50));
    for (const k of ["@graph", "mainEntity", "offers", "itemListElement", "item", "priceSpecification"])
        structured(data[k], result, depth + 1);
}
export async function extract(page: PageResponse): Promise<Page> {
    const result: Page = {title: new URL(page.url).hostname, lines: [], entries: [], prices: [], availability: []};
    const resultHost = result.title;
    if (page.type === "text/markdown") {
        // GitBook adds an index before the title and agent instructions after the document.
        // Read the publication as text. Never render raw HTML or follow embedded destinations.
        const body = page.text.split(/^# Agent Instructions\b/m, 1)[0]!.replace(/^> For the complete documentation index,.*$/m, "");
        const add = (value: string) => {
            const line = normalize(value).slice(0, 1200);
            if (line && !line.startsWith("{%") && result.lines.length < 3000) result.lines.push(line);
        };
        const parse = (tokens: Token[], depth: number) => {
            if (depth > 10) return;
            for (const token of tokens) {
                if (token.type === "heading" && token.depth === 1 && result.title === resultHost)
                    result.title = normalize(token.text).slice(0, 170);
                if (token.type === "list") for (const item of token.items) parse(item.tokens, depth + 1);
                else if (token.type === "blockquote" && token.tokens) parse(token.tokens, depth + 1);
                else if (token.type === "table")
                    for (const row of [token.header, ...token.rows]) add(row.map((cell: {text: string}) => cell.text).join(" · "));
                else if (token.type === "heading" || token.type === "paragraph" || token.type === "text") add(token.text);
            }
        };
        parse(Lexer.lex(body), 0);
        return result;
    }
    if (!/(?:html|xml)/.test(page.type)) {
        if (page.type.includes("json")) {
            try {
                structured(JSON.parse(page.text), result);
            } catch {
                /* Parse visible text below. */
            }
        }
        result.lines = page.text
            .split(/\r?\n/)
            .map(normalize)
            .filter(Boolean)
            .map((x) => x.slice(0, 1200));
        return result;
    }
    let line = "",
        title = "",
        inTitle = false,
        hidden = 0,
        ld: string | null = null,
        anchor: Entry | null = null;
    let currency = "";
    const flush = () => {
        const text = normalize(line);
        if (text && result.lines.length < 3000) result.lines.push(text.slice(0, 1200));
        line = "";
    };
    const reader = new HTMLRewriter()
        .on("*", {
            element(el) {
                const tag = el.tagName.toLowerCase();
                if (!hidden && tag === "meta") {
                    const key = (el.getAttribute("property") ?? el.getAttribute("itemprop") ?? "").toLowerCase();
                    const value = normalize(el.getAttribute("content") ?? "").slice(0, 80);
                    if (["product:price:amount", "og:price:amount", "price"].includes(key) && value) result.prices.push(value);
                    if (["product:price:currency", "og:price:currency", "pricecurrency"].includes(key)) currency = value.slice(0, 8);
                    if (/availability$/.test(key) && value) result.availability.push(value.split("/").at(-1)!);
                }
                if (voids.has(tag)) {
                    if (!hidden && (tag === "br" || tag === "hr")) flush();
                    return;
                }
                if (skipped.has(tag) || el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") {
                    const schema = tag === "script" && !hidden && el.getAttribute("type")?.toLowerCase() === "application/ld+json";
                    if (schema) ld = "";
                    hidden++;
                    el.onEndTag(() => {
                        hidden--;
                        if (schema && ld !== null) {
                            try {
                                structured(JSON.parse(ld), result);
                            } catch {
                                /* invalid metadata contributes no fields */
                            }
                            ld = null;
                        }
                    });
                    return;
                }
                if (hidden) return;
                if (blocks.has(tag)) {
                    flush();
                    const start = result.lines.length;
                    el.onEndTag(() => {
                        flush();
                        if (tag === "h1" && result.title === resultHost && result.lines[start])
                            result.title = result.lines[start].slice(0, 170);
                    });
                }
                if (tag === "title") {
                    inTitle = true;
                    el.onEndTag(() => {
                        inTitle = false;
                        const value = normalize(title);
                        if (value) result.title = value.slice(0, 170);
                        title = "";
                    });
                }
                if (tag === "td" || tag === "th") line += " ";
                if (tag === "a") {
                    const href = el.getAttribute("href");
                    if (!href || href.startsWith("#") || result.entries.length >= 500) return;
                    let url: string | null = null;
                    try {
                        url = publicUrl(new URL(decodeHTML(href), page.url).href);
                    } catch {
                        return;
                    }
                    if (!url) return;
                    const entry = {url, title: ""};
                    anchor = entry;
                    el.onEndTag(() => {
                        entry.title = normalize(entry.title).slice(0, 180);
                        if (entry.title.length >= 2) result.entries.push(entry);
                        anchor = null;
                    });
                }
            },
        })
        .onDocument({
            text(chunk) {
                const text = chunk.text;
                if (ld !== null && ld.length < 100000) ld += text;
                if (hidden) return;
                if (inTitle) {
                    title += text;
                    return;
                }
                if (anchor && anchor.title.length < 500) anchor.title += text;
                if (line.length < 4096) line += text;
            },
        });
    await reader.transform(new Response(page.text, {headers: {"Content-Type": "text/html;charset=utf-8"}})).text();
    flush();
    result.prices = [...new Set(result.prices.map((v) => (currency && /^\d/.test(v) ? currency + " " + v : v)))];
    return result;
}
export type Extracted = Awaited<ReturnType<typeof extract>>;
