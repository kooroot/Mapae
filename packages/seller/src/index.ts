import type {Context, MiddlewareHandler} from "hono";
import {matchedRoutes} from "hono/route";
import type {RouterRoute} from "hono/types";
import {COMPOSED_HANDLER} from "hono/utils/constants";
import type {Address, Hex} from "viem";
import {getAddress, isAddress, isHex, sha256, stringToBytes, zeroAddress} from "viem";
import {
    GIWA_SEPOLIA_CAIP2,
    MOCK_USDC,
    PAYMENT_IDENTIFIER_EXTENSION,
    PAYMENT_REQUIRED_HEADER,
    PAYMENT_RESPONSE_HEADER,
    PAYMENT_SIGNATURE_HEADER,
    X402_VERSION,
    buildErc7710PaymentRequirements,
    buildPaymentIdentifierOffer,
    decodePaymentHeader,
    encodePaymentRequiredHeader,
    encodePaymentResponseHeader,
    fromTokenAmount,
    isLoopbackHost,
    readPaymentIdentifier,
    redactForLog,
    toTokenAmount,
    type Erc7710PaymentPayload,
    type Erc7710PaymentRequirements,
    type Erc7710SupportedPayload,
    type PaymentRequired,
    type SettleResponse,
} from "@mapae/shared";
import {
    CLIENT_IP_HEADER,
    FACILITATOR_NOT_READY,
    INVALID_PAYLOAD,
    PAYMENT_IDENTIFIER_CONFLICT,
    PAYMENT_IDENTIFIER_SETTLED,
    RATE_LIMITED,
    SETTLEMENT_PENDING,
    VENDOR_NOT_CREDITED,
    decideSettlement,
    decideVerification,
    derivePaymentIntentId,
    type Erc7710FacilitatorRequest,
} from "@mapae/delegation/facilitator-contract";

/**
 * Mapae's public facilitator. It verifies and settles ERC-7710 delegated payments on
 * GIWA Sepolia without registration — any seller may point at it. Testnet only: the
 * asset is tUSDC, which is not money.
 */
export const DEFAULT_FACILITATOR_URL = "https://facilitator.mapae.io";

/** Where a buyer's agent looks for a seller's manifest. */
export const MAPAE_MANIFEST_PATH = "/.well-known/mapae.json";

/**
 * What `onSettled` receives, and what `c.get("mapaeReceipt")` returns in the handler
 * the paywall let through.
 */
export interface SettlementReceipt {
    /**
     * Canonical idempotency key of this exact payment. The facilitator keys its replay
     * cache on the same value, so a ledger keyed on it never records one payment twice.
     */
    intent: Hex;
    /** The root delegator that paid, as confirmed by the facilitator. */
    payer: Address;
    /** Decimal tUSDC string, e.g. `"1.0"` for a price of `"1.00"`. */
    amount: string;
    /** The tUSDC contract on GIWA Sepolia. */
    asset: Address;
    /** Checksummed receiving address. */
    payTo: Address;
    network: "eip155:91342";
    /** GIWA transaction hash, when the facilitator reported one. */
    transaction?: Hex;
    /**
     * True when this call settled nothing: the facilitator answered out of its own record of
     * this intent — an earlier attempt's outcome, or a concurrent call's — or the paywall
     * answered from the identifier binding without asking the facilitator at all.
     *
     * **Not a delivery gate.** When a first attempt ends `settlement_pending` and a later
     * call finishes the claim, every successful answer for that intent is marked, so a
     * seller that refuses to ship a replay would refuse the sale it was paid for. Dedupe
     * on {@link SettlementReceipt.intent} instead — one row per intent, written where the
     * order is (the hosted shop's `orders` table does exactly this) — and read this field
     * as what it says: some other call did the work.
     */
    replayed: boolean;
}

/**
 * Why a second payment under an id already bound is refused — what
 * {@link PaymentIdentifierBinding.bind} answers.
 *
 * - `fingerprint` — the client used one idempotency key for a **different request**. This
 *   is the case the spec answers 409: serving the cached result would deliver something
 *   that was not bought, and settling would put two payments under one id.
 * - `payment_intent` — the same request under a **different leaf**: a new signature for the
 *   same thing. Settling it without knowing how the earlier attempt ended would charge
 *   twice, and this is exactly what arrives after a first attempt ended
 *   `settlement_pending`.
 */
export type PaymentIdentifierConflict = "fingerprint" | "payment_intent";

/**
 * One x402 extension as a 402 publishes it: `info` is what the extension declares, `schema`
 * an optional JSON Schema for what a client echoes back.
 *
 * Declared here rather than re-exported: this package's types must resolve from `hono` and
 * `viem` alone, and the workspace package the shape comes from is not published.
 */
export interface PaymentExtension {
    info: unknown;
    schema?: unknown;
}

/** A binding answers from memory or from a remote store alike, so every method may be async. */
type MaybePromise<T> = T | Promise<T>;

/** The settlement kept on a bound identifier — enough to rebuild the stored receipt. */
export interface RecordedPayment {
    /** The payer the facilitator confirmed, not the delegator a later call claims. */
    payer: Address;
    transaction?: Hex;
}

export type PaymentIdentifierBindResult =
    /** No new claim was made. The seller must not contact /verify or /settle. */
    | {kind: "full"}
    /**
     * Settle the usual way. `created` is true only when **this call** inserted the row; an
     * existing unsettled row with the same fingerprint and intent answers `created: false`.
     * It is load-bearing: a replayed settlement is refused under a row its own request
     * created, so a binding that always answers `true` refuses every buyer's retry.
     */
    | {kind: "new"; created: boolean}
    /** The same payment already settled under this id: serve it from `settled`. */
    | {kind: "settled"; settled: RecordedPayment}
    | {
          kind: "conflict";
          reason: PaymentIdentifierConflict;
          /**
           * What this **id** has already settled, or `null` when no money has moved under
           * it. It is not about the refused attempt, which settled nothing; it is what lets
           * the 409 say "you may already have been charged" instead of "pay again".
           */
          settled: RecordedPayment | null;
      };

/**
 * Where (payment identifier → payment) bindings are kept. Every paywall has one; without
 * one of your own it is {@link memoryPaymentIdentifiers}. One row per id, holding the
 * fingerprint, the payment intent, the order it was bound in and — once settled — the payer
 * and transaction hash. Every method may answer directly or with a Promise.
 *
 * `bind` runs **before** anything is settled and pins the id to this payment, so a
 * different leaf arriving under it is a conflict at once; `record` runs **after** a
 * settlement succeeded. A failed or undecided attempt records nothing.
 *
 * The identifier is also the proof of a re-presentation. A settlement's calldata carries the
 * whole delegation, so anyone reading the chain can rebuild a settled payment's header; the
 * identifier is never on chain, and the buyer's is bound before there is a transaction to
 * copy. A settlement the facilitator answers as `replayed` is therefore served only under
 * the id **first bound** to that payment. A payment that arrives without an identifier is
 * bound under a random name nobody is told, so no later id is ever first for it — that
 * buyer's first answer goes out, and a re-presentation is refused.
 *
 * Rows are written before the signature is checked, so the paywall calls `release` for a
 * row it created once the attempt ends with nobody charged.
 */
export interface PaymentIdentifierBinding {
    /**
     * Bind this id to this payment. Must be an atomic check-and-insert.
     *
     * `fingerprint` is an opaque string (a sha256 hex of the normalised request): store it
     * and compare it for equality.
     */
    bind(payment: {id: string; fingerprint: string; paymentIntentId: Hex}): MaybePromise<PaymentIdentifierBindResult>;
    /**
     * Delete the row if it has not settled; leave a settled row alone. Called for a row the
     * paywall created, after every request under that id has ended with nobody charged.
     */
    release(id: string): MaybePromise<void>;
    /** The id first bound to this payment, by binding order, or `null`. Read-only. */
    first(paymentIntentId: Hex): MaybePromise<string | null>;
    /**
     * Whether the seller has already delivered what this payment bought — its own durable
     * record, written after settlement. When it has, only the settled row answers: an
     * unsettled row for a delivered payment cannot be the buyer's attempt in doubt (theirs
     * was recorded before delivery), so it was left by someone presenting a copy, and a
     * lost `/settle` answer or a restart must not turn that copy into the retry. Optional:
     * a seller with no such record leaves it out.
     */
    delivered?(paymentIntentId: Hex): MaybePromise<boolean>;
    /**
     * Keep a finished settlement on its row. Called only after `bind` answered `new` and the
     * settlement succeeded. Amount, asset, `payTo` and intent are not passed: they are the
     * paywall's own offer and what `bind` was given.
     */
    record(settlement: {id: string} & RecordedPayment): MaybePromise<void>;
}

/** What every paywall made by one {@link createMapae} shares. */
export interface MapaeOptions {
    /** Facilitator base URL. Defaults to {@link DEFAULT_FACILITATOR_URL}; HTTPS unless loopback. */
    facilitator?: string;
    /** Injected transport, for tests. Defaults to the global `fetch`. */
    fetch?: (input: string, init?: RequestInit) => Promise<Response>;
    /**
     * The origin buyers reach this server at — `https://shop.example`, with no path,
     * query or trailing slash. When set, a 402's `resource.url` is `baseUrl` plus the
     * request's path (query dropped) instead of the URL the request arrived on, so a
     * server behind a tunnel or a reverse proxy advertises its public address rather
     * than `http://127.0.0.1:3000/…`.
     */
    baseUrl?: string;
}

/** One paywall: one price, one receiving address. */
export interface PaywallOptions {
    /** Your receiving address. Public — never a private key. */
    payTo: string;
    /** Price in tUSDC as a decimal string, e.g. `"0.01"`. Positive, at most 6 fractional digits. */
    price: string;
    /** Human-readable label the buyer's agent sees in the 402 offer and in the manifest. */
    description: string;
    /**
     * Runs before the protected handler on every answer that delivers a settled payment —
     * the one this call settled, or one an earlier call settled that this call replayed out
     * of {@link PaywallOptions.paymentIdentifiers}. Money has moved by then, so a throw is
     * logged and the buyer is still served — write your ledger here, keyed on
     * {@link SettlementReceipt.intent}, which is one row per payment however many answers
     * quote it.
     */
    onSettled?: (receipt: SettlementReceipt) => void | Promise<void>;
    /**
     * x402 extensions to publish, keyed by extension name. Each one is the spec's
     * envelope: `info` is what your extension declares, `schema` an optional JSON Schema
     * for what a client echoes back. They go in the 402 body's `extensions` slot — and
     * therefore in the `Payment-Required` header too, which encodes the same document.
     * They sit beside the paywall's own `payment-identifier`, which the slot always carries.
     * It travels in a header on every unpaid request, so keep it small.
     *
     * `payment-identifier` is not yours to publish: it is the paywall's own, and an entry
     * under that name here fails the boot rather than promising two things at once.
     */
    extensions?: Record<string, PaymentExtension>;
    /**
     * Where (payment identifier → payment) bindings are kept. Every paywall has one: it
     * advertises the x402 `payment-identifier` extension and enforces it. A buyer's `id` is
     * bound to this request's normalised fingerprint and to the payment intent derived from
     * its signature; a second payment under the same `id` is refused **409**; a repeat of
     * the same payment is answered from the stored result instead of settling twice; and a
     * settled payment's header, which anyone can rebuild from the chain, is served only
     * under the identifier that payment was first bound to.
     *
     * Absent, one {@link memoryPaymentIdentifiers} per process is used — shared by every
     * paywall, however it was made. Pass a durable one to keep a buyer's retry working
     * across a restart, or to share bindings between processes.
     */
    paymentIdentifiers?: PaymentIdentifierBinding;
}

/** Options of the one-liner {@link mapaePaywall}: a paywall plus the settings it is made with. */
export interface MapaePaywallOptions extends MapaeOptions, PaywallOptions {}

/** Hono environment the paywall populates: `c.get("mapaeReceipt")` is set once payment settled. */
export type MapaeEnv = {Variables: {mapaeReceipt: SettlementReceipt}};

/** One paywalled route, as the manifest reads it off the app. */
export interface MapaeManifestEndpoint {
    /** The only chargeable method. HEAD may inspect an offer without paying. */
    method: "GET";
    /** The route pattern as mounted, e.g. `/reports/:id` or `/api/*`, base path included. */
    path: string;
    /** Price in tUSDC as a decimal string. */
    price: string;
    description: string;
    /** Checksummed receiving address of this endpoint. */
    payTo: Address;
}

/** The document served at {@link MAPAE_MANIFEST_PATH}. */
export interface MapaeManifest {
    version: 1;
    name: string;
    /** The operator's wallet, checksummed. Present only when the manifest was given one. */
    owner?: Address;
    chain: "eip155:91342";
    asset: Address;
    facilitator: string;
    /** Sorted by path. */
    endpoints: MapaeManifestEndpoint[];
}

export interface ManifestOptions {
    name: string;
    /**
     * The public address of the wallet that operates this server, published as `owner`.
     * Only someone who can change the server's code can set it, so a marketplace takes
     * "the manifest's owner is the wallet that signed in" as proof that the registrant
     * controls the server — a manifest without it cannot be listed there. An address
     * only: a zero or malformed value, a private key included, throws at construction.
     */
    owner?: string;
    /** The app whose mounted paywalls the manifest lists — a Hono instance. */
    app: {routes: readonly RouterRoute[]};
}

/** Options of {@link mapaeManifest}: the manifest plus the facilitator it advertises. */
export interface MapaeManifestOptions extends ManifestOptions {
    /** Facilitator base URL. Defaults to {@link DEFAULT_FACILITATOR_URL}; HTTPS unless loopback. */
    facilitator?: string;
}

/** What {@link createMapae} returns: paywalls and a manifest bound to one facilitator. */
export interface MapaeSeller {
    /** The facilitator every paywall from this instance talks to, normalised. */
    readonly facilitator: string;
    /**
     * Settle-before-serve paywall for one price.
     *
     * Without a payment header the request is answered with a 402 carrying the x402 v2
     * offer (header and body). With one, the facilitator is asked to `/verify` and then
     * `/settle`, and only a confirmed settlement lets the next handler run:
     *
     * - 400 `malformed_payment` — the header is not a usable ERC-7710 payment, or its
     *   `payment-identifier` is not 16–128 characters of `[A-Za-z0-9_-]`. The receipt names
     *   `invalid_payload`, and no payer unless the header parsed far enough to name one.
     * - 409 `payment_identifier_conflict` — a second, different payment arrived under a
     *   `payment-identifier` this server has already bound. Nothing was charged and no offer
     *   is re-issued: this `id` can never mean anything else, and a buyer who wants to pay
     *   presents a fresh one.
     * - 409 `payment_identifier_settled` — this payment has already moved money and the
     *   request is not the one entitled to its resource: it came under another identifier
     *   than the first bound to the payment, with none, or after delivery. Nothing further
     *   is charged; `detail` says which.
     * - 503 `facilitator_unavailable` — `/supported` or `/verify` could not be reached,
     *   or the facilitator refused to look at the payment (its per-address rate limit,
     *   or a readiness check it failed). Nothing was charged; the buyer may retry later
     *   with the same payment.
     * - 402 with the offer re-issued — the facilitator examined the delegation and refused
     *   it, or the settlement failed without charging anybody. Nothing was charged and a
     *   new leaf can pay, which is what 402 means; the offer rides along so the buyer's
     *   agent does not have to ask for it again.
     * - 504 `settlement_unknown` — the facilitator broadcast but no receipt was seen, or
     *   the answer was lost. The buyer may have been charged and must not re-sign blindly.
     * - 502 `settlement_misdirected` — the redemption was mined and credited someone who
     *   is not this `payTo`. The buyer's balance may be gone, so no offer is re-issued.
     *
     * On success the receipt rides in `Payment-Response`, `c.get("mapaeReceipt")` holds
     * it, and `onSettled` has run. A payment this server has already settled under the
     * same `payment-identifier` is answered the same way out of the stored result, with
     * no facilitator call and `replayed: true`.
     *
     * Every one of those answers also carries `Cache-Control: no-store` and
     * `Vary: Payment-Signature`, and every refusal that read a payment carries the x402 v2
     * `SettleResponse` in `Payment-Response` — `success: false` plus the §9 word for why,
     * and the payer whenever the header parsed far enough to name one. Two answers carry no
     * receipt: a request that sent no payment header, which is no payment for one to be
     * about, and the 404 below, which leaves before the header is read at all.
     *
     * The facilitator rate-limits `/verify` and `/settle` per client address, and reads
     * `X-Mapae-Client-IP` only from a caller whose own address it cannot see — one on
     * loopback. So when this instance's facilitator is loopback and the buyer's request
     * carries `CF-Connecting-IP`, that value is forwarded on both calls under that name
     * and the buyer is counted rather than this server. A remote facilitator is told
     * nothing about the buyer.
     *
     * A `HEAD` request is never settled: it is answered as an unpaid request, payment
     * header or not.
     *
     * Mount it as a middleware in front of a handler. When it is the last matched route
     * it answers 404 without pricing anything — a buyer never pays for a route nothing
     * serves.
     */
    paywall(options: PaywallOptions): MiddlewareHandler<MapaeEnv>;
    /**
     * Handler for `GET /.well-known/mapae.json`, listing every paywall mounted on `app`
     * with its method, path, price, description and receiving address, under the server's
     * `name` and, when given, its operator's `owner` address. The app is read
     * once, on the first request — after every route has been mounted, whichever order
     * they were written in — and the result is kept: Hono's router refuses a new route
     * once the first request has been matched, so what that request saw is what the
     * server has.
     */
    manifest(options: ManifestOptions): (c: Context) => Response;
}

const NETWORK: MapaeManifest["chain"] = GIWA_SEPOLIA_CAIP2;

const MAX_PAYMENT_HEADER_LENGTH = 150_000;

/**
 * Timeout budgets. `/verify` is a simulation and answers quickly; `/settle` broadcasts
 * and waits for a receipt, so it must exceed the facilitator's own receipt wait
 * (25 s by default). Whatever serves this middleware needs an idle timeout above
 * `SETTLE_TIMEOUT_MS`, or the server hangs up on its own settlement — under Bun's server,
 * whose default is 10 s, that means setting `idleTimeout` explicitly.
 */
const VERIFY_TIMEOUT_MS = 15_000;
const SETTLE_TIMEOUT_MS = 35_000;
/** How long one `/supported` answer is trusted before it is re-fetched. */
const SUPPORTED_TTL_MS = 5 * 60_000;
/** How long a failed re-fetch keeps serving the last answer before asking again. */
const SUPPORTED_RETRY_MS = 30_000;

function parsePayTo(value: string): Address {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (!isAddress(trimmed)) {
        throw new Error("payTo must be the public receiving address, never a private key");
    }
    const address = getAddress(trimmed);
    if (address === zeroAddress) throw new Error("payTo must not be the zero address");
    return address;
}

/** The message never carries the value: the likeliest wrong one is a private key. */
function parseOwner(value: string): Address {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (!isAddress(trimmed)) {
        throw new Error("owner must be the operator's public wallet address, never a private key");
    }
    const address = getAddress(trimmed);
    if (address === zeroAddress) throw new Error("owner must not be the zero address");
    return address;
}

function parsePrice(value: string): bigint {
    const shape = 'price must be a decimal string such as "0.01", with at most 6 fractional digits';
    if (typeof value !== "string") throw new Error(shape);
    let amount: bigint;
    try {
        amount = toTokenAmount(value);
    } catch {
        throw new Error(`${shape} — got "${value}"`);
    }
    if (amount <= 0n) throw new Error(`price must be positive, got "${value}"`);
    return amount;
}

function parseFacilitatorUrl(value: string): string {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new Error("facilitator must be an absolute HTTP(S) URL without credentials");
    }
    if (url.protocol !== "https:" && !isLoopbackHost(url.hostname)) {
        throw new Error("facilitator must use HTTPS unless it is loopback");
    }
    if (url.search || url.hash) {
        throw new Error("facilitator must be a base URL without query or fragment");
    }
    return url.toString().replace(/\/$/, "");
}

/** An origin and nothing else, so `baseUrl` plus a request path is always a well-formed URL. */
function parseBaseUrl(value: string): string {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new Error("baseUrl must be an absolute HTTP(S) origin without credentials");
    }
    if (url.pathname !== "/" || url.search || url.hash) {
        throw new Error("baseUrl must be an origin — scheme://host[:port] — with no path, query or fragment");
    }
    return url.origin;
}

/** The GIWA ERC-7710 kind a facilitator advertises — copied verbatim into every offer. */
interface FacilitatorKind {
    facilitatorAddresses: Address[];
    delegationManager?: Address;
}

function readSupportedKind(body: unknown): FacilitatorKind | undefined {
    const kinds = (body as Partial<Erc7710SupportedPayload> | null)?.kinds;
    if (!Array.isArray(kinds)) return undefined;
    for (const kind of kinds as Array<Partial<Erc7710SupportedPayload["kinds"][number]>>) {
        const extra: Partial<Erc7710SupportedPayload["kinds"][number]["extra"]> | undefined =
            kind?.extra;
        if (
            kind?.scheme !== "exact" ||
            kind.network !== NETWORK ||
            extra?.assetTransferMethod !== "erc7710"
        ) {
            continue;
        }
        const addresses: unknown = extra.facilitatorAddresses;
        if (
            !Array.isArray(addresses) ||
            addresses.length === 0 ||
            !addresses.every((address) => typeof address === "string" && isAddress(address))
        ) {
            return undefined;
        }
        const manager: unknown = extra.delegationManager;
        if (manager !== undefined && !(typeof manager === "string" && isAddress(manager))) {
            return undefined;
        }
        return {
            facilitatorAddresses: (addresses as string[]).map((address) => getAddress(address)),
            ...(typeof manager === "string" ? {delegationManager: getAddress(manager)} : {}),
        };
    }
    return undefined;
}

type FacilitatorAnswer = {reachable: boolean; body?: unknown};

/**
 * What a payment call says about the buyer. `clientIp` is the buyer's `CF-Connecting-IP`
 * as the paywall received it; the client forwards it in {@link CLIENT_IP_HEADER} when its
 * facilitator is one that reads it, so the per-address limit counts the buyer and not
 * this server. Absent, no header is sent and the facilitator counts whoever it can see.
 */
interface BuyerContext {
    clientIp: string | undefined;
}

/**
 * The three facilitator calls, with the one rule they share: `reachable: false` is every
 * way a call did not yield a body — refused connection, non-2xx, unparseable JSON,
 * timeout. It deliberately does not distinguish them. For `/settle` they are all the
 * same claim, that we do not know whether money moved.
 */
class FacilitatorClient {
    #cached?: {kind: FacilitatorKind; expiresAt: number};
    #discovering?: Promise<FacilitatorKind | undefined>;
    #complainedAt = 0;
    /**
     * Whether the buyer is named to this facilitator. It reads {@link CLIENT_IP_HEADER}
     * only from a caller whose address it cannot see, and with the tunnel as its one
     * public path those callers are the ones on loopback — so loopback is this side's
     * stand-in for that rule, and the only facilitator the header goes to. A remote one
     * sees this server's address and ignores the header; sending it there would carry
     * the buyer's address across the internet for nothing.
     */
    readonly #namesBuyer: boolean;

    constructor(
        readonly baseUrl: string,
        readonly fetchImpl: NonNullable<MapaeOptions["fetch"]>,
    ) {
        this.#namesBuyer = isLoopbackHost(new URL(baseUrl).hostname);
    }

    /**
     * `/supported`, cached, coalesced and kept. A fresh answer is trusted for the TTL;
     * when a re-fetch then fails, the last answer keeps serving — the addresses are
     * advisory, and the facilitator enforces its own identity at `/verify`. Only a
     * facilitator that has never answered yields `undefined`, and that is not cached:
     * the next request asks again, so a facilitator that was briefly down at boot is
     * not remembered as down.
     */
    kind(): Promise<FacilitatorKind | undefined> {
        if (this.#cached && this.#cached.expiresAt > Date.now()) {
            return Promise.resolve(this.#cached.kind);
        }
        this.#discovering ??= this.#discover().finally(() => {
            this.#discovering = undefined;
        });
        return this.#discovering;
    }

    async #discover(): Promise<FacilitatorKind | undefined> {
        const answer = await this.#call("/supported", undefined, VERIFY_TIMEOUT_MS);
        const kind = answer.reachable ? readSupportedKind(answer.body) : undefined;
        if (kind) {
            this.#cached = {kind, expiresAt: Date.now() + SUPPORTED_TTL_MS};
            return kind;
        }
        // Every buyer sees the same 503 for an unreachable host, a mistyped URL and a
        // facilitator that does not serve GIWA; the operator is the one who can tell them
        // apart, so this side says which — at most once per retry window, not per request.
        if (Date.now() - this.#complainedAt >= SUPPORTED_RETRY_MS) {
            this.#complainedAt = Date.now();
            console.error(
                `[mapae] facilitator ${this.baseUrl} ${answer.reachable ? "does not advertise an ERC-7710 kind on GIWA Sepolia" : "did not answer /supported"}`,
            );
        }
        // Space the retries out: a facilitator that hangs on /supported must not add
        // its whole timeout to every request that follows.
        if (this.#cached) this.#cached.expiresAt = Date.now() + SUPPORTED_RETRY_MS;
        return this.#cached?.kind;
    }

    verify(request: Erc7710FacilitatorRequest, buyer: BuyerContext): Promise<FacilitatorAnswer> {
        return this.#call("/verify", {request, buyer}, VERIFY_TIMEOUT_MS);
    }

    settle(request: Erc7710FacilitatorRequest, buyer: BuyerContext): Promise<FacilitatorAnswer> {
        return this.#call("/settle", {request, buyer}, SETTLE_TIMEOUT_MS);
    }

    async #call(
        path: "/supported" | "/verify" | "/settle",
        payment: {request: Erc7710FacilitatorRequest; buyer: BuyerContext} | undefined,
        timeoutMs: number,
    ): Promise<FacilitatorAnswer> {
        try {
            const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
                method: payment ? "POST" : "GET",
                ...(payment
                    ? {
                          headers: {
                              "content-type": "application/json",
                              ...(this.#namesBuyer && payment.buyer.clientIp !== undefined
                                  ? {[CLIENT_IP_HEADER]: payment.buyer.clientIp}
                                  : {}),
                          },
                          body: JSON.stringify(payment.request),
                      }
                    : {}),
                redirect: "error",
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (!response.ok) return {reachable: false};
            return {reachable: true, body: (await response.json()) as unknown};
        } catch {
            return {reachable: false};
        }
    }
}

type DecodedPayment = {ok: true; payload: Erc7710PaymentPayload} | {ok: false; detail: string};

/**
 * Structural checks only. The facilitator is the trust boundary: it decodes the signed
 * delegation chain, binds the claimed delegator to the signed root, and refuses an
 * `accepted` offer that differs from ours. What is checked here is the shape the ladder
 * below relies on before it forwards anything.
 */
function readDelegatedPayment(header: string): DecodedPayment {
    let decoded: unknown;
    try {
        decoded = decodePaymentHeader(header);
    } catch {
        return {ok: false, detail: "invalid base64 JSON"};
    }
    const candidate = decoded as Partial<Erc7710PaymentPayload> | null;
    const extra: unknown = candidate?.accepted?.extra;
    if (
        !extra ||
        typeof extra !== "object" ||
        (extra as {assetTransferMethod?: unknown}).assetTransferMethod !== "erc7710"
    ) {
        return {ok: false, detail: "not an ERC-7710 payment"};
    }
    const payload: Partial<Erc7710PaymentPayload["payload"]> | undefined = candidate?.payload;
    if (
        !payload ||
        typeof payload.delegationManager !== "string" ||
        !isAddress(payload.delegationManager) ||
        typeof payload.delegator !== "string" ||
        !isAddress(payload.delegator) ||
        typeof payload.permissionContext !== "string" ||
        !isHex(payload.permissionContext) ||
        payload.permissionContext.length <= 2
    ) {
        return {ok: false, detail: "invalid delegation payload"};
    }
    return {ok: true, payload: candidate as Erc7710PaymentPayload};
}

/**
 * What a paywall middleware says about itself. The manifest reads it off `app.routes`, so
 * the list of what a server sells is the list of what it actually guards — a route that
 * was never mounted cannot be advertised, and one that was cannot be left out.
 */
type PaywallDescriptor = Pick<MapaeManifestEndpoint, "price" | "description" | "payTo">;

const PAYWALL = Symbol("mapae.paywall");

function paywallDescriptor(handler: unknown): PaywallDescriptor | undefined {
    if (typeof handler !== "function") return undefined;
    const own = (handler as {[PAYWALL]?: PaywallDescriptor})[PAYWALL];
    if (own) return own;
    // `app.route()` wraps a sub-app's handlers in that sub-app's own `onError` when it
    // has one, and keeps the original where Hono's own tooling looks for it.
    return paywallDescriptor((handler as {[COMPOSED_HANDLER]?: unknown})[COMPOSED_HANDLER]);
}

/**
 * Write the failure receipt: the same x402 v2 `SettleResponse` document a success carries,
 * on the failure side of that union, so every refusal of an attempted payment says why in
 * a field rather than in prose.
 *
 * The word is never the facilitator's text — `@mapae/delegation`'s outcome ladder folds
 * what it received onto a closed vocabulary first, and only that reaches the buyer.
 *
 * `payer` is left out when the header never parsed, because an unreadable header names
 * nobody. The receipt still goes out: the buyer's agent has to decide whether to fix the
 * header or sign a new leaf, and that is a decision it makes by machine.
 *
 * Two rungs carry no receipt. The request that sent no payment header at all — see the
 * `/supported` branch below — and the 404, which leaves before this middleware reads the
 * header, so a request that did carry one is answered without a receipt too. That is the
 * 404's own rule rather than an exception to this one: no route would have served the
 * payment either way, so nothing here priced it and nothing can be the receipt of it.
 */
function writeFailureReceipt(
    c: Context<MapaeEnv>,
    errorReason: string,
    payer: Address | undefined,
    transaction: Hex | "" = "",
): void {
    const receipt: SettleResponse = {
        success: false,
        errorReason,
        network: NETWORK,
        ...(payer === undefined ? {} : {payer}),
        transaction,
    };
    c.header(PAYMENT_RESPONSE_HEADER, encodePaymentResponseHeader(receipt));
}

/** How many settled payments {@link memoryPaymentIdentifiers} keeps before the oldest are dropped, and how many old unresolved ones. */
const MEMORY_BINDING_LIMIT = 100_000;
/** New ids are refused while this many payments are unresolved and recent enough to still be collected. */
const MEMORY_PENDING_LIMIT = 5_000;
/** How long an unresolved payment counts as recent: twice the 300 seconds a payment can stay collectable. */
const MEMORY_PENDING_WINDOW_MS = 600_000;

/**
 * Bindings kept in this process — what a paywall uses when it is given none.
 *
 * It holds against the replay it exists for across a restart too: a settled payment
 * presented to a process that has never seen it is bound under a new name, the facilitator
 * answers it as a replay, and a replay under a name this process just created is refused.
 * What a restart costs is the buyer's own retry — an attempt whose answer was lost cannot be
 * told from a copy once the row is gone, so it is refused as well. Dropping the oldest row
 * past the limit costs the same and nothing more, which is why the limit is safe.
 *
 * A request that charged nobody leaves no row once it ends (the paywall releases it), so the
 * rows that stay are payments that settled or ended in doubt. One left in doubt stops filling
 * the queue when it can no longer be collected, or the queue would end up closed for good; its
 * row stays, under a limit of its own.
 *
 * One thing it cannot tell apart on its own: a copy presented under a made-up identifier to
 * a process that has lost the payment's row, whose first attempt ends in doubt (a lost
 * `/settle` answer), looks like a buyer's attempt in doubt and is served when presented
 * again. A durable binding that still holds the buyer's row refuses that copy outright.
 */
export function memoryPaymentIdentifiers(): PaymentIdentifierBinding {
    interface Row {fingerprint: string; paymentIntentId: Hex; settled?: RecordedPayment}
    // Insertion order is binding order: the first key of each map is its oldest row.
    const rows = new Map<string, Row>();
    const namesOf = new Map<Hex, Set<string>>();
    // Every row is in exactly one of these three, oldest first. `recent` holds when each was bound.
    const recent = new Map<string, number>();
    const doubtful = new Set<string>();
    const settledIds = new Set<string>();
    const drop = (id: string): void => {
        const row = rows.get(id);
        if (!row) return;
        rows.delete(id);
        recent.delete(id);
        doubtful.delete(id);
        settledIds.delete(id);
        const names = namesOf.get(row.paymentIntentId);
        names?.delete(id);
        if (names?.size === 0) namesOf.delete(row.paymentIntentId);
    };
    return {
        bind({id, fingerprint, paymentIntentId}) {
            const row = rows.get(id);
            if (!row) {
                const now = Date.now();
                for (const [old, boundAt] of recent) {
                    if (boundAt > now - MEMORY_PENDING_WINDOW_MS) break;
                    recent.delete(old);
                    doubtful.add(old);
                    if (doubtful.size > MEMORY_BINDING_LIMIT) drop(doubtful.values().next().value!);
                }
                if (recent.size >= MEMORY_PENDING_LIMIT) return {kind: "full"};
                recent.set(id, now);
                rows.set(id, {fingerprint, paymentIntentId});
                let names = namesOf.get(paymentIntentId);
                if (!names) namesOf.set(paymentIntentId, names = new Set());
                names.add(id);
                return {kind: "new", created: true};
            }
            const settled = row.settled ?? null;
            if (row.fingerprint !== fingerprint) return {kind: "conflict", reason: "fingerprint", settled};
            if (row.paymentIntentId !== paymentIntentId) return {kind: "conflict", reason: "payment_intent", settled};
            return settled ? {kind: "settled", settled} : {kind: "new", created: false};
        },
        release(id) {
            if (rows.get(id)?.settled === undefined) drop(id);
        },
        first(paymentIntentId) {
            const names = namesOf.get(paymentIntentId);
            return names ? (names.values().next().value ?? null) : null;
        },
        record({id, payer, transaction}) {
            const row = rows.get(id);
            if (!row || row.settled) throw new Error("Payment identifier is not pending");
            row.settled = {payer, ...(transaction === undefined ? {} : {transaction})};
            recent.delete(id);
            doubtful.delete(id);
            settledIds.add(id);
            // Only an older confirmed result makes room for a confirmed one:
            // unresolved payments, however many, never push it out.
            if (settledIds.size > MEMORY_BINDING_LIMIT) drop(settledIds.values().next().value!);
        },
    };
}

interface InFlightName {
    count: number;
    created: boolean;
    keep: boolean;
    /** Set while the row is being released: a request arriving under the name waits for it. */
    releasing?: Promise<void>;
}

/** What a paywall binds to when it is given nothing: one set of bindings for the process. */
let processBindings: PaymentIdentifierBinding | undefined;
const inFlight = new WeakMap<PaymentIdentifierBinding, Map<string, InFlightName>>();
/** The names with a request in flight against this binding's rows, across every paywall built over it. */
function inFlightNames(binding: PaymentIdentifierBinding): Map<string, InFlightName> {
    let names = inFlight.get(binding);
    if (!names) inFlight.set(binding, names = new Map());
    return names;
}

/**
 * 지문 목록의 버전. 항목이 늘거나 순서가 바뀌면 같은 요청이 다른 지문을 내므로, 옛 행과
 * 새 행이 맞지 않는다 — 그때 조용히 "같은 결제"로 읽히는 대신 409로 떨어지도록 태그를
 * 함께 접는다. 태그를 올리는 것이 마이그레이션이다.
 */
/** A name nobody is told: 128 random bits in the extension's own alphabet. */
function serverIdentifier(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return `srv_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

const FINGERPRINT_VERSION = "mapae.x402.payment-identifier.fingerprint.v2";

/**
 * 사양 "Request Binding"의 정규화된 요청 지문. 아래 순서로 한 줄에 이어 sha256으로 접는다:
 *
 *   1. {@link FINGERPRINT_VERSION}  이 목록의 버전
 *   2. scheme                      오퍼의 것 — 이 레일에서는 언제나 `exact`
 *   3. network                     CAIP-2
 *   4. asset                       체크섬 주소
 *   5. amount                      최소 단위 정수 문자열
 *   6. payTo                       체크섬 주소
 *   7. 자원                        오리진 + 경로 + **쿼리**, 퍼센트 인코딩된 그대로
 *   8. 메서드                      대문자
 *
 * 사양이 함께 적은 "애플리케이션 식별자"는 이 자원 문자열이 대신한다: 이 미들웨어는 자기
 * 뒤에 무엇이 팔리는지 모르고, 호스팅 상점의 상품 키도 리포트의 종목 코드도 URL 안에 있다.
 *
 * 쿼리와 오리진이 들어 있는 것이 v1과의 차이이고, 둘 다 같은 사고를 막는다 — 정산된 id가
 * 다른 자원으로 재생되는 것. `/report?ticker=A`로 한 번 낸 헤더를 `/report?ticker=B`에
 * 내밀면 v1에서는 지문이 같아 저장된 영수증으로 200이 나갔다(확장 이전에는 같은 재생이
 * `/verify`에서 쓰인 allowance로 거절됐으니, 바인딩이 만든 새 구멍이었다). 오리진도 같은
 * 이유다 — 사양이 "tenant, merchant, route 단위로 키를 좁히라"고 적은 자리다.
 *
 * 오리진은 {@link MapaeOptions.baseUrl}이 있으면 그것이고, 없으면 요청이 온 오리진이다.
 * 402의 `resource.url`은 `baseUrl` 뒤에서 쿼리를 버리므로 지문이 오퍼보다 촘촘해지는데,
 * 그 방향은 안전하다: 오퍼가 구별하지 않는 차이가 여기서는 409가 되고, 409는 아무것도
 * 청구하지 않는 실패다. 반대 방향 — 지문이 오퍼보다 성기면 — 이 산 적 없는 자원을 내주는
 * 사고다.
 *
 * 구분자는 줄바꿈이고, 위 값들 중 줄바꿈을 담을 수 있는 것은 없다(주소·정수·CAIP-2·
 * 퍼센트 인코딩된 URL·메서드). 그래서 이어 붙인 문자열이 항목 경계를 잃지 않는다.
 */
function requestFingerprint(
    requirements: Erc7710PaymentRequirements,
    resource: string,
    method: string,
): string {
    const canonical = [
        FINGERPRINT_VERSION,
        requirements.scheme,
        requirements.network,
        requirements.asset,
        requirements.amount,
        requirements.payTo,
        resource,
        method.toUpperCase(),
    ].join("\n");
    // 0x 접두사를 떼어 64자 소문자 hex로 — 저장소의 해시 칸이 그 모습을 요구한다.
    return sha256(stringToBytes(canonical)).slice(2);
}

function buildPaywall(
    facilitator: FacilitatorClient,
    baseUrl: string | undefined,
    defaultBinding: PaymentIdentifierBinding,
    options: PaywallOptions,
): MiddlewareHandler<MapaeEnv> {
    const payTo = parsePayTo(options.payTo);
    const amount = parsePrice(options.price);
    const {description, onSettled, extensions} = options;
    const paymentIdentifiers = options.paymentIdentifiers ?? defaultBinding;
    if (typeof description !== "string" || !description.trim()) throw new Error("description must not be empty");
    // Serialised once here, so a value JSON cannot carry fails the boot, not a buyer's 402.
    if (extensions !== undefined) JSON.stringify(extensions);
    if (extensions !== undefined && PAYMENT_IDENTIFIER_EXTENSION in extensions) {
        throw new Error(
            `${PAYMENT_IDENTIFIER_EXTENSION} is published by the paywall itself — it is not an extension to declare`,
        );
    }
    const advertised: Record<string, PaymentExtension> = {
        ...extensions,
        [PAYMENT_IDENTIFIER_EXTENSION]: buildPaymentIdentifierOffer(),
    };

    // Binding names with a request in flight. `created`: the row was made by one of those
    // requests. `keep`: one of them ended somewhere other than a definite no-charge, so the
    // row stays. A created row nobody needs is dropped when the last request under the name
    // ends — not by whichever request made it, which may finish while another still runs.
    // A replayed settlement is never served under a name still being created: until those
    // calls end, "first" cannot tell the buyer's earlier attempt from a request
    // that arrived a moment ago with a copied header. Per process, like the requests —
    // and per binding, not per paywall: a seller that builds a paywall for each request
    // must still see two requests under one name as two holders of the same row.
    const names = inFlightNames(paymentIdentifiers);
    const paywall: MiddlewareHandler<MapaeEnv> = async (c, next) => {
        // Every answer below turns on whether this request carried a payment, so a shared
        // cache must never hand one of them to the other request: `no-store` keeps a paid
        // body out of a cache at all, and `Vary` keys whatever a cache does keep on the
        // payment header. Set before the first branch — the 404 rung included, so that
        // "every answer" is a claim about every answer and not about most of them.
        c.header("Cache-Control", "no-store");
        c.header("Vary", PAYMENT_SIGNATURE_HEADER);

        // Never price, let alone settle, a route nothing will serve. When this
        // middleware is the last matched route, `next()` would be a 404 — a buyer
        // must not pay for one. This leaves before the header is read, so a request that
        // did carry a payment gets no receipt here either: the receipt is written by the
        // rung that priced the payment, and this rung never priced anything.
        if (c.req.routeIndex === matchedRoutes(c).length - 1) return c.notFound();

        // Only the URL identifies a product. Do not price, bind or settle
        // requests whose result could depend on a body outside the fingerprint.
        if (c.req.method !== "GET" && c.req.method !== "HEAD") {
            c.header("Allow", "GET, HEAD");
            return c.json({error: "method_not_allowed"}, 405);
        }

        // Whatever is wrong with the header itself is answered before the facilitator
        // is involved: a bad header costs nobody a network call.
        const header = c.req.header(PAYMENT_SIGNATURE_HEADER);
        // The claimed delegator is what every facilitator answer is cross-checked
        // against, and what a receipt names, so it is derived the moment the header
        // parses. The facilitator itself binds that claim to the signed root, so an
        // answer naming anyone else is an answer about some other payment.
        let payment: {payload: Erc7710PaymentPayload; payer: Address} | undefined;
        /** 이 결제가 실어 온 멱등성 키. 확장을 읽는 판매자가, 실려 온 경우에만. */
        let identifier: string | undefined;
        // A HEAD asks about a resource and takes no body, so a payment on one would be
        // charged for nothing. It is answered as the unpaid request it amounts to.
        if (header !== undefined && c.req.method !== "HEAD") {
            // A payment was attempted and this side could not read it. The receipt names
            // the §9 word for that and no payer — the name was in the text that did not
            // parse — while `detail` keeps the prose for a human reading the body. What a
            // buyer's agent acts on is the word.
            if (header.length > MAX_PAYMENT_HEADER_LENGTH) {
                writeFailureReceipt(c, INVALID_PAYLOAD, undefined);
                return c.json({error: "malformed_payment", detail: "header too large"}, 400);
            }
            const decoded = readDelegatedPayment(header);
            if (!decoded.ok) {
                writeFailureReceipt(c, INVALID_PAYLOAD, undefined);
                return c.json({error: "malformed_payment", detail: decoded.detail}, 400);
            }
            payment = {payload: decoded.payload, payer: getAddress(decoded.payload.payload.delegator)};
            // 확장은 바인딩과 함께 산다: 광고하지 않는 판매자는 읽지도 않는다. 읽는
            // 판매자에게 형식이 어긋난 id는 400이다 — 그 결제는 우리가 지킬 수 없는
            // 약속을 걸었고, 조용히 무시하면 구매자는 멱등성이 걸린 줄 알고 다시 낸다.
            // 퍼실리테이터를 부르기 전에 답한다: 나쁜 헤더는 아무에게도 네트워크 호출을
            // 물리지 않는다. 여기서는 지불자를 댈 수 있다 — 헤더가 그 이름까지는 읽혔다.
            const read = readPaymentIdentifier(decoded.payload);
            if (read.kind === "malformed") {
                writeFailureReceipt(c, INVALID_PAYLOAD, payment.payer);
                return c.json(
                    {
                        error: "malformed_payment",
                        detail: `${PAYMENT_IDENTIFIER_EXTENSION} must be 16–128 characters of [A-Za-z0-9_-]`,
                    },
                    400,
                );
            }
            if (read.kind === "present") identifier = read.id;
        }

        const kind = await facilitator.kind();
        if (!kind) {
            // `/supported` never looked at a payment, so there is no word from the
            // facilitator to carry: not-ready is this side's own reading.
            //
            // The condition is `payment`, not its payer: a request that sent no
            // `Payment-Signature` asked what this resource costs, and a settlement receipt
            // for a settlement nobody attempted is an invention — there is no payment for
            // it to be the receipt *of*. Every rung that does answer an attempted payment
            // carries one, whether or not the payer's name survived.
            if (payment) writeFailureReceipt(c, FACILITATOR_NOT_READY, payment.payer);
            return c.json({error: "facilitator_unavailable"}, 503);
        }
        // The facilitator's advertised kind is copied verbatim into the offer: the
        // buyer's agent refuses any offer whose facilitatorAddresses does not overlap
        // its trusted list, and its delegationProvider reads the in-band manager because
        // GIWA's is in no public registry.
        const requirements = buildErc7710PaymentRequirements({
            payTo,
            amount,
            facilitatorAddresses: kind.facilitatorAddresses,
            delegationManager: kind.delegationManager,
        });

        /**
         * The 402 and its offer, in a header and a body alike. Both the unpaid request and
         * a payment that failed without charging anybody are answered with it: the second
         * one is a payment the buyer may make again with a new leaf, and re-issuing the
         * offer is what spares their agent a round trip to ask for it.
         */
        const offer = (): Response => {
            // Behind `baseUrl` the resource is the public origin plus the path exactly as
            // it arrived — still percent-encoded, query dropped — so it stays a URL a
            // buyer can call, not the decoded form `c.req.path` carries.
            const url = baseUrl ? `${baseUrl}${new URL(c.req.url).pathname}` : c.req.url;
            const body: PaymentRequired<Erc7710PaymentRequirements> = {
                x402Version: X402_VERSION,
                resource: {url, description},
                accepts: [requirements],
                extensions: advertised,
            };
            // v2 transport puts the offer in a Payment-Required header; the JSON body
            // stays as well, and a client honours whichever of the two it understands.
            c.header(PAYMENT_REQUIRED_HEADER, encodePaymentRequiredHeader(body));
            return c.json(body, 402);
        };

        if (!payment) return offer();
        const {payload, payer} = payment;
        // 파생은 여기 한 번이다. 바인딩의 판정과 성공 영수증이 같은 값을 써야 한다 —
        // 두 번 계산하면 두 곳에서 서로 다른 오퍼를 읽게 될 여지가 생긴다.
        const intent = derivePaymentIntentId({
            network: requirements.network,
            asset: requirements.asset,
            amount,
            payTo,
            delegationManager: getAddress(payload.payload.delegationManager),
            permissionContext: payload.payload.permissionContext,
        });

        /**
         * 정산이 끝난 결제를 자원으로 바꾸는 한 곳. 이 호출이 정산한 결제와, 앞선 호출이
         * 정산해 바인딩에 남긴 결제가 같은 길을 지난다 — 구매자 쪽에서 둘은 구별되지
         * 않아야 하고(같은 200, 같은 영수증 헤더), 판매자의 장부도 같은 intent 한 건을
         * 두 번 받는 것으로만 보아야 한다.
         */
        const deliver = async (receipt: SettlementReceipt): Promise<void> => {
            c.set("mapaeReceipt", receipt);
            if (onSettled) {
                try {
                    await onSettled(receipt);
                } catch (error) {
                    // Money has moved. The callback losing it is the seller's bug to see,
                    // not a reason to withhold what the buyer paid for.
                    console.error(
                        `[mapae] onSettled threw for intent ${receipt.intent} — ${redactForLog(error)}`,
                    );
                }
            }

            await next();

            // Again after the handler, and deliberately the paywall's word rather than the
            // handler's: a paid body in a shared cache is a resource served to whoever asks
            // next, and a handler returning its own Response would otherwise carry neither.
            c.header("Cache-Control", "no-store");
            c.header("Vary", PAYMENT_SIGNATURE_HEADER);
            // Built from fields this middleware validated — a CAIP-2 constant, a checksummed
            // address, a hex hash already matched against /^0x[0-9a-fA-F]{64}$/ — not by
            // echoing the facilitator's body.
            c.header(
                PAYMENT_RESPONSE_HEADER,
                encodePaymentResponseHeader({
                    success: true,
                    network: requirements.network,
                    payer: receipt.payer,
                    // The spec writes "no hash" as `""`, not as a missing field: a
                    // counterparty validating the reference schema needs the key present.
                    transaction: receipt.transaction ?? "",
                }),
            );
        };

        // 멱등성 판정은 퍼실리테이터보다 먼저다. 사양의 표가 그렇게 요구하고("같은 id에
        // 다른 요청이면 캐시된 결과를 주지도, 두 번째 연산을 하지도 말 것"), 정산은 그
        // "두 번째 연산"이다.
        // 식별자 없이 온 결제에도 행 하나를 묶는다. 아무에게도 알리지 않는 이름이라 누구도
        // 제시할 수 없고, 그 행이 이 결제의 "가장 먼저 묶인 id" 자리를 차지한다.
        const bindingId = identifier ?? serverIdentifier();
        // Counted before the binding is asked, not after it answers: with a binding that
        // answers asynchronously, another request under this name could otherwise end and
        // release the row between this one's `bind` and its registration.
        // A row being released is about to vanish: wait, then start under a fresh entry, so
        // this request creates its own row instead of joining one that is going away.
        for (let leaving = names.get(bindingId)?.releasing; leaving; leaving = names.get(bindingId)?.releasing) {
            await leaving;
        }
        const held = names.get(bindingId) ?? {count: 0, created: false, keep: false};
        held.count += 1;
        names.set(bindingId, held);
        // Whether this request is known to have charged nobody. True until `/settle` is
        // asked — nothing before that can move money, a binding that throws included — and
        // again on each exit after it that established a refusal.
        let noCharge = true;
        const forget = (): void => {noCharge = true;};
        try {
            const requested = new URL(c.req.url);
            const bound = await paymentIdentifiers.bind({
                id: bindingId,
                // 오리진 + 경로 + 쿼리. 뒤에 선 핸들러가 무엇으로 답을 바꾸든 그 값이 이 안에
                // 있어야, 한 번 낸 값으로 다른 답을 받아 가지 못한다.
                fingerprint: requestFingerprint(
                    requirements,
                    `${baseUrl ?? requested.origin}${requested.pathname}${requested.search}`,
                    c.req.method,
                ),
                paymentIntentId: intent,
            });
            if (bound.kind === "full") {
                writeFailureReceipt(c, RATE_LIMITED, payer);
                return c.json({error: "payment_queue_full"}, 503);
            }
            if (bound.kind === "conflict") {
                // 409 둘의 차이는 "이 id로 이미 청구됐는가"다.
                //
                // 같은 요청에 다른 리프(`payment_intent`)인데 그 id가 이미 정산돼 있다면,
                // 이것은 첫 답을 못 받은 구매자가 새로 서명해 다시 낸 모습이다 — 즉 돈은
                // 이미 움직였다. 여기에 `payment_identifier_conflict`를 대면 구매자의
                // 클라이언트가 그것을 "아무것도 청구되지 않았다"로 읽고 새 id로 또 낸다.
                // 그래서 낱말을 나누고, 저장된 지불자와 해시를 영수증에 싣는다: 해시는
                // 구매자가 스스로 확인할 유일한 수단이고, 지불자는 이 호출이 주장한
                // delegator가 아니라 퍼실리테이터가 확인한 이름이다.
                //
                // 지문이 다른 충돌은 그 칸이 아니다. 그것은 이 요청과 무관한 다른 자원의
                // 결제이고, **이 요청으로는** 아무것도 청구되지 않았다 — 새 id로 다시 내는
                // 것이 맞는 답이다.
                const charged = bound.reason === "payment_intent" ? bound.settled : null;
                const word = charged ? PAYMENT_IDENTIFIER_SETTLED : PAYMENT_IDENTIFIER_CONFLICT;
                // The row belongs to the payment it names, not to this request, which made
                // nothing: it neither keeps the row nor is a reason to drop it.
                forget();
                writeFailureReceipt(
                    c,
                    word,
                    charged ? charged.payer : payer,
                    charged?.transaction ?? "",
                );
                // 오퍼를 다시 싣지 않는다. 402는 "이대로 다시 내라"는 말이고, 이 id로는
                // 무엇을 내도 같은 409다 — 낼 뜻이 있는 구매자는 새 id를 들고 온다.
                return c.json({error: word, detail: bound.reason}, 409);
            }
            if (bound.kind === "settled") {
                // 프로세스와 함께 죽지 않는 재생 가드: 정산을 다시 하지 않고 저장된
                // 결과로 답한다. 지불자는 저장된 값이다 — 이 호출이 주장한 delegator가
                // 아니라 퍼실리테이터가 확인한 이름이고, intent는 delegator를 포함하지
                // 않으므로 그 둘이 다를 수 있다.
                await deliver({
                    intent,
                    payer: bound.settled.payer,
                    amount: fromTokenAmount(amount),
                    asset: requirements.asset,
                    payTo,
                    network: NETWORK,
                    ...(bound.settled.transaction === undefined
                        ? {}
                        : {transaction: bound.settled.transaction}),
                    // 이 호출은 정산하지 않았다 — `replayed`가 말하는 것이 정확히 그것이다.
                    replayed: true,
                });
                return;
            }
            if (bound.created) held.created = true;

            // One payment, one name: the first identifier bound to this intent is the only
            // one that may take it any further. A copy of a header whose first attempt
            // ended in doubt — or whose claim the facilitator later released — would
            // otherwise settle afresh, or be answered, under whatever name the copier chose.
            if (await paymentIdentifiers.delivered?.(intent)) {
                forget();
                writeFailureReceipt(c, PAYMENT_IDENTIFIER_SETTLED, payer);
                return c.json({error: PAYMENT_IDENTIFIER_SETTLED, detail: "payment_already_delivered"}, 409);
            }
            if ((await paymentIdentifiers.first(intent)) !== bindingId) {
                // Not `payment_identifier_conflict`: that word promises nothing was charged,
                // and the earlier name is on file precisely because its attempt settled, is
                // still running, or ended in doubt — a no-charge attempt leaves no row.
                forget();
                writeFailureReceipt(c, PAYMENT_IDENTIFIER_SETTLED, payer);
                return c.json({error: PAYMENT_IDENTIFIER_SETTLED, detail: "payment_bound_to_earlier_identifier"}, 409);
            }

            const request: Erc7710FacilitatorRequest = {
                x402Version: X402_VERSION,
                paymentPayload: payload,
                paymentRequirements: requirements,
            };
            // Only the address Cloudflare wrote on the buyer's request. An `X-Mapae-Client-IP`
            // the buyer sent themselves is never passed through: a request through the tunnel
            // always carries `CF-Connecting-IP`, and one that does not carry it came from
            // somewhere the facilitator would not count anyway.
            const buyer: BuyerContext = {clientIp: c.req.header("cf-connecting-ip")};

            // "Could not be reached" and "refused this delegation" are different claims.
            // Nothing is charged at /verify, so 503 is a safe, honest "retry later".
            const verification = decideVerification(await facilitator.verify(request, buyer), payer);
            if (verification.kind === "unavailable") {
                forget();
                writeFailureReceipt(c, verification.errorReason, payer);
                return c.json({error: "facilitator_unavailable"}, 503);
            }
            if (verification.kind === "rejected") {
                // A refused delegation is not the end of the sale. The buyer can sign another
                // leaf and pay again, and 402 is the status the spec keeps for "pay (again) to
                // proceed" — a 403 said "this identity may not have it", which was never true
                // of a payment that was simply not accepted yet.
                forget();
                writeFailureReceipt(c, verification.errorReason, payer);
                return offer();
            }

            // "Did not succeed" and "is not known to have succeeded" are different claims
            // too. A transport failure, or a facilitator that broadcast without seeing a
            // receipt, leaves the payer possibly charged — 402 would invite a second payment.
            noCharge = false;
            const outcome = decideSettlement(await facilitator.settle(request, buyer), payer);
            if (outcome.kind === "unavailable") {
                forget();
                writeFailureReceipt(c, outcome.errorReason, payer);
                return c.json({error: "facilitator_unavailable"}, 503);
            }
            if (outcome.kind === "unknown") {
                // The hash rides along whenever the facilitator named one: it is the buyer's
                // only way to find out for themselves whether they were charged.
                writeFailureReceipt(c, SETTLEMENT_PENDING, payer, outcome.transaction ?? "");
                return c.json({error: "settlement_unknown"}, 504);
            }
            if (outcome.kind === "failed") {
                writeFailureReceipt(c, outcome.errorReason, payer, outcome.transaction ?? "");
                // A mined redemption that credited someone else moved the buyer's balance. No
                // offer goes back with it: answering "pay again" to a buyer who has already
                // paid once is how one sale takes two payments, and this wire cannot refund
                // the first.
                if (outcome.errorReason === VENDOR_NOT_CREDITED) {
                    return c.json({error: "settlement_misdirected"}, 502);
                }
                // Everything still here charged nobody. That is not read off this one word:
                // `decideSettlement` only reaches `failed` with a hash for a word that names a
                // mined failure, and turns any other answer carrying one into `unknown` above.
                // So the offer is never re-issued alongside evidence of a broadcast, whatever
                // the facilitator called it.
                forget();
                return offer();
            }

            // 이 호출은 아무것도 정산하지 않았고, 답은 앞선 정산의 것이다. 그 결제의 헤더는
            // 체인에서 다시 만들 수 있으므로, 자원은 그 결제에 가장 먼저 묶인 id에만 나간다.
            // 첫 시도가 `settlement_pending`으로 끝난 구매자는 같은 헤더를 다시 내므로 같은
            // id를 들고 온다. 영수증의 지불자와 해시는 이미 체인에 있는 값이다.
            if (outcome.replayed && (identifier === undefined || held.created)) {
                forget();
                // 확장 없이 낸 구매자의 재시도도 여기로 온다. 돈은 받았고 자원은 나가지 않으니,
                // 운영자가 대조할 수 있게 intent를 남긴다.
                console.error(`[mapae] replayed settlement refused for intent ${intent}: not presented under its first identifier`);
                writeFailureReceipt(c, PAYMENT_IDENTIFIER_SETTLED, payer, outcome.transaction ?? "");
                return c.json({
                    error: PAYMENT_IDENTIFIER_SETTLED,
                    detail: identifier === undefined ? "replayed_without_identifier" : "replayed_under_new_identifier",
                }, 409);
            }

            const receipt: SettlementReceipt = {
                intent,
                payer,
                amount: fromTokenAmount(amount),
                asset: requirements.asset,
                payTo,
                network: NETWORK,
                transaction: outcome.transaction,
                replayed: outcome.replayed,
            };
            // 기록은 정산이 성공한 뒤에만이다. 미결(504)이나 실패에서 남기면 다음 호출이
            // "이미 낸 결제"라며 자원을 내주는데, 정말 냈는지는 아무도 모른다.
            try {
                await paymentIdentifiers.record({
                    id: bindingId,
                    payer,
                    ...(outcome.transaction === undefined ? {} : {transaction: outcome.transaction}),
                });
            } catch (error) {
                // 돈은 이미 옮겨졌다. 여기서 500을 내면 구매자의 클라이언트는 그것을
                // "아무것도 청구되지 않았다"로 읽고 다시 낸다 — 기록을 잃는 것이 결제를
                // 두 번 받는 것보다 낫다. 대신 판매자가 로그에서 보게 한다.
                console.error(
                    `[mapae] payment identifier record failed for intent ${receipt.intent} — ${redactForLog(error)}`,
                );
            }
            await deliver(receipt);
        } finally {
            if (!noCharge) held.keep = true;
            held.count -= 1;
            if (held.count === 0) {
                if (held.created && !held.keep) {
                    // The name stays registered until the row is gone. Forgotten first, a
                    // request arriving meanwhile would find the row, take it for an earlier
                    // attempt's, and be served a replay under a name nobody held before it.
                    held.releasing = (async () => {
                        try {
                            await paymentIdentifiers.release(bindingId);
                        } catch (error) {
                            console.error(`[mapae] payment identifier binding not released for intent ${intent} — ${redactForLog(error)}`);
                        }
                    })();
                    await held.releasing;
                }
                if (names.get(bindingId) === held) names.delete(bindingId);
            }
        }
    };
    const descriptor: PaywallDescriptor = {price: options.price.trim(), description, payTo};
    return Object.assign(paywall, {[PAYWALL]: descriptor});
}

function compareEndpoints(a: MapaeManifestEndpoint, b: MapaeManifestEndpoint): number {
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    return 0;
}

function describeRoutes(routes: readonly RouterRoute[]): MapaeManifestEndpoint[] {
    const endpoints: MapaeManifestEndpoint[] = [];
    for (const route of routes) {
        const paywall = paywallDescriptor(route.handler);
        if (paywall && (route.method === "GET" || route.method === "ALL")) {
            endpoints.push({method: "GET", path: route.path, ...paywall});
        }
    }
    return endpoints.sort(compareEndpoints);
}

function buildManifest(options: ManifestOptions, facilitator: string): (c: Context) => Response {
    const name = options.name.trim();
    if (!name) throw new Error("manifest name must not be empty");
    const owner = options.owner === undefined ? undefined : parseOwner(options.owner);
    const {app} = options;
    let document: MapaeManifest | undefined;
    return (c) => {
        document ??= {
            version: 1,
            name,
            ...(owner ? {owner} : {}),
            chain: NETWORK,
            asset: MOCK_USDC.address,
            facilitator,
            endpoints: describeRoutes(app.routes),
        };
        return c.json(document);
    };
}

/**
 * One facilitator client — one `/supported` cache, one set of timeouts — for every
 * paywall and the manifest of a server. Everything is validated here, so a bad
 * facilitator or `baseUrl` fails the process at boot rather than a buyer at runtime.
 */
export function createMapae(options: MapaeOptions = {}): MapaeSeller {
    const facilitator = parseFacilitatorUrl(options.facilitator ?? DEFAULT_FACILITATOR_URL);
    const client = new FacilitatorClient(
        facilitator,
        options.fetch ?? ((input, init) => fetch(input, init)),
    );
    const baseUrl = options.baseUrl === undefined ? undefined : parseBaseUrl(options.baseUrl);
    // Per process, not per instance: two paywalls made by two calls still guard one
    // server, and a payment bound at one must be known at the other.
    const bindings = (processBindings ??= memoryPaymentIdentifiers());
    return {
        facilitator,
        paywall: (paywall) => buildPaywall(client, baseUrl, bindings, paywall),
        manifest: (manifest) => buildManifest(manifest, facilitator),
    };
}

/**
 * The one-liner: `createMapae(options).paywall(options)`. Each call makes its own
 * facilitator client; a server with several paywalls shares one through
 * {@link createMapae}. See {@link MapaeSeller.paywall} for the responses.
 */
export function mapaePaywall(options: MapaePaywallOptions): MiddlewareHandler<MapaeEnv> {
    return createMapae(options).paywall(options);
}

/**
 * Handler for `GET /.well-known/mapae.json`, derived from the paywalls mounted on `app`.
 * See {@link MapaeSeller.manifest}.
 */
export function mapaeManifest(options: MapaeManifestOptions): (c: Context) => Response {
    return buildManifest(options, parseFacilitatorUrl(options.facilitator ?? DEFAULT_FACILITATOR_URL));
}
