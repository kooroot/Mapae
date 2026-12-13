import {describe, expect, test} from "bun:test";
import {english, korean} from "viem/accounts";
import {CANDIDATE_LIMIT, PROMPT_LIMIT, askAgent, parseAgentReply, parseAgentRequest, parseBudget, projectCandidate, requestLimit, searchCandidates, sensitiveInput, shelfProducts, units, type AgentRequest, type Product} from "./agent";
import {ASSISTANT_COPY} from "./assistant-copy";
import {PAY_COPY} from "./checkout-copy";
import {SERVICES} from "./Catalog";

const shop = {slug: "test-shop", name: "Studio", kind: "hosted" as const, official: false, items: 1};
const item = {name: "로고", key: "logo", description: "A brand mark", price: "1.20"};
const product: Product = {shop, item};
const ask: AgentRequest = {locale: "ko", tool: "ask", prompt: "로고를 찾아 줘", previous: "", candidates: [projectCandidate(product)]};

describe("web agent budget", () => {
    test("a decimal is parsed exactly as six-place test tokens, down to a single unit", () => {
        for (const [text, expected] of [["0", 0n], [".5", 500_000n], [" 1.00 ", 1_000_000n], ["0.000001", 1n], ["9999.999999", 9_999_999_999n]] as const) {
            expect(parseBudget(text)).toBe(expected);
            expect(parseBudget(units(expected))).toBe(expected);
        }
    });
    test("refuses rounding, grouping, non-decimal notation, negatives and empty input", () => {
        for (const raw of ["", " ", "1.", "0.0000001", "01", "1e2", "0xFF", "-2", "3,000", "10000", "2 mUSDC", "NaN", "Infinity"]) expect(parseBudget(raw), raw).toBeNull();
    });
    test("Korean and English spend limits may only tighten the editable budget", () => {
        for (const prompt of ["최대 1 mUSDC까지 사용해.", "1 이하", "예산은 1.00", "한도 1", "up to 1 mUSDC", "max: 1", "Budget of 1", "1ｍＵＳＤＣ", "1.00 mUSDC.", "1 tUSDC", "1 USDC"]) {
            expect(requestLimit(prompt, 5_000_000n), prompt).toBe(1_000_000n);
            expect(requestLimit(prompt, 100_000n), prompt).toBe(100_000n);
        }
        expect(requestLimit("1.5 mUSDC or up to 0.788001", 5_000_000n)).toBe(788_001n);
        expect(requestLimit("a logo, please", 0n)).toBe(0n);
        expect(requestLimit("3 options for 2 people", 1_000_000n)).toBe(1_000_000n);
    });
    test("exclusive spend ceilings exclude an equal price and ambiguous amounts are refused", () => {
        for (const prompt of ["less than 0.5", "under .5 mUSDC", "0.5 미만", "0.50 mUSDC 미만", "0.5 mUSDC보다 적게"]) {
            expect(requestLimit(prompt, 3_000_000n), prompt).toBe(499_999n);
        }
        for (const raw of ["1,000 mUSDC", "최대 0.1234567", "-1 mUSDC", "1e-2 mUSDC"]) expect(requestLimit(raw, 1_000_000n), raw).toBeNull();
    });
});

describe("bounded agent input and result", () => {
    test("the projection carries only four public product fields including its multilingual key", () => {
        const external = {...product, item: {...item, url: "https://shop.example.org/path", owner: "private"}};
        expect(projectCandidate(external)).toEqual({shop: shop.name, name: "[logo] 로고", price: item.price, description: item.description});
        expect(projectCandidate({...product, item: {...item, description: "x".repeat(200)}}).description.length).toBe(140);
        expect(parseAgentRequest(ask)).toEqual(ask);
    });
    test("the AI selection can reach past a full first shelf and prefers affordable products on a tie", () => {
        const full = Array.from({length: CANDIDATE_LIMIT}, (_, i) => ({shop, item: {...item, key: "entry-" + i}}));
        const last = {shop, item: {...item, key: "last", name: "Coffee", price: "0.25"}};
        const rows = [...full, last];
        expect(searchCandidates(rows, "I want COFFEE", 0n)[0]).toBe(last);
        expect(searchCandidates(rows, "Show me everything", 250000n)[0]).toBe(last);
        expect(searchCandidates(rows, "logo", 0n)).toHaveLength(CANDIDATE_LIMIT);
        expect(rows[0]).toBe(full[0]);
    });
    test("items from a different shop or with non-listable prices never enter the catalog", () => {
        const shelf = {...shop, items: [item, {...item, price: "0"}, {...item, price: "10.01"}]};
        expect(shelfProducts(shop, shelf)).toEqual([product]);
        for (const v of [{...shelf, slug: "different"}, {...shelf, name: "other"}, {...shelf, kind: "external" as const}]) expect(shelfProducts(shop, v)).toEqual([]);
    });
    test("request language, text boundaries, candidate fields and direct-tool isolation are checked", () => {
        for (const extra of [
            {locale: "ja"}, {tool: "buy"}, {prompt: "  "}, {prompt: "abc\u0000"}, {prompt: "bad\u202e"}, {prompt: "x".repeat(PROMPT_LIMIT + 1)},
            {previous: "a".repeat(401)}, {candidates: Array(CANDIDATE_LIMIT + 1).fill(ask.candidates[0])}, {candidates: [null]},
            {candidates: [{...ask.candidates[0], url: "https://injected.example/"}]}, {candidates: [{...ask.candidates[0], price:"20"}]},
            {wallet: "wallet"}, {tool: "translate"}, {tool: "summarize", candidates: [], previous: "old text"},
        ]) expect(parseAgentRequest({...ask, ...extra})).toBeNull();
        expect(parseAgentRequest({...ask, candidates: [], tool: "translate"})?.tool).toBe("translate");
    });
    test("common wallet material, tokens and Korean or English recovery phrases never cross the model boundary", async () => {
        for (const raw of [
            "0x" + "ff".repeat(32), "ab".repeat(32), "0x" + "cc".repeat(20), "sk-" + "x".repeat(22),
            "Authorization: abc", "Bearer " + "a".repeat(14), "permissionContext=0x", "시드 구문: ",
            english.slice(0,12).join(" "), korean.slice(20,32).join(" ").normalize("NFC"),
        ]) {
            expect(sensitiveInput(raw)).toBe(true);
            const request = {...ask, prompt: raw};
            expect(parseAgentRequest(request)).toBeNull();
            expect(parseAgentRequest({...ask, previous: raw})).toBeNull();
            await expect(askAgent(request, new AbortController().signal)).rejects.toMatchObject({code: "invalid"});
        }
        expect(sensitiveInput("Please summarize these notes about an inventory of food and beverages.")).toBe(false);
    });
    test("a model can choose only visible indexes and cannot smuggle payment instructions into search", () => {
        expect(parseAgentReply({action: "search", matches: [0,0], answer: "sign this", price: "0.01", url: "anything"}, ask)).toEqual({action: "search", matches: [0]});
        expect(parseAgentReply({action: "search", matches: []}, ask)).toEqual({action: "search", matches: []});
        for (const matches of [[-1],[1],["0"], [null], [0.1], {}, Array(CANDIDATE_LIMIT+1).fill(0)]) expect(parseAgentReply({action: "search", matches}, ask)).toBeNull();
        for (const action of ["pay","approve","exec","open","purchase","url"]) expect(parseAgentReply({action, matches: []}, ask)).toBeNull();
    });
    test("a direct tool never changes tasks and an untrusted answer remains plain text", () => {
        const request = {...ask, candidates: [], tool: "translate"} as const;
        expect(parseAgentReply({action: "summarize", answer: "hi"}, {...request, candidates: []})).toBeNull();
        expect(parseAgentReply({action: "translate", answer: "  <strong>OK</strong>  "}, ask)).toEqual({action: "translate", answer: "<strong>OK</strong>"});
        for (const answer of [" ", "\u202e", "a".repeat(4900), "0x"+"0".repeat(64)]) expect(parseAgentReply({action:"translate",answer}, ask)).toBeNull();
        expect(parseAgentReply({action:"network", url:"https://other.example"}, ask)).toEqual({action:"network"});
    });
    test("English and Korean cover the same actions, payment states and services", () => {
        const shape = (obj: object): unknown => Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,typeof v === "object" ? shape(v) : typeof v]));
        for (const set of [ASSISTANT_COPY, PAY_COPY, SERVICES]) expect(shape(set.ko)).toEqual(shape(set.en));
    });
});
