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

const paper = "#fffbef", ink = "#2b2925", red = "#cc4939";
const illustrations = {
    whales: <g>
        <circle cx="72" cy="27" r="15" fill={red} stroke="none"/>
        <path d="M13 49Q26 34 52 44T87 44Q83 26 96 20L97 34Q108 27 114 31Q104 38 101 49Q94 75 49 74Q16 71 13 49Z" fill={paper}/>
        <path d="M15 55Q28 66 48 57M56 56Q66 61 59 70M39 29Q38 13 24 17M44 29Q48 16 57 21"/>
        <circle cx="29" cy="49" r="2.1" fill={ink}/>
        <path d="M6 72q9-7 18 0t18 0 18 0 18 0 18 0 18 0M20 82h22m30 0h22" strokeWidth="2"/>
    </g>,
    radar: <g>
        <circle cx="58" cy="48" r="38" fill={paper}/>
        <circle cx="58" cy="48" r="25" strokeWidth="1.4"/>
        <circle cx="58" cy="48" r="12" strokeWidth="1.4"/>
        <path d="M58 48V10A38 38 0 0 1 89 26Z" fill={red} stroke="none"/>
        <path d="M58 48 96 21M58 4v12m0 64v12M14 48h12m64 0h12"/>
        <circle cx="40" cy="59" r="4" fill={red}/><circle cx="77" cy="64" r="5" fill={red}/><circle cx="58" cy="48" r="3" fill={ink}/>
    </g>,
    explorer: <g>
        <circle cx="79" cy="31" r="19" fill={red} stroke="none"/>
        <path d="M23 49h74v28H23z" fill={paper}/>
        <path d="M26 41Q45 41 54 21H66Q75 41 94 41L111 36Q101 52 89 52H31Q19 52 9 36Z" fill={paper}/>
        <path d="M30 52v25m60 0V52M37 41l9-7m37 7-9-7M17 78h86m-93 6h100M52 21h16"/>
        <path d="M47 77V64a13 13 0 0 1 26 0v13z" fill={red}/><path d="M60 52v25"/>
    </g>,
    wallet: <g>
        <path d="M19 38 72 9l19 30M32 35 87 18l10 29" fill={paper}/>
        <rect x="17" y="33" width="83" height="46" rx="9" fill={paper}/>
        <path d="M101 46H79a10 10 0 0 0 0 20h22q5 0 5-5V51q0-5-5-5Z" fill={red}/>
        <circle cx="80" cy="56" r="3.5" fill={paper}/>
        <path d="m27 61 9-11 10 6 11-12m-8 0h8v8M28 68h28"/>
    </g>,
    releases: <g>
        <path d="M26 40h21L88 18v56L47 55H26z" fill={paper}/>
        <path d="M45 40v15m42-37h4v56h-4M98 36l9-6m-8 16h12m-13 10 9 6"/>
        <path d="m32 55 8 25h12l-9-25Zm-7-17v20h-5a8 8 0 0 1 0-20Z" fill={red}/>
        <path d="M58 40 76 31" strokeWidth="3"/>
    </g>,
    evidence: <g>
        <path d="M16 24q18-9 44 4 20-12 44-4v53q-23-8-44 4-24-12-44-4Z" fill={paper}/>
        <path d="M60 28v53M25 35q12-4 25 1m-25 9q12-4 25 1m-25 9q12-4 25 1m-25 9q12-4 25 1"/>
        <path d="M34 20v12l5-3 5 4V21" fill={red}/>
        <path d="m88 54 19 19" strokeWidth="7"/><circle cx="78" cy="42" r="18" fill={paper}/>
        <path d="m69 42 6 6 11-13" stroke={red} strokeWidth="4"/>
    </g>,
    daily: <g>
        <circle cx="80" cy="31" r="23" fill={red} stroke="none" />
        <path d="M4 75h112M12 59h24m54-13h23M5 32h21" stroke={ink} strokeWidth="2" />
        <path d="M32 49h56v26H32z" fill={paper} />
        <path d="M23 53h74v6H23z" fill={ink} />
        <path d="M14 47q22 7 46-21 24 28 46 21l-8 7q-38 7-76 0z" fill={paper} />
        <path d="M14 47q22 7 46-21 24 28 46 21M60 26v-5" strokeWidth="4" />
        <path d="M34 50l-4 5m15-10-3 11m11-16-1 16m8-21v21m7-16 1 16m8-11 3 11m7-6 4 5" strokeWidth="1.8" />
        <path d="M48 75V62h24v13z" fill={ink} />
        <path d="M17 82h86M25 75h70v7H25z" fill={paper} />
    </g>,
    briefing: <g transform="rotate(-7 60 48)">
        <rect x="11" y="17" width="91" height="65" rx="5" fill={ink}/>
        <rect x="17" y="11" width="91" height="65" rx="5" fill={paper}/>
        <path d="M26 24h31m8 0h32M26 35h71M26 63h11m7 0h12" strokeWidth="3"/>
        <path d="m26 52 12-8 7 6 11-9" stroke={red} strokeWidth="4"/>
        <circle cx="85" cy="58" r="22" fill={red}/>
        <path d="M85 42v32M69 58h32M71 50h28M71 66h28" stroke={paper} strokeWidth="1.6"/>
        <ellipse cx="85" cy="58" rx="9" ry="17" stroke={paper} strokeWidth="1.6"/>
    </g>,
    translate: <>
        <g transform="rotate(-10 46 42)">
            <path fill={paper} d="M19 15h54q6 0 6 6v37q0 6-6 6H41L27 76V64h-8q-6 0-6-6V21q0-6 6-6Z" />
            <path d="M30 30h24m-12-6v6m15 0v22m0-11h7m-29 8v7h19" strokeWidth="3" />
            <ellipse cx="42" cy="40" rx="8" ry="6" strokeWidth="3" />
        </g>
        <g transform="rotate(8 82 59)">
            <path fill={red} d="M61 39h42q6 0 6 6v29q0 5-6 5h-4v10L86 79H61q-6 0-6-5V45q0-6 6-6Z" />
            <path d="m72 70 10-22 10 22m-16-8h12" stroke={paper} strokeWidth="3.25" />
        </g>
    </>,
    summarize: <>
        <g transform="rotate(-12 58 51)"><rect x="26" y="14" width="55" height="68" rx="3" fill="#d3b570" /></g>
        <g transform="rotate(5 58 51)">
            <path fill={paper} d="M37 11h39l13 13v60H37Z" />
            <path d="M76 11v13h13M48 38h30m-30 9h22m-22 9h29m-29 9h15" />
            <path d="M47 29h17" stroke={red} strokeWidth="4" />
        </g>
        <g transform="rotate(33 87 53)">
            <path fill={red} d="M83 21h10v48L88 81l-5-12Z" /><path fill={paper} d="m83 69 5 12 5-12Zm0-46v8h10v-8Z" />
        </g>
    </>,
    network: <>
        <path d="M59 24v27m-25 15h52" strokeDasharray="3 4" />
        {[[60,8],[35,43],[84,43]].map(([x,y],i) => <g key={i} transform={`translate(${x} ${y})`}>
            <path d="M-20 11 0 0l20 11v21L0 43l-20-11Z" fill={i === 0 ? red : paper} />
            <path d="M0 22l20-11v21L0 43Z" fill={ink} fillOpacity=".25" />
            <path d="M-20 11 0 22l20-11M0 22v21" />
        </g>)}
    </>,
    actions: <g transform="rotate(7 60 48)">
        <rect x="30" y="12" width="60" height="74" rx="6" fill={paper}/><rect x="45" y="7" width="30" height="14" rx="4" fill={ink}/>
        {[34,50,66].map(y => <g key={y}><path d={`M41 ${y}l4 4 7-9`} stroke={red} strokeWidth="3"/><path d={`M60 ${y}h19`}/></g>)}
    </g>,
    email: <g transform="rotate(-7 60 48)">
        <path d="M18 35 60 9l42 26v44H18Z" fill={ink}/><path d="M32 53V17h56v42" fill={paper}/>
        <path d="M45 30h30m-30 9h17"/><path d="M18 35l42 28 42-28v44H18Z" fill={paper}/>
        <path d="m18 79 30-23m54 23L72 56"/><circle cx="60" cy="60" r="9" fill={red}/>
    </g>,
    extract: <>
        <path d="M25 13h47l12 12v58H25Z" fill={paper}/><path d="M72 13v12h12M37 31h22M37 44h35M37 57h27M37 70h15"/>
        <path d="M82 62l17 17" strokeWidth="9"/><circle cx="72" cy="51" r="19" fill={paper} strokeWidth="4"/>
        <path d="M62 46h19m-19 9h13" stroke={red} strokeWidth="4"/>
    </>,
    account: <g transform="rotate(-7 60 48)">
        <path fill={ink} d="M19 29l70-13v51H19Z"/><path d="M30 34 68 8l18 27" fill={red}/>
        <rect x="18" y="31" width="80" height="47" rx="8" fill={paper}/>
        <rect x="70" y="45" width="33" height="20" rx="6" fill={red}/><circle cx="82" cy="55" r="3" fill={ink}/>
    </g>,
    receipt: <g transform="rotate(9 60 48)">
        <path d="M30 10h60v75l-10-7-10 7-10-7-10 7-10-7-10 7Z" fill={paper}/>
        <path d="M42 24h35M42 34h20m-20 10h15m-15 17h13" strokeWidth="3"/>
        <circle cx="78" cy="58" r="18" fill={red}/><path d="m69 57 6 7 12-13" stroke={paper} strokeWidth="4"/>
    </g>,
    flows: <>
        <path d="M12 77h96"/>{[26,40,60].map((h,i)=><rect key={h} x={24+i*27} y={76-h} width="18" height={h} fill={i===1?ink:paper}/>)}
        <path d="m17 42 17-19 12 5L66 8m-12 1 13-2-1 12" stroke={red} strokeWidth="4"/>
    </>,
    fees: <>
        <path d="M17 69a43 43 0 1 1 86 0Z" fill={paper}/><path d="M27 55a34 34 0 0 1 66 0" strokeWidth="6" strokeDasharray="5 8"/>
        <path d="m54 63 28-30-17 35Z" fill={red}/><circle cx="60" cy="65" r="8" fill={red}/><path d="M33 80h54"/>
    </>,
    coffee: <>
        <ellipse cx="60" cy="73" rx="45" ry="10" fill={paper} />
        <path fill={paper} fillRule="evenodd" d="M82 34c35-13 28 28-5 27l2-7c23 0 25-21 4-13Z" />
        <path fill={paper} d="M25 34c2 34 14 41 31 41s28-8 31-41" />
        <ellipse cx="56" cy="34" rx="31" ry="10" fill={paper} /><ellipse cx="56" cy="36" rx="25" ry="7" fill="#765039" />
        <path d="M34 46q5 18 14 20" stroke={red} strokeWidth="4" />
        <path d="M51 25q-5-4 0-9t0-9m10 16q-4-4 0-8t0-9" />
    </>,
    bread: <>
        <path d="M15 72Q7 39 34 28 62 6 87 30 110 46 106 71l-14 5-20-22-22-3-21 25Z" fill="#eabd78" />
        <path d="M12 63q-2-22 13-28 10 1 17 23l-11 9q-6-6-19-4Zm96 0q2-22-13-28-10 1-17 23l11 9q6-6 19-4Z" fill="#f4cd88" />
        <path d="M24 35q9-14 22-11l10 29q-9 1-14 7Zm72 0q-9-14-22-11L64 53q9 1 14 7Z" fill="#e6a854" />
        <path fill="#f6ce8b" d="M40 23q20-13 40 0l-7 31q-13-5-26 0Z" />
        <path d="M51 27q9-5 18-1M31 36l9 12m48-12-9 12" stroke={paper} strokeWidth="3" />
    </>,
    design: <>
        <path d="M21 73C21 4 99 4 99 73M22 21h76" />
        {[[21,73],[99,73],[22,21],[98,21],[60,21]].map(([x,y],i) => <rect key={i} x={x!-4} y={y!-4} width="8" height="8" fill={paper} />)}
        <path d="M60 30 40 58l9 15h22l9-15Z" fill={paper} /><path d="M60 30v23" />
        <circle cx="60" cy="56" r="4" fill={red} /><path d="M46 73h28v12H46Z" fill={red} />
    </>,
    api: <>
        <rect x="17" y="16" width="86" height="64" rx="6" fill={paper} />
        <path d="M17 31h86m-77-8h2m6 0h2m6 0h2m0 23-11 10 11 10m30 0 11-10-11-10" strokeWidth="3" />
        <path d="M65 40 54 70" stroke={red} strokeWidth="4" />
    </>,
    ticket: <g transform="rotate(-15 60 48)">
        <path fill={paper} d="M16 23h88v16a9 9 0 0 0 0 18v16H16V57a9 9 0 0 0 0-18Z" />
        <path d="M78 24v48" strokeDasharray="4 5" />
        <path fill={red} d="m47 33 5 10 11 2-8 8 2 10-10-5-10 5 2-10-8-8 11-2Z" />
    </g>,
};

export function ServiceArt({kind}: {kind: Artwork}) {
    return <svg aria-hidden="true" focusable="false" className="mk-service-art" viewBox="0 0 120 96" fill="none" stroke={ink} strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
        {illustrations[kind]}
    </svg>;
}
