import {ARCADE_TICKETS} from "@mapae/arcade/tickets";
import {createHash, timingSafeEqual} from "node:crypto";
import {Hono, type Context, type MiddlewareHandler} from "hono";
import {accepts} from "hono/accepts";
import {html, raw} from "hono/html";
import type {HtmlEscapedString} from "hono/utils/html";
import {getAddress, isAddress, isHex, type Address} from "viem";
import {derivePaymentIntentId, type PaymentIntent} from "@mapae/delegation/facilitator-contract";
import type {
    MapaeEnv,
    MapaeSeller,
    PaymentIdentifierBinding,
    RecordedPayment,
    SettlementReceipt,
} from "@mapae/seller";
import {
    GIWA_SEPOLIA_CAIP2,
    MOCK_USDC,
    PAYMENT_SIGNATURE_HEADER,
    decodePaymentHeader,
    fromTokenAmount,
    readPaymentIdentifier,
    toTokenAmount,
} from "@mapae/shared";
import type {
    Item,
    MapaeStore,
    Order,
    RecordedPayment as StoredPayment,
    Seller,
} from "@mapae/store";
import {isReleaseCheckShop} from "@mapae/shared/marketplace";
import type {ItemRecord, MarketplaceStore} from "./marketplace/store";

/**
 * The hosted shop: one server, many sellers, every seller read from the store.
 *
 * A seller is a row, not a deployment. `/s/:slug` is its manifest (JSON for an agent,
 * a page for a person), `/s/:slug/:key` is one item behind `@mapae/seller`'s paywall,
 * and `/s/:slug/tickets/:code` is what the counter checks at pickup. The paywall is
 * built per request from the item's price and the seller's `payTo`, so a re-seed
 * changes what is sold without a restart; the facilitator client behind every paywall
 * is the one `createMapae` instance, so `/supported` is still cached once for the
 * whole server.
 *
 * The orders table is the double-delivery guard, and it is consulted before the
 * facilitator is. A payment intent binds payTo, amount and the signed permission
 * context — not the item — so two items at one price share intents for one header,
 * and a header bought for the americano satisfies the offer for the logo. A header
 * that arrives is first keyed the way the paywall keys a settlement and looked up; an
 * order found is answered from the row. That order of operations is not an
 * optimisation: on chain the leaf's one-shot allowance is spent by the first
 * settlement, so `/verify` refuses the same header ever after, and a buyer whose first
 * answer was lost in transit could otherwise never see the ticket the payment bought.
 * Only a header nothing bought goes on to the paywall, where `orders.createOnce` keys
 * on the intent again: the row that comes back names the item the payment first
 * bought, and the ticket is that row's. One payment, one ticket, never two deliveries.
 */

/** What every page and manifest of the trial says first, verbatim. */
export const TRIAL_NOTICE =
    "지금은 시험 운영입니다. 들어오는 잔액은 실제 돈이 아니고, 바꿀 수 없습니다. 실제 결제가 열리면 다시 안내드립니다.";
export const PICKUP_LINE = "자리에서 시켜 두고 가게에서 찾으세요";
export const TICKET_LINE = "픽업 시 이 코드를 보여 주세요";
export const EXTERNAL_LINE = "판매자가 직접 운영하는 서버에서 판매합니다. 결제는 그 서버로 바로 갑니다.";

/**
 * The one stylesheet every page carries. Its hash is the only style the policy below
 * admits, and both are computed from this string, so the header and the markup cannot
 * drift apart: a stylesheet edited here is re-hashed on the next module load.
 */
const PAGE_STYLE = `
*{box-sizing:border-box}
body{max-width:42rem;margin:clamp(24px,6vw,56px) auto;padding:0 20px;color:#181511;background:#f7f5ee;font:16px/1.6 "Pretendard Variable",Pretendard,system-ui,-apple-system,"Apple SD Gothic Neo",sans-serif;word-break:keep-all;overflow-wrap:anywhere}
.notice{margin:0 0 32px;color:#68451d;background:#f3e9d7;border-radius:12px;padding:14px 16px;font-size:14px}
h1{font-size:clamp(26px,5vw,36px);letter-spacing:-.04em;margin:8px 0 18px;line-height:1.28}
ul{list-style:none;padding:0;overflow:hidden;border:1px solid #201c1424;border-radius:18px;background:#fffefa}
li{padding:18px 20px;font-weight:550;font-variant-numeric:tabular-nums}
li+li{border-top:1px solid #201c1424}
code{font-size:1.4rem;letter-spacing:.08em}
.arcade-catalog{color:#fbf6ef;background:#14110f}
.eyebrow{font-size:13px;letter-spacing:.12em;color:#e9c99f}
.arcade-catalog p{color:#d8cfc2;font-size:15px}
.arcade-catalog .notice{color:#e5caa5;background:#28231d;font-size:14px}
.arcade-tickets{border-color:#e6d0af40;background:#201d19;margin:24px 0}
.arcade-tickets li{display:flex;align-items:center;justify-content:space-between;gap:8px 20px;border-color:#e6d0af30;font-weight:400}
.arcade-tickets strong{font-size:18px}
.arcade-tickets p{margin:5px 0 0}
.arcade-tickets b{white-space:nowrap;color:#edc786;font-weight:600}
.arcade-entry{display:flex;align-items:center;justify-content:center;gap:10px;min-height:48px;padding:12px 20px;background:#faf7ef;color:#181511;border-radius:12px;text-decoration:none;font-weight:620}
.arcade-entry:hover{background:#e8e0d1}
.arcade-entry:focus-visible{outline:2px solid #e9c99f;outline-offset:4px}
@media(max-width:480px){.arcade-tickets li{align-items:flex-start;flex-direction:column}}
`;

/**
 * Sent with every response, JSON included. Escaping is what keeps a seller's name text
 * on the page rather than markup; this is what keeps markup, should it ever land, from
 * running or fetching anything — nothing may load but the stylesheet above — and
 * `frame-ancestors 'none'` keeps a ticket page out of another site's frame.
 */
const CONTENT_SECURITY_POLICY = [
    "default-src 'none'",
    `style-src 'sha256-${createHash("sha256").update(PAGE_STYLE).digest("base64")}'`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
].join("; ");

export interface ShopAppOptions {
    store: MapaeStore;
    mapae: MapaeSeller;
    /** The origin buyers reach this server at — item URLs in a manifest are built on it. */
    baseUrl: string;
    /**
     * The facilitator named in every manifest and by `/health`: the public one, not the
     * hop this server settles through, which in the hosted topology is loopback. Readiness
     * probes that hop.
     */
    facilitatorUrl: string;
    /** The operator's name, reported by `/health`. */
    name: string;
    /** Bearer for `/metrics`; absent, the route answers 503 rather than opening up. */
    metricsToken?: string;
    readinessFetch?: typeof fetch;
    arcadeReceiptToken?: string;
    /**
     * Listing state for shops registered through the marketplace. Absent, every hosted
     * shop and item is listed, as before the marketplace existed.
     */
    marketplace?: MarketplaceStore;
}

export interface ShopManifestItem {
    key: string;
    name: string;
    description: string;
    /** Decimal token amount, two fractional digits unless the price needs more. */
    price: string;
    url: string;
    /** An external shop's item names its own payee; a hosted item is paid to the shop's. */
    payTo?: string;
}

export interface ShopManifest {
    version: 1;
    notice: typeof TRIAL_NOTICE;
    slug: string;
    name: string;
    payTo: string;
    network: typeof GIWA_SEPOLIA_CAIP2;
    asset: string;
    facilitator: string;
    /** Present on an external shop only: its items are sold by the seller's own server at `origin`. */
    kind?: "external";
    origin?: string;
    items: ShopManifestItem[];
}

interface TicketFields {
    /**
     * 픽업 코드 — the store's ticket, the one thing a buyer shows at the counter. The
     * row id is not here: it counts the shop's orders, and anyone could name the next.
     */
    code: string;
    shop: {slug: string; name: string};
    item: {key: string; name: string};
    /** Formatted price with the deployed token symbol. */
    amount: string;
    transaction: string | null;
    issuedAt: string;
}

/** What a settled payment is answered with. */
export interface Ticket extends TicketFields {
    message: typeof TICKET_LINE;
}

/** What `/s/:slug/tickets/:code` shows whoever holds the code. */
export interface VerifiedTicket extends TicketFields {
    status: string;
}

export interface TicketResponse {
    ticket: Ticket;
    receipt: SettlementReceipt & {method: "erc7710"};
}

type ShopEnv = {
    Variables: MapaeEnv["Variables"] & {seller: Seller; item: Item; order?: Order};
};

/**
 * The store's own route-segment rule. Its `get` throws on anything else, and a URL a
 * buyer can type is not a reason to answer 500 — it is a shop that does not exist.
 */
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** `1000000n` → `"1.00"`; a price with more fractional digits keeps them all. */
export function displayAmount(amountBase: bigint): string {
    const [whole, fraction = "0"] = fromTokenAmount(amountBase).split(".");
    return `${whole}.${fraction.padEnd(2, "0")}`;
}

function sha256(value: string): Buffer {
    return createHash("sha256").update(value).digest();
}

/** Constant-time bearer check; both sides hashed so length never leaks through timing. */
function bearerTokenMatches(header: string | undefined, token: string): boolean {
    const presented = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "")?.[1];
    if (presented === undefined) return false;
    return timingSafeEqual(sha256(presented), sha256(token));
}

function itemUrl(baseUrl: string, seller: Seller, item: Item): string {
    return `${baseUrl}/s/${seller.slug}/${item.key}`;
}

function shopManifest(
    baseUrl: string,
    facilitator: string,
    seller: Seller,
    items: Item[],
): ShopManifest {
    return {
        version: 1,
        notice: TRIAL_NOTICE,
        slug: seller.slug,
        name: seller.name,
        payTo: seller.payTo,
        network: GIWA_SEPOLIA_CAIP2,
        asset: MOCK_USDC.address,
        facilitator,
        items: items.map((item) => ({
            key: item.key,
            name: item.name,
            description: item.description,
            price: displayAmount(item.priceBase),
            url: itemUrl(baseUrl, seller, item),
        })),
    };
}

/**
 * An external shop's manifest. Each item's `url` is on the seller's server and carries
 * the payee that server asks for; nothing under it is sold or priced here.
 */
function externalManifest(facilitator: string, seller: Seller, items: ItemRecord[]): ShopManifest {
    return {
        version: 1,
        notice: TRIAL_NOTICE,
        slug: seller.slug,
        name: seller.name,
        payTo: seller.payTo,
        network: GIWA_SEPOLIA_CAIP2,
        asset: MOCK_USDC.address,
        facilitator,
        kind: "external",
        origin: seller.baseUrl!,
        items: items.map((item) => ({
            key: item.key,
            name: item.name,
            description: item.description,
            price: displayAmount(item.priceBase),
            url: item.url!,
            payTo: item.payTo!,
        })),
    };
}

/** Agents get JSON unless they say otherwise; a browser's Accept says otherwise. */
function wantsHtml(c: Context<ShopEnv>): boolean {
    const wants = accepts(c, {
        header: "Accept",
        supports: ["application/json", "text/html"],
        default: "application/json",
    });
    return wants === "text/html";
}

/**
 * The page a person sees. `html` escapes every interpolation, so a seller or item name
 * is text on the page and never markup. The stylesheet is inserted raw: the bytes
 * served must be the bytes the policy hashed, and escaping could alter them. The
 * notice is the first text of the body.
 */
function page(title: string, body: HtmlEscapedString | Promise<HtmlEscapedString>, arcade = false) {
    return html`<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${raw(PAGE_STYLE)}</style>
</head>
<body class="${arcade ? "arcade-catalog" : ""}">
<p class="notice">${TRIAL_NOTICE}</p>
${body}
</body>
</html>
`;
}

function shopPage(seller: Seller, items: Item[]) {
    if (seller.slug === "mapae-arcade") return page(seller.name, html`<header><span class="eyebrow">MAPAE ARCADE</span><h1>어디로 놀러 갈까요?</h1><p>내 캐릭터를 보내는 GIWA 테스트넷 입장권이에요.</p></header><ul class="arcade-tickets">${items.map(item => {
        const ticket = Object.prototype.hasOwnProperty.call(ARCADE_TICKETS, item.key) ? ARCADE_TICKETS[item.key as keyof typeof ARCADE_TICKETS] : undefined;
        return html`<li><div><strong>${ticket?.name ?? item.name}</strong><p>${ticket?.description ?? item.description}</p></div><b>${displayAmount(item.priceBase)} ${MOCK_USDC.symbol}</b></li>`;
    })}</ul><a class="arcade-entry" href="https://mapae.io/ko/arcade">아케이드에서 입장하기 <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14m-7-7 7 7-7 7"/></svg></a><p>직접 연습은 무료예요. 입장권은 에이전트를 보낼 때 한 번 사용합니다.</p>`, true);
    return page(
        seller.name,
        html`<h1>${seller.name}</h1>
<ul>
${items.map((item) => html`<li>${item.name} — ${displayAmount(item.priceBase)} ${MOCK_USDC.symbol}</li>\n`)}
</ul>
<p>${PICKUP_LINE}</p>`,
    );
}

function externalShopPage(seller: Seller, items: ItemRecord[]) {
    return page(
        seller.name,
        html`<h1>${seller.name}</h1>
<ul>
${items.map((item) => html`<li>${item.name} — ${displayAmount(item.priceBase)} ${MOCK_USDC.symbol}<br>${item.url}</li>\n`)}
</ul>
<p>${EXTERNAL_LINE} ${seller.baseUrl}</p>`,
    );
}

function ticketPage(seller: Seller, ticket: VerifiedTicket) {
    return page(
        `${seller.name} — 픽업 코드`,
        html`<h1>${seller.name}</h1>
<p><code>${ticket.code}</code></p>
<ul>
<li>${ticket.item.name} — ${ticket.amount}</li>
<li>상태 — ${ticket.status}</li>
<li>결제 — ${ticket.issuedAt}</li>
<li>트랜잭션 — ${ticket.transaction ?? "없음"}</li>
</ul>`,
    );
}

function ticketFields(order: Order, seller: Seller, item: Item): TicketFields {
    return {
        code: order.ticket,
        shop: {slug: seller.slug, name: seller.name},
        item: {key: item.key, name: item.name},
        amount: `${displayAmount(order.amountBase)} ${MOCK_USDC.symbol}`,
        transaction: order.txHash,
        issuedAt: new Date(order.createdAt).toISOString(),
    };
}

function ticketResponse(order: Order, seller: Seller, item: Item, receipt: SettlementReceipt): TicketResponse {
    return {
        ticket: {...ticketFields(order, seller, item), message: TICKET_LINE},
        receipt: {method: "erc7710", ...receipt},
    };
}

/**
 * The receipt of the payment a row records, for a header presented again after the
 * first answer was lost. Every field is the row's or the offer's, and the offer's are
 * honest because the intent that found the row was derived from them: what the lookup
 * matched on is what was paid.
 *
 * `replayed` is true by construction: this path answers out of a row some earlier request
 * wrote, which is exactly what the word claims. It is not what decides whether the ticket
 * ships — the row is, and there is one row per intent.
 */
function recordedReceipt(order: Order, payTo: Address): SettlementReceipt {
    return {
        intent: order.paymentIntentId,
        payer: order.payer,
        amount: fromTokenAmount(order.amountBase),
        asset: MOCK_USDC.address,
        payTo,
        network: GIWA_SEPOLIA_CAIP2,
        ...(order.txHash === null ? {} : {transaction: order.txHash}),
        replayed: true,
    };
}

type Delegation = Pick<PaymentIntent, "delegationManager" | "permissionContext"> & {identifier?: string};

/**
 * The two header fields an intent is keyed on, or nothing. The shape admitted is the
 * paywall's exactly — an ERC-7710 `accepted` block and a delegator beside the
 * delegation — so a header the paywall would answer 400 is never answered a ticket
 * here instead; two gates that disagree on what a payment looks like are a hole. What
 * `accepted` says past its method is not read: the paywall keys a settlement on its
 * own offer plus the delegation and nothing else, so the same signed context is the
 * same intent wherever it is presented. A header this cannot read is left for the
 * paywall to refuse.
 */
function readDelegation(header: string): Delegation | undefined {
    let decoded: unknown;
    try {
        decoded = decodePaymentHeader(header);
    } catch {
        return undefined;
    }
    const candidate = decoded as {accepted?: {extra?: unknown}; payload?: unknown} | null;
    const extra = candidate?.accepted?.extra;
    if (!extra || typeof extra !== "object" || (extra as {assetTransferMethod?: unknown}).assetTransferMethod !== "erc7710") {
        return undefined;
    }
    const payload = candidate?.payload;
    if (!payload || typeof payload !== "object") return undefined;
    const {delegationManager, delegator, permissionContext} = payload as Record<string, unknown>;
    if (typeof delegationManager !== "string" || !isAddress(delegationManager)) return undefined;
    if (typeof delegator !== "string" || !isAddress(delegator)) return undefined;
    if (typeof permissionContext !== "string" || !isHex(permissionContext) || permissionContext.length <= 2) {
        return undefined;
    }
    const identifier = readPaymentIdentifier(decoded);
    return {delegationManager: getAddress(delegationManager), permissionContext,
        ...(identifier.kind === "present" ? {identifier: identifier.id} : {})};
}

export function createShopApp({store, mapae, baseUrl, facilitatorUrl, name, metricsToken, readinessFetch = fetch, arcadeReceiptToken, marketplace}: ShopAppOptions) {
    const app = new Hono<ShopEnv>();
    app.use("*", async (c, next) => {
        await next();
        // Only a successful public share image may keep the ranking route's cache
        // lifetime. The Worker validates that lifetime before accepting the PNG.
        // JSON, authentication failures and all payment responses stay no-store.
        const sharePng = (c.req.method === "GET" || c.req.method === "HEAD") && c.res.status === 200
            && /^\/arcade\/ranking\/card\/(?:season\/|(?:stamp|race|shop)\/\d{4}-\d{2}-\d{2}\/)[1-9]\d{0,4}\/png$/.test(c.req.path)
            && c.res.headers.get("Content-Type") === "image/png"
            && ["public, max-age=60", "public, max-age=3600"].includes(c.res.headers.get("Cache-Control") ?? "");
        if (!sharePng) c.header("Cache-Control", "no-store");
        c.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
        c.header("Referrer-Policy", "no-referrer");
        c.header("X-Content-Type-Options", "nosniff");
    });
    app.notFound((c) => c.json({error: "not_found"}, 404));

    /** Only hosted sellers sell here; an external one sells from its own `baseUrl`. */
    const hostedSeller = (slug: string): Seller | null => {
        if (!SLUG.test(slug)) return null;
        const seller = store.sellers.get(slug);
        return seller?.kind === "hosted" ? seller : null;
    };

    /**
     * A registered shop awaiting review or suspended by the operator, and an item its
     * owner delisted or the operator suspended, are answered exactly as ones that do not
     * exist. A seeded shop has no marketplace row and is always listed.
     */
    const shopListed = (seller: Seller): boolean => !isReleaseCheckShop(seller.slug) && (marketplace?.shopStatus(seller.slug) ?? "listed") === "listed";
    const itemListed = (item: Item): boolean => (marketplace?.itemState(item.sellerSlug, item.key) ?? "listed") === "listed";
    const findShop = (slug: string): Seller | null => {
        const seller = hostedSeller(slug);
        return seller && shopListed(seller) ? seller : null;
    };

    /**
     * The order a presented header already bought, keyed exactly as the paywall keys a
     * settlement: this shop's payTo, this item's price, the network and the asset, plus
     * the header's delegation. A header for another price derives another intent and
     * finds nothing; one nothing bought finds nothing and goes on to pay.
     *
     * The delegation alone proves nothing about who is asking: it is in the settlement's
     * calldata, so anyone reading the chain can rebuild the header of a paid order. The
     * `payment-identifier` is not on chain. The row is answered only to a header naming
     * the identifier this payment was first bound under; any other falls through to the
     * paywall, which refuses a replayed settlement on the same test.
     */
    const paidOrder = (c: Context<ShopEnv>, seller: Seller, item: Item): Order | null => {
        const header = c.req.header(PAYMENT_SIGNATURE_HEADER);
        const delegation = header === undefined ? undefined : readDelegation(header);
        if (!delegation || delegation.identifier === undefined) return null;
        const {identifier, ...signed} = delegation;
        const intent = derivePaymentIntentId({
            network: GIWA_SEPOLIA_CAIP2,
            asset: MOCK_USDC.address,
            amount: item.priceBase,
            payTo: seller.payTo,
            ...signed,
        });
        // Settled, not merely first: an unsettled first row may be a request still in
        // flight under a name its sender made up a moment ago.
        const first = store.paymentIdentifiers.firstFor(intent);
        return first?.settled && first.id === identifier ? store.orders.getByIntent(intent) : null;
    };

    /**
     * 페이월이 쓰는 결제 식별자 바인딩. 표가 둘인 이유는 질문이 둘이기 때문이다:
     * `orders`는 "무엇이 팔렸는가"에 답하고 — 돈이 옮겨진 뒤에만 생기는 행이다 —
     * `payment_identifiers`는 "이것이 같은 결제인가"에 답한다. 두 번째 질문은 첫
     * 시도부터 답할 수 있어야 한다. 주문이 되지 못한 시도까지 묶어야, 같은 이름을
     * 달고 들어온 다른 결제를 정산 전에 돌려보낼 수 있다.
     *
     * 시계는 여기서 읽는다. 저장소는 시계를 읽지 않는다 — 행의 날짜는 부르는 쪽이 댄다.
     */
    const paymentIdentifiers: PaymentIdentifierBinding = {
        bind: (payment) => {
            const bound = store.paymentIdentifiers.bind({...payment, at: Date.now()});
            // 저장소는 해시 없음을 `null`로, 페이월은 칸 없음으로 적는다. 정산됐다는
            // 사실과 해시를 댔다는 사실은 다른 것이라 그 둘을 뭉개지 않는다.
            const recorded = (settled: StoredPayment): RecordedPayment => ({
                payer: getAddress(settled.payer),
                ...(settled.txHash === null ? {} : {transaction: settled.txHash}),
            });
            if (bound.kind === "new" || bound.kind === "full") return bound;
            if (bound.kind === "settled") return {kind: "settled", settled: recorded(bound.settled)};
            return {
                kind: "conflict",
                reason: bound.reason,
                // 이 id로 이미 움직인 돈이 있으면 그대로 넘긴다. 페이월이 그 사실로 409의
                // 낱말을 고르고, 구매자는 해시를 받는다.
                settled: bound.settled === null ? null : recorded(bound.settled),
            };
        },
        release: (id) => store.paymentIdentifiers.release(id),
        first: (paymentIntentId) => store.paymentIdentifiers.firstFor(paymentIntentId)?.id ?? null,
        delivered: (paymentIntentId) => store.orders.getByIntent(paymentIntentId) !== null,
        record: ({id, payer, transaction}) =>
            store.paymentIdentifiers.record({
                id,
                payer,
                txHash: transaction ?? null,
                at: Date.now(),
            }),
    };

    /**
     * The store refuses a code of the wrong shape with a TypeError. A code someone
     * mistyped at the counter is a ticket that does not exist, not a 500.
     */
    const ticketOrder = (seller: Seller, code: string): Order | null => {
        try {
            return store.orders.getByTicket(seller.slug, code);
        } catch (error) {
            if (error instanceof TypeError) return null;
            throw error;
        }
    };

    app.get("/live", c => c.json({ok: true}));
    let health: {at: number; ok: boolean; database: boolean; facilitatorReady: boolean} | undefined;
    let checking: Promise<NonNullable<typeof health>> | undefined;
    app.get("/health", async c => {
        const check = async () => {
            let database = false, facilitatorReady = false;
            try {store.probe(); database = true;} catch { /* Closed health enum only. */ }
            try {
                // The hop this server settles through, not the public name: a detour out through the internet and back
                // would fail readiness on a network blip that no payment here passes through.
                const response = await readinessFetch(`${mapae.facilitator.replace(/\/$/, "")}/health`, {redirect: "error", signal: AbortSignal.timeout(10_000)});
                const value: unknown = await response.json();
                facilitatorReady = response.ok && !!value && typeof value === "object" && "ok" in value && value.ok === true;
            } catch { /* Dependency unavailable. */ }
            return {at: Date.now(), ok: database && facilitatorReady, database, facilitatorReady};
        };
        if (!health || Date.now() - health.at > 15_000) {
            checking ??= check().finally(() => {checking = undefined;});
            health = await checking;
        }
        return c.json({...health, arcadeRecovery: !!arcadeReceiptToken, name, network: GIWA_SEPOLIA_CAIP2, paymentMethod: "erc7710", facilitator: facilitatorUrl}, health.ok ? 200 : 503);
    });

    /**
     * An external shop is shown, never sold: only one registered through the marketplace
     * and listed there has an owner on record and a payee for each item.
     */
    const findExternalShop = (slug: string): Seller | null => {
        if (!marketplace || !SLUG.test(slug)) return null;
        const seller = store.sellers.get(slug);
        return seller?.kind === "external" && marketplace.shopStatus(slug) === "listed" ? seller : null;
    };

    app.get("/s/:slug", (c) => {
        const external = findExternalShop(c.req.param("slug"));
        if (external) {
            const items = marketplace!.externalItems(external.slug);
            return wantsHtml(c) ? c.html(externalShopPage(external, items)) : c.json(externalManifest(facilitatorUrl, external, items));
        }
        const seller = findShop(c.req.param("slug"));
        if (!seller) return c.json({error: "unknown_shop"}, 404);
        const hidden = marketplace?.hiddenItems(seller.slug);
        const items = store.items.listBySeller(seller.slug).filter((item) => !hidden?.has(item.key));
        if (wantsHtml(c)) return c.html(shopPage(seller, items));
        return c.json(shopManifest(baseUrl, facilitatorUrl, seller, items));
    });

    // 404 before any price is quoted: the paywall must never offer what nothing serves.
    const lookup: MiddlewareHandler<ShopEnv, "/s/:slug/:key"> = async (c, next) => {
        const seller = hostedSeller(c.req.param("slug"));
        if (!seller) return c.json({error: "unknown_shop"}, 404);
        const key = c.req.param("key");
        const item = SLUG.test(key) ? store.items.get(seller.slug, key) : null;
        const shopOpen = shopListed(seller);
        // Hidden is not for sale, and it is still owed: a header whose payment already
        // settled here is answered its ticket from the row. Nothing is priced on that
        // path — the paywall below finds the same row and never reaches an offer.
        if (!shopOpen || !item || !itemListed(item)) {
            if (!item || !paidOrder(c, seller, item)) return c.json({error: shopOpen ? "unknown_item" : "unknown_shop"}, 404);
        }
        c.set("seller", seller);
        c.set("item", item);
        await next();
    };

    // The paywall is invoked as a middleware with the ticket handler still ahead of it:
    // when it is the last matched route it answers 404 instead of pricing anything.
    const paywall: MiddlewareHandler<ShopEnv> = (c, next) => {
        const seller = c.get("seller");
        const item = c.get("item");
        // Before the facilitator, not after: the row already answers the question, and
        // the buyer who paid should not wait on two more round trips to hear it again.
        // 주문 행은 "이 결제는 이미 끝났다"는 증거이고, 그 결제에 가장 먼저 묶인
        // 식별자는 "묻는 쪽이 그 구매자"라는 증거다. 둘 다 있어야 여기서 답한다.
        const paid = paidOrder(c, seller, item);
        if (paid) {
            c.set("order", paid);
            c.set("mapaeReceipt", recordedReceipt(paid, getAddress(seller.payTo)));
            return next();
        }
        const guard = mapae.paywall({
            payTo: seller.payTo,
            price: fromTokenAmount(item.priceBase),
            description: `${seller.name} — ${item.name}`,
            // 스펙의 확장 봉투: 확장 이름 → {info, schema}. 이 상점이 선언하는 내용은
            // 전부 `info` 아래에 있고, 클라이언트가 에코할 형태를 요구하지 않으므로
            // `schema`는 없다.
            extensions: {
                mapae: {
                    info: {
                        seller: {slug: seller.slug, name: seller.name},
                        manifest: `${baseUrl}/s/${seller.slug}`,
                    },
                },
            },
            paymentIdentifiers,
            // The one place an order is written. Money has moved when this runs; the
            // row keyed on the intent is what makes the second delivery the same ticket.
            onSettled: (receipt) => {
                c.set(
                    "order",
                    store.orders.createOnce({
                        sellerSlug: seller.slug,
                        itemKey: item.key,
                        paymentIntentId: receipt.intent,
                        payer: receipt.payer,
                        amountBase: toTokenAmount(receipt.amount),
                        txHash: receipt.transaction ?? null,
                        status: "paid",
                        createdAt: Date.now(),
                    }),
                );
            },
        });
        // `MiddlewareHandler<MapaeEnv>` is invariant in its env: this context carries
        // every variable the paywall reads and writes plus the shop's own, which is
        // exactly what it needs and what the declared type refuses.
        return (guard as unknown as MiddlewareHandler<ShopEnv>)(c, next);
    };

    app.get("/s/:slug/:key", lookup, paywall, (c) => {
        const order = c.get("order");
        if (!order) {
            // `onSettled` threw — the paywall logged the intent — so the payment settled
            // and nothing recorded it. The same header presented again is settled from
            // the facilitator's journal and writes the row then; the logged intent is
            // what the operator reconciles from if it is not. A made-up ticket could not
            // be shown at any counter.
            return c.json({error: "order_not_recorded"}, 500);
        }
        // A same-price replay comes back as the row of the item the payment first
        // bought — possibly another shop's, since seeded shops share one payTo. The
        // ticket is that row's: deliver what was bought, and only that.
        const seller = c.get("seller");
        const item = c.get("item");
        const sameItem = order.sellerSlug === seller.slug && order.itemKey === item.key;
        const shop = sameItem ? seller : store.sellers.get(order.sellerSlug);
        const bought = sameItem ? item : store.items.get(order.sellerSlug, order.itemKey);
        if (!shop || !bought) {
            // Unreachable under `PRAGMA foreign_keys` (orders reference items), and
            // answered honestly rather than with a ticket for nothing if it ever is.
            return c.json({error: "order_item_missing"}, 500);
        }
        return c.json(ticketResponse(order, shop, bought, c.get("mapaeReceipt")));
    });

    // The code is the capability: 80 random bits, minted by the store, good only at the
    // shop that issued it. Whoever can show it is shown what it bought.
    // Worker-only receipt lookup: game history must not become a public wallet index.
    app.get("/s/mapae-arcade/settlements/:intent", c => {
        if (!arcadeReceiptToken) return c.json({error: "recovery_unavailable"}, 503);
        if (!bearerTokenMatches(c.req.header("authorization"), arcadeReceiptToken)) return c.json({error: "unauthorized"}, 401);
        const intent = c.req.param("intent");
        if (!/^0x[0-9a-fA-F]{64}$/.test(intent)) return c.json({error: "invalid_intent"}, 400);
        const order = store.orders.getByIntent(intent as `0x${string}`);
        const seller = findShop("mapae-arcade");
        if (!order || !seller || order.sellerSlug !== seller.slug || order.status !== "paid" || !order.txHash) return c.json({error: "not_found"}, 404);
        return c.json({intent: order.paymentIntentId, game: order.itemKey, payer: order.payer.toLowerCase(),
            transaction: order.txHash, network: GIWA_SEPOLIA_CAIP2, amount: order.amountBase.toString(),
            asset: MOCK_USDC.address.toLowerCase(), payTo: seller.payTo.toLowerCase()});
    });

    // A ticket outlives its shop's listing: the payment is settled, and the code is what
    // the buyer holds for it. A shop that is hidden shows only that — to anyone without a
    // code of its own it is as unknown here as everywhere else.
    app.get("/s/:slug/tickets/:code", (c) => {
        const seller = hostedSeller(c.req.param("slug"));
        if (!seller) return c.json({error: "unknown_shop"}, 404);
        const order = ticketOrder(seller, c.req.param("code"));
        if (!order) return c.json({error: shopListed(seller) ? "unknown_ticket" : "unknown_shop"}, 404);
        const item = store.items.get(order.sellerSlug, order.itemKey);
        if (!item) return c.json({error: "order_item_missing"}, 500);
        const ticket: VerifiedTicket = {...ticketFields(order, seller, item), status: order.status};
        if (wantsHtml(c)) return c.html(ticketPage(seller, ticket));
        return c.json(ticket);
    });

    app.get("/metrics", (c) => {
        if (metricsToken === undefined) return c.json({error: "metrics_disabled"}, 503);
        if (!bearerTokenMatches(c.req.header("authorization"), metricsToken)) {
            c.header("WWW-Authenticate", 'Bearer realm="metrics"');
            return c.json({error: "unauthorized"}, 401);
        }
        const now = Date.now();
        return c.json({
            orders: {
                allTime: store.orders.summary({sinceMs: 0}),
                last24h: store.orders.summary({sinceMs: now - 24 * 60 * 60_000}),
            },
        });
    });

    return app;
}
