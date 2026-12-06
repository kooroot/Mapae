import {MOCK_USDC} from "@mapae/shared";
import {describe, expect, test} from "bun:test";
import {MARKET_PAGE_ERRORS} from "./contract";
import {ERROR_COPY, MARKET_COPY} from "./copy";

const LOCALES = ["en", "ko"] as const;

/** Every string a copy tree holds, with functions called on sample arguments. */
function strings(value: unknown): string[] {
    if (typeof value === "string") return [value];
    if (typeof value === "function") return strings((value as (...args: unknown[]) => unknown)(2, 3));
    if (Array.isArray(value)) return value.flatMap(strings);
    return value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
}
function shape(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(shape);
    return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shape(inner)])) : typeof value;
}

describe("marketplace copy", () => {
    test("every error the page can hold has a sentence in both languages", () => {
        expect(Object.keys(ERROR_COPY).sort()).toEqual([...MARKET_PAGE_ERRORS].sort());
        for (const code of MARKET_PAGE_ERRORS) for (const locale of LOCALES) expect(ERROR_COPY[code][locale].length, `${code} ${locale}`).toBeGreaterThan(0);
    });

    test("both languages carry the same keys, and the only empty line is the note a listed shop does not need", () => {
        expect(shape(MARKET_COPY.ko)).toEqual(shape(MARKET_COPY.en));
        for (const locale of LOCALES) expect(strings(MARKET_COPY[locale]).filter((line) => line === "")).toHaveLength(1);
    });

    test("the page says it is testnet only and not real money, and a price always carries the test token's symbol", () => {
        expect(MARKET_COPY.en.testnet).toMatch(/Testnet only/);
        expect(MARKET_COPY.en.testnet).toContain("not real money");
        expect(MARKET_COPY.ko.testnet).toContain("테스트넷 전용");
        expect(MARKET_COPY.ko.testnet).toContain("실제 돈이 아니에요");
        for (const locale of LOCALES) {
            expect(MARKET_COPY[locale].intro).toMatch(/not real money|실제 돈이 아니에요/);
            expect(MARKET_COPY[locale].price("1.50")).toBe(`1.50 ${MOCK_USDC.symbol}`);
            expect(MARKET_COPY[locale].sell.priceLabel).toMatch(/test token|테스트 토큰/);
        }
    });

    test("nothing promises income, a subscription or a mainnet", () => {
        for (const locale of LOCALES) for (const line of [...strings(MARKET_COPY[locale]), ...Object.values(ERROR_COPY).map((copy) => copy[locale])]) {
            expect(line).not.toMatch(/매출|수익|구독|메인넷|mainnet|revenue|earn|income|subscri/i);
        }
    });

    test("the sentence for the agent names Mapae and the path to pay at, and takes nothing else", () => {
        for (const locale of LOCALES) {
            const prompt = MARKET_COPY[locale].browse.prompt;
            expect(prompt.length).toBe(1);
            expect(prompt("/s/tea-house/oolong")).toContain("/s/tea-house/oolong");
            expect(prompt("/s/tea-house/oolong")).toMatch(/Mapae|마패/);
        }
    });

    test("a refusal's sentence tells the seller what the service actually refuses", () => {
        expect(ERROR_COPY.invalid_name.en).toMatch(/letter or digit/);
        expect(ERROR_COPY.invalid_name.en).toMatch(/official/);
        expect(ERROR_COPY.invalid_name.ko).toMatch(/공식/);
        // Nothing can be removed: there is no delete, and a delisted item still counts.
        for (const locale of LOCALES) expect(ERROR_COPY.quota[locale]).not.toMatch(/remove|later|정리|다시/i);
    });

    test("every reason a server cannot be listed tells the seller what to change", () => {
        for (const code of ["invalid_origin", "invalid_endpoints", "origin_taken", "manifest_unreachable", "manifest_invalid", "facilitator_unsupported", "owner_missing", "owner_mismatch", "no_listable_endpoints"] as const) {
            expect(MARKET_PAGE_ERRORS).toContain(code);
            for (const locale of LOCALES) expect(ERROR_COPY[code][locale].length, `${code} ${locale}`).toBeGreaterThan(10);
        }
        for (const locale of LOCALES) {
            expect(ERROR_COPY.manifest_unreachable[locale]).toContain("/.well-known/mapae.json");
            expect(ERROR_COPY.facilitator_unsupported[locale]).toContain("https://facilitator.mapae.io");
            expect(ERROR_COPY.owner_missing[locale]).toContain("owner");
            expect(ERROR_COPY.owner_mismatch[locale]).toContain("owner");
            expect(ERROR_COPY.invalid_origin[locale]).toContain("https://");
        }
    });

    test("connecting a server is explained in four steps that name the package and the owner field", () => {
        expect(MARKET_COPY.en.sell.server.title).toBe("Connect your own server");
        expect(MARKET_COPY.ko.sell.server.title).toBe("내 서버 연결");
        for (const locale of LOCALES) {
            const {steps} = MARKET_COPY[locale].sell.server;
            expect(steps).toHaveLength(4);
            expect(steps[0]).toContain("@mapae/seller");
            expect(steps[1]).toContain("owner");
            expect(steps[2]).toContain("https://");
            expect(steps[3]).toContain("/.well-known/mapae.json");
        }
    });

    test("a private key is warned against wherever a receiving address is asked for", () => {
        for (const locale of LOCALES) {
            expect(MARKET_COPY[locale].sell.payToHint).toMatch(/private key|개인 키/);
            expect(ERROR_COPY.invalid_pay_to[locale]).toMatch(/private key|개인 키/);
        }
    });
});
