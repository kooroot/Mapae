import {csvFormatRows, csvParseRows, tsvParseRows} from "d3-dsv";
import {ToolError} from "./model";
export function tableRows(value: unknown) {
    if (!Array.isArray(value) || value.length < 2 || value.length > 300 || !Array.isArray(value[0])) return null;
    const width = value[0].length;
    if (
        width < 2 ||
        width > 30 ||
        value.some(
            (row) =>
                !Array.isArray(row) || row.length !== width || row.some((cell) => typeof cell !== "string" && typeof cell !== "number"),
        )
    )
        return null;
    return value.map((row) => row.map((v: string | number) => String(v).trim())) as string[][];
}
export function delimited(source: string) {
    const s = source.trim();
    if (!/[\t,]/.test(s)) return null;
    return tableRows(s.includes("\t") ? tsvParseRows(s) : csvParseRows(s));
}
export function parseTable(text: string) {
    let value;
    try {
        value = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
    } catch {
        throw new ToolError("table");
    }
    const rows = tableRows(value);
    if (!rows) throw new ToolError("table");
    return rows;
}
// Quoting a formula is insufficient for desktop spreadsheet programs.
export function csv(table: string[][]) {
    return (
        "\ufeff" +
        csvFormatRows(table.map((row) => row.map((c) => (/^[\s\uFEFF]*[=+@-]/.test(c) && !/^-?\d+(?:\.\d+)?$/.test(c) ? "'" + c : c))))
    );
}
