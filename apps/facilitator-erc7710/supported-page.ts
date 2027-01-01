import type {Context} from "hono";
import {accepts} from "hono/accepts";
import {html, raw} from "hono/html";
import {GIWA_SEPOLIA_CAIP2, explorerAddressUrl, type Erc7710SupportedPayload} from "@mapae/shared";
import type {FrameworkHealthError} from "./guards.js";

/** The public /health body; the page reads the same object the JSON route returns. */
export interface HealthReport {
    ok: boolean;
    database: boolean;
    acceptingPayments: boolean;
    frameworkError: FrameworkHealthError | null;
    relayerFunded: boolean | null;
}

interface Check {
    name: string;
    detail: string;
    up: boolean;
    state: string;
}

const FRAMEWORK_STATE: Record<FrameworkHealthError, string> = {
    framework_paused: "Paused",
    owner_mismatch: "Owner changed",
    rpc_unreachable: "Chain unreachable",
    verification_failed: "Check failed",
};

export function healthChecks(health: HealthReport): Check[] {
    return [
        {
            name: "Settlement contracts",
            detail: "The DelegationManager on GIWA Sepolia is unpaused and held by the expected owner.",
            up: health.frameworkError === null,
            state: health.frameworkError === null ? "Operational" : FRAMEWORK_STATE[health.frameworkError],
        },
        {
            name: "Settlement journal",
            detail: "Each settlement is written down before it is broadcast.",
            up: health.database,
            state: health.database ? "Operational" : "Unavailable",
        },
        {
            name: "Gas relayer",
            detail: "The signer that pays gas, so the payer never has to.",
            up: health.relayerFunded === true,
            state: health.relayerFunded === null ? "Balance unknown" : health.relayerFunded ? "Operational" : "Out of gas",
        },
        {
            name: "Daily gas budget",
            detail: "Sponsored gas is capped per day; payments stop when it is spent.",
            up: health.acceptingPayments,
            state: health.acceptingPayments ? "Operational" : "Spent for today",
        },
    ];
}

/**
 * Only a caller that names text/html gets the page. Every x402 client sends no Accept,
 * a wildcard, or application/json, and all three resolve to the JSON document.
 */
export function wantsPage(c: Context): boolean {
    return accepts(c, {header: "Accept", supports: ["application/json", "text/html"], default: "application/json"}) === "text/html";
}

const REFRESH_SECONDS = 30;

const ICON = (path: string) =>
    `<span class="icon" aria-hidden="true"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round">${path}</svg></span>`;
const CHECK_ICON = ICON('<path d="M5 12.5l4.5 4.5L19 7.5"/>');
const ALERT_ICON = ICON('<path d="M12 6.5v7"/><path d="M12 17.5v.01"/>');

/** The page runs no script and loads nothing but its own inline stylesheet. */
export const SUPPORTED_PAGE_CSP =
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Paper and ink from apps/web/src/styles/tokens.css, but unlike the product pages this one
// answers "is it up?" at a glance, so healthy is green and failing is red. Fonts are local stacks:
// this origin serves no font files, and a third-party font link would hand every visitor
// to that host.
const STYLE = `
:root{--paper-0:#faf7f0;--paper-1:#f2ede2;--paper-2:#e9e2d3;--hair:rgba(20,17,13,.1);--hair-strong:rgba(20,17,13,.22);
--ink:#14110d;--ink-2:#4a443a;--ink-3:#6e6658;--red:#c0272d;--red-ink:#9e1b20;--obsidian:#0e0c0a;--on-obsidian:#ede7da;
--on-obsidian-dim:#9c9284;--red-on-dark:#e8635e;
--green:#1e7a43;--green-ink:#17633a;--green-wash:#e3efe4;--red-wash:#f6e1df;
--display:var(--sans);
--sans:"Pretendard Variable",Pretendard,system-ui,-apple-system,"Apple SD Gothic Neo",sans-serif;
--mono:"IBM Plex Mono",ui-monospace,"SF Mono",Menlo,monospace}
*{box-sizing:border-box}
html{background:var(--paper-1);color:var(--ink);font:16px/1.55 var(--sans);-webkit-text-size-adjust:100%}
body{margin:0}
main{max-width:46rem;margin:0 auto;padding:1.5rem 1.25rem 4rem}
a{color:inherit;text-decoration-color:var(--hair-strong);text-underline-offset:.2em}
a:hover{text-decoration-color:currentColor}
a:focus-visible,summary:focus-visible{outline:2px solid var(--ink);outline-offset:3px;border-radius:2px}
header{display:flex;justify-content:space-between;align-items:center;gap:0 1rem;flex-wrap:wrap;padding-bottom:.75rem;border-bottom:1px solid var(--hair-strong)}
.mark{font:600 1.375rem/1 var(--display);letter-spacing:-.01em;text-decoration:none}
.mark span{color:var(--ink-3);font-weight:400}
nav{display:flex;gap:1.25rem;font-size:.875rem;color:var(--ink-2)}
header a{display:inline-flex;align-items:center;min-height:44px;gap:6px}
.verdict{display:flex;gap:1rem;align-items:center;margin:2rem 0 2.5rem;padding:1.5rem;background:var(--green-wash);color:var(--green-ink);border:1px solid #1e7a4333;border-radius:18px}
.verdict.down{background:var(--red-wash);color:var(--red-ink);border-color:#9e1b2033}
.verdict .icon{flex:none;width:3rem;height:3rem;border-radius:50%;background:var(--green-ink);color:#fff;display:grid;place-items:center}
.verdict.down .icon{background:var(--red-ink)}
.verdict h1{margin:0 0 .35rem;font:650 2rem/1.18 var(--display);letter-spacing:-.03em}
.verdict p{margin:0;color:var(--ink-2);max-width:36rem}
h2{margin:0 0 .75rem;font:600 1.125rem/1.3 var(--display)}
section+section{margin-top:3rem}
.checks{border-radius:18px;overflow:hidden;list-style:none;margin:0;padding:0;border:1px solid var(--hair);background:var(--paper-0)}
.checks li{display:grid;grid-template-columns:1fr auto;gap:.25rem 1.5rem;padding:1rem 1.25rem}
.checks li+li{border-top:1px solid var(--hair)}
.checks li.down{background:var(--red-wash)}
.checks b{font-weight:600}
.checks .detail{grid-column:1;color:var(--ink-3);font-size:.875rem}
.checks .state{grid-row:1;grid-column:2;display:inline-flex;align-items:center;gap:.45rem;font-size:.9375rem;font-weight:600;color:var(--green-ink);white-space:nowrap}
.checks .state::before{content:"";width:.625rem;height:.625rem;border-radius:50%;background:var(--green);box-shadow:0 0 0 3px var(--green-wash)}
.checks li.down .state{color:var(--red-ink)}
.checks li.down .state::before{background:var(--red);box-shadow:0 0 0 3px #fff}
dl{margin:0;display:grid;grid-template-columns:11rem 1fr;border-top:1px solid var(--hair-strong)}
dt,dd{margin:0;padding:.75rem 0;border-bottom:1px solid var(--hair)}
dt{color:var(--ink-3);font-size:.9375rem}
dd{min-width:0}
.addr{display:inline-block;max-width:100%;min-height:44px;align-content:center;font:.875rem/1.5 var(--mono);overflow-wrap:anywhere}
.note{margin:.25rem 0 0;color:var(--ink-3);font-size:.875rem}
details{margin-top:1.5rem}
summary{min-height:44px;align-content:center;cursor:pointer;color:var(--ink-2);font-size:.9375rem}
pre{margin:.75rem 0 0;padding:1rem 1.25rem;background:var(--paper-2);font:.8125rem/1.6 var(--mono);overflow-x:auto}
code{font-family:var(--mono);font-size:.875em}
footer{margin-top:3.5rem;padding-top:1.25rem;border-top:1px solid var(--hair-strong);color:var(--ink-3);font-size:.875rem}
@media (max-width:560px){
.verdict{padding:1rem;align-items:flex-start;gap:12px;margin-block:1.5rem}.verdict h1{font-size:1.4rem}.verdict .icon{width:2.5rem;height:2.5rem}
dl{grid-template-columns:1fr}dt{padding-bottom:0;border-bottom:0}
.checks li{grid-template-columns:1fr}.checks .state{grid-row:auto;grid-column:1}}
`;

/**
 * The browser view of /supported. A client asking for JSON still gets the x402 document
 * byte for byte; this page renders that same document beside the live /health checks.
 */
export function renderSupportedPage(params: {
    supported: Erc7710SupportedPayload;
    health: HealthReport;
    checkedAt: Date;
}) {
    const {supported, health, checkedAt} = params;
    const kind = supported.kinds[0]!;
    const checks = healthChecks(health);
    const failing = checks.filter((check) => !check.up).length;
    const signers = supported.signers[GIWA_SEPOLIA_CAIP2] ?? [];
    const manager = kind.extra.delegationManager;
    const checked = `${checkedAt.toISOString().slice(0, 19).replace("T", " ")} UTC`;
    const address = (value: string) =>
        html`<a class="addr" href="${explorerAddressUrl(value)}" rel="noopener">${value}</a>`;

    return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="${REFRESH_SECONDS}">
<title>${health.ok ? "Operational" : "Degraded"} — Mapae facilitator</title>
<meta name="description" content="Live status and supported payment kinds of the Mapae x402 facilitator on GIWA Sepolia.">
<style>${raw(STYLE)}</style>
</head>
<body>
<main>
<header>
<a class="mark" href="https://mapae.io">Mapae <span>facilitator</span></a>
<nav><a href="https://docs.mapae.io">Docs</a><a href="/health">Health JSON</a><a href="https://github.com/kooroot/Mapae">GitHub</a></nav>
</header>

<div class="verdict${health.ok ? "" : " down"}" role="status">
${raw(health.ok ? CHECK_ICON : ALERT_ICON)}
<div>
<h1>${health.ok ? "Settling payments." : "Not settling payments."}</h1>
<p>${health.ok
        ? "All four checks pass. An agent can pay through this facilitator now, within its delegated limit, without holding gas."
        : `${failing} of 4 checks failing. New payments may be refused until ${failing === 1 ? "it clears" : "they clear"}.`}</p>
</div>
</div>

<section aria-labelledby="checks">
<h2 id="checks">Checks</h2>
<ul class="checks">
${checks.map((check) => html`<li class="${check.up ? "up" : "down"}"><b>${check.name}</b><span class="state">${check.state}</span><span class="detail">${check.detail}</span></li>`)}
</ul>
</section>

<section aria-labelledby="supported">
<h2 id="supported">What it settles</h2>
<dl>
<dt>Protocol</dt><dd>x402 v${kind.x402Version}, <code>${kind.scheme}</code> scheme</dd>
<dt>Network</dt><dd>GIWA Sepolia <code>${kind.network}</code></dd>
<dt>Transfer method</dt><dd>ERC-7710 delegation (<code>${kind.extra.assetTransferMethod}</code>), paid ${kind.extra.paymentFlow}</dd>
<dt>Signer</dt><dd>${signers.map((signer) => address(signer))}<p class="note">Pays the gas and submits each settlement.</p></dd>
${manager ? html`<dt>DelegationManager</dt><dd>${address(manager)}<p class="note">Enforces the payer's spending caveats on chain.</p></dd>` : ""}
</dl>
<details>
<summary>Show the JSON clients receive</summary>
<pre>${JSON.stringify(supported, null, 2)}</pre>
</details>
<p class="note">Clients get this document as JSON. Request it with <code>Accept: application/json</code>, or with no Accept header.</p>
</section>

<footer>Checked ${checked}. This page reloads every ${REFRESH_SECONDS} seconds.</footer>
</main>
</body>
</html>`;
}
