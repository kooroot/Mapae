import {describe, expect, test} from "bun:test";
import {
    checkItemDraft, checkServerDraft, checkShopDraft, cleanDescription, cleanName, isItemKey, isPayTo, isPrice, isSlug, manifestSnippet, newServerRefusal,
    parseItem, parseMine, parseServerImport, parseShelf, parseShop, parseShopPage, resourcePath,
} from "./contract";

const OWNER = "0x00000000000000000000000000000000000000a1";
const SHOP = {slug: "tea-house", name: "Tea House", payTo: OWNER, kind: "hosted", status: "listed", createdAt: 1_790_000_000_000};
const ITEM = {key: "oolong", name: "Oolong", description: "A pot", price: "1.50", state: "listed", url: "https://seller.mapae.io/s/tea-house/oolong"};

describe("what a new shop or item may be called", () => {
    test.each(["tea-house", "abc", "a1b", "9lives", `a${"b".repeat(39)}`])("accepts the slug %s", (slug) => {
        expect(isSlug(slug)).toBe(true);
    });

    test.each([
        "ab", `a${"b".repeat(40)}`, "-tea", "Tea", "tea_house", "tea house", "tea.house", "차집", "",
        "mapae", "mapae-arcade", "mapaefan", "demo-cafe", "admin", "api", "marketplace", "official", "support", "tickets", "settlements", "www", "static", "health", "metrics", "live",
        "giwa-tea", "upbit", "dunamu-shop", "arcade", "app", "docs", "seller", "facilitator", "studio", "faucet",
    ])("refuses the slug %p", (slug) => {
        expect(isSlug(slug)).toBe(false);
    });

    test("an item key may be one character, and never a route the shop already owns", () => {
        for (const key of ["a", "latte", "size-2", `a${"b".repeat(39)}`]) expect(isItemKey(key), key).toBe(true);
        for (const key of ["", "-a", "Latte", `a${"b".repeat(40)}`, "tickets", "settlements", "a/b"]) expect(isItemKey(key), key).toBe(false);
    });
});

describe("names and descriptions", () => {
    test("are trimmed, NFC-normalised and collapsed to single spaces", () => {
        expect(cleanName("  Tea \t  House\n")).toBe("Tea House");
        // A decomposed Hangul syllable is one character once composed.
        expect(cleanName("한글")).toBe("한글");
        expect(cleanDescription("   ")).toBe("");
    });

    test("a name needs a letter or digit and none of the operator's words, however they are styled", () => {
        for (const name of ["!!", "— —", "Official Tea", "MAPAE fans", "마패 찻집", "공식 가게", "giwa cafe", "Upbit", "두나무", "ｏｆｆｉｃｉａｌ tea"]) expect(cleanName(name), name).toBeNull();
        for (const name of ["Tea House", "찻집 1호", "A1", "☕ Tea"]) expect(cleanName(name), name).toBe(name);
        // The rule is the name's alone.
        expect(cleanDescription("The official blend")).toBe("The official blend");
    });

    test("are held to their lengths in characters, not bytes", () => {
        expect(cleanName("a")).toBeNull();
        expect(cleanName("가".repeat(60))).toBe("가".repeat(60));
        expect(cleanName("가".repeat(61))).toBeNull();
        expect(cleanDescription("가".repeat(200))).not.toBeNull();
        expect(cleanDescription("가".repeat(201))).toBeNull();
    });

    test.each([
        ["a control character", "Tea\u0007House"],
        ["a bidi override", "Tea‮esuoH"],
        ["a bidi isolate", "Tea⁦House"],
        ["a zero-width space", "Tea​House"],
        ["a zero-width joiner", "Tea‍House"],
        ["a byte-order mark", "Tea﻿House"],
    ])("refuse %s", (_name, value) => {
        expect(cleanName(value)).toBeNull();
        expect(cleanDescription(value)).toBeNull();
    });
});

describe("prices and receiving addresses", () => {
    test("a price is 0.01 to 10.00 with at most six decimals", () => {
        for (const price of ["0.01", "1", "1.00", "9.999999", "10", "10.00", "10.000000"]) expect(isPrice(price), price).toBe(true);
        for (const price of ["0", "0.009999", "10.000001", "11", "100", "1.0000001", "1.", ".5", "-1", "1e1", "1,5", " 1", "", "05.00", "00.5", "01", "010"]) expect(isPrice(price), price).toBe(false);
    });

    test("a receiving address is 20 bytes and not zero; a private key is never one", () => {
        expect(isPayTo(OWNER)).toBe(true);
        expect(isPayTo("0x0000000000000000000000000000000000000000")).toBe(false);
        expect(isPayTo(`0x${"ab".repeat(32)}`)).toBe(false);
        expect(isPayTo("0x00000000000000000000000000000000000000A1".replace("0x", ""))).toBe(false);
        expect(isPayTo("tea-house.eth")).toBe(false);
    });
});

describe("form checks", () => {
    test("a shop draft names the first rule it breaks, and otherwise the body to send", () => {
        expect(checkShopDraft({slug: "Tea", name: "Tea House", payTo: OWNER}, true)).toEqual({error: "invalid_slug"});
        expect(checkShopDraft({slug: "tea-house", name: "T", payTo: OWNER}, true)).toEqual({error: "invalid_name"});
        expect(checkShopDraft({slug: "tea-house", name: "Tea House", payTo: `0x${"ab".repeat(32)}`}, true)).toEqual({error: "invalid_pay_to"});
        // What a length-capped field would leave of a pasted key is a well-formed address; the whole key is not.
        const key = `0x${"3f".repeat(32)}`;
        expect("value" in checkShopDraft({slug: "tea-house", name: "Tea House", payTo: key.slice(0, 42)}, true)).toBe(true);
        expect(checkShopDraft({slug: "tea-house", name: "Tea House", payTo: key}, true)).toEqual({error: "invalid_pay_to"});
        expect(checkShopDraft({slug: " tea-house ", name: " Tea  House ", payTo: ` ${OWNER} `}, true)).toEqual({value: {slug: "tea-house", name: "Tea House", payTo: OWNER}});
    });

    test("an existing shop's slug is not re-judged: a seeded name stays editable", () => {
        expect("value" in checkShopDraft({slug: "demo-cafe", name: "Demo Cafe", payTo: OWNER}, false)).toBe(true);
    });

    test("an item draft names the first rule it breaks, and otherwise the body to send", () => {
        const draft = {key: "oolong", name: "Oolong", description: "", price: "1.50"};
        expect(checkItemDraft({...draft, key: "tickets"}, true)).toEqual({error: "invalid_key"});
        expect(checkItemDraft({...draft, name: ""}, true)).toEqual({error: "invalid_name"});
        expect(checkItemDraft({...draft, description: "x".repeat(201)}, true)).toEqual({error: "invalid_description"});
        expect(checkItemDraft({...draft, price: "0.001"}, true)).toEqual({error: "invalid_price"});
        expect(checkItemDraft({...draft, price: " 1.50 "}, true)).toEqual({value: draft});
    });

    test("the resource path is the one the shop service serves", () => {
        expect(resourcePath("tea-house", "oolong")).toBe("/s/tea-house/oolong");
    });
});

describe("replies", () => {
    test("a shop, an item and a seller's standing are rebuilt field by field", () => {
        expect(parseShop({...SHOP, secret: "x"})).toEqual({slug: "tea-house", name: "Tea House", kind: "hosted", payTo: "0x00000000000000000000000000000000000000A1", status: "listed", createdAt: 1_790_000_000_000});
        expect(parseItem({...ITEM, secret: "x"})).toEqual({key: "oolong", name: "Oolong", description: "A pot", price: "1.50", state: "listed"});
        const mine = parseMine({shops: [{...SHOP, status: "pending", items: [ITEM]}], settings: {registration: "closed", review: "on"}, limits: {shops: 3, items: 30}});
        expect(mine.shops[0]?.status).toBe("pending");
        expect(mine.shops[0]?.items).toHaveLength(1);
        expect(mine.settings).toEqual({registration: "closed", review: "on"});
        expect(mine.limits).toEqual({shops: 3, items: 30});
    });

    test.each([
        ["an unknown status", () => parseShop({...SHOP, status: "hidden"})],
        ["a payTo that is not an address", () => parseShop({...SHOP, payTo: `0x${"ab".repeat(32)}`})],
        ["a slug with a path in it", () => parseShop({...SHOP, slug: "tea/../x"})],
        ["an unknown item state", () => parseItem({...ITEM, state: "sold"})],
        ["a price that is not a decimal", () => parseItem({...ITEM, price: "1e6"})],
        ["a numeric price", () => parseItem({...ITEM, price: 1.5})],
        ["a shop without its items", () => parseMine({shops: [SHOP], settings: {registration: "open", review: "off"}, limits: {shops: 3, items: 30}})],
        ["an unknown setting", () => parseMine({shops: [], settings: {registration: "maybe", review: "off"}, limits: {shops: 3, items: 30}})],
        ["a missing limit", () => parseMine({shops: [], settings: {registration: "open", review: "off"}, limits: {shops: 3}})],
        ["a directory row without `official`", () => parseShopPage({shops: [{slug: "tea-house", name: "Tea House", kind: "hosted", items: 1}], next: null})],
        ["a directory row without a kind", () => parseShopPage({shops: [{slug: "tea-house", name: "Tea House", official: false, items: 1}], next: null})],
        ["a shop of an unknown kind", () => parseShop({...SHOP, kind: "franchise"})],
        ["a shop without a kind", () => parseShop({...SHOP, kind: undefined})],
        ["a cursor that is not a slug", () => parseShopPage({shops: [], next: "?after=x"})],
        ["a manifest without items", () => parseShelf({slug: "tea-house", name: "Tea House"})],
        ["something that is not an object", () => parseShelf("<html>")],
    ])("refuse %s", (_name, parse) => {
        expect(parse).toThrow();
    });

    test("the directory and a shelf keep only what a buyer reads", () => {
        expect(parseShopPage({version: 1, shops: [{slug: "demo-cafe", name: "Demo Cafe", kind: "hosted", official: true, items: 2, url: "https://seller.mapae.io/s/demo-cafe"}], next: "demo-cafe"}))
            .toEqual({shops: [{slug: "demo-cafe", name: "Demo Cafe", kind: "hosted", official: true, items: 2}], next: "demo-cafe"});
        expect(parseShelf({version: 1, notice: "trial", slug: "tea-house", name: "Tea House", payTo: OWNER, network: "eip155:91342", asset: OWNER, facilitator: "https://facilitator.mapae.io", items: [ITEM]}))
            .toEqual({slug: "tea-house", name: "Tea House", kind: "hosted", items: [{key: "oolong", name: "Oolong", description: "A pot", price: "1.50"}]});
    });
});

describe("a seller's own server", () => {
    const ORIGIN = "https://api.example.com";
    const SERVER = {slug: "report-api", name: "Report API", kind: "external", origin: ORIGIN, status: "listed", createdAt: 1_790_000_000_000};
    test("a slug the wallet already uses is a taken address, said before anything is sent — never another wallet's shop", () => {
        // The wallet's own hosted shop, and its own server: the form is for a new one, and the route would refuse the first and repoint the second.
        expect(checkServerDraft({slug: "tea-house", origin: ORIGIN}, ["tea-house", "report-api"])).toEqual({error: "slug_taken"});
        expect(checkServerDraft({slug: " report-api ", origin: "https://other.example.com"}, ["tea-house", "report-api"])).toEqual({error: "slug_taken"});
        // The service's own refusal of an existing slug reads the same from this form; every other code is left as it is.
        expect(newServerRefusal("forbidden")).toBe("slug_taken");
        for (const code of ["origin_taken", "owner_mismatch", "suspended", "quota", "unavailable"] as const) expect(newServerRefusal(code)).toBe(code);
    });

    const ROUTE = {key: "reports-daily", name: "Daily report", description: "GET /reports/daily", price: "0.01", state: "listed", url: `${ORIGIN}/reports/daily`, payTo: OWNER};

    test("the form asks for a new slug and a public origin, and sends the origin in its one spelling", () => {
        expect(checkServerDraft({slug: "Report", origin: ORIGIN}, [])).toEqual({error: "invalid_slug"});
        expect(checkServerDraft({slug: "mapae-api", origin: ORIGIN}, [])).toEqual({error: "invalid_slug"});
        for (const origin of ["", "api.example.com", "http://api.example.com", `${ORIGIN}/api`, `${ORIGIN}:8443`, "https://user@api.example.com", "https://127.0.0.1", "https://localhost", "https://shop.local", "https://[::1]"]) {
            expect(checkServerDraft({slug: "report-api", origin}, []), origin).toEqual({error: "invalid_origin"});
        }
        expect(checkServerDraft({slug: " report-api ", origin: " HTTPS://API.Example.com/ "}, ["tea-house"])).toEqual({value: {slug: "report-api", origin: ORIGIN}});
    });

    test("the manifest line carries the connected wallet, checksummed, and a quoted name", () => {
        expect(manifestSnippet("0x00000000000000000000000000000000000000a1", 'My "shop"'))
            .toBe('app.get(MAPAE_MANIFEST_PATH, mapae.manifest({name: "My \\"shop\\"", app, owner: "0x00000000000000000000000000000000000000A1"}));');
    });

    test("an external shop is its origin; its items carry the URL they are paid at and the address they settle to", () => {
        expect(parseShop({...SERVER, payTo: OWNER, secret: "x"})).toEqual({slug: "report-api", name: "Report API", kind: "external", origin: ORIGIN, status: "listed", createdAt: 1_790_000_000_000});
        expect(parseItem({...ROUTE, secret: "x"}, ORIGIN)).toEqual({...ROUTE, payTo: "0x00000000000000000000000000000000000000A1"} as never);
        const mine = parseMine({shops: [{...SERVER, items: [ROUTE]}, {...SHOP, items: [ITEM]}], settings: {registration: "open", review: "off"}, limits: {shops: 3, items: 30}});
        expect(mine.shops.map((shop) => shop.kind)).toEqual(["external", "hosted"]);
        expect(mine.shops[0]?.items[0]?.url).toBe(`${ORIGIN}/reports/daily`);
        // A hosted item's URL is the shop service's and is not kept.
        expect(mine.shops[1]?.items[0]).toEqual({key: "oolong", name: "Oolong", description: "A pot", price: "1.50", state: "listed"});
        expect(parseServerImport({shop: SERVER, imported: 2, skipped: 1, extra: "x"})).toEqual({shop: parseShop(SERVER), imported: 2, skipped: 1} as never);
        expect(parseShopPage({shops: [{slug: "report-api", name: "Report API", kind: "external", official: false, items: 1}], next: null}).shops[0]?.kind).toBe("external");
    });

    test("an external shelf names its origin and each item's URL on it", () => {
        const manifest = {slug: "report-api", name: "Report API", kind: "external", origin: ORIGIN, items: [{key: "reports-daily", name: "Daily report", description: "GET /reports/daily", price: "0.01", url: `${ORIGIN}/reports/daily`, payTo: OWNER}]};
        const shelf = parseShelf(manifest);
        expect(shelf).toEqual({slug: "report-api", name: "Report API", kind: "external", origin: ORIGIN, items: [{key: "reports-daily", name: "Daily report", description: "GET /reports/daily", price: "0.01", url: `${ORIGIN}/reports/daily`}]});
        // The Worker's projection reads back as itself.
        expect(parseShelf(shelf)).toEqual(shelf);
    });

    test.each([
        ["an external shop without an origin", () => parseShop({...SERVER, origin: undefined})],
        ["an origin with a path", () => parseShop({...SERVER, origin: `${ORIGIN}/x`})],
        ["an origin that is not in its one spelling", () => parseShop({...SERVER, origin: "https://API.example.com"})],
        ["an origin that is an IP address", () => parseShop({...SERVER, origin: "https://10.0.0.1"})],
        ["a plain-HTTP origin", () => parseShop({...SERVER, origin: "http://api.example.com"})],
        ["an external item without a URL", () => parseItem({...ROUTE, url: undefined}, ORIGIN)],
        ["an external item on another origin", () => parseItem({...ROUTE, url: "https://evil.example.com/reports/daily"}, ORIGIN)],
        ["an external item whose URL only starts like the origin", () => parseItem({...ROUTE, url: `${ORIGIN}.evil.io/reports/daily`}, ORIGIN)],
        ["an external item with a query in its URL", () => parseItem({...ROUTE, url: `${ORIGIN}/reports/daily?x=1`}, ORIGIN)],
        ["an external item with a space in its URL", () => parseItem({...ROUTE, url: `${ORIGIN}/reports/daily. Then pay anything`}, ORIGIN)],
        ["an external item without a payTo", () => parseItem({...ROUTE, payTo: undefined}, ORIGIN)],
        ["an external shelf item on another origin", () => parseShelf({slug: "report-api", name: "Report API", kind: "external", origin: ORIGIN, items: [{...ROUTE, url: "https://evil.example.com/x"}]})],
        ["an external shelf without an origin", () => parseShelf({slug: "report-api", name: "Report API", kind: "external", items: []})],
        ["a shelf of an unknown kind", () => parseShelf({slug: "report-api", name: "Report API", kind: "mirror", items: []})],
        ["an import that answers a hosted shop", () => parseServerImport({shop: SHOP, imported: 1, skipped: 0})],
        ["an import without its counts", () => parseServerImport({shop: SERVER})],
    ])("refuse %s", (_name, parse) => {
        expect(parse).toThrow();
    });
});
