# @mapae/seller

Hono middleware that puts any route behind an [x402](https://x402.org) paywall settled in
**tUSDC on GIWA Sepolia** — a testnet asset, not money — through Mapae's public facilitator.
The buyer is an agent holding an ERC-7710 delegation; it pays without a signature prompt
per call, inside a period limit its owner signed once.

```bash
npm i @mapae/seller hono viem     # or: bun add @mapae/seller hono viem
```

Peer dependencies: `hono >= 4.13`, `viem >= 2.55`. Runs on Node ≥ 18 and Bun — no Bun-only
API is used, and the Node path is verified against the packed tarball by `bun run smoke:node`
(see "Building inside the monorepo").

## One route

```ts
import {Hono} from "hono";
import {MAPAE_MANIFEST_PATH, mapaeManifest, mapaePaywall} from "@mapae/seller";

const app = new Hono();

app.get(
    "/api/report",
    mapaePaywall({payTo: process.env.PAY_TO!, price: "0.01", description: "Daily report"}),
    (c) => c.json({report: "…"}),
);

// "/.well-known/mapae.json" — derived from the paywalls mounted on `app`; nothing to list by hand.
app.get(MAPAE_MANIFEST_PATH, mapaeManifest({name: "My report API", app}));

export default {fetch: app.fetch, port: 3000, idleTimeout: 45}; // Bun — see "Timeouts"
```

## Several routes — `createMapae(options)`

One facilitator client — one `/supported` cache, one set of timeouts — shared by every
paywall of a server, and a manifest bound to the same facilitator:

```ts
import {Hono} from "hono";
import {MAPAE_MANIFEST_PATH, createMapae} from "@mapae/seller";

const mapae = createMapae({baseUrl: process.env.BASE_URL}); // e.g. https://shop.example
const app = new Hono();

app.get("/reports/daily", mapae.paywall({payTo: PAY_TO, price: "0.01", description: "Daily report"}), daily);
app.get("/reports/:id", mapae.paywall({payTo: PAY_TO, price: "1.00", description: "One report"}), one);
app.get(MAPAE_MANIFEST_PATH, mapae.manifest({name: "My report API", app}));
```

| option | |
|---|---|
| `facilitator` | Defaults to `https://facilitator.mapae.io`. HTTPS unless loopback. |
| `baseUrl` | The origin buyers reach you at — `https://shop.example`, with no path, query or trailing slash. When set, a 402's `resource.url` is `baseUrl + path` instead of the URL the request arrived on, so a server behind a tunnel or a reverse proxy advertises its public address rather than `http://127.0.0.1:3000/…`. |
| `fetch` | Injected transport, for tests. |

`mapaePaywall(options)` is `createMapae(options).paywall(options)` — it takes these three
options as well, and makes a client of its own each time.

### `mapae.paywall(options)`

| option | |
|---|---|
| `payTo` | Your receiving address. Settlements go there directly; Mapae never holds funds. |
| `price` | tUSDC as a decimal string, positive, up to 6 fractional digits — `"0.01"`. |
| `description` | One line the buyer's agent reads in the 402 offer and in the manifest. |
| `onSettled` | `(receipt) => void \| Promise<void>`, called once per settled payment, **before** your handler. Write your ledger here. A throw is logged; the buyer is still served. |
| `extensions` | `Record<string, PaymentExtension>` — the x402 extensions you publish, keyed by name, each one `{info, schema?}`: `info` is what your extension declares, `schema` an optional JSON Schema for what a client echoes back. They go in the 402 body's `extensions` slot — and in the `Payment-Required` header, which encodes the same document. Absent, the slot is absent. It travels in a header on every unpaid request: keep it small. `payment-identifier` is the paywall's own and is refused here. |
| `paymentIdentifiers` | Where the x402 `payment-identifier` bindings live — `bind` before settling, `record` after. Supplied, the paywall advertises the extension and enforces it; absent, it neither advertises nor reads one. Use durable storage: a guard that dies with the process is not a guard. `bind`'s refusal also reports whether that id already settled, which is what separates the two 409s below. |

Without a payment header the request gets a **402** carrying the x402 v2 offer in the
`Payment-Required` header and the JSON body. With one, the middleware asks the facilitator
to `/verify` and then `/settle`, and only a confirmed settlement lets your handler run
(settle-before-serve). The receipt rides in `Payment-Response`, and your handler can read
it with `c.get("mapaeReceipt")`:

```ts
interface SettlementReceipt {
    intent: Hex;       // idempotency key of this exact payment (the facilitator's replay key)
    payer: Address;    // root delegator that paid
    amount: string;    // "0.01"
    asset: Address;    // tUSDC
    payTo: Address;
    network: "eip155:91342";
    transaction?: Hex; // GIWA tx hash
    replayed: boolean; // this call settled nothing: the facilitator answered out of its own
                       // record of this intent, or the identifier binding out of the
                       // payment it already recorded
}
```

`replayed` is **not a delivery gate**: once a first attempt ends `settlement_pending`, every
later success for that intent is marked, so refusing a replay refuses a sale you were paid
for. Dedupe on `intent` — one row per intent — and read this as "some other call did this".

What does gate a replayed settlement is the identifier binding, when you pass one. A
settlement puts the whole delegation on chain, so anyone can rebuild the header of a
payment that already settled; the `payment-identifier` is never on chain, and the buyer's
was bound before there was a transaction to copy. With `paymentIdentifiers` set, a
settlement the facilitator answers as `replayed` reaches your handler only when the request
names the identifier **first bound** to that payment. A request that arrives under any
other name for a payment already bound is refused before the facilitator is asked —
`409 payment_identifier_settled`, `detail: payment_bound_to_earlier_identifier` — so a copy
can neither be answered nor settle afresh a payment whose first attempt ended in doubt. A
replayed settlement with no earlier binding at all is `409 payment_identifier_settled` and
nothing is served. If the binding also implements `delivered(intent)` — your own record that
the payment's resource already went out — a delivered payment is answered only from its
settled row; anything else is `409 payment_identifier_settled`,
`detail: payment_already_delivered`, before the facilitator is asked. A payment that arrives with no
identifier is bound under a random name the paywall tells nobody, so no later identifier is
ever first for it: that buyer is answered once and cannot be re-served, which means a
client without the extension has no retry after a lost answer (the refusal is logged with
the intent, for you to reconcile). Without `paymentIdentifiers` nothing is checked and a
paid header can be replayed by whoever reads the chain.

| status | meaning |
|---|---|
| `402` (no offer consumed) | no payment header — normal for humans and `curl` |
| `400 malformed_payment` | header is not a usable ERC-7710 payment, or carries a `payment-identifier` outside 16–128 characters of `[A-Za-z0-9_-]`. The receipt names `invalid_payload`, and names the payer only when the header itself parsed |
| `409 payment_identifier_conflict` | this `payment-identifier` is bound to a different request, or to a leaf that has not settled; `detail` says which. Nothing was charged **for this request** and no offer is re-issued — a fresh id is how to pay |
| `409 payment_identifier_settled` | same request, different leaf, and that id already settled; or the payment is bound to an earlier identifier, was already delivered, or was replayed with none (`detail` says which). The receipt names the **stored** payer and hash: do not pay again, and present the original header to be served what it bought |
| `503 facilitator_unavailable` | `/supported` or `/verify` unreachable, or the facilitator would not look at the payment — its rate limit, or a readiness check it failed — on `/verify` or `/settle`; nothing charged, retry later with the same payment |
| `402` (offer re-issued) | the facilitator refused the delegation (expired, over limit, over the 10.00 cap, offer mismatch), or the settlement failed without charging anybody. A new leaf can pay, so the offer rides along |
| `504 settlement_unknown` | the outcome is not established — no answer, `settlement_pending`, `unexpected_settle_error`, or a failure that names a transaction hash under a word that does not mean a mined failure. The buyer **may** have been charged; no offer is re-issued and the hash goes out with the receipt |
| `502 settlement_misdirected` | the redemption was mined and credited someone who is not this `payTo` — the buyer **may** have been charged, so no offer is re-issued |
| `404` | the paywall is the last matched route — it never prices a route nothing serves |

Every refusal that *read* the payment header carries the x402 v2 `SettleResponse` in
`Payment-Response` (base64 UTF-8 JSON): `success: false` plus one §9 word —
`invalid_payload`, `settlement_pending`, `rate_limited`, `delegation_rejected` and the rest.
A success receipt and a failure receipt are shaped differently: `payer` is always present on
a success — money that moved cannot fail to name who paid it — and may be absent on a
failure, because the 400 rung answers a header it could not read and the payer's name was
inside it. `errorReason` is the mirror image: always on a failure, never on a success. Read
the rung off the status, never off the word: `invalid_payload` is the 400's word, and it is
also what the facilitator answers for an `accepted` block that disagrees with the offer, which
comes back as a 402 with a payer.

Two answers carry no receipt: a request that sent no payment header, since there is no payment
for it to be the receipt of, and the `404`, which leaves before the header is read — so even a
request that did pay gets none there, because no route would have served it either way. Every
answer, failing or not — the 404 included — carries `Cache-Control: no-store` and
`Vary: Payment-Signature`, so no shared cache hands a paid body to a request that did not pay.

The offer is never re-issued beside a transaction hash. A `/settle` failure that names one is
answered 502 for `vendor_not_credited` and 504 otherwise, because every word that could reach
the 402 rung claims a refusal formed before any broadcast, and a hash says something went out
anyway — the one exception is `settlement_reverted`, a mined revert that moved no asset. A
buyer's agent reads the same rule off the receipt: a hash in a failing one means "check this,
do not pay again".

Two routes at the same price and `payTo` share one offer (the offer carries no path), so a
header bought for one opens the other. Use distinct prices, or check `receipt.intent` against
your ledger.

With `paymentIdentifiers` the paywall also binds each id to the request it paid for —
scheme, network, asset, amount, `payTo`, the request URL and the method, folded with
sha256 — and to that payment's intent, before it settles anything. The URL is origin, path
and query: the same path with a different query is a different request, and folding the
path alone would serve a second resource off one settlement. The origin is `baseUrl` when
you set one, so a server behind a tunnel stays one resource however many hops reach it.

A second attempt under the same id that changes either half is the 409; one that changes
neither and already settled is served from the stored result with `replayed: true` and no
facilitator call. This is what an id buys you that `intent` cannot: a retry signs a **new
leaf**, so its intent differs, and the identifier is the only name the two attempts share.
It is not signed, and it is not the buyer's identity. The one thing it proves is the one
above: this caller presented the payment before it was public.

`bind` runs before the facilitator does, so an attempt nobody verified claims a row too.
The paywall calls `release(id)` for a row it created when the attempt ends with nobody
charged, so refused requests leave nothing behind; what stays unsettled is a payment whose
outcome is unknown, and its buyer needs that row to be served. Prune unsettled rows only
after a long time, never the settled ones. `first(intent)` answers by insertion order, not
by a date a caller supplied.

### `mapae.manifest({name, app})` · `mapaeManifest({name, app, facilitator?})`

Serves, at `GET /.well-known/mapae.json`:

```json
{"version": 1, "name": "My report API", "chain": "eip155:91342",
 "asset": "0xcfeb694719A09caeb80798e2011298F29CDa4e92",
 "facilitator": "https://facilitator.mapae.io",
 "endpoints": [
   {"method": "GET", "path": "/reports/:id", "price": "1.00", "description": "One report", "payTo": "0x…"},
   {"method": "GET", "path": "/reports/daily", "price": "0.01", "description": "Daily report", "payTo": "0x…"}
 ]}
```

`endpoints` is read off `app.routes`: every paywall this package made, wherever it is
mounted — directly, under `app.basePath()`, inside a sub-app joined with `app.route()`, or
with `app.use("/api/*", …)` (listed as method `ALL` on that pattern) — each with its own
`payTo`. A route that is not paywalled is not listed, and a paywall cannot be left out.
Sorted by path, then method. The app is read on the first request to the manifest, after
every route has been mounted in whichever order you wrote them, and the result is kept:
Hono refuses a new route once the first request has been matched, so what that request saw
is what the server has. Prices, addresses and descriptions are validated when the paywall
is made, so a bad one stops the process at boot rather than a buyer at runtime.

## The facilitator

`https://facilitator.mapae.io` is public and needs no registration or key. It simulates
(`/verify`), redeems the delegation and broadcasts the tUSDC transfer (`/settle`), and pays
the gas. Per-settlement cap: 10.00 tUSDC. The middleware reads its signer addresses and
DelegationManager from `GET /supported` and copies them into every offer, so your server
needs no deployment files. The answer is cached for five minutes; if a re-fetch fails, the
last answer keeps serving and `503` is only returned while nothing has ever been learned.

It rate-limits `/verify` and `/settle` per caller address. When your `facilitator` is on
loopback — the one caller whose own address it cannot see — the paywall forwards the
buyer's `CF-Connecting-IP` as `X-Mapae-Client-IP` on both calls, so the buyer is counted
rather than your server. A remote facilitator, `https://facilitator.mapae.io` included,
is told nothing about the buyer.

## Timeouts

`/verify` gets 15 s and `/settle` 35 s. Whatever serves the app needs an idle timeout
above that; Bun's default is 10 s, which would hang up on your own settlement — hence
`idleTimeout: 45` above. On Node, `@hono/node-server`'s defaults are fine.

## Testnet only

Incoming balances are GIWA Sepolia tUSDC. They cannot be converted, and nothing here is
a payment in the legal sense. The Korean 10-minute guide is
[docs/seller-guide.md](https://github.com/kooroot/Mapae/blob/main/docs/seller-guide.md)
(published at <https://docs.mapae.io/operations/seller-guide>).

## Building inside the monorepo

`exports["."]` maps `types` to `dist/index.d.ts` and `import` to `dist/index.js`, both
build outputs and the only code the tarball contains (`files` is `dist` and this README).
The root `typecheck` therefore starts with `build:seller` — a clean clone needs no manual
step before `bun run check`. The build is `tsc --emitDeclarationOnly` for the types plus
`bun build` with `hono` and `viem` external, so the workspace-private `@mapae/shared` and
`@mapae/delegation` code the middleware uses is bundled in and neither appears in the
published tarball's imports.

`bun run smoke:node` (needs the npm registry) builds, runs `npm pack`, installs the tarball
with `hono` and `viem` into a temp project outside the repository and, under `node`, asserts
the 402 offer (ERC-7710 kind, `resource.url` from `baseUrl`) and the manifest derived from
two paywalls with two receiving addresses. It prints the Node version it ran under.

If the `@mapae` npm organisation is not available at publish time, this package ships
unscoped as `mapae-seller` with the same API.

MIT
