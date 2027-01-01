import {WalletPicker} from "../components/WalletPicker";
import {ActionProgress} from "../components/ActionProgress";
import {BrandSelect} from "../components/BrandSelect";
import {
    signRootPeriodPermission,
    toMapaeOwnerSmartAccount,
    type PermissionArtifact,
} from "@mapae/delegation/signing";
import {MOCK_USDC} from "@mapae/shared";
import {SCENES} from "../brand/scenes";
import {requestMessage} from "./display";
import {getAddress, isAddress, type Address} from "viem";
import {
    AgentIcon,
    ArrowRightIcon,
    AttentionIcon,
    CheckIcon,
    CoinsIcon,
    KeyIcon,
    LinkIcon,
    PermissionIcon,
    PrivateLockIcon,
    ShieldCheckIcon,
    VerifiedSealIcon,
    VerifiedUserIcon,
    WalletIcon,
} from "../brand/icons";
import {DetailsSummary} from "../components/DetailsSummary";
import {useEffect, useMemo, useRef, useState, type FormEvent} from "react";
import {useAccount, useSwitchChain, useWalletClient} from "wagmi";
import {bootstrapAvailability, chain} from "../lib/config";
import {deployment, publicClient} from "../lib/chain-client";
import {
    requestSponsoredBootstrap,
    signedSessionGrant,
    tokenLabel,
    validateGrantDraft,
    verifyPermissionArtifact,
    type GrantDraft,
    type SessionGrant,
} from "../lib/grant";
import {parsePermissionContext, type ParsedPermission} from "../lib/permission";
import {generateAgentSessionKey, type AgentSessionKey} from "../lib/agent-key";
import {short} from "../lib/dial";
import type {Locale} from "../lib/i18n";
import {useLocale} from "../lib/locale";

const COPY: Record<
    Locale,
    {
        headTitleLead: string;
        headTitleStrong: string;
        headIntro: string;
        s1Title: string;
        s1Desc: string;
        agentNameLabel: string;
        agentNamePlaceholder: string;
        delegateLabel: string;
        newAgentKey: string;
        keygenNote: string;
        sameAgentNote: string;
        s2Title: string;
        s2Desc: string;
        assetLabel: string;
        periodCapLabel: string;
        paymentPeriodLabel: string;
        periodHourly: string;
        periodDaily: string;
        periodWeekly: string;
        period30Days: string;
        s3Title: string;
        s3Desc: string;
        recipientScopeAria: string;
        fixedRecipientOnly: string;
        anyRecipient: string;
        allowedRecipientLabel: string;
        anyRecipientWarning: string;
        expiryLabel: string;
        expiry1Day: string;
        expiry7Days: string;
        expiry30Days: string;
        expiry90Days: string;
        submitSigning: string;
        submitBootstrapping: string;
        verifyingOnChain: string;
        submitConnectFirst: string;
        submitSwitchChain: string;
        submitCreate: string;
        privacyNote: string;
        walletSwitching: string;
        walletSwitch: string;
        walletNoSignHere: string;
        gateIdleTitle: string;
        gateIdleBody: string;
        gateLoadingTitle: string;
        gateLoadingBody: string;
        gateSponsoredTitle: string;
        gateSponsoredBody: (account: string) => string;
        gateMissingTitle: string;
        gateMissingBody: (account: string) => string;
        gateErrorTitle: string;
        gateReadyTitle: string;
        gateReadyBody: (account: string) => string;
        previewUnset: string;
        previewFallbackName: string;
        previewIntro: string;
        previewAsset: string;
        previewPeriodCap: string;
        previewPeriod: string;
        previewRecipient: string;
        previewValidity: string;
        previewReady: string;
        previewIncomplete: string;
        importSummary: string;
        importBadge: string;
        importTitle: string;
        importBody: string;
        importPlaceholder: string;
        importSubmit: string;
        faultFallback: string;
        signedUndeployed: (reason: string) => string;
        signedUnverified: (reason: string) => string;
    }
> = {
    en: {
        headTitleLead: "Set a spending limit ",
        headTitleStrong: "for your agent.",
        headIntro:
            "Choose who can get paid, then approve in your wallet.",
        s1Title: "Which agent are you delegating to?",
        s1Desc:
            "Enter the agent’s address or create a new agent key.",
        agentNameLabel: "Agent name",
        agentNamePlaceholder: "e.g. Invoice agent",
        delegateLabel: "Agent wallet address",
        newAgentKey: "New agent key",
        keygenNote:
            "This key was just generated in this browser. It is never sent to a server; after signing, it is available only as the MCP connection bundle in ‘My agents’.",
        sameAgentNote:
            "This permission goes to the same agent. The agent key already in Claude Desktop stays — after signing, only the permission code there changes.",
        s2Title: "How much, and how often?",
        s2Desc: "The total spending limit resets every period.",
        assetLabel: "Asset",
        periodCapLabel: "Period cap",
        paymentPeriodLabel: "Payment period",
        periodHourly: "Every hour",
        periodDaily: "Every day",
        periodWeekly: "Every week",
        period30Days: "Every 30 days",
        s3Title: "Who can be paid, and until when?",
        s3Desc: "Fix a specific recipient and the chain refuses payments toward any other address.",
        recipientScopeAria: "Recipient scope",
        fixedRecipientOnly: "Fixed recipient only",
        anyRecipient: "Any recipient",
        allowedRecipientLabel: "Allowed recipient address",
        anyRecipientWarning: "The agent can pay any address. Choose this only when you need it.",
        expiryLabel: "Permission validity",
        expiry1Day: "1 day",
        expiry7Days: "7 days",
        expiry30Days: "30 days",
        expiry90Days: "90 days",
        submitSigning: "Sign in your wallet…",
        submitBootstrapping: "Preparing the payer account…",
        verifyingOnChain: "Verifying the signature on-chain…",
        submitConnectFirst: "Connect a wallet first",
        submitSwitchChain: "Switch to GIWA Sepolia",
        submitCreate: "Confirm the scope and create the permission",
        privacyNote:
            "Signing lets this agent spend within the limits shown. No tokens are transferred now.",
        walletSwitching: "Switching network…",
        walletSwitch: "Switch to GIWA Sepolia",
        walletNoSignHere: "Nothing is signed on the current network.",
        gateIdleTitle: "Connect the owner wallet.",
        gateIdleBody:
            "After you connect, Studio checks whether the payer account it will use is ready on GIWA.",
        gateLoadingTitle: "Checking the payer account",
        gateLoadingBody: "Reading its deployment state from GIWA before you sign.",
        gateSponsoredTitle: "The payer account is created together with your first permission.",
        gateSponsoredBody: (account) =>
            `Payer account ${account} does not exist yet. Sign the permission and Mapae covers the account creation fee. The only thing your wallet approves is a single signature.`,
        gateMissingTitle: "The payer account needs to be set up.",
        gateMissingBody: (account) =>
            `The expected account ${account} is not deployed yet. No account setup service is configured in this environment, so the permission cannot be signed.`,
        gateErrorTitle: "Could not check the payer account.",
        gateReadyTitle: "Payer account ready",
        gateReadyBody: (account) => `${account} · We will verify your signature next.`,
        previewUnset: "Not set",
        previewFallbackName: "New agent permission",
        previewIntro: "Your wallet shows one delegation signature covering the entire scope below.",
        previewAsset: "Asset",
        previewPeriodCap: "Period cap",
        previewPeriod: "Period",
        previewRecipient: "Recipient",
        previewValidity: "Validity",
        previewReady: "The boundaries you entered are ready to sign.",
        previewIncomplete: "Fill in every field to review the final boundaries.",
        importSummary: "Already have a permission code?",
        importBadge: "Advanced recovery",
        importTitle: "Import an existing Mapae permission code",
        importBody:
            "Use this only if you already approved in another tool. A new permission is safer to create in the scope form above.",
        importPlaceholder: "The full permission code, starting with 0x",
        importSubmit: "Verify the code and import",
        faultFallback: "The request could not be completed. Check your wallet and network connection.",
        signedUndeployed: (reason) =>
            `The permission was signed, but the payer account could not be deployed. ${reason} The signed permission is kept under ‘My agents’. Nothing can spend through it until the account exists, and once it does you can open it and revoke it from its ‘Revoke’ tab.`,
        signedUnverified: (reason) =>
            `The permission was signed, but the signature could not be verified against the payer account. ${reason} The signed permission is kept under ‘My agents’ — open it and revoke it from its ‘Revoke’ tab if you do not mean to keep it.`,
    },
    ko: {
        headTitleLead: "에이전트의 ",
        headTitleStrong: "결제 한도를 정하세요.",
        headIntro:
            "받는 주소와 기간을 정한 뒤, 내 지갑으로 승인합니다.",
        s1Title: "어떤 에이전트에게 맡길까요?",
        s1Desc: "에이전트 주소를 입력하거나 새 키를 만드세요.",
        agentNameLabel: "에이전트 이름",
        agentNamePlaceholder: "예: Invoice agent",
        delegateLabel: "에이전트 지갑 주소",
        newAgentKey: "새 에이전트 키",
        keygenNote:
            "이 브라우저에서 방금 만든 키입니다. 서버로 전송되지 않으며, 서명 후 ‘내 에이전트’의 MCP 연결 번들로만 받을 수 있습니다.",
        sameAgentNote:
            "같은 에이전트에게 주는 새 권한입니다. Claude Desktop에 넣은 에이전트 키는 그대로 두고, 서명 후 권한 코드만 바꾸면 됩니다.",
        s2Title: "얼마나, 얼마나 자주 쓸 수 있나요?",
        s2Desc: "선택한 주기마다 지출 한도가 초기화됩니다.",
        assetLabel: "자산",
        periodCapLabel: "주기 한도",
        paymentPeriodLabel: "결제 주기",
        periodHourly: "매시간",
        periodDaily: "매일",
        periodWeekly: "매주",
        period30Days: "매 30일",
        s3Title: "누구에게, 언제까지 지불할 수 있나요?",
        s3Desc: "특정 수취인을 고정하면 다른 주소로 향하는 결제는 체인이 거절합니다.",
        recipientScopeAria: "수취인 범위",
        fixedRecipientOnly: "특정 수취인만",
        anyRecipient: "모든 수취인",
        allowedRecipientLabel: "허용 수취인 주소",
        anyRecipientWarning: "에이전트가 어떤 주소로든 결제할 수 있습니다. 필요한 경우에만 선택하세요.",
        expiryLabel: "권한 유효 기간",
        expiry1Day: "1일",
        expiry7Days: "7일",
        expiry30Days: "30일",
        expiry90Days: "90일",
        submitSigning: "지갑에서 서명해 주세요…",
        submitBootstrapping: "지불 계정을 준비하는 중…",
        verifyingOnChain: "온체인 서명 확인 중…",
        submitConnectFirst: "먼저 지갑을 연결하세요",
        submitSwitchChain: "GIWA Sepolia로 전환하세요",
        submitCreate: "범위 확인하고 권한 만들기",
        privacyNote:
            "서명하면 이 에이전트가 표시된 한도 안에서 결제할 수 있습니다. 지금 토큰이 전송되지는 않습니다.",
        walletSwitching: "네트워크 전환 중…",
        walletSwitch: "GIWA Sepolia로 전환",
        walletNoSignHere: "현재 네트워크에서는 서명하지 않습니다.",
        gateIdleTitle: "소유자 지갑을 연결해 주세요.",
        gateIdleBody: "연결 후 사용할 지불 계정이 GIWA에 준비되어 있는지 확인합니다.",
        gateLoadingTitle: "지불 계정 확인 중",
        gateLoadingBody: "서명 전에 배포 상태를 GIWA에서 읽고 있습니다.",
        gateSponsoredTitle: "첫 권한과 함께 지불 계정이 준비됩니다.",
        gateSponsoredBody: (account) =>
            `지불 계정 ${account}은 아직 만들어지지 않았습니다. 권한에 서명하면 계정 생성 수수료는 Mapae가 대신 냅니다. 지갑에서 승인할 것은 서명 한 번뿐입니다.`,
        gateMissingTitle: "지불 계정 준비가 필요합니다.",
        gateMissingBody: (account) =>
            `예상 계정 ${account}이 아직 배포되지 않았습니다. 이 환경에는 계정 준비 서버가 설정되어 있지 않아 권한 서명을 진행할 수 없습니다.`,
        gateErrorTitle: "지불 계정을 확인하지 못했습니다.",
        gateReadyTitle: "지불 계정 준비 완료",
        gateReadyBody: (account) => `${account} · 서명 후 권한을 확인합니다.`,
        previewUnset: "미지정",
        previewFallbackName: "새 에이전트 권한",
        previewIntro: "지갑에는 아래 범위를 한 번에 확인할 수 있는 위임 서명이 표시됩니다.",
        previewAsset: "자산",
        previewPeriodCap: "주기 한도",
        previewPeriod: "주기",
        previewRecipient: "수취인",
        previewValidity: "유효 기간",
        previewReady: "입력한 경계가 서명 가능한 상태입니다.",
        previewIncomplete: "모든 필드를 채우면 최종 경계를 확인합니다.",
        importSummary: "기존 권한 코드가 있나요?",
        importBadge: "고급 복구",
        importTitle: "기존 마패 권한 코드 불러오기",
        importBody:
            "다른 도구에서 이미 승인한 경우에만 사용하세요. 새 권한은 위의 범위 설정 화면에서 만드는 편이 안전합니다.",
        importPlaceholder: "0x로 시작하는 전체 권한 코드",
        importSubmit: "코드 확인하고 불러오기",
        faultFallback: "요청을 완료하지 못했습니다. 지갑과 네트워크 상태를 확인해 주세요.",
        signedUndeployed: (reason) =>
            `권한 서명은 끝났지만 지불 계정을 배포하지 못했습니다. ${reason} 서명된 권한은 ‘내 에이전트’에 보관해 두었습니다. 계정이 생기기 전까지는 이 권한으로 아무것도 결제할 수 없고, 계정이 생기면 권한을 열어 ‘회수’ 탭에서 회수할 수 있습니다.`,
        signedUnverified: (reason) =>
            `권한 서명은 끝났지만 지불 계정에서 서명을 확인하지 못했습니다. ${reason} 서명된 권한은 ‘내 에이전트’에 보관해 두었으니, 남겨 둘 생각이 없다면 권한을 열어 ‘회수’ 탭에서 회수해 주세요.`,
    },
};

type AccountReadiness =
    | {kind: "idle"}
    | {kind: "loading"}
    | {kind: "ready"; smartAccount: `0x${string}`}
    | {kind: "missing"; smartAccount: `0x${string}`}
    | {kind: "error"; reason: string};

type SigningProgress =
    | {kind: "idle"}
    | {kind: "signing"}
    | {kind: "bootstrapping"}
    | {kind: "verifying"}
    | {kind: "error"; reason: string};

// `recipientMode: "any"` is the default on purpose. The natural first payment is
// to the hosted demo seller, whose address a new user has no way to know; a
// fixed-recipient default with an empty field steers them into pinning a wrong
// address, and every payment then dies at the enforcer. Narrowing to one
// recipient stays one click away and the form warns about the open scope.
const INITIAL_DRAFT: GrantDraft = {
    agentName: "",
    delegate: "",
    amount: "",
    total: "",
    periodSeconds: "86400",
    expirySeconds: "2592000",
    recipientMode: "any",
    recipient: "",
};

/**
 * What the parent may present as finished. `placed` means the payer account is deployed
 * and accepted the signature. `unplaced` means an owner signature exists but one of those
 * two was not confirmed — the sponsor did not deploy the account, or the verification
 * against it failed: nothing can redeem the grant while the account is codeless, and the
 * moment any later bootstrap deploys that account it goes live. That is why it enters the
 * library either way, and why the parent must not open it as a finished grant.
 */
export type GrantPlacement = "placed" | "unplaced";

/** An agent that already holds a permission — "New permission for this agent" on its card. */
export type ExistingAgent = {delegate: Address; name: string};

/**
 * The draft a fresh form starts from. With an existing agent the address and name are
 * filled in, so the new root names the same delegate and the key Claude Desktop holds
 * keeps working; only the permission code changes there.
 */
export function initialGrantDraft(agent?: ExistingAgent): GrantDraft {
    return agent ? {...INITIAL_DRAFT, agentName: agent.name, delegate: agent.delegate} : INITIAL_DRAFT;
}

export function GrantOnboarding({
    agent,
    onGranted,
    onImported,
}: {
    /** Read once at mount; the parent remounts the form (`key`) to change it. */
    agent?: ExistingAgent;
    onGranted: (grant: SessionGrant, placement: GrantPlacement) => void;
    onImported: (permissionContext: `0x${string}`) => Promise<void>;
}) {
    const {locale} = useLocale();
    const t = COPY[locale];
    const [draft, setDraft] = useState<GrantDraft>(() => initialGrantDraft(agent));
    // An existing agent skips nothing that matters: step 0 still shows whenever the
    // wallet is not connected (`activeStep`), and lands the owner on the filled-in agent.
    const [step, setStep] = useState(agent ? 1 : 0);
    const [readAttempt, setReadAttempt] = useState(0);
    const stepHeading = useRef<HTMLHeadingElement>(null);
    useEffect(() => {
        stepHeading.current?.focus({preventScroll: true});
        if (step > 0) stepHeading.current?.scrollIntoView({block: "start"});
    }, [step]);
    const [attempted, setAttempted] = useState(false);
    const [progress, setProgress] = useState<SigningProgress>({kind: "idle"});
    const [generatedKey, setGeneratedKey] = useState<AgentSessionKey>();
    // A ref, not state: state lags a render, and the second submit that matters is the
    // one fired before the first has re-rendered `busy` into the button.
    const signing = useRef(false);
    const {address, chainId, isConnected} = useAccount();
    const {switchChain, error: switchError, isPending: switching} = useSwitchChain();
    const {data: walletClient} = useWalletClient({chainId: chain.id});
    const [accountReadiness, setAccountReadiness] = useState<AccountReadiness>({
        kind: "idle",
    });
    const validation = useMemo(() => validateGrantDraft(draft, locale), [draft, locale]);
    // Read once: it comes from a build-time constant, and re-deriving it per render would
    // suggest it can change while the page is open.
    const sponsor = useMemo(() => bootstrapAvailability(), []);
    const wrongChain = isConnected && chainId !== chain.id;

    useEffect(() => {
        let current = true;
        if (!address || wrongChain || !walletClient) {
            setAccountReadiness({kind: "idle"});
            return () => {
                current = false;
            };
        }

        setAccountReadiness({kind: "loading"});
        void (async () => {
            try {
                const smartAccount = await toMapaeOwnerSmartAccount({
                    publicClient:
                        publicClient as Parameters<typeof toMapaeOwnerSmartAccount>[0]["publicClient"],
                    walletClient:
                        walletClient as Parameters<typeof toMapaeOwnerSmartAccount>[0]["walletClient"],
                    environment: deployment.environment,
                    accountOwner: address,
                });
                const code = await publicClient.getCode({address: smartAccount.address});
                if (!current) return;
                setAccountReadiness(
                    code && code !== "0x"
                        ? {kind: "ready", smartAccount: smartAccount.address}
                        : {kind: "missing", smartAccount: smartAccount.address},
                );
            } catch (error) {
                if (!current) return;
                setAccountReadiness({kind: "error", reason: faultLine(error, locale)});
            }
        })();

        return () => {
            current = false;
        };
    }, [address, locale, walletClient, wrongChain, readAttempt]);

    function update<K extends keyof GrantDraft>(key: K, value: GrantDraft[K]) {
        setDraft((current) => ({...current, [key]: value}));
        // Only an error is dismissed by editing. Resetting unconditionally turned a
        // mid-signature edit into an idle form: the preview diverged from the payload
        // sitting in the wallet, and the submit button re-enabled for a second signature.
        setProgress((current) => (current.kind === "error" ? {kind: "idle"} : current));
        // A hand-edited delegate is no longer the key this tab generated; keeping the
        // key around would export a bundle whose address and grant disagree. Compare
        // the normalized address, not the raw string — validation accepts any casing
        // of the same address, and an edit-then-undo or lowercase re-paste of the
        // generated address must not destroy the only copy of the key.
        if (key === "delegate" && generatedKey) {
            const raw = typeof value === "string" ? value.trim() : "";
            const sameAddress = isAddress(raw) && getAddress(raw) === generatedKey.address;
            if (!sameAddress) setGeneratedKey(undefined);
        }
    }

    function createAgentKey() {
        const key = generateAgentSessionKey();
        setGeneratedKey(key);
        setDraft((current) => ({...current, delegate: key.address}));
        setProgress((current) => (current.kind === "error" ? {kind: "idle"} : current));
    }

    async function signGrant(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (signing.current || step !== 3 || wrongChain) return;
        setAttempted(true);
        // Readiness no longer gates signing. The signature is what proves ownership to
        // the sponsor, so it must come first; `DelegationManager` still requires the
        // account to exist before any payment, which is why the sponsor runs immediately
        // after. Only an unreadable account state blocks — signing against an address we
        // could not derive would produce a grant nobody can place.
        if (
            validation.kind !== "ok" ||
            !address ||
            !walletClient ||
            accountReadiness.kind === "loading" ||
            accountReadiness.kind === "error" ||
            (accountReadiness.kind === "missing" && sponsor.kind !== "configured")
        ) {
            return;
        }

        signing.current = true;
        try {
            let artifact: PermissionArtifact;
            try {
                setProgress({kind: "signing"});
                const head = await publicClient.getBlock();
                const startDate = Math.max(0, Number(head.timestamp) - 1);
                artifact = await signRootPeriodPermission({
                    publicClient:
                        publicClient as Parameters<typeof signRootPeriodPermission>[0]["publicClient"],
                    walletClient:
                        walletClient as Parameters<typeof signRootPeriodPermission>[0]["walletClient"],
                    environment: deployment.environment,
                    accountOwner: address,
                    delegate: validation.value.delegate,
                    policy: {
                        role: validation.value.recipient ? "vendor-agent" : "open-agent",
                        token: MOCK_USDC.address,
                        periodAmount: validation.value.periodAmount,
                        lifetimeTotalAmount: validation.value.lifetimeTotalAmount,
                        periodDurationSeconds: validation.value.periodDurationSeconds,
                        expiresAfterSeconds: validation.value.expiresAfterSeconds,
                        recipient: validation.value.recipient,
                    },
                    startDate,
                });
            } catch (error) {
                // Nothing was signed, so nothing exists to keep: the draft stays for
                // another attempt.
                setProgress({kind: "error", reason: faultLine(error, locale)});
                return;
            }

            // From here on an owner signature exists, and this tab holds its only copy.
            // Whatever the account step does, the grant enters the library.
            const agentKey =
                generatedKey && generatedKey.address === validation.value.delegate
                    ? generatedKey
                    : undefined;
            const grant = signedSessionGrant(artifact, validation.value, agentKey);

            let placement: GrantPlacement = "placed";
            // The sentence a failure gets from here on. The deploy and the verification
            // fail for different reasons and leave the owner with different options — a
            // codeless account cannot be revoked from until it exists — so one sentence
            // for both told a user whose account was live that "the account step" failed.
            let failureCopy = t.signedUndeployed;
            try {
                if (accountReadiness.kind === "missing" && sponsor.kind === "configured") {
                    setProgress({kind: "bootstrapping"});
                    await requestSponsoredBootstrap(sponsor.url, artifact, locale);
                    setAccountReadiness({kind: "ready", smartAccount: artifact.delegator});
                }
                failureCopy = t.signedUnverified;
                setProgress({kind: "verifying"});
                await verifyPermissionArtifact(artifact, locale);
                setProgress({kind: "idle"});
            } catch (error) {
                // Dropping the artifact here was the audit's finding: the next successful
                // attempt deploys the payer account and this delegation — signed, valid,
                // listed nowhere — went live with no kill switch. Kept in the library it
                // is visible and revocable; the copy says which half failed.
                placement = "unplaced";
                setProgress({kind: "error", reason: failureCopy(faultLine(error, locale))});
            }
            // The draft and the key are cleared on both paths, because the signature
            // already spent them: a second submit from the same draft would be a second
            // live delegation for the same key, not a retry. Cleared only now, though —
            // clearing before the sponsor answered emptied every field and the preview
            // for up to the 90 s a bootstrap may take, under a button still reading
            // "Deploying account…". The key needs no guard: the form is locked while
            // busy, so the key in hand is the one this signature consumed.
            setDraft(INITIAL_DRAFT);
            setAttempted(false);
            setGeneratedKey(undefined);
            setStep(1);
            onGranted(grant, placement);
        } finally {
            signing.current = false;
        }
    }

    const busy =
        progress.kind === "signing" ||
        progress.kind === "bootstrapping" ||
        progress.kind === "verifying";
    const formReady =
        validation.kind === "ok" &&
        (accountReadiness.kind === "ready" ||
            (accountReadiness.kind === "missing" && sponsor.kind === "configured")) &&
        !busy;

    const ko = locale === "ko";
    const sameAgent = sameAgentDraft(draft, agent);
    const steps = ko ? ["지갑 연결", "에이전트", "지출 한도", "승인 검토"] : ["Wallet", "Agent", "Limits", "Review"];
    const activeStep = !isConnected || wrongChain ? 0 : step;
    function nextStep() {
        setAttempted(true);
        if (activeStep === 0 && (!isConnected || wrongChain)) return;
        if (activeStep === 1 && (!draft.agentName.trim() || !isAddress(draft.delegate.trim()))) return;
        if (activeStep === 2 && validation.kind !== "ok") return;
        setAttempted(false); setStep(activeStep + 1);
    }
    return (
        <div className="studio-create-page studio-wizard">
            <header className="studio-create-head">
                <div>
                    <span className="studio-kicker">{locale === "ko" ? "결제 권한 만들기" : "NEW PERMISSION"}</span>
                    <h1>
                        {t.headTitleLead}
                        <strong>{t.headTitleStrong}</strong>
                    </h1>
                    <p>{t.headIntro}</p>
                </div>
            </header>

            <ol className="studio-steps" aria-label={ko ? "권한 만들기 단계" : "Create permission steps"}>{steps.map((label, index) => <li key={label} aria-current={activeStep === index ? "step" : undefined} data-done={activeStep > index}><span>{activeStep > index ? <CheckIcon size={14} aria-hidden="true" /> : index + 1}</span>{label}</li>)}</ol>
            {/* Visually hidden: the current stepper item already names the step. It stays as
                the focus target so a step change is announced. */}
            <h2 className="studio-step-heading sr-only" ref={stepHeading} tabIndex={-1}>{steps[activeStep]}</h2>
            <div className="studio-create-layout">
                <form className="studio-grant-form" onSubmit={event => {if (activeStep < 3) {event.preventDefault(); nextStep();} else void signGrant(event);}}>
                    {activeStep === 0 && <div className="studio-connect-intro">
                        <div>
                            <h3>{!isConnected ? ko ? "소유자 지갑 연결" : "Connect your wallet" : wrongChain ? ko ? "GIWA 네트워크로 바꿔 주세요" : "Switch to the GIWA network" : ko ? "지갑을 연결했습니다" : "Wallet connected"}</h3>
                            <p>{ko ? "지금은 지갑 주소만 확인합니다. 결제 권한은 마지막 단계에서 서명해야 생깁니다." : "This step only checks your address. Spending requires your signature in the final step."}</p>
                            <WalletStep address={address} chainId={chainId} switching={switching} busy={busy} onSwitch={() => switchChain({chainId: chain.id})} />
                            {switchError && wrongChain && !switching && <p role="status">{requestMessage(switchError, locale, t.faultFallback)}</p>}
                        </div>
                        <img {...SCENES.openWallet} alt="" />
                    </div>}
                    {activeStep === 1 && <div className="studio-form-section">
                        <FormSectionHead
                            icon={AgentIcon}
                            title={t.s1Title}
                            description={t.s1Desc}
                        />
                        <div className="studio-form-grid">
                            <Field
                                label={t.agentNameLabel}
                                htmlFor="grant-agent-name"
                                error={fieldError(validation, attempted, "agentName")}
                            >
                                <input
                                    id="grant-agent-name"
                                    value={draft.agentName}
                                    maxLength={40}
                                    placeholder={t.agentNamePlaceholder}
                                    disabled={busy}
                                    onChange={(event) => update("agentName", event.target.value)}
                                />
                            </Field>
                            <div className="studio-agent-choice">
                                <button type="button" className="mapae-action mapae-action-secondary" disabled={busy} onClick={createAgentKey}><KeyIcon size={18} />{generatedKey ? ko ? "새 키로 다시 만들기" : "Generate a new key" : ko ? "새 에이전트 만들기" : "Create an agent"}</button>
                                {generatedKey && <p className="studio-keygen-note" role="status">{t.keygenNote}</p>}
                                {draft.delegate && <p className="studio-agent-address">{ko ? "에이전트 주소" : "Agent address"} <code>{short(draft.delegate)}</code></p>}
                                {sameAgent && <p className="studio-keygen-note" role="status" data-note="same-agent">{t.sameAgentNote}</p>}
                                <details className="studio-advanced" open={agent ? true : undefined}><DetailsSummary>{ko ? "기존 에이전트 주소 사용" : "Use an existing agent address"}</DetailsSummary>
                                    <Field label={t.delegateLabel} htmlFor="grant-delegate" error={fieldError(validation, attempted, "delegate")}><input id="grant-delegate" value={draft.delegate} spellCheck={false} autoComplete="off" placeholder="0x…" disabled={busy} onChange={event => update("delegate", event.target.value)} /></Field>
                                </details>
                                {attempted && !isAddress(draft.delegate.trim()) && <p role="alert">{ko ? "새 에이전트를 만들거나 유효한 주소를 입력하세요." : "Create an agent or enter a valid address."}</p>}
                            </div>
                        </div>
                    </div>}

                    {activeStep === 2 && <><div className="studio-form-section">
                        <FormSectionHead
                            icon={CoinsIcon}
                            title={t.s2Title}
                            description={t.s2Desc}
                        />
                        <div className="studio-form-grid studio-form-grid-three">
                            <Field label={t.assetLabel} htmlFor="grant-asset">
                                <BrandSelect id="grant-asset" value="musdc" disabled options={[{value: "musdc", label: tokenLabel()}]} />
                            </Field>
                            <Field
                                label={t.periodCapLabel}
                                htmlFor="grant-amount"
                                error={fieldError(validation, attempted, "amount")}
                            >
                                <div className="studio-input-suffix">
                                    <input
                                        id="grant-amount"
                                        inputMode="decimal"
                                        value={draft.amount}
                                        placeholder="25"
                                        disabled={busy}
                                        onChange={(event) => update("amount", event.target.value)}
                                    />
                                    <span>{MOCK_USDC.symbol}</span>
                                </div>
                            </Field>
                            <Field
                                label={t.paymentPeriodLabel}
                                htmlFor="grant-period"
                                error={fieldError(validation, attempted, "periodSeconds")}
                            >
                                <BrandSelect id="grant-period" value={draft.periodSeconds} disabled={busy} onValueChange={value => update("periodSeconds", value)} options={[{value: "3600", label: t.periodHourly}, {value: "86400", label: t.periodDaily}, {value: "604800", label: t.periodWeekly}, {value: "2592000", label: t.period30Days}]} />
                            </Field>
                        </div>
                    </div>

                    <div className="studio-form-section">
                        <FormSectionHead
                            icon={VerifiedUserIcon}
                            title={t.s3Title}
                            description={t.s3Desc}
                        />
                        <div className="studio-segmented" aria-label={t.recipientScopeAria}>
                            <button
                                type="button"
                                aria-pressed={draft.recipientMode === "fixed"}
                                disabled={busy}
                                onClick={() => update("recipientMode", "fixed")}
                            >
                                {t.fixedRecipientOnly}
                            </button>
                            <button
                                type="button"
                                aria-pressed={draft.recipientMode === "any"}
                                disabled={busy}
                                onClick={() => update("recipientMode", "any")}
                            >
                                {t.anyRecipient}
                            </button>
                        </div>
                        <div className="studio-form-grid">
                            {draft.recipientMode === "fixed" ? (
                                <Field
                                    label={t.allowedRecipientLabel}
                                    htmlFor="grant-recipient"
                                    error={fieldError(validation, attempted, "recipient")}
                                >
                                    <input
                                        id="grant-recipient"
                                        value={draft.recipient}
                                        spellCheck={false}
                                        autoComplete="off"
                                        placeholder="0x…"
                                        disabled={busy}
                                        onChange={(event) =>
                                            update("recipient", event.target.value)
                                        }
                                    />
                                </Field>
                            ) : (
                                <div className="studio-any-recipient">
                                    <AttentionIcon size={17} />
                                    <span>{t.anyRecipientWarning}</span>
                                </div>
                            )}
                            <Field
                                label={t.expiryLabel}
                                htmlFor="grant-expiry"
                                error={fieldError(validation, attempted, "expirySeconds")}
                            >
                                <BrandSelect id="grant-expiry" value={draft.expirySeconds} disabled={busy} onValueChange={value => update("expirySeconds", value)} options={[{value: "86400", label: t.expiry1Day}, {value: "604800", label: t.expiry7Days}, {value: "2592000", label: t.expiry30Days}, {value: "7776000", label: t.expiry90Days}]} />
                            </Field>
                            <Field
                                label={ko ? "만료 전 총한도 (선택)" : "Lifetime cap (optional)"}
                                htmlFor="grant-total"
                                error={fieldError(validation, attempted, "total")}
                            >
                                <div className="studio-input-suffix">
                                    <input id="grant-total" inputMode="decimal" value={draft.total}
                                        placeholder={ko ? "주기 한도만 적용" : "Period cap only"}
                                        disabled={busy} onChange={event => update("total", event.target.value)} />
                                    <span>{MOCK_USDC.symbol}</span>
                                </div>
                            </Field>
                        </div>
                    </div>

                    </>}
                    {activeStep === 3 && <><GrantPreview draft={draft} validation={validation} /><AccountGate state={accountReadiness} sponsor={sponsor} />{accountReadiness.kind === "error" && <button type="button" className="mapae-action mapae-action-secondary" onClick={() => setReadAttempt(n => n + 1)}>{ko ? "계정 상태 다시 확인" : "Check account again"}</button>}</>}
                    {busy && <ActionProgress ko={ko} current={progress.kind === "signing" ? 0 : progress.kind === "bootstrapping" ? 1 : 2} steps={ko ? ["지갑 서명", "계정 준비", "권한 확인"] : ["Wallet signature", "Account setup", "Verify permission"]} title={progress.kind === "signing" ? t.submitSigning : progress.kind === "bootstrapping" ? t.submitBootstrapping : t.verifyingOnChain} hint={ko ? "서명 뒤에는 이 창을 유지해 주세요. 서명된 권한은 확인 결과와 함께 보관됩니다." : "Keep this page open after signing. Signed permissions are retained even if verification fails."} />}

                    {progress.kind === "error" ? (
                        <div className="studio-sign-error" role="alert">
                            <AttentionIcon size={17} />
                            <span>{progress.reason}</span>
                        </div>
                    ) : null}

                    {activeStep === 3 && <p className="studio-privacy">
                        <PrivateLockIcon size={15} />
                        {t.privacyNote}
                    </p>}
                    {(activeStep > 0 || (isConnected && !wrongChain)) && <div className="studio-step-actions">
                        {activeStep > 0 && <button type="button" className="mapae-action mapae-action-secondary" disabled={busy} onClick={() => {setAttempted(false); setStep(activeStep - 1);}}>{ko ? "이전" : "Back"}</button>}
                        {activeStep < 3 && <button type="button" className="mapae-action mapae-action-primary" disabled={!isConnected || wrongChain || busy} onClick={nextStep}>{activeStep === 2 ? ko ? "승인할 내용 확인" : "Review permission" : ko ? "다음" : "Continue"}<ArrowRightIcon size={18} /></button>}
                        {activeStep === 3 && <button type="submit" className="mapae-action mapae-action-primary" disabled={!formReady}>
                        {progress.kind === "signing"
                            ? t.submitSigning
                            : progress.kind === "bootstrapping"
                              ? t.submitBootstrapping
                              : progress.kind === "verifying"
                                ? t.verifyingOnChain
                                : !isConnected
                                  ? t.submitConnectFirst
                                  : wrongChain
                                    ? t.submitSwitchChain
                                    : t.submitCreate}
                        {progress.kind === "idle" ? <ArrowRightIcon size={18} /> : null}
                    </button>}
                    </div>}
                </form>
            </div>

            {isConnected && !busy && <ManualPermissionImport onImported={onImported} />}
        </div>
    );
}

/** Step 0's one action: connect, or move to GIWA. Once connected the topbar shows the account. */
function WalletStep({address, chainId, switching, busy, onSwitch}: {
    address?: `0x${string}`; chainId?: number; switching: boolean; busy: boolean; onSwitch: () => void;
}) {
    const {locale} = useLocale();
    const t = COPY[locale];
    if (!address) return <WalletPicker context="studio" />;
    if (chainId === chain.id) return null;
    return (
        <div className="studio-wallet-block" data-tone="warning">
            <button type="button" className="mapae-action mapae-action-primary" disabled={switching || busy} onClick={onSwitch}>
                <AttentionIcon size={18} />
                {switching ? t.walletSwitching : t.walletSwitch}
            </button>
            <small>{t.walletNoSignHere}</small>
        </div>
    );
}

function FormSectionHead({
    icon: Icon,
    title,
    description,
}: {
    icon: typeof AgentIcon;
    title: string;
    description: string;
}) {
    return (
        <header className="studio-form-section-head">
            <i aria-hidden="true">
                <Icon size={18} />
            </i>
            <div>
                <h2>{title}</h2>
                <p>{description}</p>
            </div>
        </header>
    );
}

function Field({
    label,
    htmlFor,
    error,
    children,
}: {
    label: string;
    htmlFor: string;
    error?: string;
    children: React.ReactNode;
}) {
    return (
        <label className="studio-field" htmlFor={htmlFor} data-invalid={Boolean(error)}>
            <span>{label}</span>
            {children}
            {error ? <small>{error}</small> : null}
        </label>
    );
}

function AccountGate({
    state,
    sponsor,
}: {
    state: AccountReadiness;
    sponsor: ReturnType<typeof bootstrapAvailability>;
}) {
    const {locale} = useLocale();
    const t = COPY[locale];
    if (state.kind === "idle") {
        return (
            <div className="studio-account-gate">
                <WalletIcon size={18} />
                <div>
                    <strong>{t.gateIdleTitle}</strong>
                    <p>{t.gateIdleBody}</p>
                </div>
            </div>
        );
    }
    if (state.kind === "loading") {
        return (
            <div className="studio-account-gate">
                <i className="studio-mini-spinner" />
                <div>
                    <strong>{t.gateLoadingTitle}</strong>
                    <p>{t.gateLoadingBody}</p>
                </div>
            </div>
        );
    }
    if (state.kind === "missing") {
        // Two different situations wear the same chain state. With a sponsor configured
        // this is a normal first visit and costs the user nothing; without one there is
        // no path forward from the browser, and saying so is more useful than a spinner.
        if (sponsor.kind === "configured") {
            return (
                <div className="studio-account-gate" data-tone="ready">
                    <VerifiedSealIcon size={18} />
                    <div>
                        <strong>{t.gateSponsoredTitle}</strong>
                        <p>{t.gateSponsoredBody(short(state.smartAccount))}</p>
                    </div>
                </div>
            );
        }
        return (
            <div className="studio-account-gate" data-tone="warning">
                <AttentionIcon size={18} />
                <div>
                    <strong>{t.gateMissingTitle}</strong>
                    <p>{t.gateMissingBody(short(state.smartAccount))}</p>
                </div>
            </div>
        );
    }
    if (state.kind === "error") {
        return (
            <div className="studio-account-gate" data-tone="warning">
                <AttentionIcon size={18} />
                <div>
                    <strong>{t.gateErrorTitle}</strong>
                    <p>{state.reason}</p>
                </div>
            </div>
        );
    }
    return (
        <div className="studio-account-gate" data-tone="ready">
            <VerifiedSealIcon size={18} />
            <div>
                <strong>{t.gateReadyTitle}</strong>
                <p>{t.gateReadyBody(short(state.smartAccount))}</p>
            </div>
        </div>
    );
}

function GrantPreview({
    draft,
    validation,
}: {
    draft: GrantDraft;
    validation: ReturnType<typeof validateGrantDraft>;
}) {
    const {locale} = useLocale();
    const t = COPY[locale];
    const amount = draft.amount.trim() || "—";
    const recipient =
        draft.recipientMode === "fixed"
            ? draft.recipient.trim()
                ? short(draft.recipient)
                : t.previewUnset
            : t.anyRecipient;
    return (
        <aside className="studio-grant-preview">
            <div className="studio-preview-orbit" aria-hidden="true">
                <span />
                <ShieldCheckIcon size={35} />
            </div>
            <span className="studio-kicker">{locale === "ko" ? "승인할 내용" : "SIGNING PREVIEW"}</span>
            <h2>{draft.agentName.trim() || t.previewFallbackName}</h2>
            <p>{t.previewIntro}</p>
            <dl>
                <div>
                    <dt>{t.previewAsset}</dt>
                    <dd>{MOCK_USDC.symbol}</dd>
                </div>
                <div>
                    <dt>{t.previewPeriodCap}</dt>
                    <dd>{amount === "—" ? amount : `${amount} ${MOCK_USDC.symbol}`}</dd>
                </div>
                <div>
                    <dt>{t.previewPeriod}</dt>
                    <dd>{durationLabel(Number(draft.periodSeconds), locale)}</dd>
                </div>
                <div>
                    <dt>{locale === "ko" ? "총한도" : "Lifetime cap"}</dt>
                    <dd>{draft.total.trim() ? `${draft.total.trim()} ${MOCK_USDC.symbol}` : locale === "ko" ? "주기 한도만 적용" : "Period cap only"}</dd>
                </div>
                <div>
                    <dt>{t.previewRecipient}</dt>
                    <dd>{recipient}</dd>
                </div>
                <div>
                    <dt>{t.previewValidity}</dt>
                    <dd>{durationLabel(Number(draft.expirySeconds), locale)}</dd>
                </div>
            </dl>
            {draft.recipientMode === "any" && (
                <div className="studio-any-recipient">
                    <AttentionIcon size={18} aria-hidden="true" />
                    <span>{t.anyRecipientWarning}</span>
                </div>
            )}
            <div className="studio-preview-check">
                {validation.kind === "ok" ? <CheckIcon size={16} /> : <LinkIcon size={16} />}
                <span>
                    {validation.kind === "ok" ? t.previewReady : t.previewIncomplete}
                </span>
            </div>
        </aside>
    );
}

function ManualPermissionImport({
    onImported,
}: {
    onImported: (permissionContext: `0x${string}`) => Promise<void>;
}) {
    const {locale} = useLocale();
    const t = COPY[locale];
    const [draft, setDraft] = useState("");
    const [progress, setProgress] = useState<"idle" | "verifying">("idle");
    const [fault, setFault] = useState<string>();
    const parsed: ParsedPermission = useMemo(
        () => parsePermissionContext(draft, locale),
        [draft, locale],
    );

    return (
        <details className="studio-manual-import">
            <DetailsSummary>
                <span>
                    <PermissionIcon size={17} />
                    {t.importSummary}
                </span>
                <small>{t.importBadge}</small>
            </DetailsSummary>
            <form
                onSubmit={(event) => {
                    event.preventDefault();
                    if (parsed.kind !== "ok") return;
                    setProgress("verifying");
                    setFault(undefined);
                    void onImported(parsed.context)
                        .catch((error: unknown) => {
                            setProgress("idle");
                            setFault(faultLine(error, locale));
                        });
                }}
            >
                <div>
                    <h2>{t.importTitle}</h2>
                    <p>{t.importBody}</p>
                </div>
                <textarea
                    value={draft}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={t.importPlaceholder}
                    onChange={(event) => setDraft(event.target.value)}
                />
                {parsed.kind === "invalid" || fault ? (
                    <p className="studio-import-error">
                        {parsed.kind === "invalid" ? parsed.reason : fault}
                    </p>
                ) : null}
                <button
                    type="submit"
                    className="mapae-action mapae-action-secondary"
                    disabled={parsed.kind !== "ok" || progress === "verifying"}
                >
                    {progress === "verifying" ? t.verifyingOnChain : t.importSubmit}
                </button>
            </form>
        </details>
    );
}

/** True while the draft still names the existing agent it was opened for. */
export function sameAgentDraft(draft: GrantDraft, agent?: ExistingAgent): boolean {
    if (!agent) return false;
    const raw = draft.delegate.trim();
    return isAddress(raw) && getAddress(raw) === getAddress(agent.delegate);
}

function fieldError(
    state: ReturnType<typeof validateGrantDraft>,
    attempted: boolean,
    field: keyof GrantDraft,
): string | undefined {
    return attempted && state.kind === "invalid" && state.field === field
        ? state.reason
        : undefined;
}

const DURATION_UNITS: Record<
    Locale,
    {month: string; week: string; day: string; hour: string; second: string}
> = {
    en: {month: "month", week: "week", day: "day", hour: "hour", second: "second"},
    ko: {month: "개월", week: "주", day: "일", hour: "시간", second: "초"},
};

function durationLabel(seconds: number, locale: Locale): string {
    if (!Number.isFinite(seconds) || seconds <= 0) return "—";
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
    // Korean counters attach the unit directly with no plural; English pluralizes.
    if (locale === "ko") return `${count}${DURATION_UNITS.ko[unit]}`;
    const noun = DURATION_UNITS.en[unit];
    return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

function faultLine(error: unknown, locale: Locale): string {
    return requestMessage(error, locale, COPY[locale].faultFallback);
}
