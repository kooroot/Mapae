import "@fontsource/nanum-gothic-coding/400.css";
import "../styles/app.css";
import {trackEngagement} from "../arcade/engagement/client";
import {
    readDelegationStatus,
    readSettlementReceipts,
    type DelegationStatus,
    type SettlementReceipt,
} from "@mapae/delegation/delegation-status";
import {fromTokenAmount, MOCK_USDC} from "@mapae/shared";
import {
    ActivityIcon,
    ArrowLeftIcon,
    ArrowUpRightIcon,
    ClockIcon,
    ConfirmedIcon,
    FaucetIcon,
    FingerprintIcon,
    KeyIcon,
    LimitIcon,
    PaymentCardsIcon,
    PermissionIcon,
    PrivateLockIcon,
    ReceiptIcon,
    RefreshIcon,
    RestartTimerIcon,
    RestoreKeyIcon,
    RevokeIcon,
    ShieldCheckIcon,
    type MapaeIcon,
} from "../brand/icons";
import {useEffect, useMemo, useRef, useState} from "react";
import {PassEmblem, Wordmark} from "../brand/marks";
import {AccountChip} from "./AccountChip";
import {AgentCenter} from "./AgentCenter";
import {currentBudget} from "../lib/agent-portfolio";
import {formatTimestamp} from "./display";
import {GrantOnboarding, type ExistingAgent, type GrantPlacement} from "./GrantOnboarding";
import {Web3Providers} from "./Web3Providers";
import {
    chain,
    docsUrl,
    explorerAddressUrl,
    explorerTxUrl,
    faucetUrl,
    landingUrl,
    marketplaceUrl,
    publicSubmitterAvailability,
    submitterAvailability,
} from "../lib/config";
import {deployment, publicClient} from "../lib/chain-client";
import {RevokeButton} from "./RevokeButton";
import {short, struckPercent} from "../lib/dial";
import {
    importedSessionGrant,
    recoverGrantsFromChain,
    judgeSpendable,
    readPayerBalance,
    type SessionGrant,
    verifyPermissionArtifact,
} from "../lib/grant";
import {useGrantLibrary} from "../lib/grant-library";
import {useAccount} from "wagmi";
import type {Address} from "viem";
import {parsePermissionContext, type ParsedPermission} from "../lib/permission";
import {localizeUrl, pick, type Locale} from "../lib/i18n";
import {LocaleSwitch, useLocale} from "../lib/locale";
import {STUDIO_SECTIONS, type DetailSection} from "../lib/studio-sections";

type LoadedPermission = Extract<ParsedPermission, {kind: "ok"}>;
type StudioSection = "create" | "agents" | DetailSection;
type ReadState<T> =
    | {kind: "idle"}
    | {kind: "loading"}
    | {kind: "error"; reason: string}
    | {kind: "ok"; value: T};

type ReceiptWindow = {
    receipts: SettlementReceipt[];
    fromBlock: bigint;
    openedAt?: bigint;
};

const RECEIPT_LOOKBACK_BLOCKS = 50_000n;

/** Locale-independent section chrome; the kickers are English in both locales. */
const SECTION_META: Record<DetailSection, {eyebrow: string; icon: MapaeIcon}> = {
    overview: {eyebrow: "LIVE AUTHORITY", icon: LimitIcon},
    activity: {eyebrow: "ONCHAIN ACTIVITY", icon: ActivityIcon},
    security: {eyebrow: "OWNER CONTROL", icon: ShieldCheckIcon},
};

const COPY: Record<
    Locale,
    {
        mobileHomeAria: string;
        refreshAria: string;
        myAgents: string;
        landingAria: string;
        navAria: string;
        grantNavAria: string;
        openGrantLabel: string;
        createGrant: string;
        aboutMapae: string;
        market: string;
        techDocs: string;
        footCaption: string;
        availableNow: string;
        haltRevoked: {label: string; note: string};
        haltExpired: {label: string; note: string};
        haltNotStarted: {label: string; note: string};
        balanceNote: (cap: string, balance: string) => string;
        usageAria: string;
        spentLegend: (amount: string) => string;
        capLegend: (amount: string) => string;
        noCapCaveat: string;
        faucetAction: string;
        faucetHint: string;
        metricsAria: string;
        payerAccount: string;
        payerAccountDetail: string;
        period: string;
        noLimit: string;
        currentPeriodDetail: (period: string) => string;
        firstPeriodPending: string;
        expiry: string;
        notSet: string;
        alreadyExpired: string;
        chainTime: string;
        delegationDepth: string;
        depthValue: (links: number) => string;
        depthIndirect: string;
        depthDirect: string;
        engravingTitle: string;
        fullHistory: string;
        since: (timestamp: string) => string;
        lastBlocks: (blocks: string) => string;
        settlementsInWindow: string;
        readWindow: string;
        readWindowDetail: string;
        onchainActivity: string;
        emptyWindowTitle: string;
        emptyWindowNote: (fromBlock: string) => string;
        periodTotal: (amount: string) => string;
        revokedHeading: string;
        expiredHeading: string;
        ownerOnlyHeading: string;
        killSwitchBody: string;
        capCheckTitle: string;
        capCheckBody: string;
        ownerCheckTitle: string;
        ownerCheckBody: string;
        inputCheckTitle: string;
        inputCheckBody: string;
        revocationPathTitle: string;
        revocationSponsoredBody: string;
        revocationLocalBody: string;
        revocationAbsentBody: string;
        stepOwnerTitle: string;
        stepOwnerBody: string;
        stepSignTitle: string;
        stepSignBody: string;
        stepSubmitTitle: string;
        stepSubmitBody: string;
        pillRevoked: string;
        pillExpired: string;
        pillNotStarted: string;
        pillActive: string;
        loading: string;
        readFaultHeading: string;
        retry: string;
        statusReadError: string;
        receiptsReadError: string;
    }
> = {
    en: {
        mobileHomeAria: "Mapae home",
        refreshAria: "Refresh on-chain state",
        myAgents: "My agents",
        landingAria: "Mapae Studio — Go to the Mapae homepage",
        navAria: "Studio menu",
        grantNavAria: "Open grant menu",
        openGrantLabel: "OPEN GRANT",
        createGrant: "Create a grant",
        aboutMapae: "About Mapae",
        market: "AI market",
        techDocs: "Technical docs",
        footCaption: "TESTNET · WALLET SIGNING",
        availableNow: "Available now",
        haltRevoked: {
            label: "No longer available",
            note: "This permission was revoked on chain. The payer account refuses any payment that presents it, whatever the cap below says.",
        },
        haltExpired: {
            label: "No longer available",
            note: "This permission is past its expiry. The payer account refuses any payment that presents it, whatever the cap below says.",
        },
        haltNotStarted: {
            label: "Not yet available",
            note: "This permission has not reached its start time. Payments made with it are rejected until then.",
        },
        balanceNote: (cap, balance) =>
            `The cap is ${cap} ${MOCK_USDC.symbol}, but the payer account balance is ${balance} ${MOCK_USDC.symbol}. Fund the payer account with ${MOCK_USDC.symbol} to pay.`,
        usageAria: "Current period usage",
        spentLegend: (amount) => `Spent ${amount} ${MOCK_USDC.symbol}`,
        capLegend: (amount) => `Cap ${amount} ${MOCK_USDC.symbol}`,
        noCapCaveat: "This delegation has no period cap caveat.",
        faucetAction: "Get testnet tokens",
        faucetHint: `${MOCK_USDC.symbol} (testnet, not real money) for this payer account comes from faucet.mapae.io: connect the owner wallet there and follow @mapae_io.`,
        metricsAria: "Key permission details",
        payerAccount: "Payer account",
        payerAccountDetail: "The smart account holding the funds",
        period: "Period",
        noLimit: "No limit",
        currentPeriodDetail: (period) => `Now in period #${period}`,
        firstPeriodPending: "First period not started yet",
        expiry: "Expiry",
        notSet: "Not set",
        alreadyExpired: "Already expired",
        chainTime: "By chain time",
        delegationDepth: "Delegation depth",
        depthValue: (links) => `${links} ${links === 1 ? "link" : "links"}`,
        depthIndirect: "Intermediate links may be narrower",
        depthDirect: "Direct delegation",
        engravingTitle: "The engraving the chain reads",
        fullHistory: "Full history",
        since: (timestamp) => `Since ${timestamp}`,
        lastBlocks: (blocks) => `Last ${blocks} blocks`,
        settlementsInWindow: "Settlements found in this window",
        readWindow: "Read window",
        readWindowDetail: "Checked the selected GIWA block range.",
        onchainActivity: "On-chain activity",
        emptyWindowTitle: "No settlements in this window.",
        emptyWindowNote: (fromBlock) =>
            `This does not necessarily mean no payment ever happened. The current window starts at block ${fromBlock}.`,
        periodTotal: (amount) => `Period total ${amount} ${MOCK_USDC.symbol}`,
        revokedHeading: "This permission has already been revoked.",
        expiredHeading: "This permission has expired.",
        ownerOnlyHeading: "Only the owner can end this permission.",
        killSwitchBody:
            "Sign with the owner wallet to request revocation. Once confirmed on chain, this permission can no longer be used to pay.",
        capCheckTitle: "Cap enforcement",
        capCheckBody:
            "The contract checks the amount and period at each payment.",
        ownerCheckTitle: "Owner verification",
        ownerCheckBody: "The revocation signer must match the smart account's actual owner.",
        inputCheckTitle: "Input handling",
        inputCheckBody:
            "The permission code is kept in this browser so a reload does not destroy a grant you have not settled yet — never sent to a server, never written to a URL. The agent session key is never stored at all.",
        revocationPathTitle: "Revocation path",
        revocationSponsoredBody:
            "The revocation deposit is covered by the sponsor. Signing authority stays with the owner wallet alone.",
        revocationLocalBody: "A revocation submitter is configured in this local environment.",
        revocationAbsentBody: "No revocation endpoint is configured.",
        stepOwnerTitle: "Owner wallet check",
        stepOwnerBody: "The connected wallet is checked against the smart account owner first.",
        stepSignTitle: "Sign with your wallet",
        stepSignBody:
            "Check the GIWA network and the permission, then sign the revocation.",
        stepSubmitTitle: "Confirm revocation",
        stepSubmitBody:
            "Wait for the status to change to Revoked. Previous payments remain in your history.",
        pillRevoked: "Revoked",
        pillExpired: "Expired",
        pillNotStarted: "Not started",
        pillActive: "Active",
        loading: "Reading permission state from GIWA",
        readFaultHeading: "Could not read chain state.",
        retry: "Try again",
        statusReadError: "Check the GIWA connection and try again.",
        receiptsReadError:
            "Could not read settlement events. Check the read window or the RPC status.",
    },
    ko: {
        mobileHomeAria: "Mapae 홈",
        refreshAria: "온체인 상태 새로고침",
        myAgents: "내 에이전트",
        landingAria: "Mapae Studio — 마패 홈으로 이동",
        navAria: "Studio 메뉴",
        grantNavAria: "열린 권한 메뉴",
        openGrantLabel: "열린 권한",
        createGrant: "권한 만들기",
        aboutMapae: "Mapae 소개",
        market: "AI 마켓",
        techDocs: "기술 문서",
        footCaption: "테스트넷 · 지갑 서명",
        availableNow: "현재 사용 가능",
        haltRevoked: {
            label: "더 이상 사용 불가",
            note: "이 권한은 온체인에서 회수되었습니다. 아래 한도와 무관하게, 이 권한을 제시하는 결제는 페이어 계정이 거부합니다.",
        },
        haltExpired: {
            label: "더 이상 사용 불가",
            note: "이 권한은 만료되었습니다. 아래 한도와 무관하게, 이 권한을 제시하는 결제는 페이어 계정이 거부합니다.",
        },
        haltNotStarted: {
            label: "아직 사용 불가",
            note: "이 권한은 아직 시작 시각에 도달하지 않았습니다. 그때까지의 결제는 거부됩니다.",
        },
        balanceNote: (cap, balance) =>
            `한도는 ${cap} ${MOCK_USDC.symbol}이지만 지불 계정 잔액이 ${balance} ${MOCK_USDC.symbol}입니다. 결제하려면 지불 계정에 ${MOCK_USDC.symbol}를 채워 주세요.`,
        usageAria: "현재 주기 사용률",
        spentLegend: (amount) => `사용 ${amount} ${MOCK_USDC.symbol}`,
        capLegend: (amount) => `한도 ${amount} ${MOCK_USDC.symbol}`,
        noCapCaveat: "이 위임에는 주기 한도 caveat이 없습니다.",
        faucetAction: "테스트넷 토큰 받기",
        faucetHint: `이 지불 계정에 넣을 ${MOCK_USDC.symbol}(테스트넷, 실제 돈 아님)는 faucet.mapae.io에서 받아요. 소유자 지갑을 연결하고 @mapae_io를 팔로우하면 돼요.`,
        metricsAria: "권한 핵심 정보",
        payerAccount: "지불 계정",
        payerAccountDetail: "자금이 보관된 스마트 계정",
        period: "주기",
        noLimit: "제한 없음",
        currentPeriodDetail: (period) => `현재 #${period} 주기`,
        firstPeriodPending: "아직 첫 주기 시작 전",
        expiry: "만료",
        notSet: "설정 없음",
        alreadyExpired: "이미 만료된 권한",
        chainTime: "체인 시각 기준",
        delegationDepth: "위임 깊이",
        depthValue: (links) => `${links}단`,
        depthIndirect: "중간 위임의 한도가 더 낮을 수 있음",
        depthDirect: "직접 위임",
        engravingTitle: "체인에 기록된 조건",
        fullHistory: "전체 이력",
        since: (timestamp) => `${timestamp} 이후`,
        lastBlocks: (blocks) => `최근 ${blocks} 블록`,
        settlementsInWindow: "조회 구간에서 확인된 정산",
        readWindow: "조회 범위",
        readWindowDetail: "선택한 구간의 GIWA 블록을 확인했습니다.",
        onchainActivity: "온체인 활동",
        emptyWindowTitle: "이 조회 구간에는 정산이 없습니다.",
        emptyWindowNote: (fromBlock) =>
            `이는 결제가 한 번도 없었다는 뜻이 아닐 수 있습니다. 현재 창은 블록 ${fromBlock}부터 시작합니다.`,
        periodTotal: (amount) => `주기 누적 ${amount} ${MOCK_USDC.symbol}`,
        revokedHeading: "이 권한은 이미 회수되었습니다.",
        expiredHeading: "이 권한은 만료되었습니다.",
        ownerOnlyHeading: "소유자만 권한을 끝낼 수 있습니다.",
        killSwitchBody:
            "소유자 지갑으로 서명하면 체인에 회수 요청을 보냅니다. 처리가 끝나면 이 권한으로 더 이상 결제할 수 없습니다.",
        capCheckTitle: "결제 한도",
        capCheckBody:
            "체인에서 결제할 때마다 금액과 기간이 승인한 범위 안에 있는지 확인합니다.",
        ownerCheckTitle: "소유자 검증",
        ownerCheckBody: "이 결제 계정을 소유한 지갑만 권한을 회수할 수 있습니다.",
        inputCheckTitle: "권한 코드 보관",
        inputCheckBody:
            "권한 코드는 이 브라우저에 보관합니다. 서버나 URL에 남기지 않습니다. 새 에이전트 키는 탭을 닫으면 사라집니다.",
        revocationPathTitle: "회수 경로",
        revocationSponsoredBody:
            "스폰서가 회수에 필요한 예치금을 대신 냅니다. 소유자 지갑의 서명은 필요합니다.",
        revocationLocalBody: "이 로컬 환경에는 회수 제출기가 구성되어 있습니다.",
        revocationAbsentBody: "이 환경에서는 회수 요청을 보낼 수 없습니다.",
        stepOwnerTitle: "소유자 지갑 확인",
        stepOwnerBody: "연결한 지갑이 결제 계정의 소유자인지 확인합니다.",
        stepSignTitle: "지갑에서 서명",
        stepSignBody: "GIWA 네트워크와 회수할 권한을 확인하고 지갑에서 서명합니다.",
        stepSubmitTitle: "회수 결과 확인",
        stepSubmitBody:
            "제출 후 상태가 ‘회수됨’으로 바뀌었는지 확인하세요. 이전 결제 내역은 그대로 남습니다.",
        pillRevoked: "회수됨",
        pillExpired: "만료됨",
        pillNotStarted: "미개시",
        pillActive: "유효",
        loading: "GIWA에서 권한 상태를 읽고 있습니다",
        readFaultHeading: "체인 상태를 읽지 못했습니다.",
        retry: "다시 시도",
        statusReadError: "GIWA에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.",
        receiptsReadError:
            "정산 이벤트를 읽지 못했습니다. 조회 범위 또는 RPC 상태를 확인해 주세요.",
    },
};

export function Studio() {
    return (
        <Web3Providers>
            <StudioBody />
        </Web3Providers>
    );
}

function StudioBody() {
    const {locale} = useLocale();
    const t = COPY[locale];
    const [loadedRaw, setLoadedRaw] = useState("");
    const [section, setSection] = useState<StudioSection>("create");
    /** Set only by an agent card's "New permission for this agent"; any other entry clears it. */
    const [newGrantAgent, setNewGrantAgent] = useState<ExistingAgent>();
    const library = useGrantLibrary();
    const [refreshKey, setRefreshKey] = useState(0);
    const [created, setCreated] = useState<"key" | "code">();
    const [recovery, setRecovery] = useState<"reading" | "failed" | number>();
    const recoveryRun = useRef(0);
    const {address: owner} = useAccount();

    useEffect(() => {
        setRecovery(undefined);
        setCreated(undefined);
        return () => {recoveryRun.current++;};
    }, [owner]);

    const loadedState = useMemo(() => parsePermissionContext(loadedRaw), [loadedRaw]);
    const permission = loadedState.kind === "ok" ? loadedState : undefined;
    const [confirmed, setConfirmed] = useState(() => new Set<DelegationStatus["delegationHash"]>());
    const read = useDelegationStatus(permission, refreshKey);
    // A confirmed on-chain revocation cannot be undone by a stale replica.
    const status = read.kind === "ok" && confirmed.has(read.value.delegationHash)
        ? {kind: "ok" as const, value: {...read.value, revoked: true}} : read;
    const delegationHash =
        status.kind === "ok" ? status.value.delegationHash : undefined;
    const receipts = useSettlementReceipts(
        delegationHash,
        Boolean(permission) && section === "activity",
        refreshKey,
    );

    // The activity tab already reads confirmed receipts. Don't issue an
    // extra RPC or transmit anything from a receipt for this observation.
    useEffect(() => {
        if (receipts.kind === "ok" && receipts.value.receipts.length > 0) {
            trackEngagement({event: "studio_payment_seen", locale});
        }
    }, [receipts, locale]);

    function openGrant(grant: SessionGrant) {
        setCreated(undefined);
        setLoadedRaw(grant.artifact.permissionContext);
        setSection("overview");
    }

    /**
     * An unplaced grant — signed, but its payer account was not deployed or the signature
     * could not be verified against it — is kept but not opened. Opening it would switch
     * the section and unmount `GrantOnboarding` in the same render as the alert that says
     * which half failed, so the owner would see a finished grant and never the sentence.
     */
    function addGrant(grant: SessionGrant, placement: GrantPlacement = "placed") {
        library.add(grant);
        if (placement === "placed") openGrant(grant);
    }

    /**
     * Rebuild settled grants from the chain and merge them in.
     *
     * Complements the local store rather than replacing it: this finds grants that have
     * paid at least once — including ones signed on another browser or another machine —
     * while the store covers the ones that never settled and therefore exist nowhere else.
     * Recovered entries carry no agent key, because the chain never held one.
     */
    async function recoverFromChain() {
        if (!owner || !library.hydrated || recovery === "reading") return;
        const run = ++recoveryRun.current;
        setRecovery("reading");
        try {
            const head = await publicClient.getBlockNumber();
            const recovered = await recoverGrantsFromChain({
                owner,
                fromBlock: head > RECEIPT_LOOKBACK_BLOCKS ? head - RECEIPT_LOOKBACK_BLOCKS : 0n,
                locale,
            });
            // Only genuinely new contexts are added. `add` replaces on a context match, so
            // adding blindly would rename a grant the owner already named to "Recovered
            // agent" — recovery must not overwrite what it was meant to rescue.
            if (run !== recoveryRun.current) return;
            const known = new Set(library.grants.map((item) => item.artifact.permissionContext));
            let added = 0;
            for (const grant of recovered) {
                if (known.has(grant.artifact.permissionContext)) continue;
                known.add(grant.artifact.permissionContext);
                library.add(grant);
                added++;
            }
            setRecovery(added);
        } catch {
            if (run === recoveryRun.current) setRecovery("failed");
        }
    }

    function forgetGrant(permissionContext: `0x${string}`) {
        library.forget(permissionContext);
        // Forgetting the grant that is currently open would otherwise leave the workspace
        // rendering a permission the list no longer offers a way back to.
        if (permissionContext === loadedRaw) chooseAnotherPermission();
    }

    async function importPermission(permissionContext: `0x${string}`) {
        const grant = importedSessionGrant(permissionContext, locale);
        await verifyPermissionArtifact(grant.artifact, locale);
        addGrant(grant);
    }

    function changeSection(next: StudioSection) {
        setCreated(undefined);
        if (next === "create") setNewGrantAgent(undefined);
        setSection(next);
    }

    function createForAgent(grant: SessionGrant) {
        setNewGrantAgent({delegate: grant.artifact.delegate, name: grant.name});
        setSection("create");
    }

    function chooseAnotherPermission() {
        setLoadedRaw("");
        setSection("agents");
    }

    const detailSection: DetailSection =
        section === "overview" || section === "activity" || section === "security"
            ? section
            : "overview";
    const meta = SECTION_META[detailSection];
    const sectionCopy = STUDIO_SECTIONS[locale][detailSection];

    return (
        <div className="studio-shell mapae-inverse">
            <StudioSidebar
                section={section}
                activeGrant={
                    permission
                        ? {
                              // The library holds the name its owner typed; a permission
                              // opened by paste alone has none, and the delegate address
                              // is then the only honest label.
                              name: library.grants.find(
                                  (item) => item.artifact.permissionContext === loadedRaw,
                              )?.name,
                              delegate: permission.root.delegate as Address,
                          }
                        : undefined
                }
                onSectionChange={changeSection}
            />

            <main className="studio-main">
                <header className="studio-topbar">
                    <a className="studio-mobile-brand" href={localizeUrl(landingUrl, locale)} aria-label={t.mobileHomeAria}>
                        <span className="studio-mobile-mark">
                            <PassEmblem size={18} />
                        </span>
                        <Wordmark height={14} />
                    </a>
                    <div className="studio-topbar-meta">
                        <div className="studio-network" title={`${chain.name} · chain ${chain.id}`}>
                            <i aria-hidden="true" />
                            <span>{chain.name}</span>
                        </div>
                        <AccountChip />
                        <LocaleSwitch />
                    </div>
                </header>

                {section === "create" ? (
                    <GrantOnboarding
                        // Remounted per agent: the form reads `agent` once into its draft.
                        key={newGrantAgent?.delegate ?? "new-agent"}
                        agent={newGrantAgent}
                        onGranted={(grant, placement) => {
                            addGrant(grant, placement);
                            if (placement === "placed") {
                                setCreated(grant.agentKey ? "key" : "code");
                                trackEngagement({event: "studio_granted", locale});
                            }
                        }}
                        onImported={importPermission}
                    />
                ) : section === "agents" || !permission ? (
                    <AgentCenter key={owner} owner={owner} confirmed={confirmed}
                        grants={library.hydrated ? library.grants : undefined}
                        selectedContext={loadedRaw}
                        onSelect={openGrant}
                        onCreate={() => changeSection("create")}
                        onCreateForAgent={createForAgent}
                        onForget={forgetGrant}
                        onRecover={recoverFromChain}
                        recovery={recovery}
                        onRevoked={hash => {
                            setConfirmed(previous => new Set(previous).add(hash));
                            trackEngagement({event: "studio_revoked", locale});
                        }}
                    />
                ) : (
                    <div className="studio-workspace">
                        {created && section === "overview" && (
                            <div className="studio-created mapae-success">
                                <ConfirmedIcon size={22} aria-hidden="true" />
                                <div role="status">
                                    <strong>{locale === "ko" ? "결제 권한을 만들었습니다." : "Permission created."}</strong>
                                    <p>{created === "key"
                                        ? locale === "ko" ? "탭을 닫기 전에 내 에이전트에서 새 키와 권한 코드를 안전하게 보관하세요." : "Save the new key and permission code in My agents before closing this tab."
                                        : locale === "ko" ? "내 에이전트에서 권한 코드를 복사해 연결하세요." : "Copy the permission code from My agents to connect your agent."}</p>
                                </div>
                                <button type="button" className="mapae-action mapae-action-secondary mapae-action-small" onClick={() => changeSection("agents")}>
                                    {locale === "ko" ? "내 에이전트" : "My agents"}
                                </button>
                            </div>
                        )}
                        {/* The sidebar's grant sub-nav does not fit the phone tab bar, so the
                            three detail screens get their own row at the top of the page. */}
                        <nav className="studio-segmented studio-detail-tabs" aria-label={t.grantNavAria}>
                            {(Object.keys(SECTION_META) as DetailSection[]).map((key) => (
                                <button
                                    type="button"
                                    key={key}
                                    data-active={section === key}
                                    aria-current={section === key ? "page" : undefined}
                                    onClick={() => changeSection(key)}
                                >
                                    {STUDIO_SECTIONS[locale][key].label}
                                </button>
                            ))}
                        </nav>
                        <header className="studio-page-head">
                            <div>
                                <span className="studio-kicker">{locale === "ko" ? section === "overview" ? "결제 권한" : section === "activity" ? "결제 내역" : "소유자 관리" : meta.eyebrow}</span>
                                <h1>{sectionCopy.title}</h1>
                                <p>{sectionCopy.description}</p>
                            </div>
                            <div className="studio-head-actions">
                                <button
                                    type="button"
                                    className="mapae-action mapae-action-secondary studio-icon-action"
                                    aria-label={t.refreshAria}
                                    title={t.refreshAria}
                                    onClick={() => setRefreshKey((value) => value + 1)}
                                >
                                    <RefreshIcon size={17} />
                                </button>
                                <button
                                    type="button"
                                    className="mapae-action mapae-action-secondary"
                                    onClick={chooseAnotherPermission}
                                >
                                    {t.myAgents}
                                </button>
                            </div>
                        </header>

                        {status.kind === "loading" || status.kind === "idle" ? (
                            <LoadingWorkspace />
                        ) : status.kind === "error" ? (
                            <ReadFault
                                reason={status.reason}
                                onRetry={() => setRefreshKey((value) => value + 1)}
                            />
                        ) : section === "overview" ? (
                            <Overview permission={permission} status={status.value} />
                        ) : section === "activity" ? (
                            <ActivityView receipts={receipts} />
                        ) : (
                            <SecurityView
                                permission={permission}
                                status={status.value}
                                onRevoked={() => {
                                    setConfirmed(previous => new Set(previous).add(status.value.delegationHash));
                                    trackEngagement({event: "studio_revoked", locale});
                                }}
                            />
                        )}
                    </div>
                )}
            </main>
        </div>
    );
}

function StudioSidebar({
    section,
    activeGrant,
    onSectionChange,
}: {
    section: StudioSection;
    /**
     * The grant whose detail screens are open, or `undefined` when none is. Carries the
     * label rather than a boolean because the three detail sections belong *to* a grant —
     * a flat nav that only knows "some permission is loaded" cannot say which, and with
     * several agents registered that is the question the screen has to answer first.
     */
    activeGrant: {name?: string; delegate: Address} | undefined;
    onSectionChange: (section: StudioSection) => void;
}) {
    const {locale} = useLocale();
    const t = COPY[locale];
    return (
        <aside className="studio-sidebar">
            <a className="studio-brand" href={localizeUrl(landingUrl, locale)} aria-label={t.landingAria}>
                <span>
                    <PassEmblem size={27} />
                </span>
                <span className="studio-brand-copy">
                    <Wordmark height={15} />
                    <small>STUDIO</small>
                </span>
            </a>

            <nav className="studio-nav" aria-label={t.navAria}>
                <button
                    type="button"
                    data-active={section === "create"}
                    onClick={() => onSectionChange("create")}
                >
                    <PermissionIcon size={18} />
                    <span>{t.createGrant}</span>
                </button>
                <button
                    type="button"
                    data-active={section === "agents"}
                    onClick={() => onSectionChange("agents")}
                >
                    <PaymentCardsIcon size={18} />
                    <span>{t.myAgents}</span>
                </button>
                <a href={localizeUrl(marketplaceUrl, locale)} target="_blank" rel="noopener noreferrer">
                    <ArrowUpRightIcon size={18} aria-hidden="true" />
                    <span>{t.market}</span>
                </a>
            </nav>

            {activeGrant ? (
                <div className="studio-nav-group">
                    <button
                        type="button"
                        className="studio-nav-group-head"
                        onClick={() => onSectionChange("agents")}
                    >
                        <span className="studio-kicker">{t.openGrantLabel}</span>
                        <strong>{activeGrant.name ?? short(activeGrant.delegate)}</strong>
                        <small>{short(activeGrant.delegate)}</small>
                    </button>
                    <nav className="studio-nav studio-nav-sub" aria-label={t.grantNavAria}>
                        {(Object.entries(SECTION_META) as Array<
                            [DetailSection, (typeof SECTION_META)[DetailSection]]
                        >).map(([key, item]) => {
                            const Icon = item.icon;
                            return (
                                <button
                                    type="button"
                                    key={key}
                                    data-active={section === key}
                                    onClick={() => onSectionChange(key)}
                                >
                                    <Icon size={18} />
                                    <span>{STUDIO_SECTIONS[locale][key].label}</span>
                                </button>
                            );
                        })}
                    </nav>
                </div>
            ) : null}

            <div className="studio-sidebar-foot">
                <a href={localizeUrl(landingUrl, locale)}>
                    <ArrowLeftIcon size={15} />
                    <span>{t.aboutMapae}</span>
                </a>
                <a href={locale === "ko" ? `${docsUrl}/readme.ko` : docsUrl} target="_blank" rel="noreferrer noopener">
                    <ArrowUpRightIcon size={15} />
                    <span>{t.techDocs}</span>
                </a>
                <p>{t.footCaption}</p>
            </div>
        </aside>
    );
}

/**
 * The payer's token balance, read again whenever the window regains focus — the faucet
 * opens in its own tab, and coming back from it is when the number changes.
 *
 * Deliberately separate from `readDelegationStatus`: that function reads the enforcers,
 * which know the cap and nothing about the balance. Folding a token read into it would put
 * an ERC-20 dependency inside the delegation package for the benefit of one screen.
 */
function usePayerBalance(payer: `0x${string}` | undefined): bigint | undefined {
    const [balance, setBalance] = useState<bigint | undefined>(undefined);
    const [focus, setFocus] = useState(0);
    useEffect(() => {
        const again = () => setFocus((n) => n + 1);
        window.addEventListener("focus", again);
        return () => window.removeEventListener("focus", again);
    }, []);
    useEffect(() => {
        if (!payer) {
            setBalance(undefined);
            return;
        }
        let current = true;
        void readPayerBalance(payer).then((value) => {
            if (current) setBalance(value);
        });
        return () => {
            current = false;
        };
    }, [payer, focus]);
    return balance;
}

function Overview({
    permission,
    status,
}: {
    permission: LoadedPermission;
    status: DelegationStatus;
}) {
    const {locale} = useLocale();
    const t = COPY[locale];
    const balance = usePayerBalance(permission.root.delegator as `0x${string}`);
    const started = (status.currentPeriod ?? 0n) > 0n;
    const live = !status.revoked && !status.expired && !status.notYetActive && status.currentPeriod !== 0n;
    const budget = currentBudget(status);
    const cap = budget?.cap;
    const remaining = budget?.remaining;
    const available = budget?.available;
    // One verdict, rendered twice — the headline number and the note under it have to agree
    // about which constraint is binding, and computing them separately is how the headline
    // came to read the full cap over a revoked permission.
    const verdict =
        available === undefined ? undefined : judgeSpendable({available, balance, halted: !live});
    const halt = status.revoked
        ? t.haltRevoked
        : status.expired
          ? t.haltExpired
          : status.notYetActive
            ? t.haltNotStarted
            : undefined;
    const spent =
        cap === undefined || remaining === undefined || cap <= remaining ? 0n : cap - remaining;
    const usedPercent =
        cap === undefined || remaining === undefined ? 0 : struckPercent(cap, remaining);

    return (
        <div className="studio-overview">
            <section className="studio-authority-card" data-halted={!live}>
                <div className="studio-authority-copy">
                    <div className="studio-card-label">
                        <span>{locale === "ko" ? "현재 지출 권한" : "CURRENT SPENDING AUTHORITY"}</span>
                        <StatusPill status={status} />
                    </div>

                    {verdict !== undefined && available !== undefined && cap !== undefined ? (
                        <>
                            <p className="studio-amount-label">
                                {halt ? halt.label : t.availableNow}
                            </p>
                            <div className="studio-amount" data-halted={!live}>
                                <strong>{fromTokenAmount(verdict.spendable)}</strong>
                                <span>{MOCK_USDC.symbol}</span>
                            </div>
                            {verdict.limitedBy === "halted" && halt ? (
                                // Why the number is zero. Without it the card reads as an
                                // account that ran out of money, which is a different
                                // problem with a different fix.
                                <p className="studio-amount-note">{halt.note}</p>
                            ) : verdict.limitedBy === "balance" ? (
                                // The cap is not the binding constraint right now. Saying
                                // so here is the difference between a user who funds the
                                // account and one who reads an unexplained payment failure.
                                <p className="studio-amount-note">
                                    {t.balanceNote(
                                        fromTokenAmount(available),
                                        fromTokenAmount(balance ?? 0n),
                                    )}
                                </p>
                            ) : null}
                            <div
                                className="studio-cap-track"
                                role="progressbar"
                                aria-label={t.usageAria}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={Math.round(usedPercent)}
                            >
                                <i
                                    // Through the CSSOM, not a `style` attribute. The
                                    // document's `style-src` carries no `'unsafe-inline'`,
                                    // and `security.test.ts` holds the whole tree to "no
                                    // `style` attribute" so that stays provable: this
                                    // screen renders only on the client today, where React
                                    // would write the prop through the CSSOM anyway, but a
                                    // server render of it would ship an attribute the policy
                                    // refuses. The callback runs on every commit, so a
                                    // remounted bar starts at its width too.
                                    ref={(fill) => {
                                        if (fill) fill.style.width = `${usedPercent}%`;
                                    }}
                                />
                            </div>
                            {status.lifetimeTotal && status.lifetimeRemaining !== undefined && <p className="studio-amount-note">
                                {locale === "ko" ? "총한도 잔여 / 승인액" : "Lifetime left / approved"} {fromTokenAmount(status.lifetimeRemaining)} / {fromTokenAmount(status.lifetimeTotal.maxAmount)} {MOCK_USDC.symbol}
                            </p>}
                            <div className="studio-cap-legend">
                                <span>{t.spentLegend(fromTokenAmount(spent))}</span>
                                <span>{t.capLegend(fromTokenAmount(cap))}</span>
                            </div>
                        </>
                    ) : (
                        <div className="studio-no-cap">
                            <LimitIcon size={30} />
                            <p>{t.noCapCaveat}</p>
                        </div>
                    )}
                    <div className="studio-topup">
                        <a className="mapae-action mapae-action-secondary" href={localizeUrl(faucetUrl, locale)} target="_blank" rel="noreferrer noopener">
                            <FaucetIcon size={14} />
                            {t.faucetAction}
                        </a>
                        <p className="studio-amount-note">{t.faucetHint}</p>
                    </div>
                </div>

                <div className="studio-authority-emblem" aria-hidden="true">
                    <span className="studio-authority-ring" />
                    <span className="studio-authority-disc">
                        <PassEmblem size={104} />
                    </span>
                </div>
            </section>

            <section className="studio-metric-grid" aria-label={t.metricsAria}>
                <Metric
                    icon={PaymentCardsIcon}
                    label={t.payerAccount}
                    value={short(status.delegator)}
                    detail={t.payerAccountDetail}
                    href={explorerAddressUrl(status.delegator)}
                />
                <Metric
                    icon={ClockIcon}
                    label={t.period}
                    value={
                        status.limit
                            ? formatDuration(status.limit.periodDuration, locale)
                            : t.noLimit
                    }
                    detail={
                        started
                            ? t.currentPeriodDetail(String(status.currentPeriod))
                            : t.firstPeriodPending
                    }
                />
                <Metric
                    icon={RestartTimerIcon}
                    label={t.expiry}
                    value={
                        status.validity?.notAfter
                            ? formatTimestamp(status.validity.notAfter, locale)
                            : t.notSet
                    }
                    detail={status.expired ? t.alreadyExpired : t.chainTime}
                />
                <Metric
                    icon={KeyIcon}
                    label={t.delegationDepth}
                    value={t.depthValue(permission.links)}
                    detail={permission.links > 1 ? t.depthIndirect : t.depthDirect}
                />
            </section>

            <section className="studio-detail-card">
                <header>
                    <div>
                        <span className="studio-kicker">{locale === "ko" ? "권한 상세" : "AUTHORITY DETAILS"}</span>
                        <h2>{t.engravingTitle}</h2>
                    </div>
                    <a
                        href={explorerAddressUrl(status.delegator)}
                        target="_blank"
                        rel="noreferrer noopener"
                    >
                        Explorer
                        <ArrowUpRightIcon size={15} />
                    </a>
                </header>
                <dl className="studio-detail-list">
                    <DetailRow label="Delegator" value={status.delegator} />
                    <DetailRow label="Delegate" value={status.delegate} />
                    <DetailRow label="Delegation hash" value={status.delegationHash} />
                    {status.limit ? (
                        <DetailRow label="Asset" value={status.limit.token} />
                    ) : null}
                    {status.validity?.notBefore ? (
                        <DetailRow
                            label="Starts"
                            value={formatTimestamp(status.validity.notBefore, locale)}
                        />
                    ) : null}
                </dl>
            </section>
        </div>
    );
}

function Metric({
    icon: Icon,
    label,
    value,
    detail,
    href,
}: {
    icon: MapaeIcon;
    label: string;
    value: string;
    detail: string;
    href?: string;
}) {
    const content = (
        <>
            <i aria-hidden="true">
                <Icon size={19} />
            </i>
            <span>{label}</span>
            <strong>{value}</strong>
            <small>{detail}</small>
            {href ? <ArrowUpRightIcon className="studio-metric-arrow" size={15} /> : null}
        </>
    );

    return href ? (
        <a className="studio-metric" href={href} target="_blank" rel="noreferrer noopener">
            {content}
        </a>
    ) : (
        <article className="studio-metric">{content}</article>
    );
}

function DetailRow({label, value}: {label: string; value: string}) {
    return (
        <div>
            <dt>{label}</dt>
            <dd>{value}</dd>
        </div>
    );
}

function ActivityView({receipts}: {receipts: ReadState<ReceiptWindow>}) {
    const {locale} = useLocale();
    const t = COPY[locale];
    if (receipts.kind === "loading" || receipts.kind === "idle") {
        return <LoadingWorkspace compact />;
    }
    if (receipts.kind === "error") {
        return <ReadFault reason={receipts.reason} />;
    }

    const {receipts: rows, fromBlock, openedAt} = receipts.value;
    const windowLabel =
        fromBlock === 0n
            ? t.fullHistory
            : openedAt
              ? t.since(formatTimestamp(openedAt, locale))
              : t.lastBlocks(String(RECEIPT_LOOKBACK_BLOCKS));

    return (
        <div className="studio-activity-view">
            <section className="studio-activity-summary">
                <div>
                    <span className="studio-kicker">{locale === "ko" ? "결제 영수증" : "SETTLEMENT RECEIPTS"}</span>
                    <strong>{rows.length}</strong>
                    <p>{t.settlementsInWindow}</p>
                </div>
                <div>
                    <span>{t.readWindow}</span>
                    <strong>{windowLabel}</strong>
                    <p>{t.readWindowDetail}</p>
                </div>
            </section>

            <section className="studio-receipt-card">
                <header>
                    <h2>{t.onchainActivity}</h2>
                    <span>ERC20PeriodTransferEnforcer</span>
                </header>
                {rows.length === 0 ? (
                    <div className="studio-empty-activity">
                        <ActivityIcon size={26} />
                        <h3>{t.emptyWindowTitle}</h3>
                        <p>{t.emptyWindowNote(String(fromBlock))}</p>
                    </div>
                ) : (
                    <div className="studio-receipt-list">
                        {rows
                            .slice()
                            .reverse()
                            .map((receipt) => (
                                <a
                                    key={receipt.transactionHash}
                                    href={explorerTxUrl(receipt.transactionHash)}
                                    target="_blank"
                                    rel="noreferrer noopener"
                                >
                                    <i aria-hidden="true">
                                        <ReceiptIcon size={17} aria-hidden="true" />
                                    </i>
                                    <div>
                                        <strong>
                                            {receipt.amount !== undefined
                                                ? `${fromTokenAmount(receipt.amount)} ${MOCK_USDC.symbol}`
                                                : t.periodTotal(
                                                      fromTokenAmount(
                                                          receipt.transferredInCurrentPeriod,
                                                      ),
                                                  )}
                                        </strong>
                                        <span>
                                            {formatTimestamp(receipt.transferTimestamp, locale)}
                                        </span>
                                    </div>
                                    <code>{short(receipt.transactionHash)}</code>
                                    <ArrowUpRightIcon size={17} />
                                </a>
                            ))}
                    </div>
                )}
            </section>
        </div>
    );
}

function SecurityView({
    permission,
    status,
    onRevoked,
}: {
    permission: LoadedPermission;
    status: DelegationStatus;
    onRevoked: () => void;
}) {
    const {locale} = useLocale();
    const t = COPY[locale];
    const submitter = submitterAvailability();
    const sponsored = publicSubmitterAvailability();
    const halted = status.revoked || status.expired;

    return (
        <div className="studio-security-view">
            <section className="studio-revoke-card" data-halted={halted}>
                <div className="studio-revoke-icon" aria-hidden="true">
                    {halted ? <RevokeIcon size={28} /> : <RestoreKeyIcon size={28} />}
                </div>
                <div>
                    <span className="studio-kicker">{locale === "ko" ? "권한 회수" : "OWNER KILL SWITCH"}</span>
                    <h2>
                        {status.revoked
                            ? t.revokedHeading
                            : status.expired
                              ? t.expiredHeading
                              : t.ownerOnlyHeading}
                    </h2>
                    <p>{t.killSwitchBody}</p>
                    {status.revoked ? null : (
                        <RevokeButton
                            key={permission.context}
                            delegation={permission.root}
                            permissionContext={permission.context}
                            revoked={status.revoked}
                            onRevoked={onRevoked}
                        />
                    )}
                </div>
                <StatusPill status={status} />
            </section>

            <section className="studio-security-grid">
                <SecurityCheck
                    icon={ShieldCheckIcon}
                    title={t.capCheckTitle}
                    state={locale === "ko" ? "체인에서 확인" : "On chain"}
                    body={t.capCheckBody}
                />
                <SecurityCheck
                    icon={FingerprintIcon}
                    title={t.ownerCheckTitle}
                    state={locale === "ko" ? "지갑 서명" : "Owner signature"}
                    body={t.ownerCheckBody}
                />
                <SecurityCheck
                    icon={PrivateLockIcon}
                    title={t.inputCheckTitle}
                    state={locale === "ko" ? "이 브라우저" : "This browser"}
                    body={t.inputCheckBody}
                />
                <SecurityCheck
                    icon={RestoreKeyIcon}
                    title={t.revocationPathTitle}
                    state={
                        sponsored.kind === "configured"
                            ? locale === "ko" ? "비용 대납" : "Sponsored"
                            : submitter.kind === "configured"
                              ? locale === "ko" ? "로컬 연결" : "Local"
                              : locale === "ko" ? "연결 안 됨" : "Not connected"
                    }
                    body={
                        sponsored.kind === "configured"
                            ? t.revocationSponsoredBody
                            : submitter.kind === "configured"
                              ? t.revocationLocalBody
                              : t.revocationAbsentBody
                    }
                />
            </section>

            <section className="studio-security-detail">
                <header>
                    <div>
                        <span className="studio-kicker">{locale === "ko" ? "회수 방법" : "REVOCATION PATH"}</span>
                        <h2>{t.revocationPathTitle}</h2>
                    </div>
                    <span>{permission.links} {locale === "ko" ? "단계 위임" : "link authority"}</span>
                </header>
                <ol>
                    <li>
                        <span>01</span>
                        <div>
                            <strong>{t.stepOwnerTitle}</strong>
                            <p>{t.stepOwnerBody}</p>
                        </div>
                    </li>
                    <li>
                        <span>02</span>
                        <div>
                            <strong>{t.stepSignTitle}</strong>
                            <p>{t.stepSignBody}</p>
                        </div>
                    </li>
                    <li>
                        <span>03</span>
                        <div>
                            <strong>{t.stepSubmitTitle}</strong>
                            <p>{t.stepSubmitBody}</p>
                        </div>
                    </li>
                </ol>
            </section>
        </div>
    );
}

function SecurityCheck({
    icon: Icon,
    title,
    state,
    body,
}: {
    icon: MapaeIcon;
    title: string;
    state: string;
    body: string;
}) {
    return (
        <article className="studio-security-check">
            <i aria-hidden="true">
                <Icon size={20} />
            </i>
            <span>{state}</span>
            <h3>{title}</h3>
            <p>{body}</p>
        </article>
    );
}

function StatusPill({status}: {status: DelegationStatus}) {
    const {locale} = useLocale();
    const t = COPY[locale];
    const state = status.revoked
        ? {label: t.pillRevoked, tone: "halted"}
        : status.expired
          ? {label: t.pillExpired, tone: "halted"}
          : status.notYetActive
            ? {label: t.pillNotStarted, tone: "waiting"}
            : {label: t.pillActive, tone: "live"};

    return (
        <span className="studio-status-pill" data-tone={state.tone}>
            <i aria-hidden="true" />
            {state.label}
        </span>
    );
}

function LoadingWorkspace({compact = false}: {compact?: boolean}) {
    const {locale} = useLocale();
    return (
        <div className="studio-loading" data-compact={compact}>
            <i />
            <span>{COPY[locale].loading}</span>
        </div>
    );
}

function ReadFault({reason, onRetry}: {reason: string; onRetry?: () => void}) {
    const {locale} = useLocale();
    const t = COPY[locale];
    return (
        <div className="studio-read-fault" role="alert">
            <RevokeIcon size={25} />
            <div>
                <h2>{t.readFaultHeading}</h2>
                <p>{reason}</p>
            </div>
            {onRetry ? (
                <button type="button" className="mapae-action mapae-action-secondary" onClick={onRetry}>
                    {t.retry}
                </button>
            ) : null}
        </div>
    );
}

function useDelegationStatus(
    permission: LoadedPermission | undefined,
    refreshKey: number,
): ReadState<DelegationStatus> {
    const {locale} = useLocale();
    const [state, setState] = useState<ReadState<DelegationStatus>>({kind: "idle"});

    useEffect(() => {
        if (!permission) {
            setState({kind: "idle"});
            return;
        }
        let current = true;
        setState({kind: "loading"});
        readDelegationStatus({
            publicClient,
            environment: deployment.environment,
            delegation: permission.root,
        })
            .then((value) => current && setState({kind: "ok", value}))
            .catch(() => {
                if (current) {
                    setState({
                        kind: "error",
                        // `locale` is an effect dependency so a language toggle
                        // re-runs the read: the reason lives in state, and a stale
                        // one would keep rendering in the previous language.
                        reason: COPY[locale].statusReadError,
                    });
                }
            });
        return () => {
            current = false;
        };
    }, [permission, refreshKey, locale]);

    return state;
}

function useSettlementReceipts(
    delegationHash: DelegationStatus["delegationHash"] | undefined,
    enabled: boolean,
    refreshKey: number,
): ReadState<ReceiptWindow> {
    const {locale} = useLocale();
    const [state, setState] = useState<ReadState<ReceiptWindow>>({kind: "idle"});

    useEffect(() => {
        if (!delegationHash || !enabled) {
            setState({kind: "idle"});
            return;
        }
        let current = true;
        setState({kind: "loading"});

        async function read(): Promise<ReceiptWindow> {
            if (!delegationHash) throw new Error("delegation hash is absent");
            const head = await publicClient.getBlockNumber();
            const fromBlock =
                head > RECEIPT_LOOKBACK_BLOCKS ? head - RECEIPT_LOOKBACK_BLOCKS : 0n;
            const [receipts, openedAt] = await Promise.all([
                readSettlementReceipts({
                    publicClient,
                    environment: deployment.environment,
                    delegationHash,
                    fromBlock,
                }),
                publicClient
                    .getBlock({blockNumber: fromBlock})
                    .then((block) => block.timestamp)
                    .catch(() => undefined),
            ]);
            return {receipts, fromBlock, openedAt};
        }

        read()
            .then((value) => current && setState({kind: "ok", value}))
            .catch(() => {
                if (current) {
                    setState({
                        kind: "error",
                        reason: COPY[locale].receiptsReadError,
                    });
                }
            });

        return () => {
            current = false;
        };
    }, [delegationHash, enabled, refreshKey, locale]);

    return state;
}

function formatDuration(seconds: bigint, locale: Locale): string {
    if (seconds <= 0n) return pick(locale, {en: "No limit", ko: "제한 없음"});
    if (seconds % 86_400n === 0n) {
        const days = seconds / 86_400n;
        return pick(locale, {
            en: `${String(days)} ${days === 1n ? "day" : "days"}`,
            ko: `${String(days)}일`,
        });
    }
    if (seconds % 3_600n === 0n) {
        const hours = seconds / 3_600n;
        return pick(locale, {
            en: `${String(hours)} ${hours === 1n ? "hour" : "hours"}`,
            ko: `${String(hours)}시간`,
        });
    }
    if (seconds % 60n === 0n) {
        const minutes = seconds / 60n;
        return pick(locale, {
            en: `${String(minutes)} ${minutes === 1n ? "minute" : "minutes"}`,
            ko: `${String(minutes)}분`,
        });
    }
    return pick(locale, {
        en: `${String(seconds)} ${seconds === 1n ? "second" : "seconds"}`,
        ko: `${String(seconds)}초`,
    });
}
