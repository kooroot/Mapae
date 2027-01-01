import type {DelegationStatus} from "@mapae/delegation/delegation-status";
import type {Address} from "viem";
import {SCENES} from "../brand/scenes";
import {WalletPicker} from "../components/WalletPicker";
import {currentBudget} from "../lib/agent-portfolio";
import {grantState} from "./display";
import {fromTokenAmount, MOCK_USDC, permissionId} from "@mapae/shared";
import {
    AddIcon,
    AgentIcon,
    ArrowRightIcon,
    ArrowUpRightIcon,
    CheckIcon,
    ClipboardIcon,
    ClockIcon,
    DeleteIcon,
    DownloadIcon,
    HistoryIcon,
    InfoIcon,
    KeyIcon,
    RefreshIcon,
    ShieldCheckIcon,
    VerifiedUserIcon,
} from "../brand/icons";
import {DetailsSummary} from "../components/DetailsSummary";
import {useEffect, useState, type ReactNode} from "react";
import {buildMcpBundle} from "../lib/agent-key";
import {docsUrl} from "../lib/config";
import {deployment} from "../lib/chain-client";
import {
    DESKTOP_EXTENSION_FILENAME,
    DESKTOP_EXTENSION_PATH,
    DESKTOP_FIELD_TITLES,
    desktopPasteValues,
    reusesInstalledAgent,
} from "../lib/desktop-extension";
import {short} from "../lib/dial";
import type {SessionGrant} from "../lib/grant";
import type {Locale} from "../lib/i18n";
import {useLocale} from "../lib/locale";

const COPY: Record<
    Locale,
    {
        clipboardFault: string;
        title: string;
        subtitle: string;
        newGrant: string;
        recover: string;
        recovering: string;
        sessionNote: string;
        forget: string;
        forgetWarning: string;
        forgetConfirm: string;
        forgetCancel: string;
        emptyTitle: string;
        emptyBody: string;
        createFirst: string;
        periodCap: string;
        paymentPeriod: string;
        recipient: string;
        readFromChain: string;
        anyRecipient: string;
        copied: string;
        copyBundle: string;
        currentlyOpen: string;
        viewGrant: string;
        newGrantSameAgent: string;
        bundleNote: string;
    }
> = {
    en: {
        clipboardFault: "The browser did not allow clipboard access.",
        title: "My agents",
        subtitle: "Manage your agents’ spending permissions.",
        newGrant: "New grant",
        recover: "Recover from chain",
        recovering: "Reading chain…",
        sessionNote:
            "Permissions are stored in this browser. Back up their codes; unused permissions cannot be recovered from the chain. Copy the agent key bundle before closing the tab.",
        forget: "Forget",
        forgetWarning:
            "This removes the grant from this browser only. It does not revoke anything — the delegation stays live inside its caveat until it expires or you revoke it. Copy the permission code first if you want to keep it.",
        forgetConfirm: "Forget it",
        forgetCancel: "Keep",
        emptyTitle: "No permissions saved in this browser.",
        emptyBody:
            "Choose a spending limit and recipient to track your agent’s remaining budget and payments here.",
        createFirst: "Create your first grant",
        periodCap: "Period cap",
        paymentPeriod: "Payment period",
        recipient: "Recipient",
        readFromChain: "Read from chain",
        anyRecipient: "Any recipient",
        copied: "Copied",
        copyBundle: "Copy MCP connection bundle",
        currentlyOpen: "Currently open",
        viewGrant: "View grant",
        newGrantSameAgent: "New permission for this agent",
        bundleNote:
            "The bundle contains the agent session key created in this tab. Once it is moved to a file, discard the pasted text — and if you use clipboard history or cross-device sync, clear that record too. It cannot be retrieved again after the tab closes.",
    },
    ko: {
        clipboardFault: "브라우저가 클립보드 접근을 허용하지 않았습니다.",
        title: "내 에이전트",
        subtitle: "에이전트의 결제 권한을 관리하세요.",
        newGrant: "새 권한",
        recover: "체인에서 복구",
        recovering: "체인 읽는 중…",
        sessionNote:
            "권한은 이 브라우저에 저장됩니다. 사용 전인 권한은 체인에서 복구할 수 없으니 코드를 보관하세요. 에이전트 키 번들은 탭을 닫기 전에 복사해 주세요.",
        forget: "목록에서 지우기",
        forgetWarning:
            "이 브라우저에서만 지웁니다. 권한은 만료되거나 회수할 때까지 계속 유효합니다. 보관하려면 먼저 권한 코드를 복사하세요.",
        forgetConfirm: "지웁니다",
        forgetCancel: "그대로 두기",
        emptyTitle: "이 브라우저에 저장된 권한이 없습니다.",
        emptyBody: "결제 한도와 사용처를 정하면 이곳에서 남은 한도와 결제 내역을 확인할 수 있어요.",
        createFirst: "첫 권한 만들기",
        periodCap: "주기 한도",
        paymentPeriod: "결제 주기",
        recipient: "수취인",
        readFromChain: "체인에서 확인",
        anyRecipient: "모든 수취인",
        copied: "복사됨",
        copyBundle: "MCP 연결 번들 복사",
        currentlyOpen: "현재 열림",
        viewGrant: "권한 보기",
        newGrantSameAgent: "같은 에이전트로 새 권한 만들기",
        bundleNote:
            "번들에는 이 탭에서 만든 에이전트 세션키가 들어갑니다. 파일로 옮긴 뒤 붙여넣은 텍스트는 폐기하고, 클립보드 기록·기기 간 동기화를 쓴다면 그 기록도 지우세요 — 탭을 닫으면 다시 받을 수 없습니다.",
    },
};

export function AgentGrantList({
    grants,
    selectedContext,
    onSelect,
    onCreate,
    onCreateForAgent,
    onForget,
    onRecover,
    recovery,
    statuses,
    owner,
    children,
}: {
    children?: ReactNode;
    /**
     * `undefined` means the store has not been consulted yet, which is not the same as an
     * empty library. Rendering the "no agents" screen for that one frame shows a returning
     * user the exact message that reads as data loss.
     */
    grants: SessionGrant[] | undefined;
    selectedContext: string;
    onSelect: (grant: SessionGrant) => void;
    onCreate: () => void;
    /**
     * Opens the grant flow with this grant's agent address already filled in, so Claude
     * Desktop keeps the key it holds and only the permission code changes.
     */
    onCreateForAgent: (grant: SessionGrant) => void;
    onForget: (permissionContext: `0x${string}`) => void;
    /** Rebuilds settled grants from chain — see `recoverGrantsFromChain`. */
    onRecover: () => Promise<void>;
    recovery?: "reading" | "failed" | number;
    owner?: Address;
    statuses?: ReadonlyMap<SessionGrant, DelegationStatus>;
}) {
    const {locale} = useLocale();
    const t = COPY[locale];
    const ko = locale === "ko";
    const recovering = recovery === "reading";
    const [copied, setCopied] = useState<string>();
    const [copyFault, setCopyFault] = useState<string>();
    const [confirming, setConfirming] = useState<string>();

    useEffect(() => {
        if (!copied) return;
        const timeout = window.setTimeout(() => setCopied(undefined), 1600);
        return () => window.clearTimeout(timeout);
    }, [copied]);

    async function copyBundle(grant: SessionGrant) {
        if (!grant.agentKey) return;
        const bundle = buildMcpBundle(
            {
                permissionContext: grant.artifact.permissionContext,
                agentKey: grant.agentKey,
                frameworkAdmin: deployment.admin.owner,
            },
            locale,
        );
        try {
            await navigator.clipboard.writeText(bundle.bundleText);
            setCopyFault(undefined);
            setCopied(`bundle:${grant.id}`);
        } catch {
            setCopyFault(t.clipboardFault);
        }
    }

    return (
        <div className="studio-agents-page">
            <header className="studio-agents-head">
                <div>
                    <span className="studio-kicker">{locale === "ko" ? "결제 권한 관리" : "Granted agents"}</span>
                    <h1>{t.title}</h1>
                    {grants?.length !== 0 && <p>{t.subtitle}</p>}
                </div>
                <div className="studio-agents-actions">
                    {owner ? <button
                        type="button"
                        className="mapae-action mapae-action-secondary"
                        onClick={() => void onRecover()}
                        disabled={!grants || recovering}
                    >
                        <HistoryIcon size={16} />
                        {recovering ? t.recovering : t.recover}
                    </button> : <WalletPicker context="studio" variant="secondary" />}
                    <button type="button" className="mapae-action mapae-action-primary" onClick={onCreate}>
                        <AddIcon size={17} />
                        {grants?.length === 0 ? t.createFirst : t.newGrant}
                    </button>
                </div>
            </header>

            {owner && recovery !== undefined && !recovering && (
                <p className="studio-recovery" role={recovery === "failed" ? "alert" : "status"}>
                    {recovery === "failed"
                        ? ko ? "체인에서 결제 기록을 읽지 못했습니다. 잠시 후 다시 시도해 주세요." : "Could not read payment history. Try again shortly."
                        : recovery === 0
                            ? ko ? "최근 조회 구간에 새로 복구할 권한이 없습니다." : "No new settled permissions in the recent block range."
                            : ko ? "권한 " + recovery + "건을 추가했습니다. 에이전트 키는 복구되지 않습니다." : "Permissions added: " + recovery + ". Agent keys cannot be recovered."}
                </p>
            )}
            {grants?.length === 0 && (
                <section className="studio-agents-empty">
                    <img {...SCENES.insideBounds} alt="" />
                    <div>
                        <h2>{t.emptyTitle}</h2>
                        <p>{t.emptyBody}</p>
                    </div>
                </section>
            )}
            {children}
            <div className="studio-session-note">
                <InfoIcon size={17} />
                <p>{t.sessionNote}</p>
            </div>
            <details className="studio-storage-guide"><DetailsSummary>{locale === "ko" ? "무엇이 동기화되고, 무엇을 보관해야 하나요?" : "What syncs, and what should I back up?"}</DetailsSummary><dl>
                <div><dt>{locale === "ko" ? "아케이드 캐릭터 · 기록" : "Arcade characters & history"}</dt><dd>{locale === "ko" ? "같은 지갑으로 로그인하면 다른 기기에서도 이어집니다." : "Sign in with the same wallet to continue on another device."}</dd></div>
                <div><dt>{locale === "ko" ? "Studio 결제 권한" : "Studio permissions"}</dt><dd>{locale === "ko" ? "이 브라우저에 보관됩니다. 각 권한의 ‘권한 코드 복사’로 백업하세요. 아직 사용하지 않은 권한은 체인에서 복구할 수 없습니다." : "Stored in this browser. Use Copy permission code on each grant to back it up. Unused grants cannot be recovered from the chain."}</dd></div>
                <div><dt>{locale === "ko" ? "에이전트 비밀 키" : "Agent private key"}</dt><dd>{locale === "ko" ? "만든 탭에만 있습니다. 탭을 닫기 전에 아래 에이전트 카드에서 MCP 연결 번들을 복사해 안전하게 보관하세요." : "Held only in the tab that created it. Copy the MCP bundle from the agent card below before closing the tab."}</dd></div>
            </dl><a href={`${docsUrl}/operations/mcp-guide`} target="_blank" rel="noreferrer">{locale === "ko" ? "MCP 연결·키 보관 방법" : "MCP connection & key storage guide"} <ArrowUpRightIcon size={15} aria-hidden="true" /></a></details>
            {copyFault ? (
                <p className="studio-agent-copy-fault" role="alert">
                    {copyFault}
                </p>
            ) : null}

            {grants === undefined ? (
                <div className="studio-agent-grid" aria-busy="true">
                    <article className="studio-agent-card" data-placeholder="true" />
                    <article className="studio-agent-card" data-placeholder="true" />
                </div>
            ) : grants.length > 0 ? (
                <div className="studio-agent-grid">
                    {grants.map((grant) => {
                        const status = statuses?.get(grant);
                        const budget = status && currentBudget(status);
                        const cap = budget?.cap ?? grant.amount;
                        const duration = status?.limit?.periodDuration;
                        const period = duration && duration <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(duration) : grant.periodSeconds;
                        const selected =
                            selectedContext === grant.artifact.permissionContext;
                        return (
                            <article
                                className="studio-agent-card"
                                data-selected={selected}
                                key={grant.id}
                            >
                                <header>
                                    <span>
                                        <AgentIcon size={20} />
                                    </span>
                                    <div>
                                        <h2>{grant.name}</h2>
                                        <p>{short(grant.artifact.delegate)} · {grant.source === "signed" ? ko ? "직접 서명" : "Signed" : ko ? "가져옴" : "Imported"}</p>
                                    </div>
                                    <i data-ended={status?.revoked || status?.expired}>
                                        {status ? grantState(status, locale) : ko ? "상태 미확인" : "Unverified"}
                                    </i>
                                </header>
                                <dl>
                                    <div>
                                        <dt>
                                            <ShieldCheckIcon size={14} />
                                            {t.periodCap}
                                        </dt>
                                        <dd>
                                            {cap !== undefined
                                                ? `${fromTokenAmount(cap)} ${MOCK_USDC.symbol}`
                                                : t.readFromChain}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>
                                            <ClockIcon size={14} />
                                            {t.paymentPeriod}
                                        </dt>
                                        <dd>
                                            {period
                                                ? durationLabel(period, locale)
                                                : t.readFromChain}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>
                                            <VerifiedUserIcon size={14} />
                                            {t.recipient}
                                        </dt>
                                        <dd>
                                            {grant.recipient
                                                ? short(grant.recipient)
                                                : grant.artifact.role === "open-agent"
                                                  ? t.anyRecipient
                                                  : t.readFromChain}
                                        </dd>
                                    </div>
                                </dl>
                                <footer>
                                    {grant.agentKey ? (
                                        <button
                                            type="button"
                                            className="mapae-action mapae-action-secondary"
                                            onClick={() => void copyBundle(grant)}
                                        >
                                            {copied === `bundle:${grant.id}` ? (
                                                <CheckIcon size={15} />
                                            ) : (
                                                <KeyIcon size={15} />
                                            )}
                                            {copied === `bundle:${grant.id}`
                                                ? t.copied
                                                : t.copyBundle}
                                        </button>
                                    ) : null}
                                    <button
                                        type="button"
                                        className="mapae-action mapae-action-secondary"
                                        data-action="new-grant-same-agent"
                                        onClick={() => onCreateForAgent(grant)}
                                    >
                                        <RefreshIcon size={15} />
                                        {t.newGrantSameAgent}
                                    </button>
                                    <button
                                        type="button"
                                        className="studio-agent-open"
                                        onClick={() => onSelect(grant)}
                                    >
                                        {selected ? t.currentlyOpen : t.viewGrant}
                                        <ArrowRightIcon size={15} />
                                    </button>
                                </footer>
                                {grant.agentKey ? (
                                    <p className="studio-bundle-note">{t.bundleNote}</p>
                                ) : null}
                                <details className="studio-install-guide">
                                    <DetailsSummary>Claude Desktop · {ko ? "연결 및 키 관리" : "Setup and keys"}</DetailsSummary>
                                    <DesktopInstall
                                        grant={grant}
                                        reusesAgent={reusesInstalledAgent(grant, grants)}
                                        locale={locale}
                                        copied={copied}
                                        onCopied={(tag) => {
                                            setCopyFault(undefined);
                                            setCopied(tag);
                                        }}
                                        onFault={() => setCopyFault(t.clipboardFault)}
                                    />
                                </details>
                                {confirming === grant.id ? (
                                    // Two-step inline rather than window.confirm: that dialog
                                    // is unstyled and untranslatable through the COPY maps
                                    // every component here uses. The copy has to say what
                                    // forgetting is *not* — this browser holds the only copy,
                                    // and removing it does not revoke anything on chain.
                                    <p className="studio-forget-confirm" role="alert">
                                        <span>{t.forgetWarning}</span>
                                        <button
                                            type="button"
                                            className="mapae-action studio-danger-action"
                                            onClick={() => {
                                                setConfirming(undefined);
                                                onForget(grant.artifact.permissionContext);
                                            }}
                                        >
                                            {t.forgetConfirm}
                                        </button>
                                        <button
                                            type="button"
                                            className="mapae-action mapae-action-secondary"
                                            onClick={() => setConfirming(undefined)}
                                        >
                                            {t.forgetCancel}
                                        </button>
                                    </p>
                                ) : (
                                    <button
                                        type="button"
                                        className="studio-forget"
                                        onClick={() => setConfirming(grant.id)}
                                    >
                                        <DeleteIcon size={13} />
                                        {t.forget}
                                    </button>
                                )}
                            </article>
                        );
                    })}
                </div>
            ) : null}
        </div>
    );
}

const DESKTOP_COPY: Record<
    Locale,
    {
        title: string;
        swapTitle: string;
        download: string;
        steps: string;
        swapSteps: string;
        copyKey: string;
        copyCode: string;
        keyGone: string;
        identityNote: string;
        permissionIdLabel: string;
        agentLabel: string;
    }
> = {
    en: {
        title: "Install in Claude Desktop",
        swapTitle: "Switch Claude Desktop to this permission",
        download: "Download mapae.mcpb",
        steps: `Double-click the file to install it in Claude Desktop. In the dialog it opens, paste ① into “${DESKTOP_FIELD_TITLES.agentKey}” and ② into “${DESKTOP_FIELD_TITLES.permissionContext}”. No terminal needed.`,
        swapSteps: `Keep the agent key as it is — in Claude Desktop open Settings → Extensions → Mapae → Configure, replace only the “${DESKTOP_FIELD_TITLES.permissionContext}” field with the code below and save, then ask Claude “Check my Mapae status” again. If the permission ID has not changed, turn the extension off and on.`,
        copyKey: "① Copy agent key",
        copyCode: "② Copy permission code",
        keyGone:
            "The agent key is held only in the tab that created it, so it cannot be copied here. Create a new grant in this tab to install with a fresh key.",
        identityNote:
            "Ask Claude “Check my Mapae status” — it should report this permission ID and agent address.",
        permissionIdLabel: "Permission ID",
        agentLabel: "Agent address",
    },
    ko: {
        title: "Claude Desktop에 설치",
        swapTitle: "Claude Desktop 권한을 이 권한으로 바꾸기",
        download: "mapae.mcpb 내려받기",
        steps: `파일을 더블클릭해 Claude Desktop에 설치하세요. 열리는 창의 ‘${DESKTOP_FIELD_TITLES.agentKey}’ 칸에 ①을, ‘${DESKTOP_FIELD_TITLES.permissionContext}’ 칸에 ②를 붙여넣으면 됩니다. 터미널은 필요 없습니다.`,
        swapSteps: `에이전트 키는 그대로 — Claude Desktop 설정 → 확장 프로그램 → Mapae → 구성에서 ‘${DESKTOP_FIELD_TITLES.permissionContext}’ 칸만 아래 코드로 바꿔 저장 → 다시 ‘마패 상태 확인해 줘’. 권한 ID가 그대로면 확장을 껐다 켜세요.`,
        copyKey: "① 에이전트 키 복사",
        copyCode: "② 권한 코드 복사",
        keyGone:
            "에이전트 비밀 키는 만든 탭에만 있어 여기서는 복사할 수 없습니다. 새 키로 설치하려면 이 탭에서 새 권한을 만드세요.",
        identityNote: "Claude에게 ‘마패 상태 확인해 줘’라고 하면 이 권한 ID와 에이전트 주소가 나와야 합니다.",
        permissionIdLabel: "권한 ID",
        agentLabel: "에이전트 주소",
    },
};

/**
 * The Claude Desktop path (ENG-6): download the extension, then paste exactly the two
 * values its install dialog asks for. Hook-free so a test can call it and click through.
 * The key button copies the bare hex only (no `.env` line, no newline): the dialog field
 * stores it in the OS keychain as-is.
 *
 * `reusesAgent` switches the block to the permission-swap path: Desktop already holds
 * this agent's key, so the only value to move is the permission code. The identity row is
 * what `mapae_status` reports back (`permission.id`, `permission.agent`), which is how the
 * user tells which permission the extension holds.
 */
export function DesktopInstall({
    grant,
    reusesAgent,
    locale,
    copied,
    onCopied,
    onFault,
}: {
    grant: SessionGrant;
    reusesAgent: boolean;
    locale: Locale;
    copied: string | undefined;
    onCopied: (tag: string) => void;
    onFault: () => void;
}) {
    const t = DESKTOP_COPY[locale];
    const values = desktopPasteValues(grant);
    const keyTag = `desktop-key:${grant.id}`;
    const codeTag = `desktop-code:${grant.id}`;
    const copy = (value: string, tag: string) =>
        navigator.clipboard.writeText(value).then(() => onCopied(tag), onFault);
    const codeButton = (
        <button
            type="button"
            className="mapae-action mapae-action-secondary"
            data-copy="permission-code"
            onClick={() => void copy(values.permissionContext, codeTag)}
        >
            {copied === codeTag ? <CheckIcon size={15} /> : <ClipboardIcon size={15} />}
            {copied === codeTag ? COPY[locale].copied : t.copyCode}
        </button>
    );
    const identity = (
        <dl className="studio-desktop-identity">
            <div>
                <dt>{t.permissionIdLabel}</dt>
                <dd data-field="permission-id">{permissionId(values.permissionContext)}</dd>
            </div>
            <div>
                <dt>{t.agentLabel}</dt>
                <dd data-field="agent-address">{grant.artifact.delegate}</dd>
            </div>
        </dl>
    );
    if (reusesAgent) {
        return (
            <section className="studio-desktop-install" aria-label={t.swapTitle} data-mode="swap">
                <h3>{t.swapTitle}</h3>
                <p>{t.swapSteps}</p>
                <div className="studio-desktop-actions">{codeButton}</div>
                {identity}
                <p className="studio-desktop-identity-note">{t.identityNote}</p>
            </section>
        );
    }
    return (
        <section className="studio-desktop-install" aria-label={t.title} data-mode="install">
            <h3>{t.title}</h3>
            <p>{t.steps}</p>
            <div className="studio-desktop-actions">
            <a
                className="mapae-action mapae-action-secondary"
                href={DESKTOP_EXTENSION_PATH}
                download={DESKTOP_EXTENSION_FILENAME}
            >
                <DownloadIcon size={15} />
                {t.download}
            </a>
            <button
                type="button"
                className="mapae-action mapae-action-secondary"
                data-copy="agent-key"
                disabled={!values.agentPrivateKey}
                onClick={() => {
                    if (values.agentPrivateKey) void copy(values.agentPrivateKey, keyTag);
                }}
            >
                {copied === keyTag ? <CheckIcon size={15} /> : <KeyIcon size={15} />}
                {copied === keyTag ? COPY[locale].copied : t.copyKey}
            </button>
            {codeButton}
            </div>
            {values.agentPrivateKey ? null : <p className="studio-desktop-key-gone">{t.keyGone}</p>}
            {identity}
            <p className="studio-desktop-identity-note">{t.identityNote}</p>
        </section>
    );
}

const DURATION_UNITS: Record<
    Locale,
    {month: string; week: string; day: string; hour: string; second: string}
> = {
    en: {month: "month", week: "week", day: "day", hour: "hour", second: "second"},
    ko: {month: "개월", week: "주", day: "일", hour: "시간", second: "초"},
};

function durationLabel(seconds: number, locale: Locale = "en"): string {
    if (seconds % 2_592_000 === 0) return unitLabel(seconds / 2_592_000, "month", locale);
    if (seconds % 604_800 === 0) return unitLabel(seconds / 604_800, "week", locale);
    if (seconds % 86_400 === 0) return unitLabel(seconds / 86_400, "day", locale);
    if (seconds % 3_600 === 0) return unitLabel(seconds / 3_600, "hour", locale);
    return unitLabel(seconds, "second", locale);
}

function unitLabel(
    count: number,
    unit: keyof (typeof DURATION_UNITS)["en"],
    locale: Locale,
): string {
    // Korean counts attach the unit directly with no plural; English pluralizes.
    if (locale === "ko") return `${count}${DURATION_UNITS.ko[unit]}`;
    const noun = DURATION_UNITS.en[unit];
    return `${count} ${count === 1 ? noun : `${noun}s`}`;
}
