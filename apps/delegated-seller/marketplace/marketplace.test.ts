import {afterAll, describe, expect, test} from "bun:test";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {
    PAYMENT_IDENTIFIER_EXTENSION,
    PAYMENT_REQUIRED_HEADER,
    PAYMENT_SIGNATURE_HEADER,
    buildPaymentIdentifierEcho,
    decodePaymentHeader,
    decodePaymentRequiredHeader,
    encodePaymentHeader,
} from "@mapae/shared";
import {createMapae, type MapaeOptions} from "@mapae/seller";
import {ownerPayerAccount} from "@mapae/delegation/account-bootstrap";
import {deployment} from "../deployment";
import {openStore} from "@mapae/store";
import {createShopApp, type ShopManifest, type TicketResponse} from "../app.js";
import {seedArcade} from "../seed-arcade";
import {seedShops} from "../seed.js";
import {FACILITATOR_ROUTES, LEAF_A, PAY_TO, address, paymentHeader, type FacilitatorPath} from "../test-support.js";
import {runAdmin} from "./admin";
import {EXTERNAL_BODY_LIMIT, MARKETPLACE_BODY_LIMIT, createMarketplaceApp} from "./routes";
import {MarketplaceStore} from "./store";
import {LIMITS, MarketplaceError, externalItemKey} from "./validation";

/**
 * The marketplace as the Worker and a buyer meet it: the write API, the public list, and
 * what a shop's status does to the routes that sell. The store is a real file, because
 * the marketplace keeps its side tables on a second connection and bun:sqlite's
 * `:memory:` is private to the connection that opened it. No chain, no network, no key.
 */

const BASE_URL = "http://shop.test";
const TOKEN = "marketplace-service-token-32-chars+";
const NOW = 1_800_000_000_000;
const ALICE = address(0xa11ce);
const BOB = address(0xb0b);
const ALICE_PAY_TO = address(0x7001);
const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const ONE = 1_000_000n;

const root = mkdtempSync(join(tmpdir(), "mapae-marketplace-"));
afterAll(() => rmSync(root, {recursive: true, force: true}));
let files = 0;

type Json = Record<string, unknown>;

function market(options: {token?: string | null; arcade?: boolean} = {}) {
    const path = join(root, `shop-${files++}.sqlite`);
    const store = openStore(path);
    seedShops(store, PAY_TO, NOW);
    if (options.arcade) seedArcade(store, NOW);
    const marketplace = new MarketplaceStore(path);
    const paths: string[] = [];
    const facilitatorFetch: NonNullable<MapaeOptions["fetch"]> = async (input) => {
        const called = new URL(input).pathname;
        paths.push(called);
        return FACILITATOR_ROUTES[called as FacilitatorPath]();
    };
    const mapae = createMapae({facilitator: "http://127.0.0.1:8081", fetch: facilitatorFetch, baseUrl: BASE_URL});
    const app = createShopApp({store, mapae, baseUrl: BASE_URL, facilitatorUrl: "https://facilitator.test", name: "테스트 상점", marketplace});
    // One tick per write, so "newest first" is decided by the clock and never by a tie.
    let clock = NOW;
    app.route("/marketplace", createMarketplaceApp({
        ...(options.token === null ? {} : {token: options.token ?? TOKEN}),
        store: marketplace,
        baseUrl: BASE_URL,
        now: () => ++clock,
    }));
    const get = (target: string, headers: Record<string, string> = {}) => app.request(`${BASE_URL}${target}`, {headers});
    const pay = (target: string, header: string) => get(target, {[PAYMENT_SIGNATURE_HEADER]: header});
    const as = (owner: string) => {
        const auth = {Authorization: `Bearer ${TOKEN}`, "X-Mapae-Owner": owner};
        const send = (method: string, target: string, body: unknown) => app.request(`${BASE_URL}/marketplace${target}`, {
            method,
            headers: {...auth, "Content-Type": "application/json"},
            body: typeof body === "string" ? body : JSON.stringify(body),
        });
        return {
            mine: () => get("/marketplace/mine", auth),
            recover: (tx: string) => send("POST", "/ticket", {tx}),
            createShop: (body: unknown) => send("POST", "/shops", body),
            updateShop: (slug: string, body: unknown) => send("PUT", `/shops/${slug}`, body),
            putItem: (slug: string, key: string, body: unknown) => send("PUT", `/shops/${slug}/items/${key}`, body),
            putExternal: (slug: string, body: unknown) => send("PUT", `/external/${slug}`, body),
        };
    };
    const admin = (...args: string[]) => runAdmin(marketplace, args);
    return {path, store, marketplace, app, paths, get, pay, as, admin, alice: as(ALICE), bob: as(BOB)};
}

test("recovery reads a single previously issued ticket only for the payer's owner, without dispatching a purchase", async () => {
    const m = await open();
    const {address: payer} = await ownerPayerAccount(deployment.environment, BOB);
    const tx = ("0x" + "ab".repeat(32)) as `0x${string}`;
    const order = {
        sellerSlug: "alice-books", itemKey: "poems", payer, txHash: tx, amountBase: ONE,
        paymentIntentId: tx, status: "paid", createdAt: NOW,
    };
    const original = m.store.orders.createOnce(order);
    await refused(m.alice.recover(tx), 404, "not_found");
    await refused(m.bob.recover("not a hash"), 400, "invalid_request");
    await refused(m.app.request(BASE_URL + "/marketplace/ticket", {method: "POST"}), 401, "unauthorized");
    await m.alice.putItem("alice-books", "poems", {...ITEM, listed: false, price: "2.00"});
    for (let i = 0; i < 2; i++) {
        const answer = await m.bob.recover(tx);
        expect(answer.headers.get("Cache-Control")).toContain("no-store");
        expect(await answer.json()).toMatchObject({ticket: {code: original.ticket, item: {key: "poems"}, transaction: tx,
            amount:"1.00 mUSDC", shop:{slug:"alice-books"},status:"paid"}});
    }
    expect(m.store.orders.summary({sinceMs: 0}).total).toBe(1);
    expect(m.paths).toHaveLength(0);
    const unpaid=("0x"+"de".repeat(32)) as `0x${string}`;
    m.store.orders.createOnce({...order,txHash:unpaid,paymentIntentId:unpaid,status:"pending"});
    await refused(m.bob.recover(unpaid),404,"not_found");
    m.store.orders.createOnce({...order, paymentIntentId: ("0x" + "cd".repeat(32)) as `0x${string}`});
    await refused(m.bob.recover(tx), 404, "not_found");
    m.marketplace.close();
    m.store.close();
});

const SHOP = {slug: "alice-books", name: "앨리스 책방", payTo: ALICE_PAY_TO};
const ITEM = {name: "시집", description: "얇은 시집 한 권", price: "1.00", listed: true};

/** A market where Alice already runs one shop with one listed item. */
async function open(options: Parameters<typeof market>[0] = {}) {
    const m = market(options);
    expect((await m.alice.createShop(SHOP)).status).toBe(201);
    expect((await m.alice.putItem("alice-books", "poems", ITEM)).status).toBe(200);
    return m;
}

async function refused(response: Response | Promise<Response>, status: number, code: string): Promise<void> {
    const answer = await response;
    expect(await answer.json()).toEqual({error: {code}});
    expect(answer.status).toBe(status);
}

const listed = async (m: ReturnType<typeof market>, query = "") =>
    (await (await m.get(`/marketplace/shops${query}`)).json()) as {version: number; shops: Array<Json & {slug: string}>; next: string | null};

/** Registered shops written straight to the tables: a quota or a page is about counts, not requests. */
function plant(m: ReturnType<typeof market>, count: number, status = "listed"): void {
    m.marketplace.db.transaction(() => {
        for (let i = 0; i < count; i++) {
            const slug = `planted-${String(i).padStart(4, "0")}`;
            m.marketplace.db.query("INSERT INTO sellers (slug, kind, name, pay_to, internal, created_at) VALUES (?, 'hosted', ?, ?, 0, ?)").run(slug, `가게 ${i}`, PAY_TO, NOW - 10_000 + i);
            m.marketplace.db.query("INSERT INTO marketplace_shops VALUES (?, ?, ?, ?)").run(slug, address(0x900000 + i).toLowerCase(), status, NOW - 10_000 + i);
            m.marketplace.db.query("INSERT INTO items (seller_slug, key, name, description, price_base, created_at) VALUES (?, 'thing', '물건', '', '1000000', ?)").run(slug, NOW);
        }
    })();
}

describe("who may call", () => {
    test("without a token every authenticated route is disabled, and the public list still answers", async () => {
        const m = market({token: null});
        await refused(m.alice.mine(), 503, "disabled");
        await refused(m.alice.createShop(SHOP), 503, "disabled");
        await refused(m.alice.updateShop("alice-books", {name: "새 이름", payTo: ALICE_PAY_TO}), 503, "disabled");
        await refused(m.alice.putItem("alice-books", "poems", ITEM), 503, "disabled");
        expect(m.store.sellers.get("alice-books")).toBeNull();
        expect((await m.get("/marketplace/shops")).status).toBe(200);
    });

    test("without a store the whole surface is disabled", async () => {
        const app = createMarketplaceApp({token: TOKEN, baseUrl: BASE_URL});
        await refused(app.request("/shops"), 503, "disabled");
        await refused(app.request("/mine", {headers: {Authorization: `Bearer ${TOKEN}`, "X-Mapae-Owner": ALICE}}), 503, "disabled");
    });

    test("a wrong bearer or an owner that is not an address is unauthorized", async () => {
        const m = market();
        const owner = {"X-Mapae-Owner": ALICE};
        for (const headers of [
            {},
            owner,
            {...owner, Authorization: "Bearer wrong-token-of-the-same-length-000"},
            {...owner, Authorization: TOKEN},
            {...owner, Authorization: `Bearer ${TOKEN}x`},
            {Authorization: `Bearer ${TOKEN}`},
            {Authorization: `Bearer ${TOKEN}`, "X-Mapae-Owner": "alice"},
            {Authorization: `Bearer ${TOKEN}`, "X-Mapae-Owner": `0x${"11".repeat(32)}`},
        ] as Array<Record<string, string>>) await refused(m.get("/marketplace/mine", headers), 401, "unauthorized");
    });

    test("the owner header is the same owner in any letter case", async () => {
        const m = await open();
        const mine = (await (await m.as(ALICE.toLowerCase()).mine()).json()) as {shops: Json[]};
        expect(mine.shops.map((shop) => shop.slug)).toEqual(["alice-books"]);
    });

    test("a path the marketplace does not have is not_found in its own error shape", async () => {
        const m = market();
        const auth = {Authorization: `Bearer ${TOKEN}`, "X-Mapae-Owner": ALICE};
        await refused(m.get("/marketplace/nope", auth), 404, "not_found");
        await refused(m.app.request(`${BASE_URL}/marketplace/shops/alice-books`, {method: "DELETE", headers: auth}), 404, "not_found");
        await refused(m.alice.updateShop("Not_A_Slug", {name: "이름", payTo: ALICE_PAY_TO}), 404, "not_found");
    });
});

describe("registering a shop", () => {
    test("a registration is a listed hosted shop that the shop routes serve at once", async () => {
        const m = market();
        const response = await m.alice.createShop({...SHOP, payTo: ALICE_PAY_TO.toLowerCase()});
        expect(response.status).toBe(201);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        const shop = (await response.json()) as Json;
        expect(shop).toEqual({slug: "alice-books", name: "앨리스 책방", payTo: ALICE_PAY_TO, kind: "hosted", status: "listed", createdAt: expect.any(Number)});
        expect(m.store.sellers.get("alice-books")).toMatchObject({kind: "hosted", internal: false, payTo: ALICE_PAY_TO, manageTokenHash: null});
        const manifest = (await (await m.get("/s/alice-books")).json()) as ShopManifest;
        expect(manifest).toMatchObject({slug: "alice-books", name: "앨리스 책방", payTo: ALICE_PAY_TO, items: []});
    });

    test("a body that is not exactly the request is invalid_request", async () => {
        const m = market();
        const auth = {Authorization: `Bearer ${TOKEN}`, "X-Mapae-Owner": ALICE};
        for (const body of [
            "{not json",
            "[]",
            "null",
            '"alice-books"',
            {...SHOP, admin: true},
            {slug: SHOP.slug, name: SHOP.name},
            {...SHOP, name: 7},
            {...SHOP, payTo: null},
            {...SHOP, slug: ["alice-books"]},
        ]) await refused(m.alice.createShop(body), 400, "invalid_request");
        await refused(m.app.request(`${BASE_URL}/marketplace/shops`, {method: "POST", headers: {...auth, "Content-Type": "text/plain"}, body: JSON.stringify(SHOP)}), 400, "invalid_request");
        await refused(m.app.request(`${BASE_URL}/marketplace/shops`, {method: "POST", headers: auth}), 400, "invalid_request");
        await refused(m.alice.createShop(JSON.stringify(SHOP) + " ".repeat(MARKETPLACE_BODY_LIMIT)), 400, "invalid_request");
        expect(m.store.sellers.get("alice-books")).toBeNull();
    });

    test("reserved and malformed slugs are refused", async () => {
        const m = market();
        for (const slug of [
            "mapae", "mapae-arcade", "mapaeshop", "demo-cafe", "demo-anything", "release-check-261212", "giwa-official", "upbit", "dunamu-pay",
            "admin", "api", "marketplace", "official", "support", "tickets", "settlements", "www", "static", "health", "metrics", "live",
            "arcade", "facilitator",
            "s", "ab", "-abc", "Alice", "alice_books", "alice books", "alice.books", "a".repeat(41), "가게", "",
        ]) await refused(m.alice.createShop({...SHOP, slug}), 400, "invalid_slug");
        for (const slug of ["abc", "a".repeat(40), "0-9", "demo", "my-mapae"]) {
            expect((await m.as(address(0xc000 + slug.length)).createShop({...SHOP, slug})).status).toBe(201);
        }
    });

    test("hostile and out-of-range names are refused", async () => {
        const m = market();
        for (const name of [
            "", " ", "a", " a ", "가".repeat(61),
            "shop\u0000name", "shop\u001b[31m", "shop\u007fname", "shop\u0085name",
            "evil‮gnp.exe", "⁦shop⁩", "shop‎name", "shop؜name",
            "sh​op", "sh‌op", "sh‍op", "sh⁠op", "﻿shop", "sh­op",
            "shopㅤㅤ", "shop", "shop\ud800",
            // Blank or zero-width without being a format character: braille blank, grapheme
            // joiner, an unassigned code point, variation selectors with nothing to vary.
            "\u2800\u2800\u2800", "shop\u2800name", "ab\u034f", "ab\u0378", "a\ufe0f\ufe0f\ufe0f", "shop\ufe00", "shop\u{e0100}", "ab\u17b5",
            // A stack of combining marks, and a name with nothing in it to read.
            `a${"\u0301".repeat(59)}`, "shx\u0301\u0302\u0303\u0304\u0305p", "\u2615\ufe0f\u2615\ufe0f", "--", "!!!",
            // The operator's words, in any case, script or width.
            "Mapae Arcade (official)", "MAPAE shop", "\uff4d\uff41\uff50\uff41\uff45 books", "마패 상점", "Official Books", "공식 서점", "Upbit desk", "GIWA tiles", "두나무 숲",
        ]) await refused(m.alice.createShop({...SHOP, name}), 400, "invalid_name");
        expect(m.store.sellers.get("alice-books")).toBeNull();
    });

    test("ordinary names in any script pass, an emoji with its presentation selector included", async () => {
        const m = market();
        const names = ["\u2615\ufe0f 커피집", "Café Señor", "ร้านกาแฟน้ำผึ้ง", "हिन्दी किताबें", "مقهى القاهرة", "本屋さん 2号店", "Trần Thị's phở", "R2"];
        for (const [i, name] of names.entries()) {
            const response = await m.as(address(0xd000 + i)).createShop({...SHOP, slug: `shop-${i}`, name});
            expect(response.status).toBe(201);
            expect(await response.json()).toMatchObject({name: name.normalize("NFC")});
        }
    });

    test("a name is stored NFC-normalised, trimmed and with whitespace collapsed", async () => {
        const m = market();
        // Decomposed Hangul (NFD) and a decomposed é, padded and split by a tab and a newline.
        const response = await m.alice.createShop({...SHOP, name: "  가게 \t\n café  "});
        expect(((await response.json()) as Json).name).toBe("가게 café");
        const longest = "가".repeat(60);
        expect(((await (await m.alice.createShop({...SHOP, slug: "alice-two", name: longest})).json()) as Json).name).toBe(longest);
    });

    test("a payTo that is not a public non-zero address is refused, and a pasted key is never echoed", async () => {
        const m = market();
        const key = `0x${"5e".repeat(32)}`;
        for (const payTo of [
            key, "", "0x", "alice.eth", `0x${"00".repeat(20)}`, `0x${"ab".repeat(19)}`, `0x${"ab".repeat(21)}`,
            ALICE_PAY_TO.slice(2), `0X${ALICE_PAY_TO.slice(2)}`,
            // A broken checksum: mixed case that is not the address's own.
            "0xAbCdEfAbCdEfAbCdEfAbCdEfAbCdEfAbCdEfAbCd",
        ]) {
            const response = await m.alice.createShop({...SHOP, payTo});
            const text = await response.text();
            expect(response.status).toBe(400);
            expect(JSON.parse(text)).toEqual({error: {code: "invalid_pay_to"}});
            expect(text).not.toContain("5e5e");
        }
        expect(m.store.sellers.get("alice-books")).toBeNull();
        expect(m.marketplace.db.query("SELECT COUNT(*) n FROM sellers WHERE pay_to LIKE '%5e5e%'").get()).toEqual({n: 0});
    });

    test("a taken slug is refused and the shop that holds it is untouched", async () => {
        const m = await open();
        // An operator-seeded shop outside the reserved names: taken all the same.
        m.store.sellers.upsert({slug: "corner-shop", kind: "hosted", name: "모퉁이 가게", payTo: PAY_TO, internal: true, createdAt: NOW});
        m.store.sellers.upsert({slug: "far-away", kind: "external", name: "먼 가게", payTo: PAY_TO, baseUrl: "https://far.example", internal: false, createdAt: NOW});
        for (const slug of ["alice-books", "corner-shop", "far-away"]) {
            const before = m.store.sellers.get(slug);
            await refused(m.bob.createShop({slug, name: "밥의 가게", payTo: address(0xbad)}), 409, "slug_taken");
            expect(m.store.sellers.get(slug)).toEqual(before);
        }
        expect(((await (await m.bob.mine()).json()) as {shops: Json[]}).shops).toEqual([]);
    });

    test("registration is insert-only even past the validator: a seeded shop's payTo cannot be redirected", async () => {
        const m = market({arcade: true});
        for (const slug of ["demo-cafe", "demo-studio", "mapae-arcade"]) {
            const before = m.store.sellers.get(slug);
            await refused(m.bob.createShop({slug, name: "밥의 가게", payTo: address(0xbad)}), 400, "invalid_slug");
            // The store itself, with the route's slug rule out of the way.
            expect(() => m.marketplace.createShop(BOB, {slug, name: "밥의 가게", payTo: address(0xbad)}, NOW)).toThrow(new MarketplaceError("slug_taken"));
            expect(m.store.sellers.get(slug)).toEqual(before);
            expect(m.marketplace.shopStatus(slug)).toBeNull();
        }
    });

    test("an owner holds three shops, suspended ones included", async () => {
        const m = market();
        for (const slug of ["alice-one", "alice-two", "alice-three"]) expect((await m.alice.createShop({...SHOP, slug})).status).toBe(201);
        await refused(m.alice.createShop({...SHOP, slug: "alice-four"}), 429, "quota");
        m.admin("suspend", "alice-one");
        await refused(m.alice.createShop({...SHOP, slug: "alice-four"}), 429, "quota");
        expect((await m.bob.createShop({...SHOP, slug: "bob-one"})).status).toBe(201);
        const mine = (await (await m.alice.mine()).json()) as {limits: Json};
        expect(mine.limits).toEqual({shops: 3, items: 30});
    });

    test("the marketplace holds two thousand registered shops", async () => {
        const m = market();
        plant(m, LIMITS.registeredShops - 1);
        expect((await m.alice.createShop(SHOP)).status).toBe(201);
        await refused(m.bob.createShop({...SHOP, slug: "bob-one"}), 429, "quota");
    });

    test("closed registration refuses new shops and leaves existing ones editable", async () => {
        const m = await open();
        expect(m.admin("registration", "closed").ok).toBe(true);
        await refused(m.bob.createShop({...SHOP, slug: "bob-one"}), 403, "registration_closed");
        expect(((await (await m.bob.mine()).json()) as {settings: Json}).settings).toEqual({registration: "closed", review: "off"});
        expect((await m.alice.updateShop("alice-books", {name: "새 책방", payTo: ALICE_PAY_TO})).status).toBe(200);
        expect((await m.alice.putItem("alice-books", "novel", ITEM)).status).toBe(200);
        m.admin("registration", "open");
        expect((await m.bob.createShop({...SHOP, slug: "bob-one"})).status).toBe(201);
    });

    test("under review a new shop starts pending: unlisted, unknown to buyers, never priced", async () => {
        const m = market();
        m.admin("review", "on");
        const shop = (await (await m.alice.createShop(SHOP)).json()) as Json;
        expect(shop.status).toBe("pending");
        // The owner can stock the shelves while waiting.
        expect((await m.alice.putItem("alice-books", "poems", ITEM)).status).toBe(200);
        expect((await listed(m)).shops.map((entry) => entry.slug)).not.toContain("alice-books");
        for (const accept of ["application/json", BROWSER]) {
            const page = await m.get("/s/alice-books", {Accept: accept});
            expect(page.status).toBe(404);
            expect(await page.json()).toEqual({error: "unknown_shop"});
        }
        const item = await m.pay("/s/alice-books/poems", paymentHeader(ONE, LEAF_A, ALICE_PAY_TO));
        expect(item.status).toBe(404);
        expect(await item.json()).toEqual({error: "unknown_shop"});
        expect(item.headers.get(PAYMENT_REQUIRED_HEADER)).toBeNull();
        expect(m.paths).toEqual([]);

        expect(m.admin("approve", "alice-books")).toEqual({ok: true, lines: ["alice-books pending → listed"]});
        expect((await m.get("/s/alice-books/poems")).status).toBe(402);
        expect((await listed(m)).shops.map((entry) => entry.slug)).toContain("alice-books");
        // Review off again: the next shop is listed from the start.
        m.admin("review", "off");
        expect(((await (await m.bob.createShop({...SHOP, slug: "bob-one"})).json()) as Json).status).toBe("listed");
    });
});

describe("editing a shop", () => {
    test("the owner changes name and payTo, and the next offer pays the new address", async () => {
        const m = await open();
        const moved = address(0x7002);
        const response = await m.alice.updateShop("alice-books", {name: "  앨리스   서점 ", payTo: moved});
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({slug: "alice-books", name: "앨리스 서점", payTo: moved, kind: "hosted", status: "listed"});
        const offer = await m.get("/s/alice-books/poems");
        expect(offer.status).toBe(402);
        const required = decodePaymentRequiredHeader(offer.headers.get(PAYMENT_REQUIRED_HEADER) ?? "");
        expect(required.accepts[0]).toMatchObject({payTo: moved, amount: "1000000"});
    });

    test("an edit is validated like a registration", async () => {
        const m = await open();
        await refused(m.alice.updateShop("alice-books", {name: "a", payTo: ALICE_PAY_TO}), 400, "invalid_name");
        await refused(m.alice.updateShop("alice-books", {name: "책방", payTo: `0x${"5e".repeat(32)}`}), 400, "invalid_pay_to");
        await refused(m.alice.updateShop("alice-books", {name: "책방", payTo: ALICE_PAY_TO, slug: "other"}), 400, "invalid_request");
        await refused(m.alice.updateShop("alice-books", {name: "책방"}), 400, "invalid_request");
        expect(m.store.sellers.get("alice-books")).toMatchObject({name: "앨리스 책방", payTo: ALICE_PAY_TO});
    });

    test("an owner's edit never moves the status", async () => {
        const m = market();
        m.admin("review", "on");
        await m.alice.createShop(SHOP);
        expect(await (await m.alice.updateShop("alice-books", {name: "새 책방", payTo: ALICE_PAY_TO})).json()).toMatchObject({status: "pending"});
        await m.alice.putItem("alice-books", "poems", ITEM);
        expect(m.marketplace.shopStatus("alice-books")).toBe("pending");
    });

    test("another owner cannot edit the shop or its items, and nobody owns a seeded shop", async () => {
        const m = await open();
        // Even an invalid edit says forbidden first: whose shop it is comes before the field rules.
        await refused(m.bob.updateShop("alice-books", {name: "밥의 가게", payTo: address(0xbad)}), 403, "forbidden");
        await refused(m.bob.updateShop("alice-books", {name: "a", payTo: "nope"}), 403, "forbidden");
        await refused(m.bob.putItem("alice-books", "poems", {...ITEM, price: "0.01"}), 403, "forbidden");
        await refused(m.bob.putItem("alice-books", "bobs-thing", ITEM), 403, "forbidden");
        for (const owner of [m.alice, m.bob]) {
            await refused(owner.updateShop("demo-cafe", {name: "내 카페", payTo: address(0xbad)}), 403, "forbidden");
            await refused(owner.putItem("demo-cafe", "americano", {...ITEM, price: "0.01"}), 403, "forbidden");
            await refused(owner.updateShop("no-such-shop", {name: "내 가게", payTo: ALICE_PAY_TO}), 404, "not_found");
            await refused(owner.putItem("no-such-shop", "thing", ITEM), 404, "not_found");
        }
        expect(m.store.sellers.get("alice-books")).toMatchObject({name: "앨리스 책방", payTo: ALICE_PAY_TO});
        expect(m.store.sellers.get("demo-cafe")).toMatchObject({name: "데모 카페", payTo: PAY_TO});
        expect(m.store.items.get("demo-cafe", "americano")?.priceBase).toBe(ONE);
        expect(m.store.items.get("alice-books", "poems")?.priceBase).toBe(ONE);
        expect(m.store.items.get("alice-books", "bobs-thing")).toBeNull();
        expect(((await (await m.bob.mine()).json()) as {shops: Json[]}).shops).toEqual([]);
    });

    test("a suspended shop cannot be edited by its owner", async () => {
        const m = await open();
        m.admin("suspend", "alice-books");
        await refused(m.alice.updateShop("alice-books", {name: "새 책방", payTo: ALICE_PAY_TO}), 403, "suspended");
        await refused(m.alice.putItem("alice-books", "poems", {...ITEM, name: "새 시집"}), 403, "suspended");
        await refused(m.alice.putItem("alice-books", "novel", ITEM), 403, "suspended");
        expect(m.store.items.get("alice-books", "poems")?.name).toBe("시집");
        // The owner still sees it, with the reason it is not selling.
        const mine = (await (await m.alice.mine()).json()) as {shops: Json[]};
        expect(mine.shops).toMatchObject([{slug: "alice-books", status: "suspended"}]);
    });
});

describe("items", () => {
    test("a put creates the item, and a second put updates it in place", async () => {
        const m = market();
        await m.alice.createShop(SHOP);
        const created = await m.alice.putItem("alice-books", "poems", {...ITEM, name: " 시집 ", price: "2.5"});
        expect(created.status).toBe(200);
        expect(await created.json()).toEqual({key: "poems", name: "시집", description: "얇은 시집 한 권", price: "2.50", state: "listed", url: `${BASE_URL}/s/alice-books/poems`});
        const id = m.store.items.get("alice-books", "poems")?.id;
        const updated = await m.alice.putItem("alice-books", "poems", {name: "두꺼운 시집", description: "", price: "0.010000", listed: true});
        expect(await updated.json()).toEqual({key: "poems", name: "두꺼운 시집", description: "", price: "0.01", state: "listed", url: `${BASE_URL}/s/alice-books/poems`});
        expect(m.store.items.get("alice-books", "poems")).toMatchObject({id, priceBase: 10_000n, resourceUrl: null});
        const manifest = (await (await m.get("/s/alice-books")).json()) as ShopManifest;
        expect(manifest.items).toEqual([{key: "poems", name: "두꺼운 시집", description: "", price: "0.01", url: `${BASE_URL}/s/alice-books/poems`}]);
    });

    test("a price is a decimal string between 0.01 and 10.00 with at most six fraction digits", async () => {
        const m = await open();
        for (const price of ["0", "0.00", "0.009999", "10.000001", "10.01", "11", "1000000", "1.0000001", "-1", "+1", "1e1", "0x1", ".5", "1.", "01", " 1.00", "1,00", "일", ""]) {
            await refused(m.alice.putItem("alice-books", "poems", {...ITEM, price}), 400, "invalid_price");
        }
        await refused(m.alice.putItem("alice-books", "poems", {...ITEM, price: 1}), 400, "invalid_request");
        expect(m.store.items.get("alice-books", "poems")?.priceBase).toBe(ONE);
        for (const [price, shown] of [["0.01", "0.01"], ["10", "10.00"], ["10.00", "10.00"], ["10.000000", "10.00"], ["1.234567", "1.234567"]] as const) {
            expect(await (await m.alice.putItem("alice-books", "poems", {...ITEM, price})).json()).toMatchObject({price: shown});
        }
    });

    test("names, descriptions, keys and the body shape are held to the same rules", async () => {
        const m = await open();
        for (const name of ["", "a", "가".repeat(61), "시​집", "시집‮"]) await refused(m.alice.putItem("alice-books", "poems", {...ITEM, name}), 400, "invalid_name");
        for (const description of ["가".repeat(201), "한 권\u0000", "한⁧권", "한‍권"]) {
            await refused(m.alice.putItem("alice-books", "poems", {...ITEM, description}), 400, "invalid_description");
        }
        expect(await (await m.alice.putItem("alice-books", "poems", {...ITEM, description: ` ${"가".repeat(200)}\n`})).json()).toMatchObject({description: "가".repeat(200)});
        for (const key of ["tickets", "settlements", "Poems", "po_ems", "-poems", "a".repeat(41)]) {
            await refused(m.alice.putItem("alice-books", key, ITEM), 400, "invalid_request");
            expect(m.marketplace.itemExists("alice-books", key)).toBe(false);
        }
        for (const body of [{...ITEM, listed: "true"}, {...ITEM, extra: 1}, {name: ITEM.name, price: ITEM.price, listed: true}, {...ITEM, description: null}, "{", []]) {
            await refused(m.alice.putItem("alice-books", "poems", body), 400, "invalid_request");
        }
        expect((await m.alice.putItem("alice-books", "a", ITEM)).status).toBe(200);
    });

    test("a shop holds thirty items; the thirty-first is refused and an existing one still edits", async () => {
        const m = market();
        await m.alice.createShop(SHOP);
        for (let i = 0; i < LIMITS.items; i++) expect((await m.alice.putItem("alice-books", `item-${i}`, ITEM)).status).toBe(200);
        await refused(m.alice.putItem("alice-books", "one-more", ITEM), 429, "quota");
        // Delisting frees no slot: the row stays, because orders may point at it.
        expect((await m.alice.putItem("alice-books", "item-0", {...ITEM, listed: false})).status).toBe(200);
        await refused(m.alice.putItem("alice-books", "one-more", ITEM), 429, "quota");
        expect((await m.alice.putItem("alice-books", "item-1", {...ITEM, price: "3.00"})).status).toBe(200);
    });

    test("a delisted item leaves the manifest, the page and the paywall, and comes back when listed", async () => {
        const m = await open();
        await m.alice.putItem("alice-books", "novel", {...ITEM, name: "소설"});
        expect(await (await m.alice.putItem("alice-books", "poems", {...ITEM, listed: false})).json()).toMatchObject({state: "delisted"});
        const manifest = (await (await m.get("/s/alice-books")).json()) as ShopManifest;
        expect(manifest.items.map((item) => item.key)).toEqual(["novel"]);
        const page = await (await m.get("/s/alice-books", {Accept: BROWSER})).text();
        expect(page).toContain("소설");
        expect(page).not.toContain("시집");
        const hidden = await m.pay("/s/alice-books/poems", paymentHeader(ONE, LEAF_A, ALICE_PAY_TO));
        expect(hidden.status).toBe(404);
        expect(await hidden.json()).toEqual({error: "unknown_item"});
        expect(hidden.headers.get(PAYMENT_REQUIRED_HEADER)).toBeNull();
        expect(m.paths).toEqual([]);
        expect((await m.get("/s/alice-books/novel")).status).toBe(402);

        expect(await (await m.alice.putItem("alice-books", "poems", ITEM)).json()).toMatchObject({state: "listed"});
        expect((await m.get("/s/alice-books/poems")).status).toBe(402);
    });

    test("an owner cannot un-suspend an item: the edit lands, the suspension stays", async () => {
        const m = await open();
        expect(m.admin("suspend", "alice-books", "poems")).toEqual({ok: true, lines: ["alice-books/poems listed → suspended"]});
        for (const wanted of [false, true]) {
            const response = await m.alice.putItem("alice-books", "poems", {...ITEM, name: "고친 시집", listed: wanted});
            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({name: "고친 시집", state: "suspended"});
        }
        expect((await m.get("/s/alice-books/poems")).status).toBe(404);
        expect(((await (await m.get("/s/alice-books")).json()) as ShopManifest).items).toEqual([]);
        expect(m.admin("restore", "alice-books", "poems")).toEqual({ok: true, lines: ["alice-books/poems suspended → listed"]});
        expect((await m.get("/s/alice-books/poems")).status).toBe(402);
    });

    test("a restore returns an item as its owner left it: one they delisted is not put back on sale", async () => {
        const m = await open();
        // Delisted before the suspension.
        await m.alice.putItem("alice-books", "poems", {...ITEM, listed: false});
        expect(m.admin("suspend", "alice-books", "poems")).toEqual({ok: true, lines: ["alice-books/poems delisted → suspended"]});
        expect(m.admin("restore", "alice-books", "poems")).toEqual({ok: true, lines: ["alice-books/poems suspended → delisted"]});
        expect((await m.get("/s/alice-books/poems")).status).toBe(404);
        // Delisted during it.
        await m.alice.putItem("alice-books", "poems", ITEM);
        m.admin("suspend", "alice-books", "poems");
        expect(await (await m.alice.putItem("alice-books", "poems", {...ITEM, listed: false})).json()).toMatchObject({state: "suspended"});
        expect(m.admin("restore", "alice-books", "poems")).toEqual({ok: true, lines: ["alice-books/poems suspended → delisted"]});
        expect((await m.get("/s/alice-books/poems")).status).toBe(404);
        expect(((await (await m.get("/s/alice-books")).json()) as ShopManifest).items).toEqual([]);
        expect(m.admin("status").lines[2]).toBe("hidden items: 1 delisted, 0 suspended");
    });
});

describe("what a status does to the routes that sell", () => {
    const identified = (header: string, id: string): string => encodePaymentHeader({
        ...decodePaymentHeader(header),
        extensions: {[PAYMENT_IDENTIFIER_EXTENSION]: buildPaymentIdentifierEcho(id)},
    });

    test("a suspended shop is unknown on every route and is never priced; restored, it sells again", async () => {
        const m = await open();
        expect(m.admin("suspend", "alice-books")).toEqual({ok: true, lines: ["alice-books listed → suspended"]});
        for (const accept of ["application/json", BROWSER]) {
            const page = await m.get("/s/alice-books", {Accept: accept});
            expect(page.status).toBe(404);
            expect(await page.json()).toEqual({error: "unknown_shop"});
        }
        for (const target of ["/s/alice-books/poems", "/s/alice-books/nope"]) {
            const response = await m.pay(target, paymentHeader(ONE, LEAF_A, ALICE_PAY_TO));
            expect(response.status).toBe(404);
            // Byte for byte what a shop that never existed answers.
            expect(await response.text()).toBe(await (await m.get("/s/never-was/poems")).text());
            expect(response.headers.get(PAYMENT_REQUIRED_HEADER)).toBeNull();
        }
        const ticket = await m.get("/s/alice-books/tickets/0123456789abcdef");
        expect(ticket.status).toBe(404);
        expect(await ticket.json()).toEqual({error: "unknown_shop"});
        expect(m.paths).toEqual([]);
        expect((await listed(m)).shops.map((entry) => entry.slug)).not.toContain("alice-books");

        expect(m.admin("restore", "alice-books")).toEqual({ok: true, lines: ["alice-books suspended → listed"]});
        expect((await m.get("/s/alice-books/poems")).status).toBe(402);
        expect((await m.get("/s/alice-books")).status).toBe(200);
    });

    test("a ticket already issued outlives the suspension, and the payment that bought it is still answered", async () => {
        const m = await open();
        const header = identified(paymentHeader(ONE, LEAF_A, ALICE_PAY_TO), "pay_0123456789abcdef0123456789ab");
        const paid = await m.pay("/s/alice-books/poems", header);
        expect(paid.status).toBe(200);
        const first = (await paid.json()) as TicketResponse;
        const settled = [...m.paths];

        for (const hide of [() => m.admin("suspend", "alice-books"), () => {m.admin("restore", "alice-books"); return m.admin("suspend", "alice-books", "poems");}]) {
            expect(hide().ok).toBe(true);
            // The buyer's code still verifies at the counter…
            const ticket = await m.get(`/s/alice-books/tickets/${first.ticket.code}`);
            expect(ticket.status).toBe(200);
            expect(await ticket.json()).toMatchObject({code: first.ticket.code, status: "paid"});
            // …and the header that paid is answered the same ticket from the row.
            const again = await m.pay("/s/alice-books/poems", header);
            expect(again.status).toBe(200);
            expect(((await again.json()) as TicketResponse).ticket).toEqual(first.ticket);
            // A header that bought nothing gets nothing, and no price.
            const stranger = await m.pay("/s/alice-books/poems", identified(paymentHeader(ONE, LEAF_A, ALICE_PAY_TO), "pay_made_up_by_someone_else_0000"));
            expect(stranger.status).toBe(404);
            expect(stranger.headers.get(PAYMENT_REQUIRED_HEADER)).toBeNull();
        }
        expect(m.paths).toEqual(settled);
    });

    test("seeded shops behave as before, and the operator can still pull one of their items", async () => {
        const m = market({arcade: true});
        const manifest = (await (await m.get("/s/demo-cafe")).json()) as ShopManifest;
        expect(manifest.items.map((item) => item.key)).toEqual(["americano", "croissant"]);
        expect((await m.get("/s/demo-cafe/americano")).status).toBe(402);
        expect((await m.get("/s/mapae-arcade/stamp")).status).toBe(402);
        expect((await m.get("/s/demo-cafe/tickets/0123456789abcdef")).status).toBe(404);
        expect(await (await m.get("/s/demo-cafe/tickets/0123456789abcdef")).json()).toEqual({error: "unknown_ticket"});

        expect(m.admin("suspend", "demo-cafe", "croissant").ok).toBe(true);
        expect(((await (await m.get("/s/demo-cafe")).json()) as ShopManifest).items.map((item) => item.key)).toEqual(["americano"]);
        expect((await m.get("/s/demo-cafe/croissant")).status).toBe(404);
        expect((await m.get("/s/demo-cafe/americano")).status).toBe(402);
        // A seeded shop has no status to move.
        expect(m.admin("suspend", "demo-cafe")).toEqual({ok: false, lines: ["demo-cafe is not a registered shop"]});
        expect((await m.get("/s/demo-cafe")).status).toBe(200);
    });
});

describe("the public list", () => {
    test("official shops first in seed order, then registered shops newest first", async () => {
        const m = await open({arcade: true});
        await m.bob.createShop({slug: "bob-bakery", name: "밥 빵집", payTo: address(0x7003)});
        await m.bob.putItem("bob-bakery", "bread", ITEM);
        await m.bob.putItem("bob-bakery", "cake", ITEM);
        await m.bob.putItem("bob-bakery", "stale", {...ITEM, listed: false});
        const response = await m.get("/marketplace/shops");
        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(await response.json()).toEqual({
            version: 1,
            shops: [
                {slug: "demo-cafe", name: "데모 카페", kind: "hosted", official: true, items: 2, url: `${BASE_URL}/s/demo-cafe`},
                {slug: "demo-studio", name: "데모 스튜디오", kind: "hosted", official: true, items: 1, url: `${BASE_URL}/s/demo-studio`},
                {slug: "bob-bakery", name: "밥 빵집", kind: "hosted", official: false, items: 2, url: `${BASE_URL}/s/bob-bakery`},
                {slug: "alice-books", name: "앨리스 책방", kind: "hosted", official: false, items: 1, url: `${BASE_URL}/s/alice-books`},
            ],
            next: null,
        });
    });

    test("it leaves out the arcade, seeded external sellers, and shops with nothing listed or not listed themselves", async () => {
        const m = await open({arcade: true});
        const qa = "release-check-261212";
        m.store.sellers.upsert({slug: qa, kind: "hosted", name: "QA", payTo: PAY_TO, internal: false, createdAt: NOW});
        m.store.items.upsert({sellerSlug: qa, key: "test", name: "QA", description: "", priceBase: ONE, createdAt: NOW});
        expect((await m.get(`/s/${qa}`)).status).toBe(404);
        expect((await m.get(`/s/${qa}/test`)).status).toBe(404);
        expect(m.store.items.get(qa, "test")).not.toBeNull();
        // With an item on sale, so that only its kind keeps it out: its `/s/far-away` would answer nothing.
        m.store.sellers.upsert({slug: "far-away", kind: "external", name: "먼 가게", payTo: PAY_TO, baseUrl: "https://far.example", internal: false, createdAt: NOW});
        m.store.items.upsert({sellerSlug: "far-away", key: "thing", name: "물건", description: "", priceBase: ONE, resourceUrl: "https://far.example/thing", createdAt: NOW});
        await m.bob.createShop({slug: "bob-empty", name: "빈 가게", payTo: address(0x7003)});
        await m.bob.createShop({slug: "bob-delisted", name: "내린 가게", payTo: address(0x7003)});
        await m.bob.putItem("bob-delisted", "thing", {...ITEM, listed: false});
        await m.bob.createShop({slug: "bob-suspended", name: "정지된 가게", payTo: address(0x7003)});
        await m.bob.putItem("bob-suspended", "thing", ITEM);
        m.admin("suspend", "bob-suspended");
        m.admin("suspend", "demo-studio", "logo");
        const slugs = (await listed(m)).shops.map((shop) => shop.slug);
        expect(slugs).toEqual(["demo-cafe", "alice-books"]);
        // The owner's own view still has all three.
        const mine = (await (await m.bob.mine()).json()) as {shops: Array<{slug: string; status: string; items: Array<{key: string; state: string}>}>};
        expect(mine.shops.map((shop) => [shop.slug, shop.status, shop.items.map((item) => `${item.key}:${item.state}`)])).toEqual([
            ["bob-empty", "listed", []],
            ["bob-delisted", "listed", ["thing:delisted"]],
            ["bob-suspended", "suspended", ["thing:listed"]],
        ]);
    });

    test("pages of a hundred follow the cursor without a gap or a repeat", async () => {
        const m = market();
        plant(m, 205);
        const first = await listed(m);
        expect(first.shops).toHaveLength(100);
        expect(first.shops.slice(0, 3).map((shop) => shop.slug)).toEqual(["demo-cafe", "demo-studio", "planted-0204"]);
        expect(first.next).toBe("planted-0107");
        const second = await listed(m, `?after=${first.next}`);
        expect(second.shops).toHaveLength(100);
        expect(second.shops[0]?.slug).toBe("planted-0106");
        const third = await listed(m, `?after=${second.next}`);
        expect(third.shops.map((shop) => shop.slug)).toEqual(["planted-0006", "planted-0005", "planted-0004", "planted-0003", "planted-0002", "planted-0001", "planted-0000"]);
        expect(third.next).toBeNull();
        const all = [...first.shops, ...second.shops, ...third.shops].map((shop) => shop.slug);
        expect(new Set(all).size).toBe(207);

        // A cursor whose shop was suspended since still marks its place.
        m.admin("suspend", "planted-0107");
        expect((await listed(m, "?after=planted-0107")).shops[0]?.slug).toBe("planted-0106");
        expect((await listed(m, "?after=demo-cafe")).shops[0]?.slug).toBe("demo-studio");
        expect(await listed(m, "?after=never-registered")).toEqual({version: 1, shops: [], next: null});
        await refused(m.get("/marketplace/shops?after=Not%20A%20Slug"), 400, "invalid_request");
    });
});

describe("the owner's view", () => {
    test("mine is the caller's shops with every item, the settings and the limits", async () => {
        const m = await open();
        await m.alice.putItem("alice-books", "novel", {...ITEM, name: "소설", price: "9.99", listed: false});
        await m.bob.createShop({slug: "bob-bakery", name: "밥 빵집", payTo: address(0x7003)});
        expect(await (await m.alice.mine()).json()).toEqual({
            shops: [{
                slug: "alice-books", name: "앨리스 책방", payTo: ALICE_PAY_TO, kind: "hosted", status: "listed", createdAt: expect.any(Number),
                items: [
                    {key: "poems", name: "시집", description: "얇은 시집 한 권", price: "1.00", state: "listed", url: `${BASE_URL}/s/alice-books/poems`},
                    {key: "novel", name: "소설", description: "얇은 시집 한 권", price: "9.99", state: "delisted", url: `${BASE_URL}/s/alice-books/novel`},
                ],
            }],
            settings: {registration: "open", review: "off"},
            limits: {shops: 3, items: 30},
        });
        expect(((await (await m.as(address(0xdead)).mine()).json()) as {shops: Json[]}).shops).toEqual([]);
    });
});

describe("the operator CLI", () => {
    test("status reports the switches, the counts and who is waiting", async () => {
        const m = await open();
        expect(m.admin("status")).toEqual({ok: true, lines: [
            "registration open · review off",
            "registered shops: 1 listed, 0 pending, 0 suspended",
            "hidden items: 0 delisted, 0 suspended",
            "no shop awaits review",
        ]});
        expect(m.admin("review", "on")).toEqual({ok: true, lines: ["registration open · review on"]});
        expect(m.admin("registration", "closed")).toEqual({ok: true, lines: ["registration closed · review on"]});
        m.admin("registration", "open");
        await m.bob.createShop({slug: "bob-bakery", name: "밥 빵집", payTo: address(0x7003)});
        await m.alice.putItem("alice-books", "poems", {...ITEM, listed: false});
        m.admin("suspend", "alice-books");
        const {lines} = m.admin("status");
        expect(lines.slice(0, 3)).toEqual([
            "registration open · review on",
            "registered shops: 0 listed, 1 pending, 1 suspended",
            "hidden items: 1 delisted, 0 suspended",
        ]);
        expect(lines[3]).toMatch(new RegExp(`^pending bob-bakery hosted "밥 빵집" owner ${BOB.toLowerCase()} payTo ${address(0x7003)} since \\d{4}-`));
        expect(lines).toHaveLength(4);
    });

    test("a command that does not apply is refused and changes nothing", async () => {
        const m = await open();
        for (const [args, line] of [
            [["approve", "alice-books"], "alice-books is listed, not pending"],
            [["restore", "alice-books"], "alice-books is listed, not suspended"],
            [["suspend", "no-such-shop"], "no-such-shop is not a registered shop"],
            [["suspend", "alice-books", "nope"], "no item alice-books/nope"],
            [["restore", "alice-books", "poems"], "alice-books/poems is listed, not suspended"],
        ] as const) expect(m.admin(...args)).toEqual({ok: false, lines: [line]});
        for (const args of [[], ["help"], ["status", "now"], ["registration"], ["registration", "maybe"], ["review", "yes"], ["approve"],
            ["approve", "alice-books", "poems"], ["suspend", "Alice Books"], ["suspend", "alice-books", "poems", "extra"]]) {
            const result = m.admin(...args);
            expect(result.ok).toBe(false);
            expect(result.lines[0]).toStartWith("usage: bun run marketplace");
        }
        expect(m.marketplace.shopStatus("alice-books")).toBe("listed");
        expect(m.marketplace.settings()).toEqual({registration: "open", review: "off"});
        // A suspended shop is restored, not approved.
        m.admin("suspend", "alice-books");
        expect(m.admin("approve", "alice-books")).toEqual({ok: false, lines: ["alice-books is suspended, not pending"]});
        expect(m.admin("suspend", "alice-books")).toEqual({ok: false, lines: ["alice-books is suspended, not listed"]});
    });

    test("a pending shop cannot be suspended, so no suspend-and-restore lists it without an approval", async () => {
        const m = market();
        m.admin("review", "on");
        await m.alice.createShop(SHOP);
        await m.alice.putItem("alice-books", "poems", ITEM);
        expect(m.admin("suspend", "alice-books")).toEqual({ok: false, lines: ["alice-books is pending, not listed"]});
        expect(m.admin("restore", "alice-books")).toEqual({ok: false, lines: ["alice-books is pending, not suspended"]});
        expect(m.marketplace.shopStatus("alice-books")).toBe("pending");
        expect((await m.get("/s/alice-books/poems")).status).toBe(404);
        expect(m.admin("approve", "alice-books")).toEqual({ok: true, lines: ["alice-books pending → listed"]});
    });

    test("remove deletes a registered shop with no orders and gives back its slug and both quotas", async () => {
        const m = await open();
        plant(m, LIMITS.registeredShops - 1, "suspended");
        // Full, and suspending the squatters freed nothing.
        await refused(m.bob.createShop({...SHOP, slug: "bob-one"}), 429, "quota");
        expect(m.admin("shops").lines.slice(0, 2)).toEqual([
            `planted-0000 hosted suspended items 1 orders 0 owner ${address(0x900000).toLowerCase()}`,
            `planted-0001 hosted suspended items 1 orders 0 owner ${address(0x900001).toLowerCase()}`,
        ]);
        expect(m.admin("remove", "planted-0000")).toEqual({ok: true, lines: ["planted-0000 removed"]});
        expect(m.store.sellers.get("planted-0000")).toBeNull();
        expect(m.store.items.listBySeller("planted-0000")).toEqual([]);
        expect((await m.bob.createShop({...SHOP, slug: "planted-0000"})).status).toBe(201);
        await refused(m.bob.createShop({...SHOP, slug: "bob-one"}), 429, "quota");
        // The owner's own quota comes back the same way.
        for (const slug of ["planted-0001", "planted-0002"]) {
            expect(m.admin("remove", slug).ok).toBe(true);
            expect((await m.alice.createShop({...SHOP, slug})).status).toBe(201);
        }
        await m.alice.putItem("planted-0001", "draft", {...ITEM, listed: false});
        expect(m.admin("remove", "planted-0003").ok).toBe(true);
        await refused(m.alice.createShop({...SHOP, slug: "alice-four"}), 429, "quota");
        expect(m.admin("remove", "planted-0001").ok).toBe(true);
        expect((await m.alice.createShop({...SHOP, slug: "planted-0001"})).status).toBe(201);
        // A new shop under a reused slug does not inherit the old one's hidden item.
        expect(await (await m.alice.putItem("planted-0001", "draft", ITEM)).json()).toMatchObject({state: "listed"});
        expect(m.admin("status").lines[2]).toBe("hidden items: 0 delisted, 0 suspended");
    });

    test("remove refuses a shop that has sold something, a seeded shop, and a shop that is not there", async () => {
        const m = await open();
        expect((await m.pay("/s/alice-books/poems", paymentHeader(ONE, LEAF_A, ALICE_PAY_TO))).status).toBe(200);
        expect(m.admin("remove", "alice-books")).toEqual({ok: false, lines: ["alice-books has orders and cannot be removed — suspend it instead"]});
        expect(m.admin("remove", "demo-cafe")).toEqual({ok: false, lines: ["demo-cafe is not a registered shop"]});
        expect(m.admin("remove", "no-such-shop")).toEqual({ok: false, lines: ["no-such-shop is not a registered shop"]});
        expect(m.admin("remove", "alice-books", "poems").lines[0]).toStartWith("usage: bun run marketplace");
        expect((await m.get("/s/alice-books/poems")).status).toBe(402);
        expect(m.store.sellers.get("demo-cafe")?.payTo).toBe(PAY_TO);
        expect(m.store.items.listBySeller("demo-cafe")).toHaveLength(2);
    });

    test("run as its own process against the file, it changes what the running shop answers — no restart", async () => {
        const m = await open();
        const run = (...args: string[]) => {
            const child = Bun.spawnSync([process.execPath, "--no-env-file", "run", "marketplace/admin.ts", ...args], {
                cwd: join(import.meta.dir, ".."),
                env: {PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", STORE_PATH: m.path},
                stdout: "pipe",
                stderr: "pipe",
            });
            return {code: child.exitCode, out: new TextDecoder().decode(child.stdout).trim(), err: new TextDecoder().decode(child.stderr).trim()};
        };
        expect((await m.get("/s/alice-books/poems")).status).toBe(402);
        expect(run("suspend", "alice-books")).toEqual({code: 0, out: "alice-books listed → suspended", err: ""});
        expect((await m.get("/s/alice-books/poems")).status).toBe(404);
        expect((await m.get("/s/alice-books")).status).toBe(404);
        expect(run("restore", "alice-books").code).toBe(0);
        expect((await m.get("/s/alice-books/poems")).status).toBe(402);

        expect(run("review", "on").out).toBe("registration open · review on");
        expect(await (await m.bob.createShop({slug: "bob-bakery", name: "밥 빵집", payTo: address(0x7003)})).json()).toMatchObject({status: "pending"});
        expect(run("registration", "closed").code).toBe(0);
        await refused(m.bob.createShop({slug: "bob-second", name: "밥 빵집", payTo: address(0x7003)}), 403, "registration_closed");
        expect(run("status").out).toContain("pending bob-bakery");

        const refusal = run("approve", "alice-books");
        expect(refusal).toEqual({code: 1, out: "", err: "alice-books is listed, not pending"});
        expect(run("nonsense").err).toStartWith("usage: bun run marketplace");
    });

    test("it refuses a store file that is not there rather than creating one", () => {
        const missing = join(root, "never-created.sqlite");
        const child = Bun.spawnSync([process.execPath, "--no-env-file", "run", "marketplace/admin.ts", "status"], {
            cwd: join(import.meta.dir, ".."),
            env: {PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", STORE_PATH: missing},
            stdout: "pipe",
            stderr: "pipe",
        });
        expect(child.exitCode).toBe(1);
        expect(new TextDecoder().decode(child.stderr)).toContain("no store file at STORE_PATH");
        expect(Bun.file(missing).size).toBe(0);
    });
});

describe("the side tables", () => {
    test("they sit beside the main schema without touching its version or its tables", () => {
        const m = market();
        const version = m.marketplace.db.query<{user_version: number}, []>("PRAGMA user_version").get()?.user_version;
        const fresh = openStore(join(root, "plain.sqlite"));
        const plain = new MarketplaceStore(fresh.path);
        expect(plain.db.query<{user_version: number}, []>("PRAGMA user_version").get()?.user_version).toBe(version);
        expect(m.marketplace.db.query<{name: string}, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'marketplace_%' ORDER BY name").all().map((row) => row.name))
            .toEqual(["marketplace_external_items", "marketplace_items", "marketplace_settings", "marketplace_shops"]);
        // Opening twice is a no-op, and the main store still opens the file afterwards.
        new MarketplaceStore(m.path).close();
        openStore(m.path).close();
        plain.close();
        fresh.close();
    });
});

/**
 * Stage 2: a shop whose items are sold by the seller's own server. The Worker has read
 * that server's manifest and checked its `owner`; what reaches the service is the
 * listing, and the service judges every shape of it again.
 */
const ORIGIN = "https://api.alice.example";
const BOB_PAY_TO = address(0x7003);
const WEATHER = {path: "/weather/seoul", price: "0.05", description: "서울 날씨 한 번", payTo: ALICE_PAY_TO};
const REPORT = {path: "/v1/Report.json", price: "2.5", description: "Weekly report", payTo: BOB_PAY_TO};
const EXTERNAL = {name: "앨리스 API", origin: ORIGIN, endpoints: [WEATHER, REPORT]};
const WEATHER_KEY = externalItemKey(WEATHER.path);
const REPORT_KEY = externalItemKey(REPORT.path);

/** A market where Alice already lists her own server as `alice-api`. */
async function connected(options: Parameters<typeof market>[0] = {}) {
    const m = market(options);
    expect((await m.alice.putExternal("alice-api", EXTERNAL)).status).toBe(201);
    return m;
}

const listing = (m: ReturnType<typeof market>, url: string) => m.get(`/marketplace/listing?url=${encodeURIComponent(url)}`);
type Mine = {shops: Array<Json & {slug: string; items: Array<Json & {key: string; state: string}>}>};
const itemStates = async (m: ReturnType<typeof market>, slug = "alice-api") =>
    ((await (await m.alice.mine()).json()) as Mine).shops.find((shop) => shop.slug === slug)!.items.map((item) => `${item.key === WEATHER_KEY ? "weather" : item.key === REPORT_KEY ? "report" : item.key}:${item.state}`);

describe("connecting an external shop", () => {
    test("a registration is a listed external shop whose items are the server's endpoints", async () => {
        const m = market();
        const response = await m.alice.putExternal("alice-api", EXTERNAL);
        expect(response.status).toBe(201);
        expect(await response.json()).toEqual({slug: "alice-api", name: "앨리스 API", payTo: ALICE_PAY_TO, kind: "external", origin: ORIGIN, status: "listed", createdAt: expect.any(Number)});
        expect(m.store.sellers.get("alice-api")).toMatchObject({kind: "external", baseUrl: ORIGIN, internal: false, manageTokenHash: null});
        expect(m.store.items.get("alice-api", WEATHER_KEY)).toMatchObject({name: "서울 날씨 한 번", description: "GET /weather/seoul", priceBase: 50_000n, resourceUrl: `${ORIGIN}/weather/seoul`});

        expect(await (await m.alice.mine()).json()).toEqual({
            shops: [{
                slug: "alice-api", name: "앨리스 API", payTo: ALICE_PAY_TO, kind: "external", origin: ORIGIN, status: "listed", createdAt: expect.any(Number),
                items: [
                    {key: WEATHER_KEY, name: "서울 날씨 한 번", description: "GET /weather/seoul", price: "0.05", state: "listed", url: `${ORIGIN}/weather/seoul`, payTo: ALICE_PAY_TO},
                    {key: REPORT_KEY, name: "Weekly report", description: "GET /v1/Report.json", price: "2.50", state: "listed", url: `${ORIGIN}/v1/Report.json`, payTo: BOB_PAY_TO},
                ],
            }],
            settings: {registration: "open", review: "off"},
            limits: {shops: 3, items: 30},
        });
        expect((await listed(m)).shops).toContainEqual({slug: "alice-api", name: "앨리스 API", kind: "external", official: false, items: 2, url: `${BASE_URL}/s/alice-api`});
    });

    test("an item key is a function of the path alone: readable, a valid route segment, distinct by letter case", () => {
        expect(WEATHER_KEY).toMatch(/^weather-seoul-[0-9a-f]{12}$/);
        expect(externalItemKey("/weather/seoul")).toBe(WEATHER_KEY);
        expect(externalItemKey("/Weather/Seoul")).not.toBe(WEATHER_KEY);
        for (const path of ["/", "/tickets", "/settlements", "/~._-", `/${"A".repeat(199)}`, "/a/"]) {
            expect(externalItemKey(path), path).toMatch(/^[a-z0-9][a-z0-9-]{0,39}$/);
            expect(["tickets", "settlements"]).not.toContain(externalItemKey(path));
        }
        expect(externalItemKey("/a")).not.toBe(externalItemKey("/a/"));
    });

    test("the origin is stored canonical, and a mine and a hosted shop sit side by side", async () => {
        const m = await open();
        const response = await m.alice.putExternal("alice-api", {...EXTERNAL, origin: "HTTPS://API.Alice.Example:443/"});
        expect(await response.json()).toMatchObject({origin: ORIGIN, kind: "external"});
        const mine = (await (await m.alice.mine()).json()) as Mine;
        expect(mine.shops.map((shop) => [shop.slug, shop.kind])).toEqual([["alice-books", "hosted"], ["alice-api", "external"]]);
        expect(mine.shops[0]).not.toHaveProperty("origin");
        expect(mine.shops[0]!.items[0]).not.toHaveProperty("payTo");
    });

    test("an origin that is not a public https name is refused by the service itself", async () => {
        const m = market();
        for (const origin of [
            "http://api.alice.example", "https://127.0.0.1", "https://2130706433", "https://0x7f.0.0.1", "https://017700000001", "https://[::1]",
            "https://[::ffff:127.0.0.1]", "https://localhost", "https://shop.localhost", "https://printer.local", "https://db.internal", "https://a.test",
            "https://intranet", "https://user:pass@api.alice.example", "https://user@api.alice.example", "https://api.alice.example:8443",
            "https://api.alice.example:80", "https://api.alice.example/shop", "https://api.alice.example?x=1", "https://api.alice.example#x",
            "https://api.alice.example.", "https://api.alice.example\\@evil.example", " https://api.alice.example", "ftp://api.alice.example",
            "//api.alice.example", "api.alice.example", "https://알리스.example", "",
        ]) {
            await refused(m.alice.putExternal("alice-api", {...EXTERNAL, origin}), 400, "invalid_origin");
        }
        expect(m.store.sellers.get("alice-api")).toBeNull();
    });

    test("a listing that is empty, too long, or has one bad endpoint is refused whole", async () => {
        const m = market();
        const key = `0x${"5e".repeat(32)}`;
        const many = Array.from({length: 31}, (_, i) => ({...WEATHER, path: `/n/${i}`}));
        const lists: unknown[][] = [
            [], many, [WEATHER, WEATHER], [WEATHER, {...REPORT, path: WEATHER.path}], [null], ["/weather"], [[WEATHER]],
            ...[
                "weather", "/weather/:city", "/files/*", "/weather?city=seoul", "/weather#now", "/a b", "/a%2Fb", "/a//b", "/../admin", "/a/./b",
                "/날씨", "//evil.example/x", "/a\\b", `/${"a".repeat(200)}`, "", 7,
            ].map((path) => [{...WEATHER, path}]),
            ...["0", "0.009", "10.01", "1.0000001", "01.00", "1e1", "-1", " 1.00", "", 1, "1,00"].map((price) => [{...WEATHER, price}]),
            ...[key, "", "0x", `0x${"00".repeat(20)}`, "alice.eth", "0xAbCdEfAbCdEfAbCdEfAbCdEfAbCdEfAbCdEfAbCd", 7].map((payTo) => [{...WEATHER, payTo}]),
            ...["", "   ", "가".repeat(201), "two\nlines", "tab\there", "hid​den", "‮evil", 7].map((description) => [{...WEATHER, description}]),
            // A description is the item's name: the operator's words, in any case, script or width, and nothing to say.
            ...["Mapae 공식 official refund desk", "MAPAE weather", "\uff4d\uff41\uff50\uff41\uff45 report", "마패 날씨", "Official forecast", "공식 예보", "Upbit price", "GIWA blocks", "두나무 숲", "!!!", "— —"]
                .map((description) => [{...WEATHER, description}]),
            [{path: WEATHER.path, price: WEATHER.price, payTo: WEATHER.payTo}],
        ];
        for (const endpoints of lists) {
            const response = await m.alice.putExternal("alice-api", {...EXTERNAL, endpoints});
            const text = await response.text();
            expect(JSON.parse(text), JSON.stringify(endpoints).slice(0, 80)).toEqual({error: {code: "invalid_endpoints"}});
            expect(response.status).toBe(400);
            expect(text).not.toContain("5e5e");
        }
        expect(m.store.sellers.get("alice-api")).toBeNull();
        expect(m.marketplace.db.query("SELECT COUNT(*) n FROM marketplace_external_items").get()).toEqual({n: 0});
    });

    test("a full listing at the widest text fits the body cap, and a body past it is refused", async () => {
        const m = market();
        const endpoints = Array.from({length: 30}, (_, i) => ({path: `/${String(i).padStart(2, "0")}${"a".repeat(197)}`, price: "10.00", description: `가${"😀".repeat(199)}`, payTo: ALICE_PAY_TO}));
        const body = JSON.stringify({...EXTERNAL, endpoints});
        expect(Buffer.byteLength(body)).toBeLessThan(EXTERNAL_BODY_LIMIT);
        expect((await m.alice.putExternal("alice-api", body)).status).toBe(201);
        expect(m.store.items.listBySeller("alice-api")).toHaveLength(30);
        await refused(m.alice.putExternal("alice-api", body + " ".repeat(EXTERNAL_BODY_LIMIT)), 400, "invalid_request");
    });

    test("a body that is not exactly name, origin and endpoints is invalid_request", async () => {
        const m = market();
        for (const body of [
            {origin: ORIGIN, endpoints: [WEATHER]}, {...EXTERNAL, slug: "alice-api"}, {...EXTERNAL, owner: ALICE}, {...EXTERNAL, name: 7},
            {...EXTERNAL, origin: null}, {...EXTERNAL, endpoints: {0: WEATHER}}, {...EXTERNAL, endpoints: "all"}, [EXTERNAL], "null", "{", "",
        ]) {
            await refused(m.alice.putExternal("alice-api", body), 400, "invalid_request");
        }
        const plain = await m.app.request(`${BASE_URL}/marketplace/external/alice-api`, {method: "PUT", headers: {Authorization: `Bearer ${TOKEN}`, "X-Mapae-Owner": ALICE, "Content-Type": "text/plain"}, body: JSON.stringify(EXTERNAL)});
        await refused(plain, 400, "invalid_request");
        expect(m.store.sellers.get("alice-api")).toBeNull();
    });

    test("slugs and names are held to the hosted rules, and a manifest name of the operator's is refused", async () => {
        const m = market();
        for (const slug of ["ab", "mapae-api", "demo-api", "admin", "marketplace", "Alice", "a_b", "-api", "a".repeat(41)]) {
            await refused(m.alice.putExternal(slug, EXTERNAL), 400, "invalid_slug");
        }
        for (const name of ["", "a", "가".repeat(61), "Mapae weather", "공식 날씨", "!!!", "hid​den"]) {
            await refused(m.alice.putExternal("alice-api", {...EXTERNAL, name}), 400, "invalid_name");
        }
        expect(m.marketplace.db.query("SELECT COUNT(*) n FROM sellers WHERE kind = 'external'").get()).toEqual({n: 0});
    });

    test("it is gated like a hosted registration: token, closed registration, the owner's three and review", async () => {
        const off = market({token: null});
        await refused(off.alice.putExternal("alice-api", EXTERNAL), 503, "disabled");
        const m = await open();
        await refused(m.app.request(`${BASE_URL}/marketplace/external/alice-api`, {method: "PUT", headers: {"Content-Type": "application/json", "X-Mapae-Owner": ALICE}, body: JSON.stringify(EXTERNAL)}), 401, "unauthorized");

        m.admin("registration", "closed");
        await refused(m.alice.putExternal("alice-api", EXTERNAL), 403, "registration_closed");
        m.admin("registration", "open");
        m.admin("review", "on");
        const response = await m.alice.putExternal("alice-api", EXTERNAL);
        expect(response.status).toBe(201);
        expect(await response.json()).toMatchObject({status: "pending"});
        m.admin("review", "off");

        // alice-books and alice-api are two of Alice's three, whatever their kind.
        expect((await m.alice.createShop({...SHOP, slug: "alice-third"})).status).toBe(201);
        await refused(m.alice.putExternal("alice-more", {...EXTERNAL, origin: "https://more.alice.example"}), 429, "quota");
        await refused(m.alice.createShop({...SHOP, slug: "alice-fourth"}), 429, "quota");
        // A closed registration and a full quota stop new shops, not a refresh of one that exists.
        m.admin("registration", "closed");
        expect((await m.alice.putExternal("alice-api", EXTERNAL)).status).toBe(200);
    });

    test("the marketplace's two thousand count external shops too", async () => {
        const m = market();
        plant(m, LIMITS.registeredShops);
        await refused(m.alice.putExternal("alice-api", EXTERNAL), 429, "quota");
    });

    test("one origin backs one shop, in any spelling and for any owner, until the operator removes it", async () => {
        const m = await connected();
        for (const origin of [ORIGIN, `${ORIGIN}/`, `${ORIGIN}:443`, "https://API.ALICE.EXAMPLE"]) {
            await refused(m.bob.putExternal("bob-copy", {...EXTERNAL, origin}), 409, "origin_taken");
            await refused(m.alice.putExternal("alice-twin", {...EXTERNAL, origin}), 409, "origin_taken");
        }
        expect(m.store.sellers.get("bob-copy")).toBeNull();
        // A seeded external seller holds its origin as well.
        m.store.sellers.upsert({slug: "far-away", kind: "external", name: "먼 가게", payTo: PAY_TO, baseUrl: "https://far.example", internal: false, createdAt: NOW});
        await refused(m.bob.putExternal("bob-far", {...EXTERNAL, origin: "https://far.example"}), 409, "origin_taken");
        // A sibling host is another origin.
        expect((await m.bob.putExternal("bob-api", {...EXTERNAL, origin: "https://api2.alice.example"})).status).toBe(201);

        expect(m.admin("remove", "alice-api")).toEqual({ok: true, lines: ["alice-api removed"]});
        expect(m.marketplace.db.query("SELECT COUNT(*) n FROM marketplace_external_items WHERE slug = 'alice-api'").get()).toEqual({n: 0});
        expect((await m.as(address(0xc0ffee)).putExternal("carol-api", EXTERNAL)).status).toBe(201);
    });

    test("another owner cannot replace the shop, nobody can take a seeded one, and a suspended one is the operator's", async () => {
        const m = await connected();
        const theft = {name: "밥의 것", origin: "https://bob.example", endpoints: [{...WEATHER, payTo: BOB_PAY_TO}]};
        await refused(m.bob.putExternal("alice-api", theft), 403, "forbidden");
        // The same listing, resubmitted by a stranger, is refused as well: ownership is not content.
        await refused(m.bob.putExternal("alice-api", EXTERNAL), 403, "forbidden");
        // Whose shop it is comes before what is wrong with the listing.
        await refused(m.bob.putExternal("alice-api", {...EXTERNAL, origin: "http://127.0.0.1"}), 403, "forbidden");
        await refused(m.alice.putExternal("demo-cafe", EXTERNAL), 403, "forbidden");
        m.store.sellers.upsert({slug: "far-away", kind: "external", name: "먼 가게", payTo: PAY_TO, baseUrl: "https://far.example", internal: false, createdAt: NOW});
        await refused(m.alice.putExternal("far-away", {...EXTERNAL, origin: "https://far.example"}), 403, "forbidden");
        expect(m.store.sellers.get("alice-api")).toMatchObject({name: "앨리스 API", baseUrl: ORIGIN, payTo: ALICE_PAY_TO});
        expect(m.store.sellers.get("demo-cafe")).toMatchObject({kind: "hosted", baseUrl: null, payTo: PAY_TO});
        expect(await (await listing(m, `${ORIGIN}/weather/seoul`)).json()).toMatchObject({payTo: ALICE_PAY_TO});

        m.admin("suspend", "alice-api");
        await refused(m.alice.putExternal("alice-api", {...EXTERNAL, name: "새 이름"}), 403, "suspended");
        expect(m.store.sellers.get("alice-api")).toMatchObject({name: "앨리스 API"});
    });

    test("the store refuses a stranger's or a hosted shop's replacement on its own, whatever the route checked", async () => {
        const m = await open();
        expect((await m.alice.putExternal("alice-api", EXTERNAL)).status).toBe(201);
        const [first] = EXTERNAL.endpoints;
        const theft = {name: "밥의 것", origin: "https://bob.example", endpoints: [{key: WEATHER_KEY, path: first!.path, priceBase: ONE, description: "훔친 날씨", payTo: BOB_PAY_TO}]};
        const code = (run: () => unknown) => {
            try {
                run();
            } catch (error) {
                return error instanceof MarketplaceError ? error.code : error;
            }
            return "accepted";
        };
        expect(code(() => m.marketplace.putExternal(BOB, "alice-api", theft, NOW))).toBe("forbidden");
        expect(code(() => m.marketplace.putExternal(ALICE, "alice-books", theft, NOW))).toBe("forbidden");
        expect(code(() => m.marketplace.putExternal(ALICE, "demo-cafe", theft, NOW))).toBe("forbidden");
        m.admin("suspend", "alice-api");
        expect(code(() => m.marketplace.putExternal(ALICE, "alice-api", theft, NOW))).toBe("suspended");
        expect(m.store.sellers.get("alice-api")).toMatchObject({kind: "external", name: "앨리스 API", baseUrl: ORIGIN, payTo: ALICE_PAY_TO});
        expect(m.store.sellers.get("alice-books")).toMatchObject({kind: "hosted", baseUrl: null, name: "앨리스 책방", payTo: ALICE_PAY_TO});
        expect(m.store.sellers.get("demo-cafe")).toMatchObject({kind: "hosted", baseUrl: null, payTo: PAY_TO});
        expect(m.store.items.get("alice-api", WEATHER_KEY)).toMatchObject({name: "서울 날씨 한 번", priceBase: 50_000n});
    });

    test("a hosted shop cannot become external, and an external shop takes no hosted edit", async () => {
        const m = await open();
        await refused(m.alice.putExternal("alice-books", EXTERNAL), 403, "forbidden");
        expect(m.store.sellers.get("alice-books")).toMatchObject({kind: "hosted", baseUrl: null, name: "앨리스 책방", payTo: ALICE_PAY_TO});
        expect(m.store.items.listBySeller("alice-books").map((item) => item.key)).toEqual(["poems"]);
        expect((await m.get("/s/alice-books/poems")).status).toBe(402);

        expect((await m.alice.putExternal("alice-api", EXTERNAL)).status).toBe(201);
        await refused(m.alice.updateShop("alice-api", {name: "고친 이름", payTo: BOB_PAY_TO}), 403, "forbidden");
        await refused(m.alice.putItem("alice-api", "poems", ITEM), 403, "forbidden");
        await refused(m.alice.putItem("alice-api", WEATHER_KEY, {...ITEM, listed: false}), 403, "forbidden");
        await refused(m.alice.createShop({...SHOP, slug: "alice-api"}), 409, "slug_taken");
        expect(m.store.sellers.get("alice-api")).toMatchObject({kind: "external", name: "앨리스 API", payTo: ALICE_PAY_TO});
        expect(await itemStates(m)).toEqual(["weather:listed", "report:listed"]);
    });
});

describe("refreshing an external shop", () => {
    test("a refresh replaces the name, prices and payees in place and never moves the status", async () => {
        const m = market();
        m.admin("review", "on");
        expect((await m.alice.putExternal("alice-api", EXTERNAL)).status).toBe(201);
        const id = m.store.items.get("alice-api", WEATHER_KEY)!.id;
        const response = await m.alice.putExternal("alice-api", {name: "앨리스 날씨", origin: ORIGIN, endpoints: [{...WEATHER, price: "0.10", description: "서울 날씨", payTo: BOB_PAY_TO}, REPORT]});
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({name: "앨리스 날씨", payTo: BOB_PAY_TO, status: "pending"});
        expect(m.store.items.get("alice-api", WEATHER_KEY)).toMatchObject({id, name: "서울 날씨", priceBase: 100_000n});
        m.admin("approve", "alice-api");
        expect(await (await listing(m, `${ORIGIN}/weather/seoul`)).json()).toMatchObject({price: "0.10", payTo: BOB_PAY_TO});
    });

    test("endpoints that vanish are delisted and ones that return are relisted", async () => {
        const m = await connected();
        const status = (await m.alice.putExternal("alice-api", {...EXTERNAL, endpoints: [REPORT]})).status;
        expect(status).toBe(200);
        expect(await itemStates(m)).toEqual(["weather:delisted", "report:listed"]);
        expect((await listing(m, `${ORIGIN}/weather/seoul`)).status).toBe(404);
        expect(((await (await m.get("/s/alice-api")).json()) as ShopManifest).items.map((item) => item.key)).toEqual([REPORT_KEY]);
        expect((await listed(m)).shops.find((shop) => shop.slug === "alice-api")).toMatchObject({items: 1});

        await m.alice.putExternal("alice-api", EXTERNAL);
        expect(await itemStates(m)).toEqual(["weather:listed", "report:listed"]);
        expect((await listing(m, `${ORIGIN}/weather/seoul`)).status).toBe(200);
    });

    test("an operator's suspension of an item survives its leaving, its return and every refresh", async () => {
        const m = await connected();
        expect(m.admin("suspend", "alice-api", WEATHER_KEY)).toEqual({ok: true, lines: [`alice-api/${WEATHER_KEY} listed → suspended`]});
        await m.alice.putExternal("alice-api", EXTERNAL);
        expect(await itemStates(m)).toEqual(["weather:suspended", "report:listed"]);
        await m.alice.putExternal("alice-api", {...EXTERNAL, endpoints: [REPORT]});
        expect(await itemStates(m)).toEqual(["weather:suspended", "report:listed"]);
        await m.alice.putExternal("alice-api", EXTERNAL);
        expect(await itemStates(m)).toEqual(["weather:suspended", "report:listed"]);
        expect((await listing(m, `${ORIGIN}/weather/seoul`)).status).toBe(404);

        // Restored while the server still publishes it, it is on sale; restored after it left, it is not.
        expect(m.admin("restore", "alice-api", WEATHER_KEY).ok).toBe(true);
        expect(await itemStates(m)).toEqual(["weather:listed", "report:listed"]);
        m.admin("suspend", "alice-api", WEATHER_KEY);
        await m.alice.putExternal("alice-api", {...EXTERNAL, endpoints: [REPORT]});
        m.admin("restore", "alice-api", WEATHER_KEY);
        expect(await itemStates(m)).toEqual(["weather:delisted", "report:listed"]);
    });

    test("a server that keeps renaming its routes cannot grow the file: withdrawn items go, suspended ones stay", async () => {
        const m = await connected();
        m.admin("suspend", "alice-api", WEATHER_KEY);
        for (let round = 0; round < 4; round++) {
            const endpoints = Array.from({length: 30}, (_, i) => ({...REPORT, path: `/r${round}/${i}`}));
            expect((await m.alice.putExternal("alice-api", {...EXTERNAL, endpoints})).status).toBe(200);
            expect(m.store.items.listBySeller("alice-api").length).toBeLessThanOrEqual(LIMITS.items * 2);
        }
        const states = await itemStates(m);
        expect(states).toContain("weather:suspended");
        expect(states.filter((state) => state.endsWith(":listed"))).toHaveLength(30);
        const rows = (table: string, column: string) => m.marketplace.db.query<{n: number}, []>(`SELECT COUNT(*) n FROM ${table} WHERE ${column} = 'alice-api'`).get()!.n;
        expect(rows("marketplace_items", "slug")).toBe(rows("items", "seller_slug"));
        expect(rows("marketplace_external_items", "slug")).toBe(rows("items", "seller_slug"));
    });

    test("a shop may move to another origin it controls: the old URLs stop answering and the old origin is free", async () => {
        const m = await connected();
        const moved = "https://api.alice-new.example";
        expect(await (await m.alice.putExternal("alice-api", {...EXTERNAL, origin: moved})).json()).toMatchObject({origin: moved});
        expect((await listing(m, `${ORIGIN}/weather/seoul`)).status).toBe(404);
        expect(await (await listing(m, `${moved}/weather/seoul`)).json()).toMatchObject({shop: {slug: "alice-api"}, url: `${moved}/weather/seoul`});
        expect((await m.bob.putExternal("bob-api", EXTERNAL)).status).toBe(201);
        // And not onto an origin somebody else now holds.
        await refused(m.alice.putExternal("alice-api", EXTERNAL), 409, "origin_taken");
        expect(await (await listing(m, `${ORIGIN}/weather/seoul`)).json()).toMatchObject({shop: {slug: "bob-api"}});
    });
});

describe("what the shop routes do with an external shop", () => {
    test("the manifest lists each item at its own URL with its own payee, and names the kind and the origin", async () => {
        const m = await connected();
        const response = await m.get("/s/alice-api");
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            version: 1, notice: expect.any(String), slug: "alice-api", name: "앨리스 API", payTo: ALICE_PAY_TO,
            network: "eip155:91342", asset: expect.any(String), facilitator: "https://facilitator.test", kind: "external", origin: ORIGIN,
            items: [
                {key: WEATHER_KEY, name: "서울 날씨 한 번", description: "GET /weather/seoul", price: "0.05", url: `${ORIGIN}/weather/seoul`, payTo: ALICE_PAY_TO},
                {key: REPORT_KEY, name: "Weekly report", description: "GET /v1/Report.json", price: "2.50", url: `${ORIGIN}/v1/Report.json`, payTo: BOB_PAY_TO},
            ],
        });
        // A hosted manifest is what it was: no kind, no origin, no per-item payee.
        const hosted = (await (await m.get("/s/demo-cafe")).json()) as Json & {items: Json[]};
        expect(hosted).not.toHaveProperty("kind");
        expect(hosted).not.toHaveProperty("origin");
        expect(hosted.items[0]).not.toHaveProperty("payTo");
    });

    test("the page shows the same items as text: a description is never markup", async () => {
        const m = market();
        await m.alice.putExternal("alice-api", {...EXTERNAL, endpoints: [{...WEATHER, description: "<script>alert(1)</script> & <b>bold</b>"}, REPORT]});
        const response = await m.get("/s/alice-api", {Accept: BROWSER});
        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toContain("text/html");
        const page = await response.text();
        expect(page).not.toContain("<script>");
        expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;b&gt;bold&lt;/b&gt; — 0.05 mUSDC");
        expect(page).toContain(`${ORIGIN}/v1/Report.json`);
        expect(page).toContain("판매자가 직접 운영하는 서버에서 판매합니다");
    });

    test("the paywall never prices an external item: every route under the shop is unknown, and the facilitator is not asked", async () => {
        const m = await connected();
        for (const target of [`/s/alice-api/${WEATHER_KEY}`, `/s/alice-api/${REPORT_KEY}`, "/s/alice-api/nope", "/s/alice-api/tickets/0123456789abcdef"]) {
            for (const response of [await m.get(target), await m.pay(target, paymentHeader(50_000n, LEAF_A, ALICE_PAY_TO)), await m.pay(target, paymentHeader(ONE, LEAF_A, BOB_PAY_TO))]) {
                expect(response.status, target).toBe(404);
                expect(await response.json()).toEqual({error: "unknown_shop"});
                expect(response.headers.get(PAYMENT_REQUIRED_HEADER)).toBeNull();
            }
        }
        expect(m.paths).toEqual([]);
        expect(m.marketplace.db.query("SELECT COUNT(*) n FROM orders").get()).toEqual({n: 0});
    });

    test("pending, suspended and unregistered external shops have no manifest; a hidden item leaves a listed one's", async () => {
        const m = market();
        m.admin("review", "on");
        await m.alice.putExternal("alice-api", EXTERNAL);
        for (const accept of ["application/json", BROWSER]) expect((await m.get("/s/alice-api", {Accept: accept})).status).toBe(404);
        expect((await listed(m)).shops.map((shop) => shop.slug)).not.toContain("alice-api");
        m.admin("approve", "alice-api");
        expect((await m.get("/s/alice-api")).status).toBe(200);
        m.admin("suspend", "alice-api", REPORT_KEY);
        expect(((await (await m.get("/s/alice-api")).json()) as ShopManifest).items.map((item) => item.key)).toEqual([WEATHER_KEY]);
        m.admin("suspend", "alice-api");
        expect(await (await m.get("/s/alice-api")).json()).toEqual({error: "unknown_shop"});
        expect((await listed(m)).shops.map((shop) => shop.slug)).not.toContain("alice-api");

        m.store.sellers.upsert({slug: "far-away", kind: "external", name: "먼 가게", payTo: PAY_TO, baseUrl: "https://far.example", internal: false, createdAt: NOW});
        expect((await m.get("/s/far-away")).status).toBe(404);
    });
});

describe("the listing a buyer checks before paying another origin", () => {
    test("it answers the shop, the item, the price and the payee for exactly a listed URL", async () => {
        const m = await connected();
        const response = await listing(m, `${ORIGIN}/v1/Report.json`);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            shop: {slug: "alice-api", name: "앨리스 API"}, item: {key: REPORT_KEY, name: "Weekly report"},
            price: "2.50", payTo: BOB_PAY_TO, url: `${ORIGIN}/v1/Report.json`,
        });
    });

    test("it answers without the service token, and is disabled only without a store", async () => {
        const path = (await connected()).path;
        const app = createMarketplaceApp({store: new MarketplaceStore(path), baseUrl: BASE_URL});
        expect((await app.request(`/listing?url=${encodeURIComponent(`${ORIGIN}/weather/seoul`)}`)).status).toBe(200);
        await refused(createMarketplaceApp({token: TOKEN, baseUrl: BASE_URL}).request(`/listing?url=${encodeURIComponent(`${ORIGIN}/weather/seoul`)}`), 503, "disabled");
    });

    test("the URL is matched exactly: another spelling, path, case or origin is not that listing", async () => {
        const m = await connected();
        for (const url of [
            `${ORIGIN}/weather/Seoul`, `${ORIGIN}/weather/seoul/`, `${ORIGIN}/weather`, `${ORIGIN}/v1/report.json`, `${ORIGIN}`, `${ORIGIN}/`,
            "https://API.alice.example/weather/seoul", `${ORIGIN}:443/weather/seoul`, "https://alice.example/weather/seoul",
            "https://api.alice.example.evil.example/weather/seoul", "https://other.example/weather/seoul",
        ]) {
            await refused(listing(m, url), 404, "not_found");
        }
    });

    test("a URL that could not be a listing is invalid_request", async () => {
        const m = await connected();
        for (const url of [
            "http://api.alice.example/weather/seoul", `${ORIGIN}/weather/seoul?x=1`, `${ORIGIN}/weather/seoul#x`, `${ORIGIN}/weather/../weather/seoul`,
            `${ORIGIN}/weather//seoul`, `${ORIGIN}/weather/%73eoul`, "https://user@api.alice.example/weather/seoul", "https://127.0.0.1/weather/seoul",
            "https://localhost/weather/seoul", `${ORIGIN}:8443/weather/seoul`, `${BASE_URL}/s/demo-cafe/americano`, "/weather/seoul", "weather", "",
            `${ORIGIN}/${"a".repeat(201)}`,
        ]) {
            await refused(listing(m, url), 400, "invalid_request");
        }
        await refused(m.get("/marketplace/listing"), 400, "invalid_request");
    });

    test("only a listed item of a listed shop answers: pending, suspended and delisted are not_found, and come back", async () => {
        const m = market();
        const url = `${ORIGIN}/weather/seoul`;
        m.admin("review", "on");
        await m.alice.putExternal("alice-api", EXTERNAL);
        await refused(listing(m, url), 404, "not_found");
        m.admin("approve", "alice-api");
        expect((await listing(m, url)).status).toBe(200);

        m.admin("suspend", "alice-api");
        await refused(listing(m, url), 404, "not_found");
        m.admin("restore", "alice-api");
        expect((await listing(m, url)).status).toBe(200);

        m.admin("suspend", "alice-api", WEATHER_KEY);
        await refused(listing(m, url), 404, "not_found");
        expect((await listing(m, `${ORIGIN}/v1/Report.json`)).status).toBe(200);
        m.admin("restore", "alice-api", WEATHER_KEY);
        expect((await listing(m, url)).status).toBe(200);

        await m.alice.putExternal("alice-api", {...EXTERNAL, endpoints: [REPORT]});
        await refused(listing(m, url), 404, "not_found");
        m.admin("remove", "alice-api");
        await refused(listing(m, `${ORIGIN}/v1/Report.json`), 404, "not_found");
    });

    test("a hosted item's resource is never a listing, even with a resource_url written by a seed", async () => {
        const m = await open();
        m.store.items.upsert({sellerSlug: "alice-books", key: "poems", name: "시집", description: "", priceBase: ONE, resourceUrl: "https://books.example/poems", createdAt: NOW});
        m.store.sellers.upsert({slug: "far-away", kind: "external", name: "먼 가게", payTo: PAY_TO, baseUrl: "https://far.example", internal: false, createdAt: NOW});
        m.store.items.upsert({sellerSlug: "far-away", key: "thing", name: "물건", description: "", priceBase: ONE, resourceUrl: "https://far.example/thing", createdAt: NOW});
        await refused(listing(m, "https://books.example/poems"), 404, "not_found");
        await refused(listing(m, "https://far.example/thing"), 404, "not_found");
    });
});

describe("the operator CLI on external shops", () => {
    test("shops and status name the kind and the origin", async () => {
        const m = await open();
        m.admin("review", "on");
        await m.bob.putExternal("bob-api", {...EXTERNAL, name: "밥 API"});
        expect(m.admin("shops").lines).toEqual([
            `alice-books hosted listed items 1 orders 0 owner ${ALICE.toLowerCase()}`,
            `bob-api external pending items 2 orders 0 owner ${BOB.toLowerCase()} origin ${ORIGIN}`,
        ]);
        expect(m.admin("status").lines[3]).toMatch(new RegExp(`^pending bob-api external "밥 API" owner ${BOB.toLowerCase()} origin https://api\\.alice\\.example since \\d{4}-`));
        expect(m.admin("approve", "bob-api")).toEqual({ok: true, lines: ["bob-api pending → listed"]});
        expect(m.admin("suspend", "bob-api")).toEqual({ok: true, lines: ["bob-api listed → suspended"]});
        expect(m.admin("restore", "bob-api")).toEqual({ok: true, lines: ["bob-api suspended → listed"]});
        expect(m.admin("suspend", "bob-api", "nope")).toEqual({ok: false, lines: ["no item bob-api/nope"]});
        expect(m.admin("remove", "bob-api")).toEqual({ok: true, lines: ["bob-api removed"]});
        expect(m.store.sellers.get("bob-api")).toBeNull();
        expect(m.store.items.listBySeller("bob-api")).toEqual([]);
    });
});
