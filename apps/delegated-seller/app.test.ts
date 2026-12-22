import {ARCADE_PAY_TO} from "@mapae/arcade/tickets";
import {seedArcade} from "./seed-arcade";
import {describe, expect, spyOn, test} from "bun:test";
import {createHash} from "node:crypto";
import {
    GIWA_SEPOLIA_CAIP2,
    MOCK_USDC,
    PAYMENT_IDENTIFIER_EXTENSION,
    PAYMENT_REQUIRED_HEADER,
    PAYMENT_RESPONSE_HEADER,
    PAYMENT_SIGNATURE_HEADER,
    buildPaymentIdentifierEcho,
    decodePaymentHeader,
    decodePaymentRequiredHeader,
    decodePaymentResponseHeader,
    encodePaymentHeader,
    type Erc7710PaymentRequirements,
    type PaymentRequired,
} from "@mapae/shared";
import {createMapae, type MapaeOptions} from "@mapae/seller";
import {IN_MEMORY, MAX_PENDING_IDENTIFIERS, openStore, type MapaeStore} from "@mapae/store";
import {
    PICKUP_LINE,
    TICKET_LINE,
    TRIAL_NOTICE,
    createShopApp,
    displayAmount,
    type ShopManifest,
    type TicketResponse,
    type VerifiedTicket,
} from "./app.js";
import {DEMO_SHOPS, seedShops} from "./seed.js";
import {
    FACILITATOR_ROUTES,
    LEAF_A,
    LEAF_B,
    MANAGER,
    PAY_TO,
    PAYER,
    TX,
    paymentHeader,
    type FacilitatorPath,
    type FacilitatorRoute,
} from "./test-support.js";

/**
 * Hermetic: an in-memory store seeded with the demo shops and a facilitator made of
 * stub routes behind the injected fetch. No chain, no network, no key. The paywall's
 * own ladder is proven in `packages/seller`; what is proven here is the shop around
 * it — lookup before pricing, the order written once, the replay paths, the code a
 * counter checks, and the headers every answer carries.
 */

const BASE_URL = "http://shop.test";
/** What buyers are told, as distinct from the loopback hop the paywall settles through. */
const PUBLIC_FACILITATOR = "https://facilitator.test";
const METRICS_TOKEN = "metrics-token-sixteen+";
const NOW = 1_800_000_000_000;
const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

/** A facilitator made of routes behind the injected fetch; a path without one is a refused connection. */
function facilitator(routes: Partial<Record<FacilitatorPath, FacilitatorRoute>> = {}) {
    const paths: string[] = [];
    const table: Record<FacilitatorPath, FacilitatorRoute> = {...FACILITATOR_ROUTES, ...routes};
    const fetch: NonNullable<MapaeOptions["fetch"]> = async (input) => {
        const path = new URL(input).pathname;
        paths.push(path);
        const route = table[path as FacilitatorPath];
        if (!route) throw new TypeError("fetch failed");
        return route();
    };
    return {fetch, paths, routes: table};
}

/**
 * What the real facilitator says to a header whose leaf already paid: `/verify`
 * simulates against live chain state, where the first settlement spent the one-shot
 * allowance, so the same header is refused ever after.
 */
const ALLOWANCE_SPENT: FacilitatorRoute = () =>
    Response.json({isValid: false, invalidReason: "allowance already spent"});

const ONE = 1_000_000n;
const AMERICANO = "/s/demo-cafe/americano";
const CROISSANT = "/s/demo-cafe/croissant";
const LOGO = "/s/demo-studio/logo";
const SETTLED_ONCE = ["/supported", "/verify", "/settle"];
const ID = "pay_0123456789abcdef0123456789ab";

/** 같은 결제에 식별자만 실은 헤더. */
const identified = (header: string, id: string): string =>
    encodePaymentHeader({
        ...decodePaymentHeader(header),
        extensions: {[PAYMENT_IDENTIFIER_EXTENSION]: buildPaymentIdentifierEcho(id)},
    });

function shop(options: {metricsToken?: string; store?: MapaeStore} = {}) {
    const store = options.store ?? openStore(IN_MEMORY);
    seedShops(store, PAY_TO, NOW);
    const stub = facilitator();
    const mapae = createMapae({facilitator: "http://127.0.0.1:8081", fetch: stub.fetch, baseUrl: BASE_URL});
    const app = createShopApp({
        store,
        mapae,
        baseUrl: BASE_URL,
        facilitatorUrl: PUBLIC_FACILITATOR,
        name: "테스트 상점",
        arcadeReceiptToken: "test-receipt-token-32-characters-long",
        readinessFetch: Object.assign(async () => Response.json({ok: true}), {preconnect: fetch.preconnect}),
        ...(options.metricsToken === undefined ? {} : {metricsToken: options.metricsToken}),
    });
    const get = (path: string, headers: Record<string, string> = {}) =>
        app.request(`${BASE_URL}${path}`, {headers});
    const pay = (path: string, header: string) => get(path, {[PAYMENT_SIGNATURE_HEADER]: header});
    return {store, app, stub, get, pay};
}

/** The intent a leaf pays under, read off a receipt from a shop of its own. */
async function intentOf(leaf: Parameters<typeof paymentHeader>[1]): Promise<`0x${string}`> {
    return (await ticketOf(await shop().pay(AMERICANO, paymentHeader(ONE, leaf)))).receipt.intent as `0x${string}`;
}

async function ticketOf(response: Response): Promise<TicketResponse> {
    expect(response.status).toBe(200);
    return (await response.json()) as TicketResponse;
}

/** Visible text of the page's body, one trimmed line per source line, blanks dropped. */
function bodyLines(page: string): string[] {
    const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(page)?.[1] ?? "";
    return body
        .replace(/<[^>]+>/g, "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");
}

/** The base64 sha256 of the stylesheet exactly as served — what a browser would hash. */
function styleHashOf(page: string): string {
    const style = /<style>([\s\S]*?)<\/style>/.exec(page)?.[1];
    expect(style).toBeDefined();
    return createHash("sha256").update(style ?? "").digest("base64");
}

describe("lookup — nothing is priced that nothing serves", () => {
    test("an unknown shop or item is 404 before the facilitator is asked", async () => {
        const {get, stub} = shop();
        expect((await get("/s/nope")).status).toBe(404);
        expect(await (await get("/s/nope")).json()).toEqual({error: "unknown_shop"});
        expect((await get("/s/nope/americano")).status).toBe(404);
        const item = await get("/s/demo-cafe/nope");
        expect(item.status).toBe(404);
        expect(await item.json()).toEqual({error: "unknown_item"});
        expect(stub.paths).toEqual([]);
    });

    test("segments the store would refuse are 404, not 500", async () => {
        const {get} = shop();
        for (const path of ["/s/Demo-Cafe", "/s/demo_cafe/americano", "/s/demo-cafe/Americano", `/s/${"a".repeat(65)}`]) {
            expect((await get(path)).status, path).toBe(404);
        }
        expect(await (await get("/s/demo-cafe/americano/extra")).json()).toEqual({error: "not_found"});
    });

    test("an external seller is not served by the hosted shop", async () => {
        const {store, get} = shop();
        store.sellers.upsert({
            slug: "elsewhere",
            kind: "external",
            name: "밖의 가게",
            payTo: PAY_TO,
            baseUrl: "https://elsewhere.test",
            internal: false,
            createdAt: NOW,
        });
        expect((await get("/s/elsewhere")).status).toBe(404);
    });
});

describe("402 — the offer", () => {
    test("carries the item's price, the seller's payTo and extensions.mapae", async () => {
        const {get} = shop();
        const response = await get(AMERICANO);
        expect(response.status).toBe(402);
        const body = (await response.json()) as PaymentRequired<Erc7710PaymentRequirements>;
        expect(body.resource?.url).toBe(`${BASE_URL}${AMERICANO}`);
        expect(body.resource?.description).toBe("데모 카페 — 아메리카노");
        expect(body.accepts[0]?.amount).toBe(ONE.toString());
        expect(body.accepts[0]?.payTo).toBe(PAY_TO);
        expect(body.accepts[0]?.network).toBe(GIWA_SEPOLIA_CAIP2);
        // 스펙의 확장 봉투: 확장 이름 → {info, schema}. 상점이 선언하는 내용은
        // `info` 아래에 있고, 클라이언트가 에코할 형태를 요구하지 않으므로 `schema`는 없다.
        expect(body.extensions?.mapae).toEqual({
            info: {
                seller: {slug: "demo-cafe", name: "데모 카페"},
                manifest: `${BASE_URL}/s/demo-cafe`,
            },
        });
        // 그 옆의 `payment-identifier`는 상점이 선언한 것이 아니라 페이월 자신의 확장이다:
        // 상점이 바인딩 포트를 줬기 때문에 광고된다.
        expect(Object.keys(body.extensions ?? {}).sort()).toEqual([
            "mapae",
            PAYMENT_IDENTIFIER_EXTENSION,
        ]);
        expect(body.extensions?.[PAYMENT_IDENTIFIER_EXTENSION]?.info).toEqual({required: false});
        const header = response.headers.get(PAYMENT_REQUIRED_HEADER);
        expect(header).not.toBeNull();
        expect(decodePaymentRequiredHeader(header ?? "")).toEqual(body);
    });

    test("each item is its own price", async () => {
        const {get} = shop();
        const body = (await (await get(CROISSANT)).json()) as PaymentRequired<Erc7710PaymentRequirements>;
        expect(body.accepts[0]?.amount).toBe("2500000");
        expect(body.resource?.description).toBe("데모 카페 — 크루아상");
    });
});

describe("ticket — one payment, one ticket", () => {
    test("a settled payment yields a ticket bearing the store's code and exactly one order row", async () => {
        const {store, pay, stub} = shop();
        const {ticket, receipt} = await ticketOf(await pay(AMERICANO, paymentHeader(ONE, LEAF_A)));
        expect(ticket).toEqual({
            code: expect.any(String),
            shop: {slug: "demo-cafe", name: "데모 카페"},
            item: {key: "americano", name: "아메리카노"},
            amount: "1.00 mUSDC",
            transaction: TX,
            issuedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
            message: TICKET_LINE,
        });
        expect(receipt.method).toBe("erc7710");
        expect(receipt.intent).toMatch(/^0x[0-9a-f]{64}$/);
        expect(receipt.payer).toBe(PAYER);
        expect(receipt.payTo).toBe(PAY_TO);
        expect(stub.paths).toEqual(SETTLED_ONCE);

        // The code is the store's own: its lookup, which throws at any other shape,
        // finds this payment's row behind it — and the row's id is not what was told.
        const order = store.orders.getByTicket("demo-cafe", ticket.code);
        expect(order).toMatchObject({
            sellerSlug: "demo-cafe",
            itemKey: "americano",
            paymentIntentId: receipt.intent,
            payer: PAYER,
            amountBase: ONE,
            txHash: TX,
            status: "paid",
        });
        expect(ticket.code).not.toBe(String(order?.id));
        expect(store.orders.listBySeller("demo-cafe")).toHaveLength(1);
    });

    test("same-intent replay is the same answer, from the ledger, with no facilitator call", async () => {
        const {store, pay, stub} = shop();
        const header = identified(paymentHeader(ONE, LEAF_A), ID);
        const first = await ticketOf(await pay(AMERICANO, header));
        expect(stub.paths).toEqual(SETTLED_ONCE);
        // The chain would refuse this header now; the shop must not even ask.
        stub.routes["/verify"] = ALLOWANCE_SPENT;
        const again = await ticketOf(await pay(AMERICANO, header));
        expect(stub.paths).toEqual(SETTLED_ONCE);
        // Same ticket, same payment — and one field that differs on purpose: this answer
        // came out of the row an earlier request wrote, which is what `replayed` says. The
        // row, not that word, is what keeps the sale to one delivery.
        expect(again.ticket).toEqual(first.ticket);
        expect(again.receipt).toEqual({...first.receipt, replayed: true});
        expect(first.receipt.replayed).toBe(false);
        expect(store.orders.summary({sinceMs: 0})).toEqual({total: 1, bySeller: {"demo-cafe": 1}});
    });

    test("a paid header rebuilt from the settlement's public calldata buys no ticket", async () => {
        const {store, pay, stub} = shop();
        const first = await ticketOf(await pay(AMERICANO, identified(paymentHeader(ONE, LEAF_A), ID)));
        // What the facilitator's journal answers for a leaf it already settled: the same
        // success, marked as an earlier call's.
        stub.routes["/settle"] = () => Response.json({success: true, network: GIWA_SEPOLIA_CAIP2, payer: PAYER, transaction: TX, replayed: true});
        // The delegation is on chain; the identifier is not. Without it, or under one the
        // copier made up, the row is not answered and the replayed settlement delivers nothing.
        for (const forged of [paymentHeader(ONE, LEAF_A), identified(paymentHeader(ONE, LEAF_A), "pay_made_up_by_the_copier_0000")]) {
            const response = await pay(AMERICANO, forged);
            expect(response.status).toBe(409);
            const body = JSON.stringify(await response.json());
            expect(body).toContain("payment_identifier_settled");
            expect(body).not.toContain(first.ticket.code);
        }
        // The made-up identifier presented a second time is no better: it never settled anything.
        expect((await pay(AMERICANO, identified(paymentHeader(ONE, LEAF_A), "pay_made_up_by_the_copier_0000"))).status).toBe(409);
        // The buyer's own header still answers, from the row.
        const again = await ticketOf(await pay(AMERICANO, identified(paymentHeader(ONE, LEAF_A), ID)));
        expect(again.ticket).toEqual(first.ticket);
        expect(store.orders.summary({sinceMs: 0})).toEqual({total: 1, bySeller: {"demo-cafe": 1}});
    });

    test("refused payments leave no binding, so a flood of them cannot push a buyer's row out", async () => {
        const {store, pay, stub} = shop();
        stub.routes["/verify"] = ALLOWANCE_SPENT;
        for (let i = 0; i < 20; i++) {
            expect((await pay(AMERICANO, identified(paymentHeader(ONE, LEAF_B), `pay_junk_${String(i).padStart(20, "0")}`))).status).toBe(402);
        }
        expect((await pay(AMERICANO, paymentHeader(ONE, LEAF_B))).status).toBe(402);
        expect(store.paymentIdentifiers.pending()).toEqual({count: 0, oldestAt: null});
    });

    test("a first attempt that ended pending is finished by the same header, and its ticket is delivered", async () => {
        const {store, pay, stub} = shop();
        const header = identified(paymentHeader(ONE, LEAF_A), ID);
        const settle = stub.routes["/settle"];
        stub.routes["/settle"] = () => Response.json({success: false, errorReason: "settlement_pending", network: GIWA_SEPOLIA_CAIP2, payer: PAYER, transaction: TX});
        expect((await pay(AMERICANO, header)).status).toBe(504);
        // The retry is answered out of the facilitator's journal, so it is marked replayed —
        // and it is the buyer's first delivery. The identifier bound by the first attempt is the proof.
        stub.routes["/settle"] = () => Response.json({success: true, network: GIWA_SEPOLIA_CAIP2, payer: PAYER, transaction: TX, replayed: true});
        const ticket = await ticketOf(await pay(AMERICANO, header));
        expect(ticket.receipt.replayed).toBe(true);
        expect(store.orders.summary({sinceMs: 0})).toEqual({total: 1, bySeller: {"demo-cafe": 1}});
        stub.routes["/settle"] = settle;
    });

    test("two simultaneous copies under one made-up identifier are both refused", async () => {
        const {store, pay, stub} = shop();
        // Settled with no binding on file, as an order paid before bindings existed.
        stub.routes["/settle"] = async () => {
            await Bun.sleep(5);
            return Response.json({success: true, network: GIWA_SEPOLIA_CAIP2, payer: PAYER, transaction: TX, replayed: true});
        };
        const forged = identified(paymentHeader(ONE, LEAF_A), "pay_made_up_by_the_copier_0000");
        const responses = await Promise.all([pay(AMERICANO, forged), pay(AMERICANO, forged)]);
        expect(responses.map((response) => response.status)).toEqual([409, 409]);
        expect(store.orders.summary({sinceMs: 0}).total).toBe(0);
        expect(store.paymentIdentifiers.firstFor(await intentOf(LEAF_A))).toBeNull();
    });

    test("a request refused at verify does not drop the binding a simultaneous request is settling on", async () => {
        const {store, pay, stub} = shop();
        const header = identified(paymentHeader(ONE, LEAF_A), ID);
        const verify = stub.routes["/verify"];
        let first = true;
        stub.routes["/verify"] = async () => {
            if (!first) return verify();
            first = false;
            await Bun.sleep(5);
            return new Response("busy", {status: 429});
        };
        stub.routes["/settle"] = async () => {
            await Bun.sleep(20);
            return Response.json({success: false, errorReason: "settlement_pending", network: GIWA_SEPOLIA_CAIP2, payer: PAYER, transaction: TX});
        };
        const responses = await Promise.all([pay(AMERICANO, header), pay(AMERICANO, header)]);
        expect(responses.map((response) => response.status).sort()).toEqual([503, 504]);
        expect(store.paymentIdentifiers.firstFor(await intentOf(LEAF_A))).toEqual({id: ID, settled: false});
        // The retry the 504 asked for is the buyer's delivery.
        stub.routes["/verify"] = verify;
        stub.routes["/settle"] = () => Response.json({success: true, network: GIWA_SEPOLIA_CAIP2, payer: PAYER, transaction: TX, replayed: true});
        await ticketOf(await pay(AMERICANO, header));
        expect(store.orders.summary({sinceMs: 0}).total).toBe(1);
    });

    test("a delivered payment with no binding is not handed to a copy, even after a lost settle answer", async () => {
        const {store, pay, stub} = shop();
        const intent = await intentOf(LEAF_A);
        // An order from before bindings were kept: delivered, and no identifier on file.
        store.orders.createOnce({sellerSlug: "demo-cafe", itemKey: "americano", paymentIntentId: intent, payer: PAYER,
            amountBase: ONE, txHash: TX, status: "paid", createdAt: NOW});
        const forged = identified(paymentHeader(ONE, LEAF_A), "pay_made_up_by_the_copier_0000");
        // A lost answer used to leave the copier's row behind as the payment's first name.
        stub.routes["/settle"] = () => new Response("bad gateway", {status: 502});
        expect((await pay(AMERICANO, forged)).status).toBe(409);
        stub.routes["/settle"] = () => Response.json({success: true, network: GIWA_SEPOLIA_CAIP2, payer: PAYER, transaction: TX, replayed: true});
        const again = await pay(AMERICANO, forged);
        expect(again.status).toBe(409);
        expect(await again.json()).toEqual({error: "payment_identifier_settled", detail: "payment_already_delivered"});
        expect(stub.paths).not.toContain("/settle");
        expect(store.paymentIdentifiers.firstFor(intent)).toBeNull();
    });

    test("two leaves for one item are two intents, two codes and two rows", async () => {
        const {store, pay} = shop();
        const first = await ticketOf(await pay(AMERICANO, paymentHeader(ONE, LEAF_A)));
        const second = await ticketOf(await pay(AMERICANO, paymentHeader(ONE, LEAF_B)));
        expect(second.receipt.intent).not.toBe(first.receipt.intent);
        expect(second.ticket.code).not.toBe(first.ticket.code);
        // Newest first, so the second payment's row is the first listed.
        expect(store.orders.listBySeller("demo-cafe").map((order) => [order.itemKey, order.ticket])).toEqual([
            ["americano", second.ticket.code],
            ["americano", first.ticket.code],
        ]);
    });

    test("same-price cross-item replay returns the ORIGINAL ticket and never delivers the second item", async () => {
        const {store, pay, stub} = shop();
        // The logo costs what the americano costs and both shops pay to one address, so
        // the header is byte-for-byte a valid payment for either offer.
        const header = identified(paymentHeader(ONE, LEAF_A), ID);
        const original = await ticketOf(await pay(AMERICANO, header));
        stub.routes["/verify"] = ALLOWANCE_SPENT;
        const replay = await ticketOf(await pay(LOGO, header));
        expect(stub.paths).toEqual(SETTLED_ONCE);
        expect(replay.receipt.intent).toBe(original.receipt.intent);
        expect(replay.ticket).toEqual(original.ticket);
        expect(replay.ticket.item.key).toBe("americano");
        expect(replay.ticket.shop.slug).toBe("demo-cafe");
        expect(store.orders.listBySeller("demo-studio")).toEqual([]);
        expect(store.orders.summary({sinceMs: 0})).toEqual({total: 1, bySeller: {"demo-cafe": 1}});
    });

    test("the same leaf at another price is another intent: paid through the facilitator, not replayed", async () => {
        const {store, pay, stub} = shop();
        await ticketOf(await pay(AMERICANO, paymentHeader(ONE, LEAF_A)));
        const croissant = await ticketOf(await pay(CROISSANT, paymentHeader(2_500_000n, LEAF_A)));
        expect(stub.paths).toEqual([...SETTLED_ONCE, "/verify", "/settle"]);
        expect(croissant.ticket).toMatchObject({item: {key: "croissant"}, amount: "2.50 mUSDC"});
        expect(store.orders.summary({sinceMs: 0})).toEqual({total: 2, bySeller: {"demo-cafe": 2}});
    });

    test("the intent is keyed on the shop's offer, not on what the header claims it accepted", async () => {
        const {pay, stub} = shop();
        const original = await ticketOf(await pay(AMERICANO, identified(paymentHeader(ONE, LEAF_A), ID)));
        // The paywall derives the intent from its own price and the header's leaf, never
        // from the header's `accepted` block — so neither does the lookup that precedes it.
        const misdescribed = await ticketOf(await pay(AMERICANO, identified(paymentHeader(2_500_000n, LEAF_A), ID)));
        expect(stub.paths).toEqual(SETTLED_ONCE);
        expect(misdescribed.ticket).toEqual(original.ticket);
    });

    test("a header the shop cannot read is the paywall's to refuse, before any facilitator call", async () => {
        const {pay, stub} = shop();
        for (const header of ["%%%", btoa("null"), btoa(JSON.stringify({payload: {delegator: PAYER}}))]) {
            const response = await pay(AMERICANO, header);
            expect(response.status, header).toBe(400);
            expect(((await response.json()) as {error: string}).error, header).toBe("malformed_payment");
        }
        expect(stub.paths).toEqual([]);
    });

    test("a paid leaf in a header the paywall would refuse is refused, not answered from the ledger", async () => {
        const {pay, stub} = shop();
        await ticketOf(await pay(AMERICANO, paymentHeader(ONE, LEAF_A)));
        stub.routes["/verify"] = ALLOWANCE_SPENT;
        // The same delegation in envelopes the paywall calls malformed — no ERC-7710
        // `accepted`, or no delegator. The ledger's gate and the paywall's must agree.
        const delegation = {delegationManager: MANAGER, permissionContext: LEAF_A};
        for (const envelope of [
            {payload: {...delegation, delegator: PAYER}},
            {accepted: {extra: {assetTransferMethod: "erc7710"}}, payload: delegation},
        ]) {
            const response = await pay(AMERICANO, btoa(JSON.stringify(envelope)));
            expect(response.status, JSON.stringify(envelope)).toBe(400);
            expect(((await response.json()) as {error: string}).error).toBe("malformed_payment");
        }
        expect(stub.paths).toEqual(SETTLED_ONCE);
    });

    test("the same price under a fresh leaf is a fresh order for the other item", async () => {
        const {store, pay} = shop();
        await ticketOf(await pay(AMERICANO, paymentHeader(ONE, LEAF_A)));
        const logo = await ticketOf(await pay(LOGO, paymentHeader(ONE, LEAF_B)));
        expect(logo.ticket).toMatchObject({shop: {slug: "demo-studio"}, item: {key: "logo", name: "로고 시안"}});
        expect(store.orders.listBySeller("demo-studio").map((order) => order.ticket)).toEqual([logo.ticket.code]);
        expect(store.orders.summary({sinceMs: 0})).toEqual({total: 2, bySeller: {"demo-cafe": 1, "demo-studio": 1}});
    });

    test("a ledger that cannot be written is a 500, not a made-up ticket", async () => {
        const store = openStore(IN_MEMORY);
        const broken: MapaeStore = {
            ...store,
            orders: {
                ...store.orders,
                createOnce: () => {
                    throw new Error("disk full");
                },
            },
        };
        const quiet = spyOn(console, "error").mockImplementation(() => {});
        try {
            const {pay} = shop({store: broken});
            const response = await pay(AMERICANO, paymentHeader(ONE, LEAF_A));
            expect(response.status).toBe(500);
            expect(await response.json()).toEqual({error: "order_not_recorded"});
            expect(quiet).toHaveBeenCalledTimes(1);
        } finally {
            quiet.mockRestore();
        }
    });
});

describe("tickets — the code is the capability", () => {
    test("JSON for the code at the shop that issued it", async () => {
        const {get, pay} = shop();
        const {ticket} = await ticketOf(await pay(AMERICANO, paymentHeader(ONE, LEAF_A)));
        const response = await get(`/s/demo-cafe/tickets/${ticket.code}`);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("application/json");
        expect((await response.json()) as VerifiedTicket).toEqual({
            code: ticket.code,
            shop: {slug: "demo-cafe", name: "데모 카페"},
            item: {key: "americano", name: "아메리카노"},
            amount: "1.00 mUSDC",
            transaction: TX,
            issuedAt: ticket.issuedAt,
            status: "paid",
        });
    });

    test("404 at another shop, for an unknown code, and for anything not shaped like a code", async () => {
        const {get, pay} = shop();
        const {ticket} = await ticketOf(await pay(AMERICANO, paymentHeader(ONE, LEAF_A)));
        for (const path of [
            `/s/demo-studio/tickets/${ticket.code}`,
            `/s/demo-cafe/tickets/${"0".repeat(16)}`,
            `/s/demo-cafe/tickets/${ticket.code.toUpperCase()}`,
            `/s/demo-cafe/tickets/${ticket.code.slice(1)}`,
            `/s/demo-cafe/tickets/${"i".repeat(16)}`,
            `/s/demo-cafe/tickets/${encodeURIComponent("../1")}`,
            // The row id is not a lookup key, so a buyer's count of orders buys nothing.
            "/s/demo-cafe/tickets/1",
        ]) {
            const response = await get(path);
            expect(response.status, path).toBe(404);
            expect(await response.json(), path).toEqual({error: "unknown_ticket"});
        }
        expect(await (await get(`/s/nope/tickets/${ticket.code}`)).json()).toEqual({error: "unknown_shop"});
    });

    test("a page when the client prefers HTML: the notice first, the code shown, names escaped", async () => {
        const {store, get, pay} = shop();
        store.items.upsert({
            sellerSlug: "demo-cafe",
            key: "evil",
            name: "<img src=x onerror=alert(1)>",
            description: "-",
            priceBase: ONE,
            createdAt: NOW,
        });
        const {ticket} = await ticketOf(await pay("/s/demo-cafe/evil", paymentHeader(ONE, LEAF_A)));
        const response = await get(`/s/demo-cafe/tickets/${ticket.code}`, {Accept: BROWSER});
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/html");
        const page = await response.text();
        const lines = bodyLines(page);
        expect(lines[0]).toBe(TRIAL_NOTICE);
        expect(lines).toContain("데모 카페");
        expect(lines).toContain(ticket.code);
        expect(lines).toContain("상태 — paid");
        expect(page).toContain("&lt;img src=x onerror=alert(1)&gt;");
        expect(page).not.toContain("<img");
    });
});

describe("manifest — JSON for an agent, a page for a person", () => {
    test("JSON by default, with every item priced and addressed, naming the public facilitator", async () => {
        const {get} = shop();
        const response = await get("/s/demo-cafe");
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("application/json");
        const manifest = (await response.json()) as ShopManifest;
        expect(manifest).toEqual({
            version: 1,
            notice: TRIAL_NOTICE,
            slug: "demo-cafe",
            name: "데모 카페",
            payTo: PAY_TO,
            network: GIWA_SEPOLIA_CAIP2,
            asset: MOCK_USDC.address,
            facilitator: PUBLIC_FACILITATOR,
            items: [
                {key: "americano", name: "아메리카노", description: "따뜻한 아메리카노 한 잔", price: "1.00", url: `${BASE_URL}${AMERICANO}`},
                {key: "croissant", name: "크루아상", description: "버터 크루아상 한 개", price: "2.50", url: `${BASE_URL}${CROISSANT}`},
            ],
        });
    });

    test("JSON when the client accepts anything or asks for JSON", async () => {
        const {get} = shop();
        for (const accept of ["*/*", "application/json", "application/json, text/html;q=0.5"]) {
            const response = await get("/s/demo-studio", {Accept: accept});
            expect(response.headers.get("content-type"), accept).toContain("application/json");
        }
    });

    test("HTML when the client prefers it, opening with the fixed sentence", async () => {
        const {get} = shop();
        const response = await get("/s/demo-cafe", {Accept: BROWSER});
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/html");
        const page = await response.text();
        const lines = bodyLines(page);
        expect(lines[0]).toBe(TRIAL_NOTICE);
        expect(lines).toContain("데모 카페");
        expect(lines).toContain("아메리카노 — 1.00 mUSDC");
        expect(lines).toContain("크루아상 — 2.50 mUSDC");
        expect(lines.at(-1)).toBe(PICKUP_LINE);
        expect(page).not.toContain("tUSDC");
    });

    test("Arcade HTML leads back to the game without changing shop pickup or ticket prices", async () => {
        const {store, get, stub} = shop();
        seedArcade(store, NOW);
        const page = await (await get("/s/mapae-arcade", {Accept: BROWSER})).text();
        expect(page).toContain("달려라 마패");
        expect(page).toContain("흥정상회");
        expect(page).toContain('href="https://mapae.io/ko/arcade"');
        expect(page).not.toContain(PICKUP_LINE);
        expect(page).toContain(TRIAL_NOTICE);
        expect(page.match(/1\.00 mUSDC/g)).toHaveLength(3);
        expect(await (await get("/s/demo-cafe", {Accept: BROWSER})).text()).toContain(PICKUP_LINE);
        expect(stub.paths).toEqual([]);
    });

    test("seller and item names are text on the page, never markup", async () => {
        const {store, get} = shop();
        store.sellers.upsert({slug: "evil", kind: "hosted", name: "<b>가게</b>", payTo: PAY_TO, internal: true, createdAt: NOW});
        store.items.upsert({sellerSlug: "evil", key: "x", name: "<script>alert(1)</script>", description: "-", priceBase: ONE, createdAt: NOW});
        const page = await (await get("/s/evil", {Accept: BROWSER})).text();
        expect(page).toContain("&lt;b&gt;가게&lt;/b&gt;");
        expect(page).toContain("&lt;script&gt;");
        expect(page).not.toContain("<b>가게");
        expect(page).not.toContain("<script>");
    });

    test("displayAmount keeps two digits, or every digit a price needs", () => {
        expect(displayAmount(ONE)).toBe("1.00");
        expect(displayAmount(2_500_000n)).toBe("2.50");
        expect(displayAmount(1n)).toBe("0.000001");
        expect(displayAmount(0n)).toBe("0.00");
    });
});

describe("headers — escaping is the second barrier, not the only one", () => {
    test("every response carries the policy, and its style hash is the served stylesheet's", async () => {
        const {get, pay} = shop();
        const shopPage = await get("/s/demo-cafe", {Accept: BROWSER});
        const hash = styleHashOf(await shopPage.text());
        const {ticket} = await ticketOf(await pay(AMERICANO, paymentHeader(ONE, LEAF_A)));
        const ticketPage = await get(`/s/demo-cafe/tickets/${ticket.code}`, {Accept: BROWSER});
        expect(styleHashOf(await ticketPage.text())).toBe(hash);

        const policy = `default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
        const responses: Array<[string, Response]> = [
            ["shop page", shopPage],
            ["ticket page", ticketPage],
            ["health", await get("/health")],
            ["manifest", await get("/s/demo-cafe")],
            ["402", await get(AMERICANO)],
            ["unknown shop", await get("/s/nope")],
            ["not found", await get("/nowhere")],
            ["metrics disabled", await get("/metrics")],
        ];
        for (const [name, response] of responses) {
            expect(response.headers.get("content-security-policy"), name).toBe(policy);
            expect(response.headers.get("referrer-policy"), name).toBe("no-referrer");
            expect(response.headers.get("cache-control"), name).toBe("no-store");
            expect(response.headers.get("x-content-type-options"), name).toBe("nosniff");
        }
    });
});

describe("metrics", () => {
    test("disabled without a token", async () => {
        const {get} = shop();
        const response = await get("/metrics");
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({error: "metrics_disabled"});
    });

    test("guarded by the bearer, reporting the orders summary", async () => {
        const {get, pay} = shop({metricsToken: METRICS_TOKEN});
        const missing = await get("/metrics");
        expect(missing.status).toBe(401);
        expect(missing.headers.get("WWW-Authenticate")).toBe('Bearer realm="metrics"');
        expect((await get("/metrics", {Authorization: `Bearer ${METRICS_TOKEN}x`})).status).toBe(401);
        expect((await get("/metrics", {Authorization: `Basic ${METRICS_TOKEN}`})).status).toBe(401);

        await ticketOf(await pay(AMERICANO, paymentHeader(ONE, LEAF_A)));
        const ok = await get("/metrics", {Authorization: `Bearer ${METRICS_TOKEN}`});
        expect(ok.status).toBe(200);
        expect(await ok.json()).toEqual({
            orders: {
                allTime: {total: 1, bySeller: {"demo-cafe": 1}},
                last24h: {total: 1, bySeller: {"demo-cafe": 1}},
            },
        });
    });
});

describe("health and seed", () => {
    test("/health names the public facilitator and the network", async () => {
        const {get} = shop();
        expect(await (await get("/health")).json()).toMatchObject({
            ok: true,
            name: "테스트 상점",
            network: GIWA_SEPOLIA_CAIP2,
            paymentMethod: "erc7710",
            facilitator: PUBLIC_FACILITATOR,
        });
    });

    test("seeding twice changes no row", () => {
        const store = openStore(IN_MEMORY);
        seedShops(store, PAY_TO, NOW);
        const snapshot = () => ({
            sellers: store.sellers.list(),
            items: DEMO_SHOPS.map((demo) => store.items.listBySeller(demo.slug)),
        });
        const first = snapshot();
        seedShops(store, PAY_TO, NOW + 60_000);
        expect(snapshot()).toEqual(first);
        expect(first.sellers.map((seller) => [seller.slug, seller.internal, seller.kind])).toEqual([
            ["demo-cafe", true, "hosted"],
            ["demo-studio", true, "hosted"],
        ]);
        expect(first.items.flat().map((item) => [item.sellerSlug, item.key, item.priceBase])).toEqual([
            ["demo-cafe", "americano", ONE],
            ["demo-cafe", "croissant", 2_500_000n],
            ["demo-studio", "logo", ONE],
        ]);
    });
});

/**
 * 사양의 `payment-identifier`. 상점이 직접 다는 것이 아니라 페이월이 바인딩 포트를 받고
 * 광고하는 확장이고, 이 스위트가 보는 것은 그 포트 뒤에 상점의 저장소가 꽂혔을 때
 * 일어나는 일이다 — 즉 재시도가 새 리프로 서명해도 두 번 청구되지 않는다는 것.
 */
describe("payment-identifier — 같은 이름으로 다른 결제는 받지 않는다", () => {

    test("같은 id로 서명한 다른 리프는 409 — 재시도가 두 번 청구되지 않는다", async () => {
        const {store, stub, pay} = shop();
        const first = await pay(AMERICANO, identified(paymentHeader(ONE, LEAF_A), ID));
        const ticket = await ticketOf(first);
        expect(stub.paths).toEqual(SETTLED_ONCE);

        // 같은 상품·같은 값이므로 지문은 같다. 다른 것은 서명된 리프이고, 그래서 intent가
        // 다르다 — 주문 표는 이것을 같은 결제로 보지 못한다. 18행의 구멍이 여기다.
        const retry = await pay(AMERICANO, identified(paymentHeader(ONE, LEAF_B), ID));
        expect(retry.status).toBe(409);
        // 그 id로는 이미 정산이 끝났다는 낱말. 영수증이 대는 지불자와 해시는 저장소에
        // 남은 값이고, 그 둘이 여기까지 왔다는 것이 `record`가 디스크에 썼다는 증거다.
        expect(await retry.json()).toEqual({
            error: "payment_identifier_settled",
            detail: "payment_intent",
        });
        expect(decodePaymentResponseHeader(retry.headers.get(PAYMENT_RESPONSE_HEADER) ?? "")).toEqual({
            success: false,
            errorReason: "payment_identifier_settled",
            network: GIWA_SEPOLIA_CAIP2,
            payer: PAYER,
            transaction: TX,
        });
        // 정산은 다시 시도되지 않았고, 주문도 늘지 않았다.
        expect(stub.paths).toEqual(SETTLED_ONCE);
        expect(store.orders.listBySeller("demo-cafe").map((order) => order.ticket)).toEqual([
            ticket.ticket.code,
        ]);
    });

    test("같은 id로 다른 상품을 사려 하면 409 — 이름은 요청에 묶인다", async () => {
        const {store, stub, pay} = shop();
        await ticketOf(await pay(AMERICANO, identified(paymentHeader(ONE, LEAF_A), ID)));

        const other = await pay(CROISSANT, identified(paymentHeader(ONE * 2n, LEAF_B), ID));
        expect(other.status).toBe(409);
        expect(await other.json()).toEqual({
            error: "payment_identifier_conflict",
            detail: "fingerprint",
        });
        expect(stub.paths).toEqual(SETTLED_ONCE);
        expect(store.orders.listBySeller("demo-cafe")).toHaveLength(1);
    });

    test("같은 헤더를 다시 내밀어도 주문은 하나다", async () => {
        const {store, stub, pay} = shop();
        const header = identified(paymentHeader(ONE, LEAF_A), ID);
        const first = await ticketOf(await pay(AMERICANO, header));
        const again = await ticketOf(await pay(AMERICANO, header));
        // 이 답은 바인딩이 아니라 주문 표에서 온다: 산 것을 그대로 내주는 칸이 페이월보다
        // 앞이라 식별자는 읽히지도 않는다. 두 경로 중 어느 쪽이 답하든 주문은 하나다.
        expect(again.ticket.code).toBe(first.ticket.code);
        expect(stub.paths).toEqual(SETTLED_ONCE);
        expect(store.orders.listBySeller("demo-cafe")).toHaveLength(1);
    });

    test("식별자 없이 내는 결제는 지금까지와 똑같다", async () => {
        const {stub, pay} = shop();
        await ticketOf(await pay(AMERICANO, paymentHeader(ONE, LEAF_A)));
        expect(stub.paths).toEqual(SETTLED_ONCE);
    });

    test("미확정 한도에 도달하면 새 결제만 거절하고 오래된 결제의 첫 식별자를 보존한다", async () => {
        const {store, pay, stub} = shop();
        // 한도를 채우는 것은 최근 10분(PENDING_IDENTIFIER_WINDOW_MS) 안에 묶인 식별자뿐이다.
        const at = Date.now() - 60_000;
        const intent = `0x${"11".repeat(32)}` as const;
        const id = (i: number) => `pay_pending_${String(i).padStart(16, "0")}`;
        for (let i = 0; i < MAX_PENDING_IDENTIFIERS; i++) {
            store.paymentIdentifiers.bind({id: id(i), fingerprint: "c".repeat(64), paymentIntentId: intent, at: at + i});
        }
        const header = identified(paymentHeader(ONE, LEAF_A), ID);
        const full = await pay(AMERICANO, header);
        expect(full.status).toBe(503);
        expect(await full.json()).toEqual({error: "payment_queue_full"});
        expect(stub.paths).not.toContain("/verify");
        expect(stub.paths).not.toContain("/settle");
        expect(store.paymentIdentifiers.firstFor(intent)).toEqual({id: id(0), settled: false});
        store.paymentIdentifiers.release(id(1));
        await ticketOf(await pay(AMERICANO, header));
        expect(store.paymentIdentifiers.pending()).toEqual({count: MAX_PENDING_IDENTIFIERS - 1, oldestAt: at});
    }, 15_000);
});

test("readiness fails on dependency or database failure; liveness stays independent", async () => {
    for (const mode of ["rpc", "database"]) {
        const store = openStore(IN_MEMORY);
        const app = createShopApp({store, mapae: createMapae({facilitator: PUBLIC_FACILITATOR}), baseUrl: BASE_URL, facilitatorUrl: PUBLIC_FACILITATOR, name: "test",
            readinessFetch: Object.assign(async () => Response.json({ok: mode !== "rpc"}), {preconnect: fetch.preconnect})});
        if (mode === "database") store.close();
        expect((await app.request("/health")).status).toBe(503);
        expect((await app.request("/live")).status).toBe(200);
        store.close();
    }
});
test("readiness probes the hop payments settle through, while /health still names the public facilitator", async () => {
    const store = openStore(IN_MEMORY), probed: string[] = [];
    const app = createShopApp({store, mapae: createMapae({facilitator: "http://127.0.0.1:8081/"}), baseUrl: BASE_URL, facilitatorUrl: PUBLIC_FACILITATOR, name: "test",
        readinessFetch: Object.assign(async (input: RequestInfo | URL) => {probed.push(String(input)); return Response.json({ok: true});}, {preconnect: fetch.preconnect})});
    const health = await app.request("/health");
    expect(health.status).toBe(200); expect(probed).toEqual(["http://127.0.0.1:8081/health"]);
    expect(((await health.json()) as {facilitator: string}).facilitator).toBe(PUBLIC_FACILITATOR);
    store.close();
});
test("arcade recovery authenticates the Worker and never exposes pickup capabilities", async () => {
    const {store, get, pay} = shop();
    seedArcade(store, NOW);
    const receipt = await ticketOf(await pay("/s/mapae-arcade/race", paymentHeader(ONE, LEAF_A, ARCADE_PAY_TO)));
    const order = store.orders.listBySeller("mapae-arcade")[0]!;
    expect((await get(`/s/mapae-arcade/settlements/${order.paymentIntentId}`)).status).toBe(401);
    const auth = {Authorization: "Bearer test-receipt-token-32-characters-long"};
    const recovered = await get(`/s/mapae-arcade/settlements/${order.paymentIntentId}`, auth);
    expect(recovered.status).toBe(200);
    const text = await recovered.text(); expect(text).not.toContain(order.ticket);
    expect(JSON.parse(text)).toMatchObject({intent: order.paymentIntentId, game: "race", transaction: receipt.ticket.transaction, amount: "1000000"});
    expect((await get("/s/mapae-arcade/settlements/not-an-intent", auth)).status).toBe(400);
    store.close();
});
