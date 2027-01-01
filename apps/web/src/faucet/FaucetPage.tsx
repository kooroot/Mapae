import {rememberedKeyArcade, rememberKeyArcade} from "../lib/faucet-origin-store";
import {SCENES} from "../brand/scenes";
import {Tabs} from "@base-ui/react/tabs";
import {FAUCET_ETH_AMOUNT_WEI, FAUCET_KINDS, FAUCET_MISSIONS, type FaucetClaimView, type FaucetKind, type FaucetMissionId} from "@mapae/delegation/faucet-policy";
import {MOCK_USDC} from "@mapae/shared";
import {useQuery} from "@tanstack/react-query";
import {useHydrated} from "@tanstack/react-router";
import {AddIcon, ArrowUpRightIcon, CheckIcon} from "../brand/icons";
import {DetailsSummary} from "../components/DetailsSummary";
import {useCallback, useEffect, useRef, useState} from "react";
import type {Address} from "viem";
import {useAccount, useDisconnect, useSignMessage, useSwitchChain, useWatchAsset} from "wagmi";
import {Lockup} from "../brand/marks";
import {WalletPicker} from "../components/WalletPicker";
import {trackEngagement} from "../arcade/engagement/client";
import {Web3Providers} from "../dapp/Web3Providers";
import {appUrl, chain, docsUrl, faucetUrl, landingUrl, marketplaceUrl} from "../lib/config";
import {shortAddress} from "../lib/dial";
import {localizeUrl} from "../lib/i18n";
import {LocaleSwitch, useLocale} from "../lib/locale";
import {ClaimPanel, ethNotOpen} from "./ClaimPanel";
import {claimFaucet, completeFaucetLogin, FaucetError, loginFaucet, logoutFaucet, readFaucetAccount, readFaucetStatus, requestFaucetChallenge} from "./client";
import {arcadeConnectUrl, arcadeSignUrl, marketKeyOrigin, FAUCET_HANDOFF_COPY, parseFaucetArrival} from "../lib/faucet-handoff";
import {FAUCET_COPY, formatAmount} from "./copy";
import "./faucet.css";

/**
 * faucet.mapae.io: testnet tokens behind a wallet sign-in, a follow and a bot check.
 *
 * The page holds the wallet's standing — where each kind lands and the latest claim of
 * each — and refreshes it from the session; each tab's panel holds only its own claim in
 * progress. Nothing here decides an amount or a window: the service does, and the page
 * shows what it was told.
 */
export function FaucetPage() {
    return <Web3Providers><FaucetScreen /></Web3Providers>;
}

type Views = Record<FaucetKind, FaucetClaimView | null>;
const NO_VIEWS: Views = {musdc: null, eth: null};
/** The coin an outing spends, and the pass that summons a guardian. */
const TOKEN_ART: Record<FaucetKind, string> = {musdc: SCENES.yeopjeon.src, eth: SCENES.ether.src};
/** A pending claim is re-read this often, and for this long before the page says it is slow. */
const POLL_MS = 4_000, POLL_LIMIT_MS = 120_000;

function FaucetScreen() {
    const hydrated = useHydrated();
    const {locale} = useLocale(), t = FAUCET_COPY[locale];
    const {address: walletAddress, chainId, status: walletStatus} = useAccount();
    // A visitor sent by the Arcade with its browser key: the key stays on the Arcade's origin, this page only knows its address.
    const [handoff, setHandoff] = useState<{owner: Address; arcade: string | undefined}>();
    const [handoffError, setHandoffError] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const address = handoff?.owner ?? walletAddress;
    const {disconnect} = useDisconnect();
    const {switchChain, isPending: switching} = useSwitchChain();
    const {signMessageAsync} = useSignMessage();
    const status = useQuery({queryKey: ["faucet-status"], queryFn: readFaucetStatus, staleTime: 30_000, retry: 1});

    const [tab, setTab] = useState<FaucetKind>("musdc");
    const [keyArcade, setKeyArcade] = useState<string>();
    // The arcade links straight to the ETH tab with `#eth`, read after hydration so the served markup still matches; it opens even while that tab says it is coming soon.
    useEffect(() => {
        const arrival = parseFaucetArrival(location.hash);
        if (arrival.tab) setTab(arrival.tab);
        if (arrival.kind !== "plain") rememberKeyArcade(arrival.arcade);
        setKeyArcade(rememberedKeyArcade());
        if (arrival.kind === "plain") return;
        // The fragment named an address and maybe a signature; neither stays in the address bar or history.
        history.replaceState(null, "", `${location.pathname}${location.search}`);
        setHandoff({owner: arrival.owner, arcade: arrival.arcade});
        if (arrival.kind === "signed") void completeFaucetLogin(arrival.signature).then(() => refresh(arrival.owner), () => setHandoffError(true));
    }, []);
    // Arriving is counted once per page load, under the faucet origin's own browser ID; claims are counted by the server.
    useEffect(() => {trackEngagement({event: "faucet_opened", locale});}, []);
    const [views, setViews] = useState<Views>(NO_VIEWS);
    const [recipient, setRecipient] = useState<Address>();
    const [signedIn, setSignedIn] = useState(false);
    const [fresh, setFresh] = useState<Record<FaucetKind, boolean>>({musdc: false, eth: false});
    const [pendingLong, setPendingLong] = useState(false);
    // The follow is the person's act, not the wallet's: one click covers this visit whichever wallet connects, and a reload asks again.
    const [missions, setMissions] = useState<FaucetMissionId[]>([]);
    const current = useRef<Address | undefined>(undefined);

    const refresh = useCallback(async (owner: Address) => {
        try {
            const account = await readFaucetAccount(owner);
            if (current.current !== owner) return;
            setViews({musdc: account.musdc, eth: account.eth});
            setRecipient(account.recipients.musdc);
            setSignedIn(true);
        } catch (e) {
            if (current.current === owner && e instanceof FaucetError && e.code === "login_required") setSignedIn(false);
        }
    }, []);

    useEffect(() => {
        current.current = address;
        setViews(NO_VIEWS); setRecipient(undefined); setSignedIn(false); setFresh({musdc: false, eth: false}); setPendingLong(false);
        if (address) void refresh(address);
    }, [address, refresh]);

    const anyPending = views.musdc?.state === "pending" || views.eth?.state === "pending";
    useEffect(() => {
        if (!address || !anyPending) {setPendingLong(false); return;}
        const started = Date.now();
        const timer = setInterval(() => {
            if (Date.now() - started > POLL_LIMIT_MS) {setPendingLong(true); clearInterval(timer); return;}
            void refresh(address);
        }, POLL_MS);
        return () => clearInterval(timer);
    }, [address, anyPending, refresh]);

    const onMission = (id: FaucetMissionId) => setMissions((done) => [...new Set([...done, id])]);

    const ensureSession = async () => {
        if (!address) throw new FaucetError("login_required");
        if (signedIn) return;
        if (handoff) throw new FaucetError("login_required");
        await loginFaucet(address, (message) => signMessageAsync({message}));
        setSignedIn(true);
        await refresh(address);
    };

    const submit = async (input: {kind: FaucetKind; turnstile: string; missions: FaucetMissionId[]}) => {
        if (!address) throw new FaucetError("login_required");
        try {
            const view = await claimFaucet(address, input);
            if (current.current !== address) return;
            setViews((previous) => ({...previous, [input.kind]: view}));
            setFresh((previous) => ({...previous, [input.kind]: true}));
            if (input.kind === "musdc") setRecipient(view.recipient);
        } catch (e) {
            if (e instanceof FaucetError && e.code === "login_required") setSignedIn(false);
            throw e;
        }
    };

    const tHandoff = FAUCET_HANDOFF_COPY[locale];
    const keyCopy = marketKeyOrigin(handoff?.arcade) ? (locale === "ko" ? {
        arcadeKey: (address: string) => `마켓 브라우저 키 · ${address}`,
        arcadeKeyNote: "마켓에서 연결한 지갑으로 받아요. 키는 마켓에 남고 로그인 서명만 Faucet으로 돌아와요.",
        leaving: "마켓으로 이동 중…", signIn: "마켓에서 서명하고 로그인",
    } : {
        arcadeKey: (address: string) => `Marketplace browser key · ${address}`,
        arcadeKeyNote: "Receive tokens for your Marketplace wallet. Only your sign-in signature returns to the faucet.",
        leaving: "Opening the marketplace…", signIn: "Sign in from Marketplace",
    }) : tHandoff;
    const arcadeSignIn = async () => {
        if (!handoff?.arcade) return;
        setLeaving(true); setHandoffError(false);
        try {location.assign(arcadeSignUrl(handoff.arcade, locale, tab, await requestFaucetChallenge(handoff.owner)));}
        catch {setLeaving(false); setHandoffError(true);}
    };
    const leaveHandoff = () => {
        if (signedIn && handoff) void logoutFaucet(handoff.owner).catch(() => {/* The session expires on its own. */});
        setHandoff(undefined);
    };
    const wallet = handoff ? (
        <div className="fct-wallet">
            <div className="fct-wallet-row">
                <span className="fct-chip"><i aria-hidden="true" />{keyCopy.arcadeKey(shortAddress(handoff.owner))}</span>
                <button type="button" className="fct-text-button" onClick={leaveHandoff}>{t.disconnect}</button>
            </div>
            <p className="fct-hint">{keyCopy.arcadeKeyNote}</p>
            {!signedIn && handoff.arcade && <button type="button" className="mapae-action mapae-action-primary mapae-action-small" disabled={leaving} onClick={() => void arcadeSignIn()}>{leaving ? keyCopy.leaving : keyCopy.signIn}</button>}
            {handoffError && <p className="fct-error" role="alert">{tHandoff.refused}</p>}
        </div>
    ) : address ? (
        <div className="fct-wallet">
            <div className="fct-wallet-row">
                <span className="fct-chip"><i aria-hidden="true" />{t.connected} · <code>{shortAddress(address)}</code></span>
                <button type="button" className="fct-text-button" onClick={() => disconnect()}>{t.disconnect}</button>
            </div>
            {chainId !== chain.id && <div className="fct-chain"><span>{t.wrongChain}</span><button type="button" className="mapae-action mapae-action-secondary mapae-action-small" disabled={switching} onClick={() => switchChain({chainId: chain.id})}>{t.switchChain}</button></div>}
        </div>
    ) : <div className="fct-wallet">
        <WalletPicker context="faucet" browserKeyHref={arcadeConnectUrl(locale, tab, keyArcade)} reconnecting={walletStatus === "reconnecting" || walletStatus === "connecting"} />
        <p className="fct-hint">{tHandoff.useArcadeKeyNote}</p>
    </div>;

    const ethAmount = formatAmount(status.data?.eth.amountWei ?? String(FAUCET_ETH_AMOUNT_WEI), "eth");
    const followed = missions.includes("x_follow_mapae");
    const arcadeHref = localizeUrl(`${landingUrl.replace(/\/$/, "")}/arcade`, locale);
    return (
        <div className="fct-page">
            <header className="fct-header">
                <a className="fct-home" href={localizeUrl(faucetUrl, locale)} aria-label="Mapae Faucet"><Lockup /><span className="fct-tag">Faucet</span></a>
                <nav className="fct-nav">
                    <a href={localizeUrl(marketplaceUrl, locale)}>{t.nav.market}</a>
                    <a href={arcadeHref}>{t.nav.arcade}</a>
                    <a href={localizeUrl(appUrl, locale)}>{t.nav.studio}</a>
                    <LocaleSwitch />
                </nav>
            </header>
            <main className="fct-main">
                <section className="fct-workspace" aria-labelledby="fct-title">
                    <div className="fct-hero">
                        <p className="fct-eyebrow"><span />{t.network}</p>
                        <h1 id="fct-title">{t.title}<br />{t.titleEnd}</h1>
                        <p className="fct-lead">{t.intro}</p>
                        <a className="mapae-action mapae-action-secondary fct-follow" data-done={followed} href={FAUCET_MISSIONS.x_follow_mapae.href} target="_blank" rel="noopener noreferrer" onClick={() => onMission("x_follow_mapae")}>
                            {followed && <CheckIcon size={18} aria-hidden="true" />}{followed ? t.followDone : t.followHero}<ArrowUpRightIcon size={18} aria-hidden="true" />
                        </a>
                        <p className="fct-follow-note">{t.followNote}</p>
                    </div>
                    <div className="fct-dispenser">
                        <Tabs.Root className="fct-tabs" value={tab} onValueChange={(value) => setTab(value as FaucetKind)}>
                            <Tabs.List className="fct-tablist" aria-label={t.tabsLabel}>
                                {FAUCET_KINDS.map((kind) => (
                                    <Tabs.Tab key={kind} value={kind} className="fct-tab" disabled={!hydrated && kind !== tab}>
                                        <img src={TOKEN_ART[kind]} width={44} height={44} alt="" />
                                        <span><strong>{t.tabs[kind]}</strong><small>{kind === "eth" && !status.isError && ethNotOpen(status.data) ? t.soon : t.tokenUse[kind]}</small></span>
                                    </Tabs.Tab>
                                ))}
                            </Tabs.List>
                            {FAUCET_KINDS.map((kind) => (
                                <Tabs.Panel key={kind} value={kind} className="fct-card">
                                    <ClaimPanel
                                        kind={kind} status={status.data} statusFailed={status.isError} checkingStatus={status.isFetching}
                                        onRetryStatus={() => void status.refetch()} owner={address} wallet={wallet}
                                        recipient={kind === "eth" ? address : recipient} view={views[kind]} fresh={fresh[kind]} pendingLong={pendingLong}
                                        missionsDone={missions} onMission={onMission} ensureSession={ensureSession} submit={submit}
                                    />
                                    {kind === "eth" && <div className="fct-rules"><h3>{t.ethRules.title}</h3><ul>{t.ethRules.items(ethAmount).map((item) => <li key={item}>{item}</li>)}</ul></div>}
                                </Tabs.Panel>
                            ))}
                        </Tabs.Root>
                        <p className="fct-testnet-note">{t.subline}</p>
                    </div>
                    <div className="fct-explore">
                        <div className="fct-emblem-scene" aria-hidden="true">
                            <span className="fct-orbit fct-orbit-outer" /><span className="fct-orbit fct-orbit-inner" /><span className="fct-orbit-point" />
                            <img src={SCENES.pass.src} width={112} height={112} alt="" />
                            <span className="fct-scene-label">PASS. PAY. PROCEED.</span>
                        </div>
                        <a href={localizeUrl(marketplaceUrl, locale)}><img src={SCENES.ticket.src} width={48} height={48} loading="lazy" alt="" /><span><strong>{t.nav.market}</strong><small>{t.explore.market}</small></span><ArrowUpRightIcon size={18} aria-hidden="true" /></a>
                        <a href={arcadeHref}><img src={SCENES.arcade.src} width={48} height={48} loading="lazy" alt="" /><span><strong>{t.nav.arcade}</strong><small>{t.explore.arcade}</small></span><ArrowUpRightIcon size={18} aria-hidden="true" /></a>
                        <a href={localizeUrl(appUrl, locale)}><img src={SCENES.seal.src} width={48} height={48} loading="lazy" alt="" /><span><strong>{t.nav.studio}</strong><small>{t.explore.studio}</small></span><ArrowUpRightIcon size={18} aria-hidden="true" /></a>
                    </div>
                </section>
                <section className="fct-faq" aria-labelledby="fct-faq-title">
                    <div className="fct-faq-heading"><p className="fct-eyebrow">{t.faqLabel}</p><h2 id="fct-faq-title">{t.howTo.title}</h2><p>{t.faqIntro}</p><a href={docsUrl} target="_blank" rel="noopener noreferrer">Mapae Docs<ArrowUpRightIcon size={16} aria-hidden="true" /></a></div>
                    <div className="fct-faq-list">
                        {t.howTo.items.map((item) => (
                            <details key={item.id} className="fct-faq-item">
                                <DetailsSummary>{item.q}</DetailsSummary>
                                <p>{item.a}</p>
                                {item.id === "wallet" && address && <WatchToken />}
                            </details>
                        ))}
                    </div>
                </section>
            </main>
            <footer className="fct-foot">
                <span>{t.footer}</span>
                <a href={localizeUrl(marketplaceUrl, locale)}>{t.nav.market}</a>
                <a href={arcadeHref}>{t.nav.arcade}</a>
                <a href={localizeUrl(appUrl, locale)}>{t.nav.studio}</a>
                <a href={docsUrl} target="_blank" rel="noopener noreferrer">Docs</a>
                <a href="https://x.com/mapae_io" target="_blank" rel="noopener noreferrer">X @mapae_io</a>
            </footer>
        </div>
    );
}

/** `wallet_watchAsset` for the test stablecoin — the wallet shows the address's own balance, said plainly. */
function WatchToken() {
    const {locale} = useLocale(), t = FAUCET_COPY[locale];
    const {watchAssetAsync, isPending, isSuccess} = useWatchAsset();
    return (
        <div className="fct-watch">
            <button type="button" className="mapae-action mapae-action-secondary mapae-action-small" disabled={isPending}
                onClick={() => void watchAssetAsync({type: "ERC20", options: {address: MOCK_USDC.address, symbol: MOCK_USDC.symbol, decimals: MOCK_USDC.decimals}}).catch(() => {/* Declined in the wallet: nothing to say. */})}>
                <AddIcon size={16} aria-hidden="true" />{t.watchAsset}
            </button>
            <small>{isSuccess ? t.watchAssetDone : t.watchAssetNote}</small>
        </div>
    );
}
