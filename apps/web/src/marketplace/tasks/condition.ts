import {record} from "../checkout";
import {inspectPayload, usablePayload} from "@mapae/shared/delivery";
import type {Result} from "./model";

export type Watch = {path: string; initial: string};

// Compare exact decimal text without rounding fractional prices to a fixed precision.
function decimal(value: unknown) {
    if (typeof value !== "number" && typeof value !== "string") return;
    const text = String(value);
    if (!/^(0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(text)) return;
    return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

export function parseWatch(raw: unknown): Watch | null {
    if (
        !record(raw) ||
        Object.keys(raw).length !== 2 ||
        typeof raw.path !== "string" ||
        raw.path.length > 64 ||
        !/^[A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*){0,3}$/.test(raw.path) ||
        typeof raw.initial !== "string"
    )
        return null;
    const initial = decimal(raw.initial);
    return initial === undefined ? null : {path: raw.path, initial};
}

/** Read only named own fields on a complete JSON object. Missing or malformed data never opens the gate. */
function read(path: string, result: Result | null, required?: string[]) {
    if (!result?.text || !usablePayload(inspectPayload(result,required))) return;
    let data: unknown;
    try {
        data = JSON.parse(result.text);
    } catch {
        return;
    }
    for (const name of path.split(".")) {
        if (!record(data) || !Object.hasOwn(data, name)) return;
        data = data[name];
    }
    return decimal(data);
}

export function checkWatch(watch: Watch, current: Result | null, previous: Result | null | undefined, required?: string[]) {
    const value = read(watch.path, current, required);
    const before = previous === undefined ? watch.initial : read(watch.path, previous, required);
    if (value === undefined || before === undefined) return "unknown";
    return value === before ? "unchanged" : "go";
}
