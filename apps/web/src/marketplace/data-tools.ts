import {getAddress, isAddress, isHash, zeroAddress, type Address, type Hex} from "viem";

export const DATA_TOOLS = ["network", "account", "receipt", "flows", "fees"] as const;
export type DataTool = (typeof DATA_TOOLS)[number];
export type DataRequest = {tool: "fees" | "network"} | {tool: "account" | "flows"; value: Address} | {tool: "receipt"; value: Hex};
export function isDataTool(key: string): key is DataTool {
    return DATA_TOOLS.some((tool) => tool === key);
}

export function dataRequest(input: unknown): DataRequest | null {
    if (!input || typeof input !== "object" || Array.isArray(input) || !("tool" in input)) return null;
    const {tool} = input;
    if (tool === "network" || tool === "fees") return Object.keys(input).length === 1 ? {tool} : null;
    if (Object.keys(input).length !== 2 || !("value" in input) || typeof input.value !== "string") return null;
    const value = input.value;
    if (tool === "receipt" && isHash(value)) return {tool, value};
    if ((tool === "account" || tool === "flows") && isAddress(value) && value !== zeroAddress) return {tool, value: getAddress(value)};
    return null;
}

/** Explicit GIWA requests route locally. Public identifiers never need to go through a language model. */
export function detectDataTool(text: string): DataRequest | undefined {
    const identifiers = text.match(/0x[a-f0-9]{40,}/gi) ?? [];
    if (!identifiers.length && /(?:GIWA|가스|gas)/i.test(text) && /(?:가스비|수수료|gas price|gas fee)/i.test(text)) return {tool: "fees"};
    if (identifiers.length !== 1 || !isAddress(identifiers[0]!)) return;
    if (/입출금|자금\s*(흐름|이동|분석)|송금 내역|transfers?|(?:cash|funds?|token)\s*flows?/i.test(text)) return {tool: "flows", value: getAddress(identifiers[0]!)};
    if (/잔액|결제 계정|지불 계정|balance|payer account/i.test(text)) return {tool: "account", value: getAddress(identifiers[0]!)};
}
