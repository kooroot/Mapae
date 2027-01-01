import "../styles/display-fonts.css";
import "../styles/landing.css";
import "../styles/hero.css";
import "../styles/home.css";
import {MOCK_USDC} from "@mapae/shared";
import {ArrowRightIcon, ArrowUpRightIcon, CheckIcon, CloseIcon, LimitsIcon, PlayIcon} from "../brand/icons";
import {useEffect} from "react";
import {Footer, Nav} from "../components/Shell";
import {Reveal} from "../components/Reveal";
import {trackEngagement} from "../arcade/engagement/client";
import {Dial} from "./Dial";
import {ArcadeInvitation} from "./ArcadeInvitation";
import {SCENES} from "../brand/scenes";
import {
    appUrl,
    docsUrl,
    explorerTxUrl,
    faucetUrl,
    refusalsFor,
    sellerGuideUrl,
    settlements,
} from "../lib/config";
import {short} from "../lib/dial";
import {localizePath, localizeUrl, type Locale} from "../lib/i18n";
import {useLocale} from "../lib/locale";

const COPY: Record<
    Locale,
    {
        hero: {
            kicker: string;
            metaLead: string;
            metaTail: string;
            titleLine1: string;
            titleLine2: string;
            sub: string;
            openStudio: string;
            sellerGuide: string;
        };
        play: {
            kicker: string;
            title: string;
            body: string;
            play: string;
            faucet: string;
        };
        authority: {
            titleA: string;
            titleB: string;
            titleC: string;
            withoutTitle: string;
            without1: string;
            without2: string;
            without3: string;
            withTitle: string;
            with1: string;
            with2: string;
            with3: string;
        };
        mandate: {
            titleLine1: string;
            titleLine2: string;
            body: string;
        };
        flow: {
            titleLine1: string;
            titleLine2: string;
        };
        security: {
            titleLine1: string;
            titleLine2: string;
            body: string;
            docsLink: string;
        };
        evidence: {
            title: string;
            body: string;
            testnetNote: string;
        };
        railAria: string;
        finalCall: {
            kicker: string;
            titleLine1: string;
            titleLine2: string;
            body: string;
            openStudio: string;
            techDocs: string;
        };
    }
> = {
    en: {
        hero: {
            kicker: "AGENT PAYMENTS ON GIWA · TESTNET",
            metaLead: "MAPAE · GIWA",
            metaTail: "LIMIT THE AUTHORITY · LET THE AGENT ACT",
            titleLine1: "Accept x402 on GIWA in one line.",
            titleLine2: "Agents pay only within your limits.",
            sub: `Add agent payments with one line of Hono middleware. Try it with ${MOCK_USDC.symbol} on GIWA Sepolia — test tokens, not real money.`,
            openStudio: "Set a limit",
            sellerGuide: "Seller guide",
        },
        play: {
            kicker: "MAPAE ARCADE · FREE",
            title: "Play a round first. No wallet needed.",
            body: "Race, haggle and stamp right in the browser. When you want a guardian of your own, get free test tokens from the faucet.",
            play: "Play free",
            faucet: "Get test tokens",
        },
        authority: {
            titleA: "What an agent needs",
            titleB: "is not the whole wallet,",
            titleC: "but economic authority scoped to its purpose.",
            withoutTitle: "Hand over the key and trust",
            without1: "Access to the whole wallet",
            without2: "A backend promises the limit",
            without3: "Problems found after the fact",
            withTitle: "Set the boundaries and delegate",
            with1: "Delegate only the scope needed",
            with2: "The chain enforces every payment",
            with3: "Revoke the grant at any time",
        },
        mandate: {
            titleLine1: "The owner sets the boundaries.",
            titleLine2: "The chain enforces them.",
            body: "Choose the asset, recipient, spending limit and expiry for each agent.",
        },
        flow: {
            titleLine1: "Payments flow automatically,",
            titleLine2: "but the authority check is never skipped.",
        },
        security: {
            titleLine1: "Safety shows not in the payments that succeed,",
            titleLine2: "but in the payments that can be refused.",
            body: "What will execute is simulated as-is before settlement. A payment outside the granted scope is never broadcast — no funds move, no gas is wasted.",
            docsLink: "See the trust boundaries in the technical docs",
        },
        evidence: {
            title: "Before the explanation, a record you can verify.",
            body: "View settled testnet payments in the GIWA explorer.",
            testnetNote:
                "Test tokens only. Real-value payments are not available.",
        },
        railAria: "Mapae protocol foundation",
        finalCall: {
            kicker: "PASS · PAY · PROCEED",
            titleLine1: "Set the boundaries.",
            titleLine2: "The agent moves within them.",
            body: "Start autonomous payments without handing over your wallet.",
            openStudio: "Open Studio",
            techDocs: "Technical docs",
        },
    },
    ko: {
        hero: {
            kicker: "GIWA 에이전트 결제 · 테스트넷",
            metaLead: "마패 · GIWA",
            metaTail: "권한은 좁게 · 행동은 에이전트에게",
            titleLine1: "GIWA에서 x402를 한 줄로 받으세요.",
            titleLine2: "에이전트는 정한 한도 안에서만 결제합니다.",
            sub: `Hono 미들웨어 한 줄로 에이전트 결제를 시작하세요. GIWA Sepolia의 ${MOCK_USDC.symbol} 테스트 토큰을 사용합니다.`,
            openStudio: "한도 설정하기",
            sellerGuide: "셀러 가이드",
        },
        play: {
            kicker: "마패 아케이드 · 무료",
            title: "지갑 없이 한 판 먼저 해 보세요.",
            body: "경주·흥정·도장찍기를 브라우저에서 바로 즐겨요. 나만의 전령이 갖고 싶어지면 faucet에서 무료 테스트 토큰을 받으세요.",
            play: "무료로 한 판",
            faucet: "테스트 토큰 받기",
        },
        authority: {
            titleA: "에이전트에게 필요한 건",
            titleB: "지갑 전체가 아니라,",
            titleC: "목적에 맞는 경제적 권한입니다.",
            withoutTitle: "키를 건네고 믿는다",
            without1: "지갑 전체에 접근",
            without2: "백엔드가 한도를 약속",
            without3: "문제가 생긴 뒤 발견",
            withTitle: "경계를 정하고 맡긴다",
            with1: "필요한 범위만 위임",
            with2: "체인이 매 결제를 강제",
            with3: "언제든 권한을 회수",
        },
        mandate: {
            titleLine1: "소유자가 정하고,",
            titleLine2: "체인이 지킵니다.",
            body: "에이전트마다 자산·수취인·한도·유효 기간을 정하세요.",
        },
        flow: {
            titleLine1: "결제는 자동으로 흐르지만,",
            titleLine2: "권한 검사는 생략되지 않습니다.",
        },
        security: {
            titleLine1: "안전성은 성공한 결제가 아니라,",
            titleLine2: "거절할 수 있는 결제에서 드러납니다.",
            body: "정산 전에 실행될 내용을 그대로 시뮬레이션합니다. 권한 범위를 벗어나면 브로드캐스트하지 않으므로 자금 이동과 불필요한 가스 지출이 없습니다.",
            docsLink: "기술 문서에서 신뢰 경계 보기",
        },
        evidence: {
            title: "설명보다 먼저, 확인할 수 있는 기록.",
            body: "GIWA 탐색기에서 실제 정산된 테스트넷 결제를 확인하세요.",
            testnetNote:
                "테스트 토큰만 사용합니다. 실제 자금 결제는 제공하지 않습니다.",
        },
        railAria: "마패의 기반 기술",
        finalCall: {
            // The brand motto stays in English in both locales, as in the footer tagline.
            kicker: "PASS · PAY · PROCEED",
            titleLine1: "경계를 정하세요.",
            titleLine2: "에이전트가 그 안에서 움직입니다.",
            body: "지갑을 넘기지 않고도 자율 결제를 시작할 수 있습니다.",
            openStudio: "Studio 열기",
            techDocs: "기술 문서",
        },
    },
};

const STANDARDS = [
    {name: "GIWA", detail: "Settlement network"},
    {name: "x402", detail: "Payment handshake"},
    {name: "ERC-7710", detail: "Delegated authority"},
    {name: "ERC-4337", detail: "Smart account"},
] as const;

type Scene = (typeof SCENES)[keyof typeof SCENES];

/*
 * Keep step order and art shared while rendering user-facing labels in each locale. Each
 * boundary is one object that says it without the text: a coin and who gets it, a stack
 * under its limit, an hourglass, a switch turned off.
 */
const BOUNDARY_SOURCE: Array<{
    index: string;
    art: Scene;
    meta: string;
    title: Record<Locale, string>;
    body: Record<Locale, string>;
}> = [
    {
        index: "01",
        art: SCENES.assetRecipient,
        meta: "ASSET · RECIPIENT",
        title: {en: "Asset & recipient", ko: "자산과 상대"},
        body: {
            en: "First narrow which asset can be sent, and to whom.",
            ko: "어떤 자산을 누구에게 보낼 수 있는지 먼저 좁힙니다.",
        },
    },
    {
        index: "02",
        art: SCENES.amountCap,
        meta: "AMOUNT · CADENCE",
        title: {en: "Amount & cadence", ko: "금액과 주기"},
        body: {
            en: "Set the cap for a single payment and for spending over a period.",
            ko: "한 번의 결제와 일정 기간 동안 쓸 수 있는 상한을 정합니다.",
        },
    },
    {
        index: "03",
        art: SCENES.timeWindow,
        meta: "START · EXPIRY",
        title: {en: "Validity window", ko: "유효 기간"},
        body: {
            en: "The chain itself checks when the grant begins and ends.",
            ko: "권한이 시작되고 끝나는 시간을 체인이 직접 확인합니다.",
        },
    },
    {
        index: "04",
        art: SCENES.ownerSwitch,
        meta: "OWNER · REVOKE",
        title: {en: "Owner control", ko: "소유자 통제"},
        body: {
            en: "When needed, revoke the grant immediately instead of waiting for expiry.",
            ko: "필요하면 만료를 기다리지 않고 권한을 즉시 회수합니다.",
        },
    },
];

function localizedBoundaries(locale: Locale) {
    return BOUNDARY_SOURCE.map(({index, art, meta, title, body}) => ({
        index,
        art,
        meta,
        title: title[locale],
        body: body[locale],
    }));
}

const BOUNDARIES = {en: localizedBoundaries("en"), ko: localizedBoundaries("ko")};

/* One errand: the agent asks, writes a one-time ticket, passes the gate, is stamped, opens the chest. */
const FLOW_SOURCE: Array<{
    art: Scene;
    title: string;
    body: Record<Locale, string>;
}> = [
    {
        art: SCENES.request,
        title: "Request",
        body: {
            en: "The agent requests a paid resource and receives the 402 payment terms.",
            ko: "에이전트가 유료 리소스를 요청하고 402 결제 조건을 받습니다.",
        },
    },
    {
        art: SCENES.ticket,
        title: "Scope",
        body: {
            en: "The agent builds a one-time permission carrying only this payment's amount and recipient.",
            ko: "해당 결제의 금액과 수취인만 담은 일회성 권한을 만듭니다.",
        },
    },
    {
        art: SCENES.gate,
        title: "Enforce",
        body: {
            en: "The chain checks that the asset, cap, period, and recipient are within the delegated scope.",
            ko: "체인이 자산·한도·기간·상대가 위임 범위 안인지 검사합니다.",
        },
    },
    {
        art: SCENES.seal,
        title: "Settle",
        body: {
            en: "Only transactions that pass are settled on GIWA by the relayer.",
            ko: "통과한 거래만 릴레이어가 GIWA에 정산합니다.",
        },
    },
    {
        art: SCENES.chest,
        title: "Proceed",
        body: {
            en: "Once the settlement receipt is confirmed, the resource opens to the agent.",
            ko: "정산 영수증이 확인되면 리소스가 에이전트에게 열립니다.",
        },
    },
];

const FLOW = {
    en: FLOW_SOURCE.map(({art, title, body}) => ({art, title, body: body.en})),
    ko: FLOW_SOURCE.map(({art, body}, index) => ({art, title: ["요청", "권한 구성", "범위 검사", "정산", "이용"][index]!, body: body.ko})),
};

export function Landing() {
    const {locale} = useLocale();
    useEffect(() => {trackEngagement({event: "landing_viewed", locale});}, []);
    return (
        <>
            <Nav />
            <main className="home mapae-inverse">
                <Hero />
                <PlayFree />
                <StandardRail />
                <Authority />
                <Mandate />
                <PaymentFlow />
                <Security />
                <Evidence />
                <FinalCall />
            </main>
            <Footer />
            <ArcadeInvitation />
        </>
    );
}

function Hero() {
    const {locale} = useLocale();
    const t = COPY[locale].hero;
    return (
        <section className="home-hero hero-action" aria-labelledby="hero-title">
            <div className="hero-action-sticky">
                <div className="home-hero-copy">
                    <span className="home-kicker">{t.kicker}</span>
                    <h1 id="hero-title">
                        {t.titleLine1}
                        <strong>{t.titleLine2}</strong>
                    </h1>
                    <p>{t.sub}</p>
                    <div className="home-actions">
                        <a href={localizeUrl(appUrl, locale)} className="mapae-action mapae-action-primary">
                            <LimitsIcon size={17} aria-hidden="true" />
                            {t.openStudio}
                        </a>
                        <a
                            className="mapae-action mapae-action-secondary"
                            href={sellerGuideUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                        >
                            {t.sellerGuide}
                            <ArrowUpRightIcon size={17} aria-hidden="true" />
                        </a>
                    </div>
                </div>
                <div className="home-hero-meta" aria-hidden="true">
                    <span>{t.metaLead}</span>
                    <span>{t.metaTail}</span>
                </div>
                <Dial />
            </div>
        </section>
    );
}

/*
 * The in-flow way into the arcade. The floating invitation docks to a tab on
 * narrow screens, so the page itself has to offer the free round. The faucet
 * keeps the referrer it reads, so this link carries no `noreferrer`.
 */
function PlayFree() {
    const {locale} = useLocale();
    const t = COPY[locale].play;
    return (
        <section className="home-play" aria-labelledby="home-play-title">
            <div className="home-wrap home-play-grid">
                <img {...SCENES.arcade} alt="" loading="lazy" decoding="async" />
                <div className="home-play-copy">
                    <span className="home-kicker">{t.kicker}</span>
                    <h2 id="home-play-title">{t.title}</h2>
                    <p>{t.body}</p>
                </div>
                <div className="home-actions home-play-actions">
                    <a href={localizePath("/arcade", locale)} className="mapae-action mapae-action-primary">
                        <PlayIcon size={17} aria-hidden="true" />
                        {t.play}
                    </a>
                    <a
                        className="mapae-action mapae-action-secondary"
                        href={localizeUrl(`${faucetUrl}?ref=landing`, locale)}
                        target="_blank"
                        rel="noopener"
                    >
                        {t.faucet}
                        <ArrowUpRightIcon size={17} aria-hidden="true" />
                    </a>
                </div>
            </div>
        </section>
    );
}

function StandardRail() {
    const {locale} = useLocale();
    const details = locale === "ko" ? ["정산 네트워크", "결제 통신", "위임 권한", "스마트 계정"] : STANDARDS.map(item => item.detail);
    return (
        <section className="home-standard-rail" aria-label={COPY[locale].railAria}>
            <div className="home-wrap home-standard-grid">
                <p>{locale === "ko" ? "기반 기술" : "BUILT ON OPEN RAILS"}</p>
                {STANDARDS.map((standard, index) => (
                    <div key={standard.name}>
                        <strong>{standard.name}</strong>
                        <span>{details[index]}</span>
                    </div>
                ))}
            </div>
        </section>
    );
}

function Authority() {
    const {locale} = useLocale();
    const t = COPY[locale].authority;
    return (
        <section className="home-section" id="authority">
            <div className="home-wrap">
                <Reveal className="home-section-head">
                    <span className="home-kicker">{locale === "ko" ? "내가 정하는 결제 권한" : "THE CONTROL LAYER"}</span>
                    <h2>
                        <span>{t.titleA}</span>
                        <span>{t.titleB}</span>
                        <strong>{t.titleC}</strong>
                    </h2>
                </Reveal>
                <div className="home-contrast">
                    <Reveal className="home-contrast-panel home-contrast-before">
                        <img {...SCENES.openWallet} alt="" loading="lazy" decoding="async" />
                        <span className="home-panel-index">{locale === "ko" ? "직접 키를 맡기면" : "WITHOUT MAPAE"}</span>
                        <h3>{t.withoutTitle}</h3>
                        <ul>
                            <li><CloseIcon size={17} aria-hidden="true" />{t.without1}</li>
                            <li><CloseIcon size={17} aria-hidden="true" />{t.without2}</li>
                            <li><CloseIcon size={17} aria-hidden="true" />{t.without3}</li>
                        </ul>
                    </Reveal>
                    <Reveal className="home-contrast-divider" delay={80}>
                        <ArrowRightIcon size={22} aria-hidden="true" />
                    </Reveal>
                    <Reveal className="home-contrast-panel home-contrast-after" delay={120}>
                        <img {...SCENES.insideBounds} alt="" loading="lazy" decoding="async" />
                        <span className="home-panel-index">{locale === "ko" ? "마패로 범위를 정하면" : "WITH MAPAE"}</span>
                        <h3>{t.withTitle}</h3>
                        <ul>
                            <li><CheckIcon size={17} aria-hidden="true" />{t.with1}</li>
                            <li><CheckIcon size={17} aria-hidden="true" />{t.with2}</li>
                            <li><CheckIcon size={17} aria-hidden="true" />{t.with3}</li>
                        </ul>
                    </Reveal>
                </div>
            </div>
        </section>
    );
}

function Mandate() {
    const {locale} = useLocale();
    const t = COPY[locale].mandate;
    return (
        <section className="home-section" id="boundaries">
            <div className="home-wrap">
                <Reveal className="home-section-head home-section-head-split">
                    <div>
                        <span className="home-kicker">{locale === "ko" ? "권한 하나, 네 가지 경계" : "ONE MANDATE · FOUR BOUNDARIES"}</span>
                        <h2>
                            {t.titleLine1}
                            <strong>{t.titleLine2}</strong>
                        </h2>
                    </div>
                    <p>{t.body}</p>
                </Reveal>

                <div className="home-boundary-grid">
                    <div className="home-boundary-core" aria-hidden="true">
                        <span className="home-core-orbit" />
                        <span className="home-core-orbit home-core-orbit-outer" />
                        <img {...SCENES.pass} alt="" loading="lazy" decoding="async" />
                        <small>{locale === "ko" ? "소유자가 승인한 권한" : "OWNER-SIGNED AUTHORITY"}</small>
                    </div>
                    <ol className="home-boundary-list">
                        {BOUNDARIES[locale].map((boundary, index) => (
                            <Reveal as="li" key={boundary.title} delay={index * 70}>
                                <article className="home-boundary-card">
                                    <span className="home-boundary-index">{boundary.index}</span>
                                    <img {...boundary.art} alt="" loading="lazy" decoding="async" />
                                    <div>
                                        {locale === "en" && <span className="home-boundary-meta">{boundary.meta}</span>}
                                        <h3>{boundary.title}</h3>
                                        <p>{boundary.body}</p>
                                    </div>
                                </article>
                            </Reveal>
                        ))}
                    </ol>
                </div>
            </div>
        </section>
    );
}

function PaymentFlow() {
    const {locale} = useLocale();
    const t = COPY[locale].flow;
    return (
        <section className="home-section home-flow" id="flow">
            <div className="home-wrap">
                <Reveal className="home-section-head">
                    <span className="home-kicker">{locale === "ko" ? "요청부터 이용까지" : "REQUEST · PAY · PROCEED"}</span>
                    <h2>
                        {t.titleLine1}
                        <strong>{t.titleLine2}</strong>
                    </h2>
                </Reveal>
                <ol className="home-flow-list">
                    {FLOW[locale].map((step, index) => (
                        <Reveal as="li" key={step.title} delay={index * 70}>
                            <article className="home-flow-step">
                                <div className="home-flow-marker">
                                    <span>{String(index + 1).padStart(2, "0")}</span>
                                    <img {...step.art} alt="" loading="lazy" decoding="async" />
                                </div>
                                <h3>{step.title}</h3>
                                <p>{step.body}</p>
                            </article>
                        </Reveal>
                    ))}
                </ol>
            </div>
        </section>
    );
}

function Security() {
    const {locale} = useLocale();
    const t = COPY[locale].security;
    return (
        <section className="home-section home-security" id="security">
            <div className="home-wrap home-security-grid">
                <Reveal className="home-security-copy">
                    <span className="home-kicker">{locale === "ko" ? "범위를 벗어나면 거절" : "SECURITY BY REFUSAL"}</span>
                    <h2>
                        {t.titleLine1}
                        <strong>{t.titleLine2}</strong>
                    </h2>
                    <p>{t.body}</p>
                    <a href={locale === "ko" ? `${docsUrl}/readme.ko` : docsUrl} target="_blank" rel="noreferrer noopener">
                        {t.docsLink}&nbsp;
                        <ArrowUpRightIcon size={17} aria-hidden="true" />
                    </a>
                </Reveal>
                <div className="home-refusal-side">
                    <img {...SCENES.refused} alt="" loading="lazy" decoding="async" />
                    <div className="home-refusal-list">
                        {refusalsFor(locale).map((refusal, index) => (
                            <Reveal key={refusal.revert} delay={index * 90}>
                                <article className="home-refusal">
                                    <span>{String(index + 1).padStart(2, "0")}</span>
                                    <div>
                                        <h3>{refusal.attempt}</h3>
                                        <code>{refusal.revert}</code>
                                    </div>
                                    <strong>{locale === "ko" ? "거절" : "REFUSED"}</strong>
                                </article>
                            </Reveal>
                        ))}
                    </div>
                </div>
            </div>
        </section>
    );
}

function Evidence() {
    const {locale} = useLocale();
    const t = COPY[locale].evidence;
    return (
        <section className="home-section" id="evidence">
            <div className="home-wrap">
                <Reveal className="home-section-head home-section-head-split">
                    <div>
                        <span className="home-kicker">{locale === "ko" ? "GIWA Sepolia 정산 기록" : "GIWA SEPOLIA EVIDENCE"}</span>
                        <h2>{t.title}</h2>
                    </div>
                    <p>{t.body}</p>
                </Reveal>

                <div className="home-evidence-table">
                    <div className="home-evidence-head" aria-hidden="true">
                        <span>{locale === "ko" ? "영수증" : "RECEIPT"}</span>
                        <span>{locale === "ko" ? "네트워크" : "NETWORK"}</span>
                        <span>{locale === "ko" ? "거래" : "TRANSACTION"}</span>
                    </div>
                    {settlements.map((settlement, index) => (
                        <Reveal key={settlement.hash} delay={index * 70}>
                            <a
                                className="home-evidence-row"
                                href={explorerTxUrl(settlement.hash)}
                                target="_blank"
                                rel="noreferrer noopener"
                            >
                                <span>{locale === "ko" ? "정산" : "SETTLEMENT"} {String(index + 1).padStart(2, "0")}</span>
                                <span>GIWA SEPOLIA</span>
                                <strong>
                                    {short(settlement.hash)}
                                    <ArrowUpRightIcon size={17} aria-hidden="true" />
                                </strong>
                            </a>
                        </Reveal>
                    ))}
                </div>
                <Reveal className="home-testnet-note">
                    <span>{locale === "ko" ? "테스트넷 전용" : "TESTNET ONLY"}</span>
                    <p>{t.testnetNote}</p>
                </Reveal>
            </div>
        </section>
    );
}

function FinalCall() {
    const {locale} = useLocale();
    const t = COPY[locale].finalCall;
    return (
        <section className="home-final">
            <div className="home-wrap">
                <Reveal>
                    <span className="home-kicker">{t.kicker}</span>
                    <h2>
                        {t.titleLine1}
                        <strong>{t.titleLine2}</strong>
                    </h2>
                    <p>{t.body}</p>
                    <div className="home-actions home-final-actions">
                        <a href={localizeUrl(appUrl, locale)} className="mapae-action mapae-action-primary">
                            {t.openStudio}
                            <ArrowRightIcon size={17} aria-hidden="true" />
                        </a>
                        <a
                            className="mapae-action mapae-action-secondary"
                            href={locale === "ko" ? `${docsUrl}/readme.ko` : docsUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                        >
                            {t.techDocs}
                            <ArrowUpRightIcon size={17} aria-hidden="true" />
                        </a>
                    </div>
                </Reveal>
            </div>
        </section>
    );
}
