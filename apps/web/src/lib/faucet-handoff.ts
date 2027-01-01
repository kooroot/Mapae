import {getAddress, isAddress, isHex, stringToHex, type Address, type Hex} from "viem";
import {ConnectorAlreadyConnectedError, type Config, type Connector} from "wagmi";
import {connect} from "wagmi/actions";
import {checkFaucetSiweMessage} from "../faucet/client";
import {appUrl, faucetUrl, landingUrl, marketplaceUrl} from "./config";
import {localizePath, localizeUrl, type Locale} from "./i18n";

/**
 * The faucet for a visitor using a browser key on the Arcade or Marketplace.
 *
 * The browser key lives in the Arcade origin's localStorage (mapae.io or app.mapae.io) and the
 * faucet is its own origin (faucet.mapae.io), so the faucet cannot read it — and must not: the key
 * never travels. What travels, in URL fragments only (never sent to a server, stripped from
 * Referer), is public data and one signature:
 *
 *  1. Arcade → faucet: the key's **address** and the Arcade origin that holds it (`#owner=…&arcade=…`).
 *  2. Faucet → Arcade: the faucet's own SIWE challenge **message** (`#faucet-sign=…`), fetched for that address.
 *  3. Arcade → faucet: the **signature** over that message, after the in-page confirm (`#owner=…&signature=…`).
 *
 * The faucet then logs in with that signature exactly as it does for any wallet: the challenge is
 * single-use and bound to the faucet's own `__Host-` challenge cookie, so the signature is worthless
 * outside this browser. The claim that follows still needs the faucet-origin session, Turnstile and
 * the per-owner and per-network limits; ETH lands on the owner and the test token on its payer account,
 * because the owner *is* the Arcade key's address. A faucet visitor who has no wallet at all is sent
 * to the Arcade to make (or reuse) the key there (`#faucet-connect`), never given a second key here.
 */

export type FaucetTab = "eth" | "musdc";
export const marketKeyOrigin = (origin?: string) => !!origin && marketplaceUrl.startsWith("https://") && origin === new URL(marketplaceUrl).origin;
const keyPath = (origin: string) => marketKeyOrigin(origin) ? "/" : "/arcade";

/** Each browser-key origin holds its own key. No keys pass between origins. */
export function arcadeOrigins(): string[] {
    const origins = new Set<string>();
    for (const url of [landingUrl, appUrl, marketplaceUrl]) {
        try {origins.add(new URL(url).origin);} catch { /* A relative dev URL resolves to the page's own origin below. */ }
    }
    if (typeof location !== "undefined") origins.add(location.origin);
    return [...origins];
}

export function isArcadeOrigin(origin: string, allowed: readonly string[] = arcadeOrigins()): boolean {
    return allowed.includes(origin);
}

const fragment = (values: Record<string, string>) => new URLSearchParams(values).toString();
const params = (hash: string) => new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
const tabOf = (value: string | null): FaucetTab => value === "eth" ? "eth" : "musdc";

/** Arcade → faucet (step 1): the fragment the Arcade's faucet links carry when the browser key is connected. */
export function arcadeToFaucetFragment(tab: FaucetTab, owner: Address, arcade: string): string {
    return `#${fragment({tab, owner: getAddress(owner), arcade})}`;
}

/** What the faucet was told on arrival; `#eth` alone is the Arcade's older link. */
export type FaucetArrival =
    | {kind: "plain"; tab: FaucetTab | undefined}
    | {kind: "arcade-key"; tab: FaucetTab; owner: Address; arcade: string}
    | {kind: "signed"; tab: FaucetTab; owner: Address; signature: Hex; arcade: string | undefined};

export function parseFaucetArrival(hash: string, allowed: readonly string[] = arcadeOrigins()): FaucetArrival {
    if (hash === "#eth") return {kind: "plain", tab: "eth"};
    const p = params(hash), owner = p.get("owner"), tab = tabOf(p.get("tab"));
    if (!owner || !isAddress(owner, {strict: false})) return {kind: "plain", tab: p.has("tab") ? tab : undefined};
    const signature = p.get("signature");
    if (signature !== null) {
        return isHex(signature) && signature.length >= 132 && signature.length <= 1024
            ? {kind: "signed", tab, owner: getAddress(owner), signature, arcade: isArcadeOrigin(p.get("arcade") ?? "", allowed) ? p.get("arcade")! : undefined}
            : {kind: "plain", tab};
    }
    const arcade = p.get("arcade") ?? "";
    return isArcadeOrigin(arcade, allowed) ? {kind: "arcade-key", tab, owner: getAddress(owner), arcade} : {kind: "plain", tab};
}

/** Faucet → Arcade (step 2): ask the key's origin to sign the faucet's challenge. */
export function arcadeSignUrl(arcade: string, locale: Locale, tab: FaucetTab, message: string): string {
    return `${arcade}${localizePath(keyPath(arcade), locale)}#${fragment({"faucet-sign": message, tab})}`;
}

/** Faucet → Arcade, for a faucet visitor with no wallet: connect (or make) the key where the Arcade keeps it. */
export function arcadeConnectUrl(locale: Locale, tab: FaucetTab, arcade = arcadeOrigins()[0] ?? "https://mapae.io"): string {
    return `${arcade}${localizePath(keyPath(arcade), locale)}#${fragment({"faucet-connect": "1", tab})}`;
}

/** What the Arcade was asked by the faucet, if anything. */
export type ArcadeFaucetRequest =
    | {kind: "connect"; tab: FaucetTab}
    | {kind: "sign"; tab: FaucetTab; message: string};

export function parseArcadeFaucetRequest(hash: string): ArcadeFaucetRequest | undefined {
    const p = params(hash), tab = tabOf(p.get("tab")), message = p.get("faucet-sign");
    if (message !== null) return message.length > 0 && message.length <= 4096 ? {kind: "sign", tab, message} : undefined;
    return p.get("faucet-connect") === "1" ? {kind: "connect", tab} : undefined;
}

type Provider = {request(args: {method: string; params?: unknown}): Promise<unknown>};

/** The faucet page's own origin, where every step that carries a signature must return. */
const faucetOrigin = (base = faucetUrl) => new URL(base, typeof location === "undefined" ? "https://mapae.invalid" : location.href).origin;

/**
 * Arcade side of step 3: sign the faucet's challenge with the connected browser key and return the
 * faucet URL that carries the signature. Refuses any message that is not a faucet sign-in for this
 * key on GIWA Sepolia, so the page cannot be used to sign for another site. The signature goes
 * through the key's provider, so the in-page confirm still decides.
 */
export async function signFaucetLogin(provider: Provider, request: {message: string; tab: FaucetTab; locale: Locale; arcade: string}, base = faucetUrl): Promise<string> {
    const [owner] = await provider.request({method: "eth_accounts"}) as Address[];
    if (!owner) throw new Error("no_browser_key");
    const origin = faucetOrigin(base);
    if (!checkFaucetSiweMessage(request.message, {owner, host: new URL(origin).host, origin})) throw new Error("not_a_faucet_login");
    const signature = await provider.request({method: "personal_sign", params: [stringToHex(request.message), owner]}) as Hex;
    return faucetReturnUrl(base, request.locale, request.tab, {owner, signature, arcade: request.arcade});
}

/**
 * The browser key's address on this origin, whatever state wagmi is in when the handoff page opens.
 * The app reconnects a stored key on load (`Web3Providers`), so by the time the handoff runs the key may
 * already be the live connection, may still be reconnecting, or may not be connected yet. `connect` on an
 * already-connected connector throws `ConnectorAlreadyConnectedError`, so: wait for any (re)connect in
 * flight to settle, reuse the browser key's live connection when there is one, and connect only otherwise.
 */
export async function browserKeyOwner(config: Config, connector: Connector, settleMs = 10_000): Promise<Address> {
    await settled(config, settleMs);
    const live = () => config.state.connections.get(connector.uid)?.accounts[0];
    const existing = live();
    if (existing) return existing;
    try {
        const [owner] = (await connect(config, {connector})).accounts as readonly Address[];
        if (owner) return owner;
    } catch (error) {
        if (!(error instanceof ConnectorAlreadyConnectedError)) throw error;
        const raced = live();
        if (raced) return raced;
    }
    throw new Error("no_browser_key");
}

function settled(config: Config, ms: number): Promise<void> {
    const busy = () => config.state.status === "reconnecting" || config.state.status === "connecting";
    if (!busy()) return Promise.resolve();
    return new Promise(resolve => {
        const done = () => {clearTimeout(timer); unsubscribe(); resolve();};
        const timer = setTimeout(done, ms);
        const unsubscribe = config.subscribe(state => state.status, status => {if (status !== "reconnecting" && status !== "connecting") done();});
    });
}

/**
 * The whole Arcade half of a handoff request: find the browser key (reusing a live connection), then
 * either name its address back to the faucet or sign the faucet's sign-in with that key's own provider.
 * Returns the faucet URL to go to. The component calls only this, so the test drives the product step.
 */
export async function runArcadeHandoff(config: Config, connector: Connector, request: ArcadeFaucetRequest, at: {locale: Locale; arcade: string}, base = faucetUrl): Promise<string> {
    const owner = await browserKeyOwner(config, connector);
    if (request.kind === "connect") return faucetConnectedUrl(owner, request.tab, at.locale, at.arcade, base);
    return signFaucetLogin(await connector.getProvider() as Provider, {message: request.message, tab: request.tab, locale: at.locale, arcade: at.arcade}, base);
}

/** Arcade side of `#faucet-connect`: back to the faucet naming the key's address and this origin. */
export function faucetConnectedUrl(owner: Address, tab: FaucetTab, locale: Locale, arcade: string, base = faucetUrl): string {
    return `${localizedFaucet(base, locale)}${arcadeToFaucetFragment(tab, owner, arcade)}`;
}

function faucetReturnUrl(base: string, locale: Locale, tab: FaucetTab, signed: {owner: Address; signature: Hex; arcade: string}): string {
    return `${localizedFaucet(base, locale)}#${fragment({tab, owner: getAddress(signed.owner), signature: signed.signature, arcade: signed.arcade})}`;
}

function localizedFaucet(base: string, locale: Locale): string {
    return localizeUrl(base.split("#")[0]!, locale);
}

/** Korean and English for every sentence the handoff adds, on both sides. */
export const FAUCET_HANDOFF_COPY: Record<Locale, {
    arcadeKey: (address: string) => string; arcadeKeyNote: string; signIn: string; leaving: string; useArcadeKeyNote: string;
    /** The wallet chooser's no-wallet entry, where the key is the Arcade's and not this page's. */
    arcadeKeyEntry: {label: string; detail: string; warning: string; exportLabel: string; exportNote: string};
    signingTitle: string; signingBody: string; connectingTitle: string; connectingBody: string; refused: string; back: string;
}> = {
    ko: {
        arcadeKey: (address) => `아케이드 브라우저 키 · ${address}`,
        arcadeKeyNote: "아케이드에서 쓰는 이 주소로 받아요. 키는 아케이드에 그대로 있고, 로그인 서명만 아케이드에서 해요.",
        signIn: "아케이드에서 서명하고 로그인",
        leaving: "아케이드로 이동 중…",
        useArcadeKeyNote: "지갑이 없다면 아케이드에서 쓰는 브라우저 키 주소로 받아요. 여기서 새 키를 만들지 않아요.",
        arcadeKeyEntry: {
            label: "아케이드 브라우저 키로 받기",
            detail: "아케이드에 다녀와요. 키가 없으면 거기서 만들어요",
            warning: "키는 아케이드에만 보관돼요. 아케이드의 사이트 데이터를 지우면 사라지니 먼저 내보내 두세요.",
            exportLabel: "아케이드에서 키 내보내기",
            exportNote: "아케이드의 ‘지갑 연결’ 창에 있어요. 연결 중이면 먼저 해제해 주세요.",
        },
        signingTitle: "Faucet 로그인 서명",
        signingBody: "faucet.mapae.io가 이 브라우저 키로 로그인 서명을 요청했어요. 확인하면 서명만 Faucet으로 돌아가고, 키는 이 브라우저에 남아요.",
        connectingTitle: "Faucet으로 돌아가는 중",
        connectingBody: "이 브라우저 키 주소를 Faucet에 알려 주고 있어요. 키는 이 브라우저에 남아요.",
        refused: "서명하지 않았어요. Faucet으로 돌아가 다시 시도할 수 있어요.",
        back: "Faucet으로 돌아가기",
    },
    en: {
        arcadeKey: (address) => `Arcade browser key · ${address}`,
        arcadeKeyNote: "Tokens go to the address you play with in the Arcade. The key stays there; only the sign-in signature is made in the Arcade.",
        signIn: "Sign in from the Arcade",
        leaving: "Opening the Arcade…",
        useArcadeKeyNote: "No wallet? Receive on the browser-key address the Arcade uses. No new key is made here.",
        arcadeKeyEntry: {
            label: "Use my Arcade browser key",
            detail: "Opens the Arcade and comes back. If you have no key yet, it is made there",
            warning: "The key is kept in the Arcade only and is lost if the Arcade’s site data is cleared — export it first.",
            exportLabel: "Export the key in the Arcade",
            exportNote: "It is in the Arcade’s “Connect wallet” window. Disconnect first if you are connected.",
        },
        signingTitle: "Faucet sign-in",
        signingBody: "faucet.mapae.io asked this browser key to sign in. If you confirm, only the signature goes back to the faucet; the key stays in this browser.",
        connectingTitle: "Returning to the faucet",
        connectingBody: "Telling the faucet this browser key's address. The key stays in this browser.",
        refused: "Nothing was signed. Go back to the faucet to try again.",
        back: "Back to the faucet",
    },
};
