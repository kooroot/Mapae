export const ARCHIVE_BYTES = 64 * 1024;

/** These checks describe the bytes in a response. They never establish payment or acceptance. */
export type Payload = {text?: string; truncated?: boolean; invalid?: boolean};
export const PAYLOAD_CHECKS = [
    "missing",
    "partial",
    "invalid",
    "empty",
    "error",
    "fields",
    "time",
    "untimed",
    "complete",
    "review",
] as const;
export type PayloadCheck = (typeof PAYLOAD_CHECKS)[number];

export function parseOutputPaths(value: unknown): string[] | null {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 6 || new Set(value).size !== value.length) return null;
    for (const path of value) {
        if (typeof path !== "string" || path.length > 80 || !/^[A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*){0,3}$/.test(path)) return null;
        if (path.split(".").some((name) => name === "constructor" || name === "prototype")) return null;
    }
    return [...value];
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export type Timing = {field: string; minutes: number};
export type OutputTerms = {required: string[]; timing?: Timing};

/** Optional report time, expressed as a maximum deviation from the original settlement block. */
export function outputTerms(input: unknown): OutputTerms | null {
    if (!object(input)) return null;
    const required = parseOutputPaths(input.required);
    if (!required) return null;
    const timing = input.timing;
    if (timing === undefined) return {required};
    if (
        !object(timing) ||
        typeof timing.field !== "string" ||
        !required.includes(timing.field) ||
        typeof timing.minutes !== "number" ||
        !Number.isSafeInteger(timing.minutes) ||
        timing.minutes < 1 ||
        timing.minutes > 90 * 24 * 60
    )
        return null;
    return {required, timing: {field: timing.field, minutes: timing.minutes}};
}

export function encodeTerms(terms: Partial<OutputTerms>) {
    const parsed = outputTerms(terms);
    if (!parsed) throw new Error("invalid_delivery_terms");
    return JSON.stringify(parsed);
}

export function decodeTerms(text: string): OutputTerms {
    const value: unknown = JSON.parse(text);
    const parsed = outputTerms(value);
    if (!parsed || !object(value) || !Array.isArray(value.required)) throw new Error("invalid_delivery_terms");
    return parsed;
}

function reportTime(value: unknown): number | null {
    if (
        typeof value !== "string" ||
        !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)
    )
        return null;
    const time = Date.parse(value);
    // Date.parse may roll an out-of-range day into the following month.
    if (!Number.isFinite(time) || new Date(value.slice(0, 10) + "T00:00:00Z").toISOString().slice(0, 10) !== value.slice(0, 10))
        return null;
    return time;
}

function present(value: unknown, depth = 0): boolean {
    if (value == null || depth > 32) return false;
    if (typeof value === "string") return /[^\s\p{Cf}\p{Cc}]/u.test(value);
    if (Array.isArray(value)) return value.some((v) => present(v, depth + 1));
    if (object(value)) return Object.values(value).some((v) => present(v, depth + 1));
    return typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
}

export function inspectPayload(
    body: Payload | null | undefined,
    paths: readonly string[] = [],
    timing?: Timing,
    settledAt?: number | null,
): PayloadCheck {
    if (body?.truncated) return "partial";
    if (body?.invalid) return "invalid";
    if (!body?.text) return "missing";
    if (!present(body.text)) return "empty";
    const text = body.text.trim();
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        return paths.length || /^[\[{]/.test(text) ? "invalid" : "review";
    }
    if (!present(data)) return "empty";
    if (
        object(data) &&
        (data.ok === false ||
            data.success === false ||
            (data.error !== false && present(data.error)) ||
            (data.errors !== false && present(data.errors)) ||
            (typeof data.status === "string" && /^(error|failed|failure|reverted)$/i.test(data.status.trim())) ||
            (typeof data.status === "number" && data.status >= 400 && data.status <= 599))
    )
        return "error";
    for (const path of paths) {
        let value: unknown = data;
        for (const field of path.split(".")) {
            if (!object(value) || !Object.hasOwn(value, field)) return "fields";
            value = value[field];
        }
        if (!present(value)) return "fields";
        if (path === timing?.field) {
            const time = reportTime(value);
            if (time === null) return "time";
            if (typeof settledAt !== "number" || !Number.isSafeInteger(settledAt)) return "untimed";
            if (Math.abs(time - settledAt) > timing.minutes * 60_000) return "time";
        }
    }
    if (timing && !paths.includes(timing.field)) return "fields";
    // No declared output schema means a person still needs to check the result.
    return paths.length ? "complete" : "review";
}

export const usablePayload = (check: PayloadCheck) => check === "complete" || check === "review";
