import {sensitiveInput} from "./agent";

export const INPUTS = {
    q: ["검색어", "Search"],
    region: ["지역", "Region"],
    id: ["상품 번호", "Product ID"],
    date: ["날짜", "Date"],
    lang: ["언어 코드", "Language code"],
    symbol: ["종목 코드", "Symbol"],
    category: ["분류", "Category"],
    city: ["도시", "City"],
    page: ["페이지", "Page"],
} as const;
export type InputName = keyof typeof INPUTS;
export type Values = Partial<Record<InputName, string>>;

export function parseFields(value: unknown): InputName[] | null {
    if (
        !Array.isArray(value) ||
        value.length > 4 ||
        new Set(value).size !== value.length ||
        !value.every((key) => typeof key === "string" && Object.hasOwn(INPUTS, key))
    )
        return null;
    return [...value] as InputName[];
}

function valid(name: InputName, value: unknown): value is string {
    if (typeof value !== "string" || !value || value.length > 80 || value.trim() !== value || sensitiveInput(value)) return false;
    if (name === "page") return /^[1-9]\d{0,3}$/.test(value);
    if (name === "lang") return /^[a-z]{2,3}(?:-[a-zA-Z]{2})?$/.test(value);
    if (name === "date")
        return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
    return /^[\p{L}\p{N}][\p{L}\p{N}\p{M} .,_'-]*$/u.test(value) && !value.includes("..");
}

/** The origin, path and field names always come from a published listing. */
export function parseValues(fields: InputName[], raw: unknown): Values | null {
    if (!fields.length && raw === undefined) return {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length !== fields.length) return null;
    const values: Values = {};
    for (const name of fields) {
        const text = (raw as Values)[name];
        if (!Object.hasOwn(raw, name) || !valid(name, text)) return null;
        values[name] = text;
    }
    return values;
}

export function withValues(url: string, values?: Values) {
    const result = new URL(url);
    for (const [name, value] of Object.entries(values ?? {})) result.searchParams.set(name, value);
    return result.href;
}
