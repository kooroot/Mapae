import {explorerAddressUrl, explorerTxUrl, giwaSepolia, MOCK_USDC} from "@mapae/shared";
import type {Locale} from "./i18n";

export type SiteSurface = "combined" | "landing" | "app" | "faucet" | "marketplace";

function readSiteSurface(raw: string | undefined): SiteSurface {
    const value = raw?.trim();
    if (!value) return "combined";
    if (value === "combined" || value === "landing" || value === "app" || value === "faucet" || value === "marketplace") return value;
    return "combined";
}

/**
 * One codebase, four public sites.
 *
 * Local development keeps `/`, `/app`, `/faucet` and `/marketplace` on one server.
 * Production builds select a surface so `mapae.io/` is the landing, `app.mapae.io/`
 * is the product root, `faucet.mapae.io/` hands out testnet tokens and
 * `marketplace.mapae.io/` hosts the web agent, listings and seller tools. The faucet is its own origin on
 * purpose: its Turnstile script never runs beside the arcade's session storage.
 * The marketplace is its own origin for the same kind of reason: a seller's session
 * never shares an origin with the Studio's agent key. URLs stay configurable for
 * previews without teaching components about deployment environments.
 */
export const siteSurface = readSiteSurface(import.meta.env["VITE_SITE_SURFACE"]);
// Only the combined Vite preview uses relative navigation. Bun also sets DEV during tests.
const localSite = siteSurface === "combined" && import.meta.env.DEV && import.meta.env.MODE === "development";
export const landingUrl =
    import.meta.env["VITE_LANDING_URL"]?.trim() ||
    (localSite ? "/" : "https://mapae.io");
export const appUrl =
    import.meta.env["VITE_APP_URL"]?.trim() ||
    (localSite ? "/app" : "https://app.mapae.io");
export const docsUrl =
    import.meta.env["VITE_DOCS_URL"]?.trim() || "https://docs.mapae.io";
export const githubUrl =
    import.meta.env["VITE_GITHUB_URL"]?.trim() || "https://github.com/kooroot/Mapae";
/** Testnet tokens live on their own site; the Studio, the arcade and the landing link there. */
export const faucetUrl =
    import.meta.env["VITE_FAUCET_URL"]?.trim() ||
    (localSite ? "/faucet" : "https://faucet.mapae.io");
/** Hosted shops and their sellers live on their own site. */
export const marketplaceUrl =
    import.meta.env["VITE_MARKETPLACE_URL"]?.trim() ||
    (localSite ? "/marketplace" : "https://marketplace.mapae.io");
/** GIWA's own testnet faucet: where a wallet outside this faucet's ETH rule is sent. */
export const giwaFaucetUrl = "https://faucet.giwa.io";
/** The builder's front door — the guide stays in the public tree on purpose. */
export const sellerGuideUrl = `${githubUrl}/blob/main/docs/seller-guide.md`;

/**
 * What this page is allowed to say, and what it reads live.
 *
 * Two rules govern this file.
 *
 * **Nothing here is a claim the reader cannot check.** Every value below is
 * either read from the chain at render time or is a committed address or hash
 * that resolves on Blockscout. There is no number on this site that exists only
 * because we typed it.
 *
 * **This build is public.** It carries no operational detail — no internal
 * milestone labels, no suite totals, no readiness language. Those belong to the
 * repository and its operators, not to a visitor, and a marketing surface that
 * quotes them is one that goes stale in public.
 */

/** viem and wagmi use this origin. The Worker alone knows the QuickNode token. */
export const rpcUrl = "/api/giwa";

export const chain = giwaSepolia;

export {explorerAddressUrl, explorerTxUrl};

/** Settled payments, each linkable. Amounts are what the seller charged. */
export const settlements = [
    {
        label: `에이전트 결제 · 1 ${MOCK_USDC.symbol}`,
        labelEn: `Delegated payment · 1 ${MOCK_USDC.symbol}`,
        hash: "0xe897fe55048b91c0f6728d0af313e30db2b425af8955ee89f7174a16c6aaa97d",
    },
    {
        label: `에이전트 결제 · 2.5 ${MOCK_USDC.symbol}`,
        labelEn: `Delegated payment · 2.5 ${MOCK_USDC.symbol}`,
        hash: "0x71d7144213a04ae7b463f1c0e2b021c672938f10c7d92d5d4fe367e532f46ce4",
    },
    {
        label: "에이전트 단독 결제 · 사람 개입 없음",
        labelEn: "Agent-initiated · no human step",
        hash: "0x533c5cb2945b89c7a56abf681ef049124deb4daf141e1a52b280385cefd9964c",
    },
] as const;

/**
 * The refusals, and why none of them has a link.
 *
 * A refused payment produces no transaction. The facilitator simulates the
 * redemption and only broadcasts if that simulation succeeds, so an over-cap or
 * expired permission dies off-chain: nothing is mined, no gas is spent, and the
 * payer's balance is not touched. There is no hash to link because there is no
 * transaction — which is a stronger claim than a reverted one would be, and the
 * reason this band says so out loud instead of showing an empty column.
 */
export const refusals = [
    {
        attempt: "정해진 한도를 넘겨 결제",
        attemptEn: "Pay past the period cap",
        enforcer: "ERC20PeriodTransferEnforcer",
        revert: "transfer-amount-exceeded",
    },
    {
        attempt: "만료된 권한으로 결제",
        attemptEn: "Pay with an expired permission",
        enforcer: "TimestampEnforcer",
        revert: "expired-delegation",
    },
    {
        // The recipient is pinned by the `allowedCalldata` caveat, so a swapped
        // payee dies in AllowedCalldataEnforcer — NOT in the amount enforcer.
        // This row shipped once with `ERC20TransferAmountEnforcer:
        // allowance-exceeded`, which is the amount-overrun revert and never
        // reads the recipient; the negative-path suite pins the correct pair
        // (recipient swap → `AllowedCalldataEnforcer:invalid-calldata`).
        // Every string here must match what the deployed enforcers actually
        // return, because these rows are quoted as evidence.
        attempt: "허락하지 않은 사람에게 송금",
        attemptEn: "Send to a payee that was never named",
        enforcer: "AllowedCalldataEnforcer",
        revert: "invalid-calldata",
    },
] as const;

/**
 * Locale-facing view over the bilingual rows above. The data keeps both languages in
 * one place so a new row cannot ship half-translated; components read through this so
 * no JSX ever branches on locale for evidence content. (The settlements rows need no
 * selector — the landing renders their hashes only.)
 */
export function refusalsFor(locale: Locale) {
    return refusals.map(({attempt, attemptEn, enforcer, revert}) => ({
        attempt: locale === "en" ? attemptEn : attempt,
        enforcer,
        revert,
    }));
}

/**
 * Whether a revocation submitter is reachable at all.
 *
 * The submitter holds a funded relayer key and refuses any non-loopback bind, so
 * a build served from Cloudflare has none — and the app says that rather than
 * rendering a button that cannot work. `vite.config.ts` already refuses a remote
 * value; this is what the UI does with the resulting absence.
 */
export function submitterAvailability():
    | {kind: "absent"}
    | {kind: "configured"; url: string}
    | {kind: "refused"; reason: string} {
    const raw = import.meta.env["VITE_REVOCATION_SUBMITTER_URL"]?.trim();
    if (!raw) return {kind: "absent"};
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return {kind: "refused", reason: "the value cannot be parsed as a URL"};
    }
    if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname)) {
        // Names the host, never the whole URL.
        return {kind: "refused", reason: `not a loopback host (${url.hostname})`};
    }
    if (url.pathname !== "/" || url.search || url.hash) {
        return {kind: "refused", reason: `must be a path-less origin (${url.hostname})`};
    }
    return {kind: "configured", url: url.toString().replace(/\/$/, "")};
}

/**
 * Whether a sponsored bootstrap endpoint is reachable, and whether it is safe to name.
 *
 * Unlike {@link submitterAvailability} this one accepts a public HTTPS host — the sponsor
 * exists precisely so a visitor's browser can reach it. The build-time guard in
 * `vite.config.ts` is what keeps that from becoming a hole: without it a typo pointing
 * `VITE_BOOTSTRAP_URL` at the keyed private RPC host would be inlined into the public
 * bundle. This copy runs under `bun run dev`, where Vite executes `src/` rather than
 * bundling it; both are needed, and neither error message ever echoes the path.
 */
export function bootstrapAvailability():
    | {kind: "absent"}
    | {kind: "configured"; url: string}
    | {kind: "refused"; reason: string} {
    const raw = import.meta.env["VITE_BOOTSTRAP_URL"]?.trim();
    if (!raw) return {kind: "absent"};
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return {kind: "refused", reason: "the value cannot be parsed as a URL"};
    }
    const loopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !loopback) {
        return {kind: "refused", reason: `not HTTPS (${url.hostname})`};
    }
    if (!loopback && url.hostname !== "facilitator.mapae.io") {
        // Names the host, never the whole URL — a keyed RPC URL carries its secret in the
        // path, so echoing the value here would defeat the guard that rejected it.
        return {kind: "refused", reason: `host not allowed (${url.hostname})`};
    }
    if (url.pathname !== "/" || url.search || url.hash) {
        // The value is a path-less origin by contract — the client appends /bootstrap or
        // /revoke itself, so a pathed value here used to pass the hostname check and 404
        // at runtime as a doubled path. Refuse it by name instead.
        return {kind: "refused", reason: `must be a path-less origin (${url.hostname})`};
    }
    return {kind: "configured", url: url.toString().replace(/\/$/, "")};
}

/**
 * Whether the *sponsored* revocation endpoint is reachable, and whether it is safe to name.
 *
 * A separate variable from `VITE_REVOCATION_SUBMITTER_URL` on purpose: that one names the
 * loopback single-payer submitter and its build guard refuses any non-loopback host, which
 * is exactly the protection this public endpoint must not inherit or weaken. Same
 * host-pinning shape as {@link bootstrapAvailability}, because the endpoint rides the same
 * tunnel hostname by path — and the same rule about error text: name the host, never the
 * URL, since the failure case being guarded is a keyed RPC URL whose secret is its path.
 */
export function publicSubmitterAvailability():
    | {kind: "absent"}
    | {kind: "configured"; url: string}
    | {kind: "refused"; reason: string} {
    const raw = import.meta.env["VITE_REVOCATION_SUBMITTER_PUBLIC_URL"]?.trim();
    if (!raw) return {kind: "absent"};
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return {kind: "refused", reason: "the value cannot be parsed as a URL"};
    }
    const loopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !loopback) {
        return {kind: "refused", reason: `not HTTPS (${url.hostname})`};
    }
    if (!loopback && url.hostname !== "facilitator.mapae.io") {
        return {kind: "refused", reason: `host not allowed (${url.hostname})`};
    }
    if (url.pathname !== "/" || url.search || url.hash) {
        // Same contract as bootstrapAvailability: path-less origin, client appends /revoke.
        return {kind: "refused", reason: `must be a path-less origin (${url.hostname})`};
    }
    return {kind: "configured", url: url.toString().replace(/\/$/, "")};
}

