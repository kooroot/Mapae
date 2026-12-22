import {SEASON} from "@mapae/arcade/season";
import {createMapae} from "@mapae/seller";
import {isLoopbackHost} from "@mapae/shared";
import {IN_MEMORY, openStore} from "@mapae/store";
import {createShopApp} from "./app.js";
import {readArcadeArtDir, readStorePath} from "./env.js";
import {readGuardianConfig, createGuardianReader, createGuardianClaims, createCloseBlockReader} from "./guardians/runtime";
import {createGuardianApp} from "./guardians/routes";
import {createMarketplaceApp} from "./marketplace/routes";
import {MarketplaceStore} from "./marketplace/store";
import {OutingStore} from "./outings/store";
import {OutingRunner} from "./outings/runner";
import {createOutingPayment, readOutingConfig} from "./outings/runtime";
import {createOutingApp, OUTING_BODY_LIMIT} from "./outings/routes";
import {RankingReader} from "./ranking/board";
import {GuardianHonorBook} from "./ranking/honors";
import {createRankingApp} from "./ranking/routes";
import {shareCardArt} from "./ranking/share-card";

/**
 * Timeout budgets, and why the idle timeout is set explicitly.
 *
 * Four timeouts stack on one payment, and they have to grow outward:
 *
 *   facilitator receipt wait  <  paywall's settle call  <  this server's idle
 *   timeout  <  the agent's own request timeout
 *
 * They were inverted once. `Bun.serve`'s **default `idleTimeout` is 10 s**, which made
 * the outermost hop the shortest while the facilitator waited up to 60 s for a receipt.
 * On GIWA that produced the worst available outcome: the transfer was mined
 * (`0x533c5cb2…9964c`, block 31634935, payer −1.00 tUSDC) and the agent was told the
 * payment had failed. An inverted budget does not lose a payment — it loses the *answer*
 * about a payment, which is harder to recover from.
 *
 * `@mapae/seller` gives `/settle` 35 s. The idle timeout must exceed that, or this server
 * hangs up on its own settlement. It is in seconds and capped at 255 by Bun.
 */
const SETTLE_TIMEOUT_SECONDS = 35;
const MIN_METRICS_TOKEN_LENGTH = 16;
const MIN_MARKETPLACE_TOKEN_LENGTH = 32;
/** Outing starts carry one bounded permission; marketplace writes cap themselves lower; every other route is body-free. */
const MAX_REQUEST_BODY_BYTES = OUTING_BODY_LIMIT;

function readInteger(name: string, fallback: number, min: number, max: number): number {
    const raw = process.env[name]?.trim();
    const value = raw ? Number(raw) : fallback;
    if (!Number.isInteger(value) || value < min || value > max) {
        throw new Error(`${name} must be an integer between ${min} and ${max}`);
    }
    return value;
}

/**
 * The origin buyers reach this server at. Behind a tunnel it has to be given: every
 * 402 and every manifest names item URLs on it, and `http://127.0.0.1:3001/…` is not a
 * URL a buyer can call. A loopback server may default to itself.
 */
function readBaseUrl(host: string, port: number): string {
    const value = process.env.BASE_URL?.trim();
    if (value) {
        const url = new URL(value);
        if (url.pathname !== "/" || url.search || url.hash) {
            throw new Error("BASE_URL must be an origin — scheme://host[:port] — with no path, query or fragment");
        }
        return url.origin;
    }
    if (!isLoopbackHost(host)) {
        throw new Error("BASE_URL must be set when HOST is not loopback — buyers see it in every 402");
    }
    return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** An origin like BASE_URL, and HTTPS unless loopback like the seller's own facilitator. */
function parsePublicFacilitatorUrl(value: string): string {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new Error("PUBLIC_FACILITATOR_URL must be an absolute HTTP(S) origin without credentials");
    }
    if (url.pathname !== "/" || url.search || url.hash) {
        throw new Error("PUBLIC_FACILITATOR_URL must be an origin — scheme://host[:port] — with no path, query or fragment");
    }
    if (url.protocol !== "https:" && !isLoopbackHost(url.hostname)) {
        throw new Error("PUBLIC_FACILITATOR_URL must use HTTPS unless it is loopback");
    }
    return url.origin;
}

/**
 * The facilitator buyers are told about. In the hosted topology the shop settles
 * through a loopback hop (`FACILITATOR_URL=http://127.0.0.1:8081`), and the manifest
 * and `/health` used to echo that hop verbatim: an agent reading `facilitator` off
 * seller.mapae.io was handed a URL on its own machine, and the internal topology was
 * public. Given, this is what is advertised. Absent, the facilitator the shop itself
 * talks to is, exactly as `createMapae` normalised it: FACILITATOR_URL is judged once,
 * by the seller's rule and under its own name — that rule admits a path, this one does
 * not, and a shop that booted on `…/hop` must not be refused for a variable nobody set.
 * A public shop is refused only when what it would advertise is loopback.
 */
function readPublicFacilitatorUrl(facilitator: string, baseUrl: string): string {
    const value = process.env.PUBLIC_FACILITATOR_URL?.trim();
    const advertised = value ? parsePublicFacilitatorUrl(value) : facilitator;
    if (isLoopbackHost(new URL(advertised).hostname) && !isLoopbackHost(new URL(baseUrl).hostname)) {
        throw new Error(
            value
                ? "PUBLIC_FACILITATOR_URL must not be loopback when BASE_URL is not loopback — buyers would be pointed at their own machine"
                : "PUBLIC_FACILITATOR_URL must be set when BASE_URL is not loopback — FACILITATOR_URL is loopback, and buyers would be pointed at their own machine",
        );
    }
    return advertised;
}

function readMetricsToken(): string | undefined {
    const token = process.env.METRICS_TOKEN?.trim();
    if (!token) return undefined;
    if (token.length < MIN_METRICS_TOKEN_LENGTH) {
        throw new Error(`METRICS_TOKEN must be at least ${MIN_METRICS_TOKEN_LENGTH} characters`);
    }
    return token;
}

/** The bearer the web Worker presents on marketplace writes. Unset, those routes answer `disabled`. */
function readMarketplaceToken(): string | undefined {
    const token = process.env.MARKETPLACE_SERVICE_TOKEN?.trim();
    if (!token) return undefined;
    if (token.length < MIN_MARKETPLACE_TOKEN_LENGTH) {
        throw new Error(`MARKETPLACE_SERVICE_TOKEN must be at least ${MIN_MARKETPLACE_TOKEN_LENGTH} characters`);
    }
    return token;
}

const HOST = process.env.HOST?.trim() || "127.0.0.1";
const PORT = readInteger("PORT", 3001, 1, 65_535);
const IDLE_TIMEOUT_SECONDS = readInteger("IDLE_TIMEOUT_SECONDS", 45, SETTLE_TIMEOUT_SECONDS + 1, 255);
const STORE_PATH = readStorePath();
const ARCADE_ART_DIR = readArcadeArtDir();
// Validated by createMapae: HTTP(S), no credentials, HTTPS unless loopback.
const FACILITATOR_URL = process.env.FACILITATOR_URL?.trim() || "http://127.0.0.1:8081";
const BASE_URL = readBaseUrl(HOST, PORT);
const mapae = createMapae({facilitator: FACILITATOR_URL, baseUrl: BASE_URL});
const PUBLIC_FACILITATOR_URL = readPublicFacilitatorUrl(mapae.facilitator, BASE_URL);
const METRICS_TOKEN = readMetricsToken();
const ARCADE_RECEIPT_TOKEN = process.env.ARCADE_RECEIPT_TOKEN?.trim();
if (ARCADE_RECEIPT_TOKEN !== undefined && ARCADE_RECEIPT_TOKEN.length < 32) throw new Error("ARCADE_RECEIPT_TOKEN must be at least 32 characters");
const MARKETPLACE_SERVICE_TOKEN = readMarketplaceToken();
const NAME = "Mapae hosted shop";

const store = openStore(STORE_PATH);
// Opened with or without the token: an operator's suspension must hold whether or not
// registration is switched on. An in-memory shop has no file a second connection could share.
const marketplace = STORE_PATH === IN_MEMORY ? undefined : new MarketplaceStore(STORE_PATH);
const app = createShopApp({
    store,
    mapae,
    baseUrl: BASE_URL,
    facilitatorUrl: PUBLIC_FACILITATOR_URL,
    name: NAME,
    metricsToken: METRICS_TOKEN,
    arcadeReceiptToken: ARCADE_RECEIPT_TOKEN,
    marketplace,
});
app.route("/marketplace", createMarketplaceApp({token: MARKETPLACE_SERVICE_TOKEN, store: marketplace, baseUrl: BASE_URL}));

const outingsConfig = readOutingConfig();
const guardianConfig = readGuardianConfig();
// Players' requests queue here. The runner checks a guardian's owner before each paid round over a line of its own, and claims have one too.
const guardianReader = guardianConfig ? createGuardianReader(guardianConfig) : undefined;
const outingStore = outingsConfig ? new OutingStore(STORE_PATH) : undefined;
const outingRunner = outingsConfig && outingStore && guardianConfig
    ? new OutingRunner(outingStore, outingsConfig.account.address, createOutingPayment(outingsConfig, request => app.fetch(request)), createGuardianReader(guardianConfig)) : undefined;
app.route("/arcade/outing", createOutingApp({token: ARCADE_RECEIPT_TOKEN, store: outingStore, runner: outingRunner, guardians: guardianReader}));
const guardianHonors = outingStore && guardianReader ? new GuardianHonorBook(outingStore.db, guardianReader.collection) : undefined;
app.route("/arcade/guardians", createGuardianApp({token: ARCADE_RECEIPT_TOKEN, reader: guardianReader, ledger: outingStore?.guardians, honors: guardianHonors,
    claim: guardianConfig && guardianReader && outingStore && guardianHonors ? createGuardianClaims(guardianConfig, outingStore.guardians, guardianReader, guardianHonors) : undefined}));
app.route("/arcade/ranking", createRankingApp({token: ARCADE_RECEIPT_TOKEN,
    reader: outingStore && guardianReader && guardianConfig ? new RankingReader(outingStore, guardianReader.collection, Date.now, SEASON, createCloseBlockReader(guardianConfig)) : undefined,
    art: shareCardArt(ARCADE_ART_DIR)}));
outingRunner?.start();

const shops = store.sellers.list().filter((seller) => seller.kind === "hosted");
console.log(`delegated seller listening on ${HOST}:${PORT}`);
console.log(`  base URL    ${BASE_URL}`);
console.log(`  facilitator ${mapae.facilitator}`);
console.log(`  advertised  ${PUBLIC_FACILITATOR_URL}`);
console.log(`  store       ${STORE_PATH}`);
console.log(`  art         ${ARCADE_ART_DIR}`);
console.log(`  shops       ${shops.length === 0 ? "none — run `bun run seed`" : shops.map((seller) => seller.slug).join(", ")}`);
console.log(`  marketplace ${marketplace === undefined ? "disabled (in-memory store)" : MARKETPLACE_SERVICE_TOKEN === undefined ? "list only (MARKETPLACE_SERVICE_TOKEN unset)" : "enabled"}`);
console.log(`  metrics     ${METRICS_TOKEN === undefined ? "disabled (METRICS_TOKEN unset)" : "enabled"}`);
export default {
    hostname: HOST,
    port: PORT,
    idleTimeout: IDLE_TIMEOUT_SECONDS,
    maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
    fetch: app.fetch,
};
