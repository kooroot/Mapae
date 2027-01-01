import {SCENES} from "../brand/scenes";
import type {Product} from "./agent";

/** Layered ink hills leave the center of the page clear for the agent. */
export function MarketLandscape() {
    return (
        <svg className="mk-landscape" aria-hidden="true" focusable="false" viewBox="0 0 1600 360" preserveAspectRatio="xMidYMax slice">
            <defs>
                <pattern id="mk-weave" width="6" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(29)">
                    <path d="M1 0V8" stroke="currentColor" strokeWidth=".7" opacity=".55" />
                </pattern>
                <linearGradient id="mk-mist" x2="0" y2="1">
                    <stop stopColor="#c3c4b2" stopOpacity=".64" /><stop offset="1" stopColor="#e9e6d8" stopOpacity=".12" />
                </linearGradient>
                <g id="mk-pine" fill="currentColor">
                    <path d="M0 0Q4-27 1-59L-1-59Q2-28-4 0M0-15l-15-11 2-2L0-18m1-6 13-10-2-1-11 7m0-10-10-10-1 2 11 11" />
                    <path d="M-12-51q-1-8 7-8 4-14 11-3 10 3 6 10Zm-10 13q0-9 8-9 5-7 11-1l1 8Zm20-3q0-5 6-6 5-8 11-2 8 1 7 7Zm-5 15-21 1q-3-8 7-9 3-7 12-1Zm13-4q-2-7 6-8 7-4 10 1 7-2 8 5Z" />
                </g>
            </defs>
            <circle cx="1316" cy="97" r="43" fill="#c24134" />
            <g stroke="#f7f4ec" fill="none" strokeWidth="3">
                <path d="M1251 106h93m-36 6h76m-115 8h78" />
            </g>
            <path fill="url(#mk-mist)" d="M0 83 73 96l21-8 39 25 20-8 84 51 29-9 41 26 87 26 198 48-164 89H0Zm1600-9-67 55-36-5-21 18-40-10-77 31-61-21-68 52-50-20-174 72-178 36 18 65h754Z" />
            <path fill="#dadbcc" d="M0 61 55 90l35 36 25-9 32 9 23 32 52 30 44-6 65 33 100 39-18 66H0Zm1600-31-42 21-28 28-41 21-36-5-59 29-45 44-51 23-33-4-122 54-145 57 602 51Z" />
            <path fill="#c5c9b9" d="M0 77 68 126l21 5 37 27 83 20 110 53 100 30-74 95H0Zm1600 47-32-29-48 18-71 53-49 23-64 14-138 42-173 74 575 21Z" />
            <path fill="url(#mk-weave)" d="M0 80 68 126l21 5 37 27 83 20 130 60-209-40L0 148Zm1600 41-32-26-48 18-71 53-108 42 142-23 117-28Z" />
            <path fill="#a3ad9b" d="M0 131 94 179l97 29 194 54-164 13L0 251Zm1600 17-53 8-74 38-40 8-61 33-237 47 465-19Z" />
            <path fill="#77877b" d="M0 170q96 28 126 48l100 31 85 8 59 25H0Zm1600 13-173 47-135 36-105 11 413 7Z" />
            <g color="#576b60">
                {[[19,197,1.2],[65,213,.92],[87,230,.6],[136,239,.47],[1518,219,.67],[1553,219,1.12],[1592,201,.93],[1488,225,.36]].map(([x,y,s]) =>
                    <use key={x} href="#mk-pine" transform={`translate(${x} ${y}) scale(${s})`} />)}
            </g>
            <path fill="#576b60" d="M0 179 68 207l33 20 45 11 18 13 131 25L0 297Zm1600 6-40 11-25 17-68 12-21 16-161 33 315-6Z" />
            <g fill="none" stroke="#717d72" strokeWidth="1.2" strokeLinecap="round">
                <path d="M9 303h130m-29 9h172m-67-14h41m-65 25h35m-3-43h200m890 10h220m-94 11h47m-206 4h95m-155-19h33m224 33h159m-18-20h43" opacity=".48" />
                <path d="M261 86q7-3 14 4 2-7 11-9m-68 28q8-2 14 5 4-7 14-8m9 15q6 0 9 4 2-6 9-6m931-24q6-2 10 3 4-6 11-5m-43 23q6-1 10 3 2-6 8-6" stroke="#444e47" strokeWidth="1.9" />
            </g>
        </svg>
    );
}

export type Artwork = "daily" | "whales" | "radar" | "explorer" | "wallet" | "releases" | "evidence" | "briefing" | "translate" | "summarize" | "network" | "actions" | "email" | "extract" | "account" | "receipt" | "flows" | "fees" | "coffee" | "bread" | "design" | "api" | "ticket";

export function productArtwork({shop, item}: Product): Artwork {
    if (shop.kind === "external") return "api";
    if (shop.slug === "demo-cafe" && item.key === "americano") return "coffee";
    if (shop.slug === "demo-cafe" && item.key === "croissant") return "bread";
    if (shop.slug === "demo-studio" && item.key === "logo") return "design";
    return "ticket";
}

// Choose by the product contract, never by a shop-supplied URL.
const serviceObjects = {
    daily: SCENES.daily, whales: SCENES.whales, radar: SCENES.radar,
    explorer: SCENES.explorer, wallet: SCENES.openWallet, releases: SCENES.releases,
    evidence: SCENES.evidence, briefing: SCENES.briefing, translate: SCENES.translate,
    summarize: SCENES.summarize, network: SCENES.network, actions: SCENES.actions,
    email: SCENES.email, extract: SCENES.extract, account: SCENES.chest,
    receipt: SCENES.request, flows: SCENES.flows, fees: SCENES.fees,
    coffee: SCENES.coffee, bread: SCENES.bread, design: SCENES.design,
    api: SCENES.api, ticket: SCENES.ticket,
} satisfies Record<Artwork, typeof SCENES[keyof typeof SCENES]>;

export function ServiceArt({kind}: {kind: Artwork}) {
    return <img className="mk-service-art" {...serviceObjects[kind]} alt="" decoding="async" loading="lazy" />;
}
