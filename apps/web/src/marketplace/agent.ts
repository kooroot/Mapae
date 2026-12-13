import {formatUnits, parseUnits} from "viem";
import {english, korean} from "viem/accounts";
import {MOCK_USDC} from "@mapae/shared";
import {parseListingPrice} from "@mapae/shared/marketplace";
import type {Locale} from "../lib/i18n";
import type {ListedShop, Shelf, ShelfItem} from "./contract";

export const PROMPT_LIMIT = 1800;
export const CANDIDATE_LIMIT = 24;
export const TEXT_TOOLS = ["translate", "summarize", "actions", "email", "extract"] as const;
export type TextTool = typeof TEXT_TOOLS[number];
export const TOOL_NAMES = ["ask", ...TEXT_TOOLS] as const;
export type Tool = (typeof TOOL_NAMES)[number];
export type Product = {shop: ListedShop; item: ShelfItem};
export type Candidate = {shop: string; name: string; description: string; price: string};
export type AgentRequest = {locale: Locale; tool: Tool; prompt: string; previous: string; candidates: Candidate[]};
export type AgentReply =
    | {action: "search"; matches: number[]}
    | {action: "network"} | {action: "help"}
    | {action: TextTool; answer: string};

export function shelfProducts(shop: ListedShop, shelf: Shelf): Product[] {
    if (shop.slug !== shelf.slug || shop.kind !== shelf.kind || shop.name !== shelf.name) return [];
    return shelf.items.filter(item => parseListingPrice(item.price) !== null).map(item => ({shop, item}));
}

/** Give a specific name on any loaded shelf a chance to reach the bounded model context. */
export function searchCandidates(products: Product[], prompt: string, limit: bigint): Product[] {
    if (products.length <= CANDIDATE_LIMIT) return products;
    const text = prompt.normalize("NFKC").toLowerCase();
    const words = [...new Set(text.match(/[\p{L}\p{N}]{2,}/gu))].slice(0, 32);
    const ranked = products.map(product => {
        const {item, shop} = product;
        const name = [item.name, item.key, shop.name, shop.slug].join(" ").normalize("NFKC").toLowerCase();
        const description = item.description.normalize("NFKC").toLowerCase();
        const score = words.reduce((n, word) => n + (name.includes(word) ? 2 : description.includes(word) ? 1 : 0), 0);
        return {product, score, fits: parseListingPrice(item.price)! <= limit};
    });
    ranked.sort((a, b) => b.score - a.score || Number(b.fits) - Number(a.fits));
    return ranked.slice(0, CANDIDATE_LIMIT).map(row => row.product);
}

export const units = (amount: bigint) => formatUnits(amount, MOCK_USDC.decimals);
export function parseBudget(text: string): bigint | null {
    const trimmed = text.trim().replace(/^\./, "0.");
    if (!/^(?:0|[1-9]\d{0,3})(?:\.\d{1,6})?$/.test(trimmed)) return null;
    return parseUnits(trimmed, MOCK_USDC.decimals);
}

/** Explicit limits in a request can tighten, never raise, the buyer's own limit. */
export function requestLimit(prompt: string, budget: bigint): bigint | null {
    const normalized = prompt.normalize("NFKC");
    const terms = normalized.matchAll(/(?:최대|예산(?:은|을)?|한도(?:는|를)?|\b(?:budget(?: of| is)?|at most|up to|max(?:imum)?|under|less than))\s*(?:[:=]\s*)?([-+]?[.\d][\d.,]*(?:e[-+]?\d+)?)|(?<![\d.,])([-+]?[.\d][\d.,]*(?:e[-+]?\d+)?)\s*(?:[mt]?usdc|이하|이내|미만|까지|보다\s*(?:낮|적|싸))/gi);
    let limit = budget;
    for (const match of terms) {
        const raw = (match[1] ?? match[2]!).replace(/[.,]$/, "");
        const n = parseBudget(raw);
        if (n === null) return null;
        const strict = /^(?:under|less than)/i.test(match[0]) || /(?:미만|보다\s*(?:낮|적|싸))/.test(match[0]) ||
            /^\s*(?:[mt]?usdc\s*)?(?:미만|보다\s*(?:낮|적|싸))/i.test(normalized.slice(match.index + match[0].length));
        const cap = strict && n > 0n ? n - 1n : n;
        if (cap < limit) limit = cap;
    }
    return limit;
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// Fail before crossing the network, and check again at the Worker. Free text is
// never a key import. This catches common accidental pastes, not arbitrary secrets.
const walletWords = new Set([...english, ...korean]);
export function sensitiveInput(value: string): boolean {
    let consecutive = 0;
    for (const word of value.normalize("NFKD").toLowerCase().split(/[^\p{L}\p{M}]+/u)) {
        consecutive = walletWords.has(word) ? consecutive + 1 : 0;
        if (consecutive >= 12) return true;
    }
    return /(?:0x[a-f0-9]{40,}|[a-f0-9]{64}|(?:sk-|ghp_|github_pat_|AKIA)[\w-]{14,}|-----BEGIN [ A-Z]*PRIVATE KEY|(?:private[_ ]?key|permissionContext|seed phrase|recovery phrase|복구 구문|개인\s*키|시드\s*구문|authorization|payment-signature)\s*[":=]|Bearer\s+\S{12,}|\beyJ[\w-]{8,}\.[\w-]+\.[\w-]+)/i.test(value);
}
const safeText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(v) && !sensitiveInput(v);

export function projectCandidate({shop, item}: Product): Candidate {
    const clip = (s: string, max: number) => safeText(s, s.length) ? s.slice(0, max) : "";
    return {shop: clip(shop.name, 65), name: clip(`[${item.key}] ${item.name}`, 100), description: clip(item.description, 140), price: item.price};
}

/** Only a bounded public projection reaches the model, even for hand-written requests. */
export function parseAgentRequest(value: unknown): AgentRequest | null {
    if (!record(value) || Object.keys(value).length !== 5 || (value.locale !== "ko" && value.locale !== "en") ||
        !TOOL_NAMES.includes(value.tool as Tool) || !safeText(value.prompt, PROMPT_LIMIT) || !value.prompt.trim() ||
        !safeText(value.previous, 400) || !Array.isArray(value.candidates) || value.candidates.length > CANDIDATE_LIMIT) return null;
    if (value.tool !== "ask" && (value.candidates.length || value.previous)) return null;
    const candidates: Candidate[] = [];
    for (const row of value.candidates) {
        if (!record(row) || Object.keys(row).length !== 4 || !safeText(row.shop, 65) || !safeText(row.name, 100) ||
            !safeText(row.description, 140) || !safeText(row.price, 12) || parseListingPrice(row.price) === null) return null;
        candidates.push({shop: row.shop, name: row.name, description: row.description, price: row.price});
    }
    return {locale: value.locale, tool: value.tool as Tool, prompt: value.prompt.trim(), previous: value.previous, candidates};
}

/** Search output has no prose, URL, price, recipient, transaction or executable command. */
export function parseAgentReply(value: unknown, request: AgentRequest): AgentReply | null {
    if (!record(value) || (request.tool !== "ask" && request.tool !== value.action)) return null;
    switch (value.action) {
        case "help": case "network": return {action: value.action};
        case "translate": case "summarize": case "actions": case "email": case "extract":
            return safeText(value.answer, 4800) && value.answer.trim() ? {action: value.action, answer: value.answer.trim()} : null;
        case "search": {
            if (!Array.isArray(value.matches) || value.matches.length > CANDIDATE_LIMIT) return null;
            const matches = new Set<number>();
            for (const index of value.matches) {
                if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= request.candidates.length) return null;
                matches.add(index);
            }
            return {action: "search", matches: [...matches]};
        }
        default: return null;
    }
}

export class AgentError extends Error {
    constructor(readonly code: "invalid" | "limited" | "offline") {super(code);}
}

export async function askAgent(request: AgentRequest, signal: AbortSignal): Promise<AgentReply> {
    if (!parseAgentRequest(request)) throw new AgentError("invalid");
    const response = await fetch("/api/marketplace/agent", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(request),
        signal: AbortSignal.any([signal, AbortSignal.timeout(32_000)]), credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
    });
    if (!response.ok) throw new AgentError(response.status === 429 ? "limited" : response.status === 400 ? "invalid" : "offline");
    const reply = parseAgentReply(await response.json(), request);
    if (!reply) throw new AgentError("offline");
    return reply;
}
