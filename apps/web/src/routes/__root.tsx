import {HeadContent, Scripts, createRootRoute, useRouter} from "@tanstack/react-router";
import type {ReactNode} from "react";
import {appUrl, faucetUrl, landingUrl, marketplaceUrl, siteSurface} from "../lib/config";
import {LOCALE_PATH_PREFIX, localizeUrl, pick} from "../lib/i18n";
import {arcadeSectionFromPath, arcadeSectionPath, SECTION_COPY} from "../arcade/sections";
import {LocaleProvider, resolveLocale, useLocale} from "../lib/locale";
import {DOCUMENT_SECURITY_HEADERS} from "../lib/security";

import "../styles/fonts.css";
import "../styles/tokens.css";

/*
 * The document.
 *
 * `lang` is load-bearing rather than metadata, and follows the locale cookie.
 * Under `ko` it decides which glyph a browser picks for the codepoints Chinese
 * and Japanese share with Korean — 馬 renders differently under `lang="ja"` —
 * and it drives `word-break: keep-all`, the difference between Korean lines
 * that break between words and Korean lines that break mid-word. Elements that
 * stay Korean regardless of locale (the crest, the Korean toggle label) carry
 * their own `lang="ko"` attribute instead.
 */

export const Route = createRootRoute({
    headers: () => DOCUMENT_SECURITY_HEADERS,
    head: ({matches}) => {
        const isApp = siteSurface === "app";
        // Every arcade section is its own page, so each names its own address in both locales.
        const pathname = matches.at(-1)?.pathname ?? "";
        const section = arcadeSectionFromPath(pathname);
        const isArcade = section !== null;
        // The faucet's own site, or its page on a combined dev server.
        const isFaucet = !isArcade && (siteSurface === "faucet" || /^(\/ko)?\/faucet\/?$/.test(pathname));
        // Likewise the marketplace: its own site, or its page on a combined dev server.
        const isMarketplace = !isArcade && (siteSurface === "marketplace" || /^(\/ko)?\/marketplace\/?$/.test(pathname));
        // A single-page site names its own address; the others hang off the landing or the Studio origin.
        const ownUrl = isFaucet ? faucetUrl : isMarketplace ? marketplaceUrl : null;
        const locale = resolveLocale();
        // Each surface publishes the same page at two addresses, so every response has
        // to say which one it is (`canonical`) and where the other lives (`alternate`).
        // Without the pair a crawler either indexes one language and drops the other, or
        // reads the two as duplicates and picks one itself. `x-default` points at the
        // English base because that is what an unprefixed request renders for a visitor
        // carrying no cookie — which is every crawler.
        const origin = (isApp ? appUrl : landingUrl).replace(/\/$/, "");
        const enHref = ownUrl ? localizeUrl(ownUrl, "en") : `${origin}${section ? arcadeSectionPath(section, "en") : "/"}`;
        const koHref = ownUrl ? localizeUrl(ownUrl, "ko") : `${origin}${section ? arcadeSectionPath(section, "ko") : LOCALE_PATH_PREFIX}`;
        const title = isFaucet ? pick(locale, {
            en: "Mapae Faucet — Get GIWA Sepolia test tokens",
            ko: "Mapae Faucet — GIWA Sepolia 테스트 토큰 받기",
        }) : isMarketplace ? pick(locale, {
            en: "Mapae Marketplace — Shops an AI agent can pay",
            ko: "Mapae Marketplace — AI 에이전트가 결제하는 가게",
        }) : section && section !== "lobby" ? `${SECTION_COPY[locale][section].label} · Mapae Arcade` : isArcade ? pick(locale, {
            en: "Mapae Arcade — Send your agent out",
            ko: "Mapae Arcade — 에이전트의 자유 시간",
        }) : isApp
            ? pick(locale, {en: "Mapae Studio — Delegated payment control", ko: "Mapae Studio — 위임 결제 권한 관리"})
            : pick(locale, {
                  en: "Mapae — Limit the authority. Let the agent act.",
                  ko: "Mapae — 권한은 좁게, 행동은 에이전트에게.",
              });
        const description = isFaucet ? pick(locale, {
            en: "Follow @mapae_io and claim test tokens for the Mapae arcade and Studio, sent to your payer account on GIWA Sepolia. Testnet only — not real money.",
            ko: "@mapae_io를 팔로우하고 마패 아케이드와 Studio에서 쓸 테스트 토큰을 GIWA Sepolia 지불 계정으로 받으세요. 테스트넷 전용이라 실제 돈이 아니에요.",
        }) : isMarketplace ? pick(locale, {
            en: "Browse hosted shops your AI agent can buy from, or sign in with a wallet and open your own on GIWA Sepolia. Testnet only — test tokens, not real money.",
            ko: "AI 에이전트가 살 수 있는 호스팅 가게를 둘러보거나, 지갑으로 로그인해 GIWA Sepolia에 내 가게를 여세요. 테스트넷 전용이고 테스트 토큰이라 실제 돈이 아니에요.",
        }) : section && section !== "lobby" ? SECTION_COPY[locale][section].description : isArcade
            ? pick(locale, {
                  en: "Connect your wallet, create a guardian and send them racing, trading or stamping with a bounded GIWA Sepolia test-token allowance. Free manual practice is available.",
                  ko: "지갑을 연결하고 나만의 십이지신 친구를 만드세요. GIWA 테스트 용돈 안에서 경주와 흥정, 도장찍기를 즐겨요. 직접 하는 연습은 무료예요.",
              })
            : isApp
            ? pick(locale, {
                  en: "Approve asset, amount, period, and recipient boundaries from your wallet, and manage agent payment authority and settlement state on GIWA.",
                  ko: "자산·금액·기간·수취인 경계를 지갑으로 승인하고, GIWA에서 에이전트 결제 권한과 정산 상태를 관리합니다.",
              })
            : pick(locale, {
                  en: "Accept x402 on GIWA with one line of Hono middleware. An AI agent pays within the boundaries its owner set — asset, amount, period, recipient — and the owner can revoke at any time.",
                  ko: "Hono 미들웨어 한 줄로 GIWA에서 x402를 받습니다. AI 에이전트는 소유자가 정한 자산·금액·기간·수취인 경계 안에서 결제하고, 소유자는 언제든 권한을 회수할 수 있습니다.",
              });

        return {
            meta: [
                {charSet: "utf-8"},
                {name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover"},
                {title},
                {name: "description", content: description},
                {name: "theme-color", content: isArcade ? "#0e0c0a" : ownUrl ? "#f2ede2" : "#050505"},
                {property: "og:title", content: title},
                {property: "og:description", content: description},
                {property: "og:type", content: "website"},
                {property: "og:site_name", content: "Mapae"},
                {property: "og:url", content: locale === "ko" ? koHref : enHref},
                {
                    property: "og:image",
                    content: `${landingUrl.replace(/\/$/, "")}/og-hero-v2.png`,
                },
                {property: "og:image:type", content: "image/png"},
                {property: "og:image:width", content: "1200"},
                {property: "og:image:height", content: "630"},
                {
                    property: "og:image:alt",
                    content:
                        "A bronze Mapae authority pass held inside owner-defined payment boundaries.",
                },
                {name: "twitter:card", content: "summary_large_image"},
                {name: "twitter:title", content: title},
                {name: "twitter:description", content: description},
                {
                    name: "twitter:image",
                    content: `${landingUrl.replace(/\/$/, "")}/og-hero-v2.png`,
                },
                {
                    name: "twitter:image:alt",
                    content:
                        "A bronze Mapae authority pass held inside owner-defined payment boundaries.",
                },
                // Naver Search Advisor ownership proof for https://mapae.io; the token is bound to that one site.
                ...(siteSurface === "landing"
                    ? [{name: "naver-site-verification", content: "d7e139a14040583b7f0c4f550d0ea981b85f47a2"}]
                    : []),
            ],
            links: [
                {
                    rel: "canonical",
                    href: locale === "ko" ? koHref : enHref,
                },
                {rel: "alternate", hrefLang: "en", href: enHref},
                {rel: "alternate", hrefLang: "ko", href: koHref},
                {rel: "alternate", hrefLang: "x-default", href: enHref},
                {
                    rel: "icon",
                    href: isArcade ? "/arcade/arcade-icon.png" : "/favicon.ico",
                    sizes: "any",
                },
                {
                    rel: "icon",
                    href: isArcade ? "/arcade/arcade-icon.png" : "/favicon.png",
                    type: "image/png",
                    sizes: "192x192",
                },
                {
                    rel: "apple-touch-icon",
                    href: isArcade ? "/arcade/arcade-icon.png" : "/favicon.png",
                    sizes: "192x192",
                },
                // Preconnect, not preload: the RPC host is contacted only by routes
                // that read the chain, and a preload of a request that never happens
                // is a warning in every console that opens this page.
                {rel: "preconnect", href: "https://sepolia-rpc.giwa.io"},
            ],
        };
    },
    shellComponent: RootDocument,
});

function RootDocument({children}: {children: ReactNode}) {
    // Resolved during render on both sides from the same cookie, so the server's
    // document and the client's hydration agree without a flash or a mismatch.
    return (
        <LocaleProvider initial={resolveLocale()}>
            <LocalizedDocument>{children}</LocalizedDocument>
        </LocaleProvider>
    );
}

function LocalizedDocument({children}: {children: ReactNode}) {
    const {locale} = useLocale();
    // Minted once per SSR request; TanStack's client reads it back from the meta below
    // before hydration renders, so both sides render the same value.
    const nonce = useRouter().options.ssr?.nonce;
    return (
        <html lang={locale}>
            <head>
                {/*
                 * Ahead of HeadContent on purpose: this has to be the first
                 * `meta[property=csp-nonce]` in the document. Two readers take the first
                 * match and disagree on where the value lives — Vite's dev client copies
                 * the `nonce` IDL property onto every style element it injects for a CSS
                 * import, TanStack's hydration reads `content`. TanStack's own meta carries
                 * `content` alone, so under a nonce-only `style-src` every dev page rendered
                 * unstyled. This one carries both. The browser blanks the `nonce` attribute
                 * once the element is parsed, which is no hydration mismatch: React matches
                 * a hoistable meta by `content` and `property` and never diffs the rest.
                 */}
                <meta property="csp-nonce" content={nonce} nonce={nonce} />
                <HeadContent />
            </head>
            <body>
                {children}
                <Scripts />
            </body>
        </html>
    );
}
