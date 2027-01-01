import {SCENES} from "../brand/scenes";
import {FAUCET_ETH_AMOUNT_WEI, FAUCET_ETH_WINDOW_MS, FAUCET_MISSIONS, FAUCET_MUSDC_MISSIONS, FAUCET_TARGET_BASE, FAUCET_WINDOW_MS, type FaucetClaimView, type FaucetKind, type FaucetMissionId} from "@mapae/delegation/faucet-policy";
import {useQuery} from "@tanstack/react-query";
import {
    ArrowUpRightIcon,
    AttentionIcon,
    CheckIcon,
    ClockIcon,
    FaucetIcon,
    RefreshIcon,
    ShieldCheckIcon,
    SpinnerIcon,
} from "../brand/icons";
import {useEffect, useState, type ReactNode} from "react";
import type {Address} from "viem";
import {MOCK_USDC} from "@mapae/shared";
import {arcadeSectionPath} from "../arcade/sections";
import {appUrl, explorerAddressUrl, explorerTxUrl, giwaFaucetUrl, landingUrl, marketplaceUrl} from "../lib/config";
import {publicClient} from "../lib/chain-client";
import {localizeUrl, type Locale} from "../lib/i18n";
import {shortAddress} from "../lib/dial";
import {useLocale} from "../lib/locale";
import {FaucetError, type FaucetPageStatus} from "./client";
import {ERROR_COPY, FAUCET_COPY, formatAmount, formatWait, MISSION_COPY} from "./copy";
import {useTurnstile} from "./Turnstile";

/**
 * One tab of the faucet: connect, finish the missions, claim — as a numbered stepper.
 *
 * The panel owns only the claim's progress and its error. What the wallet last received
 * (`view`) belongs to the page, which reads it from the session and keeps polling while
 * a claim is pending, so a reload shows the same standing as the moment after a claim.
 */

const DAY_MS = 86_400_000;

type Phase = "idle" | "signing" | "checking" | "sending";

/** What stands between the visitor and a claim, most blocking first: the hint under the button and the lit step both read it. */
export function claimStage({pending, off, coolingDown, connected, followed}: Record<"pending" | "off" | "coolingDown" | "connected" | "followed", boolean>) {
    return pending ? "pending" : off ? "off" : coolingDown ? "cooldown" : !connected ? "connect" : !followed ? "follow" : "ready";
}

/** The ETH tab before its first opening: the service names no mission for it. A closed or unreadable tab is resting instead. */
export function ethNotOpen(status: {eth: Pick<FaucetPageStatus["eth"], "missions">} | undefined): boolean {
    return status?.eth.missions.length === 0;
}

export interface ClaimPanelProps {
    kind: FaucetKind;
    status: FaucetPageStatus | undefined;
    /** A failed status read does not mean the operator paused claims. */
    statusFailed: boolean;
    checkingStatus: boolean;
    onRetryStatus: () => void;
    owner: Address | undefined;
    wallet: ReactNode;
    /** The service's recipient for this kind, once a session names it. */
    recipient: Address | undefined;
    view: FaucetClaimView | null;
    /** True from this visit's own successful claim until the page is left. */
    fresh: boolean;
    pendingLong: boolean;
    missionsDone: readonly FaucetMissionId[];
    onMission: (id: FaucetMissionId) => void;
    /** Sign in when this browser has no session for `owner`; a no-op otherwise. */
    ensureSession: () => Promise<void>;
    submit: (input: {kind: FaucetKind; turnstile: string; missions: FaucetMissionId[]}) => Promise<void>;
}

/** A minute is the finest grain a cooldown shows, so the clock ticks once a minute. */
function useMinuteClock(): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 60_000);
        return () => clearInterval(timer);
    }, []);
    return now;
}

export function ClaimPanel(props: ClaimPanelProps) {
    const {kind, status, owner, view} = props;
    const {locale} = useLocale(), t = FAUCET_COPY[locale];
    const now = useMinuteClock();
    const {slot, solve} = useTurnstile();
    const [phase, setPhase] = useState<Phase>("idle");
    const [error, setError] = useState<FaucetError | null>(null);
    useEffect(() => {setError(null);}, [owner]);

    const config = status?.[kind];
    const enabled = !!config?.enabled && !props.statusFailed;
    // Until the status arrives, either tab asks for the follow the page already names as its price.
    const missions: readonly FaucetMissionId[] = config?.missions ?? FAUCET_MUSDC_MISSIONS;
    const missionsComplete = missions.every((id) => props.missionsDone.includes(id));
    const amount = kind === "musdc" ? formatAmount(status?.musdc.targetBase ?? String(FAUCET_TARGET_BASE), "musdc") : formatAmount(status?.eth.amountWei ?? String(FAUCET_ETH_AMOUNT_WEI), "eth");
    const windowMs = config?.windowMs ?? (kind === "musdc" ? FAUCET_WINDOW_MS : FAUCET_ETH_WINDOW_MS);
    const nextAt = view?.nextAt ?? (error?.code === "cooldown" ? error.nextAt : undefined);
    const coolingDown = nextAt !== undefined && nextAt > now;
    const pending = view?.state === "pending";
    const busy = phase !== "idle";
    const ready = !!owner && enabled && missionsComplete && !coolingDown && !pending && !busy;

    async function claim() {
        if (!owner || !status) return;
        setError(null);
        try {
            setPhase("signing");
            await props.ensureSession();
            setPhase("checking");
            const turnstile = await solve({siteKey: status.siteKey, action: `claim-${kind}`, cData: owner.toLowerCase(), language: locale});
            setPhase("sending");
            await props.submit({kind, turnstile, missions: missions.filter((id) => props.missionsDone.includes(id))});
        } catch (e) {
            setError(e instanceof FaucetError ? e : new FaucetError("unavailable"));
        } finally {setPhase("idle");}
    }

    const off = props.statusFailed || !!status && !enabled, soon = kind === "eth" && !props.statusFailed && ethNotOpen(status);
    const stage = claimStage({pending, off, coolingDown, connected: !!owner, followed: missionsComplete});
    return (
        <div className="fct-panel">
            <div className="fct-allowance">
                <div className="fct-allowance-label"><span>{t.amountLabel[kind]}</span><span className="fct-badge">{t.testnet}</span></div>
                <p className="fct-amount">{amount}<span>{kind === "musdc" ? MOCK_USDC.symbol : "ETH"}</span></p>
                <div className="fct-allowance-meta"><span>{t.destination[kind]}</span><span>{t.price}</span><span><ClockIcon size={14} aria-hidden="true" />{t.cadence(windowMs / DAY_MS)}</span></div>
            </div>
            {off && (props.statusFailed ? (
                <div className="fct-notice fct-unavailable">
                    <strong role="status">{t.resting.unreachable}</strong>
                    <button type="button" disabled={props.checkingStatus} onClick={props.onRetryStatus}>
                        <RefreshIcon size={16} className={props.checkingStatus ? "mapae-spinner" : undefined} aria-hidden="true" />
                        {locale === "ko" ? "다시 확인" : "Retry"}
                    </button>
                </div>
            ) : soon ? (
                <div className="fct-notice"><ClockIcon size={20} aria-hidden="true" /><div><strong>{t.ethSoon.title}</strong><p>{t.ethSoon.body(amount)}</p></div></div>
            ) : (
                <div className="fct-notice"><ClockIcon size={20} aria-hidden="true" /><div><strong>{t.resting.title}</strong><p>{t.resting.body}</p></div></div>
            ))}
            <ol className="fct-steps">
                <Step n={1} title={t.steps.connect} done={!!owner} active={stage === "connect"}>{props.wallet}</Step>
                <Step n={2} title={t.steps.missions} done={missionsComplete && missions.length > 0} active={stage === "follow"}>
                    <ul className="fct-missions">
                        {missions.map((id) => {
                            const copy = MISSION_COPY[id][locale], done = props.missionsDone.includes(id);
                            return <li key={id} data-done={done}>
                                <div><strong>{copy.title}</strong><small>{copy.detail}</small></div>
                                {done ? <span className="fct-badge fct-badge-done"><CheckIcon size={14} aria-hidden="true" />{t.missionDone}</span> : (
                                    <a className="mapae-action mapae-action-secondary mapae-action-small" href={FAUCET_MISSIONS[id].href} target="_blank" rel="noopener noreferrer" onClick={() => props.onMission(id)}>
                                        {copy.action}<ArrowUpRightIcon size={16} aria-hidden="true" />
                                    </a>
                                )}
                            </li>;
                        })}
                        {missions.length === 0 && <li data-soon="true"><div><strong>{t.soonMission}</strong></div><span className="fct-badge">{t.soon}</span></li>}
                    </ul>
                </Step>
                <Step n={3} title={t.steps.claim} done={!!view && (view.state === "confirmed" || view.state === "already_enough") && (coolingDown || props.fresh)} active={stage === "pending" || stage === "ready" && enabled}>
                    {owner && <Recipient kind={kind} owner={owner} recipient={props.recipient} view={view} />}
                    <Outcome {...props} amount={amount} nextAt={coolingDown ? nextAt : undefined} />
                    <div className="fct-turnstile" ref={slot} />
                    <button type="button" className="mapae-action mapae-action-primary fct-claim" disabled={!ready} onClick={() => void claim()}>
                        {busy || pending ? <SpinnerIcon size={18} className="mapae-spinner" aria-hidden="true" /> : <FaucetIcon size={18} aria-hidden="true" />}
                        {phase === "signing" ? t.signing : phase === "checking" ? t.checking : phase === "sending" ? t.sending : pending ? t.pending : t.claim[kind](amount)}
                    </button>
                    <p className="fct-hint">
                        {stage === "connect" ? t.needConnect : stage === "follow" ? t.needMissions : stage !== "ready" ? t.waitingHint[stage] : phase === "signing" ? <><ShieldCheckIcon size={14} aria-hidden="true" />{t.signingNote}</> : t.claimHint[kind](amount)}
                    </p>
                    {error && error.code !== "cooldown" && <p className="fct-error" role="alert"><AttentionIcon size={16} aria-hidden="true" /><span>{ERROR_COPY[error.code][locale]}{error.code === "not_eligible" && <> <GiwaFaucetLink label={t.giwaFaucet} /></>}</span></p>}
                    {error?.code === "cooldown" && !coolingDown && <p className="fct-error" role="alert"><AttentionIcon size={16} aria-hidden="true" />{ERROR_COPY.cooldown[locale]}</p>}
                </Step>
            </ol>
        </div>
    );
}

function Step({n, title, done, active, children}: {n: number; title: string; done: boolean; active: boolean; children: ReactNode}) {
    return (
        <li className="fct-step" data-done={done} data-active={active}>
            <span className="fct-step-mark" aria-hidden="true">{done ? <CheckIcon size={15} /> : n}</span>
            <div className="fct-step-body"><h3>{title}</h3>{children}</div>
        </li>
    );
}

/** Where this kind lands, and what it holds now — re-read whenever a claim settles. */
function Recipient({kind, owner, recipient, view}: {kind: FaucetKind; owner: Address; recipient: Address | undefined; view: FaucetClaimView | null}) {
    const {locale} = useLocale(), t = FAUCET_COPY[locale];
    const target = useQuery({
        queryKey: ["faucet-recipient", kind, owner, recipient ?? null, view?.state ?? null, view?.transaction ?? null],
        queryFn: async () => {
            if (kind === "eth") return {address: owner, balance: await publicClient.getBalance({address: owner})};
            // The payer derivation pulls the smart-account kit, so it loads only once a wallet is connected.
            const {derivePayerAccount, readPayerBalance} = await import("../lib/grant");
            const address = recipient ?? await derivePayerAccount(owner);
            return {address, balance: await readPayerBalance(address) ?? null};
        },
        staleTime: 15_000,
    });
    const address = target.data?.address ?? (kind === "eth" ? owner : recipient);
    const balance = target.data?.balance;
    return (
        <div className="fct-recipient">
            <span>{t.recipient[kind]}</span>
            <div>
                {address ? <a href={explorerAddressUrl(address)} target="_blank" rel="noopener noreferrer" title={t.explorer}><code>{shortAddress(address)}</code><ArrowUpRightIcon size={14} aria-hidden="true" /></a> : <code className="fct-skeleton">0x····…····</code>}
                <span className="fct-balance">{t.balance} <strong>{balance === undefined || balance === null ? "—" : `${formatAmount(balance, kind)} ${kind === "musdc" ? MOCK_USDC.symbol : "ETH"}`}</strong></span>
            </div>
        </div>
    );
}

function Outcome(props: ClaimPanelProps & {amount: string; nextAt: number | undefined}) {
    const {kind, view, fresh, amount, nextAt} = props;
    const {locale} = useLocale(), t = FAUCET_COPY[locale];
    if (!view && nextAt === undefined) return null;
    if (view?.state === "pending") {
        return <div className="fct-outcome" role="status"><SpinnerIcon size={20} className="mapae-spinner" aria-hidden="true" /><div><strong>{t.pending}</strong><p>{props.pendingLong ? t.pendingLong : t.pendingNote}</p>{view.transaction && <a href={explorerTxUrl(view.transaction)} target="_blank" rel="noopener noreferrer">{t.viewTx}<ArrowUpRightIcon size={14} aria-hidden="true" /></a>}</div></div>;
    }
    if (view?.state === "confirmed" && fresh) {
        return <div className="fct-outcome fct-outcome-success mapae-success" role="status">
            <img src={SCENES.chest.src} width={56} height={56} alt="" />
            <div>
                <strong>{t.success}</strong>
                <p>{t.successAmount[kind](formatAmount(view.amount, kind))}</p>
                {view.transaction && <a href={explorerTxUrl(view.transaction)} target="_blank" rel="noopener noreferrer">{t.viewTx}<ArrowUpRightIcon size={14} aria-hidden="true" /></a>}
                {nextAt !== undefined && <p className="fct-wait"><ClockIcon size={14} aria-hidden="true" />{t.cooldown(formatWait(nextAt - Date.now(), locale))}</p>}
                <NextSteps kind={kind} locale={locale} />
            </div>
        </div>;
    }
    if (nextAt !== undefined) {
        return <div className="fct-outcome" role="status"><ClockIcon size={20} aria-hidden="true" /><div><strong>{t.cooldown(formatWait(nextAt - Date.now(), locale))}</strong>{view?.transaction && <a href={explorerTxUrl(view.transaction)} target="_blank" rel="noopener noreferrer">{t.lastTx}<ArrowUpRightIcon size={14} aria-hidden="true" /></a>}</div></div>;
    }
    if (view?.state === "already_enough") {
        return <div className="fct-outcome" role="status"><CheckIcon size={20} aria-hidden="true" /><div><p>{t.alreadyEnough[kind](amount)}</p><NextSteps kind={kind} locale={locale} /></div></div>;
    }
    if (view?.state === "failed") {
        return <div className="fct-outcome fct-outcome-failed" role="status"><AttentionIcon size={20} aria-hidden="true" /><div><p>{t.failedBefore}</p></div></div>;
    }
    return null;
}

/**
 * Where a claim is spent: ETH draws a guardian, the stablecoin becomes an outing's
 * allowance. Studio stays the other way in.
 */
export function NextSteps({kind, locale}: {kind: FaucetKind; locale: Locale}) {
    const t = FAUCET_COPY[locale], arcade = landingUrl.replace(/\/$/, "");
    const href = kind === "eth" ? `${arcade}${arcadeSectionPath("guardians", locale)}` : `${arcade}${arcadeSectionPath("outings", locale)}#arcade-allowance`;
    return <div className="fct-next">
        <a className="mapae-action mapae-action-primary" href={href}>{kind === "eth" ? t.toGuardians : t.toAllowance}</a>
        <a className="mapae-action mapae-action-secondary" href={localizeUrl(marketplaceUrl, locale)}>{t.nav.market}</a>
        <a className="mapae-action mapae-action-secondary" href={localizeUrl(appUrl, locale)}>{t.toStudio}</a>
    </div>;
}

/** GIWA's own faucet, for a wallet this one refuses (a smart account). */
function GiwaFaucetLink({label}: {label: string}) {
    return <a className="fct-giwa" href={giwaFaucetUrl} target="_blank" rel="noopener noreferrer">{label}<ArrowUpRightIcon size={14} aria-hidden="true" /></a>;
}
