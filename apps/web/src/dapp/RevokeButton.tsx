import "./revoke-button.css";
import {WalletPicker} from "../components/WalletPicker";
import {ActionProgress} from "../components/ActionProgress";
import type {PackedUserOperation} from "viem/account-abstraction";
import type {Delegation} from "@metamask/smart-accounts-kit";
import {
    SPONSORED_REVOCATION_GAS,
    buildRevocationUserOperation,
    finalizeRevocationUserOperation,
    readRevocationNonce,
    isDelegationRevoked,
} from "@mapae/delegation/revocation";
import {redactUrls} from "@mapae/shared";
import {encodeDelegations, hashDelegation} from "@metamask/smart-accounts-kit/utils";
import {skipToken, useQuery, useQueryClient} from "@tanstack/react-query";
import {useMemo, useState} from "react";
import {getAddress, isHash, type Hex} from "viem";
import {useAccount, useSignTypedData} from "wagmi";
import {
    bootstrapAvailability,
    chain,
    explorerTxUrl,
    publicSubmitterAvailability,
} from "../lib/config";
import {deployment, publicClient} from "../lib/chain-client";
import {requestSponsoredBootstrap} from "../lib/grant";
import type {Locale} from "../lib/i18n";
import {useLocale} from "../lib/locale";
import {
    DEPLOY_ACCOUNT_COPY,
    awaitRevocationVisible,
    judgeStudioRevokeGate,
    readPayerAccount,
    requestSponsoredRevocation,
    studioRevokeButtonLabel,
    studioRevokeGateNote,
} from "../lib/revoke";

/** The flow's own copy; what each gate says lives with the gate, in `revoke.ts`. */
const COPY: Record<
    Locale,
    {
        signing: string;
        submitting: string;
        checking: string;
        pending: string;
        checkAgain: string;
        endpointMisconfigured: string;
        confirmed: string;
        viewTransaction: string;
        requestFailed: string;
    }
> = {
    en: {
        signing: "Waiting for the wallet signature…",
        submitting: "Submitting the revocation…",
        checking: "Checking on-chain status…",
        pending: "Revocation submitted. Waiting for on-chain confirmation.",
        checkAgain: "Check status again",
        endpointMisconfigured: "The revocation endpoint is misconfigured",
        confirmed: "The revocation is confirmed on-chain.",
        viewTransaction: "View transaction",
        requestFailed: "The request could not be completed. Check the wallet and network status.",
    },
    ko: {
        signing: "지갑에서 서명 대기 중…",
        submitting: "회수 제출 중…",
        checking: "온체인 상태 확인 중…",
        pending: "회수를 제출했습니다. 온체인 반영을 기다리고 있습니다.",
        checkAgain: "상태 다시 확인",
        endpointMisconfigured: "회수 엔드포인트 설정이 잘못되었습니다",
        confirmed: "회수가 온체인에서 확인되었습니다.",
        viewTransaction: "트랜잭션 보기",
        requestFailed: "요청을 완료하지 못했습니다. 지갑과 네트워크 상태를 확인해 주세요.",
    },
};

type RevokeProgress =
    | {phase: "idle"}
    | {phase: "signing"}
    | {phase: "submitting"}
    | {phase: "checking" | "pending" | "done"; transaction: string}
    | {phase: "failed"; reason: string};
const IDLE = {phase: "idle"} as const;

/**
 * The Studio's owner kill switch, carried by the sponsored public endpoint.
 *
 * The flow mirrors the console's local `RevokeButton`, with the two differences the
 * sponsored path dictates: the operation signs the `SPONSORED_REVOCATION_GAS` profile —
 * the public submitter's fee ceiling is 1% of the self-funded one, because the prefund
 * refunds into the requester's own deposit — and there is no deposit gate, because
 * arming the deposit is exactly what the sponsor does. The sequence that has to hold:
 * the connected wallet is compared against `owner()` before anything is signed (a wrong
 * signer would otherwise surface as an inscrutable refusal), the nonce is read at click
 * time and the operation built from it in one shot, and the wire body comes from the
 * same module the submitter validates with.
 */
export function RevokeButton({
    delegation,
    permissionContext,
    submit,
    revoked,
    onRevoked,
}: {
    delegation: Delegation;
    revoked: boolean;
    onRevoked: () => void;
} & (
    // Studio sends its loaded grant. The marketplace reconstructs a cancelled task
    // from its stored public terms and receives only the owner's new signature and nonce.
    {permissionContext: Hex; submit?: never} |
    {permissionContext?: never; submit: (op: PackedUserOperation) => Promise<{transaction?: string}>}
)) {
    const {locale} = useLocale();
    const t = COPY[locale];
    const endpoint = submit ? {kind:"configured" as const, url:"/api/marketplace/tasks"} : publicSubmitterAvailability();
    // The deploy button below shows only with a configured sponsor, and the
    // account-missing note names it only then.
    const sponsor = useMemo(() => submit ? {kind:"absent" as const} : bootstrapAvailability(), [submit]);
    const [deploy, setDeploy] = useState<{phase: "idle" | "busy"} | {phase: "failed"; reason: string}>({phase: "idle"});
    const payer = getAddress(delegation.delegator);
    // `useAccount().chainId` rather than `useChainId()`: the latter falls back to the
    // config's first chain while disconnected, so it can never report a mismatch, and a
    // guard that cannot fire is worse than none.
    const {address: connected, chainId: connectedChainId} = useAccount();
    const {signTypedDataAsync} = useSignTypedData();
    // The security tab unmounts while another tab or a fresh status read
    // is open. Keep one operation per root in the page's existing memory
    // cache. Neither the signed permission nor the operation is a cache key.
    const client = useQueryClient();
    const progressKey = ["revocation-progress", chain.id, hashDelegation(delegation)] as const;
    const {data: progress = IDLE} = useQuery<RevokeProgress>({
        queryKey: progressKey, queryFn: skipToken, gcTime: Infinity,
    });
    const setProgress = (next: RevokeProgress) => client.setQueryData(progressKey, next);

    // Code first, owner second: a payer nobody deployed yet is a successful read with a
    // verdict of its own, not a failed `owner()` to be diagnosed from an error class.
    const account = useQuery({
        queryKey: ["studio-payer", payer],
        queryFn: () => readPayerAccount({publicClient, account: payer}),
        // A deployed account is final — code stays, and so does its owner. "Not deployed"
        // is the one answer that changes under the user's feet: the note under the button
        // sends them off to have the account deployed, so that answer is stale at once and
        // is read again whenever this button mounts.
        staleTime: (query) => (query.state.data?.deployed ? Infinity : 0),
    });

    const gate = judgeStudioRevokeGate({
        endpoint: endpoint.kind === "configured" ? endpoint.url : undefined,
        revoked,
        connected,
        connectedChainId,
        expectedChainId: chain.id,
        account: account.data,
        accountError: account.error ?? undefined,
    });

    async function checkReceipt(transaction: string): Promise<void> {
        setProgress({phase: "checking", transaction});
        const visible = await awaitRevocationVisible({
            read: () => isDelegationRevoked({
                publicClient, delegationManager: deployment.environment.DelegationManager, delegation,
            }),
        });
        setProgress({phase: visible ? "done" : "pending", transaction});
        if (visible) onRevoked();
    }

    async function run(): Promise<void> {
        // A second control or a second click can run before React repaints.
        const current = client.getQueryData<RevokeProgress>(progressKey) ?? IDLE;
        if ("transaction" in current) {
            if (current.phase === "pending") await checkReceipt(current.transaction);
            return;
        }
        if (current.phase === "signing" || current.phase === "submitting") return;
        if (gate.kind !== "ready" || endpoint.kind !== "configured") return;
        try {
            setProgress({phase: "signing"});
            const entryPoint = deployment.environment.EntryPoint;
            const nonce = await readRevocationNonce({publicClient, entryPoint, sender: payer});
            const built = buildRevocationUserOperation({
                delegation,
                entryPoint,
                chainId: chain.id,
                nonce,
                gas: SPONSORED_REVOCATION_GAS,
            });
            const signature = await signTypedDataAsync({
                domain: built.typedData.domain,
                types: built.typedData.types,
                primaryType: "PackedUserOperation",
                message: built.typedData.message,
            });
            const final = finalizeRevocationUserOperation(built, signature as Hex);

            setProgress({phase: "submitting"});
            const result = submit ? await submit(final.packed) : await requestSponsoredRevocation(
                {
                    endpoint: endpoint.url,
                    permissionContext,
                    packed: final.packed,
                },
                locale,
            );
            void checkReceipt(result.transaction && isHash(result.transaction) ? result.transaction : "");
        } catch (error) {
            setProgress({phase: "failed", reason: faultLine(error, locale)});
        }
    }

    /**
     * Have the sponsor deploy the payer from the signed root, then read the chain again so
     * the gate moves on to "ready". The root alone, never the agent's leaf: the sponsor
     * authorises on the owner's signature and nothing else.
     */
    async function deployAccount(url: string): Promise<void> {
        setDeploy({phase: "busy"});
        try {
            await requestSponsoredBootstrap(url, {permissionContext: encodeDelegations([delegation]), delegator: payer}, locale);
            setDeploy({phase: "idle"});
        } catch (error) {
            setDeploy({phase: "failed", reason: error instanceof Error && error.message ? redactUrls(error.message) : DEPLOY_ACCOUNT_COPY[locale].failed});
        }
        await account.refetch();
    }

    const {phase} = progress;
    const busy = phase === "signing" || phase === "submitting" || phase === "checking";
    const deployOffered = sponsor.kind === "configured";
    const submitted = "transaction" in progress;
    const note = submitted ? undefined : studioRevokeGateNote(gate, locale, {deployOffered});
    const title = busy ? t[phase] : phase === "pending" ? t.checkAgain :
        phase === "done" ? t.confirmed : studioRevokeButtonLabel(gate, locale);

    return (
        <div className="studio-revoke-action">
            {!submitted && gate.kind === "disconnected" ? <WalletPicker context="studio" /> : <button
                type="button"
                className="mapae-action studio-danger-action"
                disabled={busy || progress.phase === "done" || (progress.phase !== "pending" && gate.kind !== "ready")}
                onClick={() => void run()}
            >
                {title}
            </button>}
            {gate.kind === "account-missing" && sponsor.kind === "configured" && (
                <button type="button" className="mapae-action mapae-action-secondary" disabled={deploy.phase === "busy"} onClick={() => void deployAccount(sponsor.url)}>
                    {deploy.phase === "busy" ? DEPLOY_ACCOUNT_COPY[locale].busy : DEPLOY_ACCOUNT_COPY[locale].action}
                </button>
            )}
            {deploy.phase === "failed" && gate.kind === "account-missing" && <small className="studio-revoke-note fault" role="alert">{deploy.reason}</small>}
            {busy && <ActionProgress ko={locale === "ko"} current={progress.phase === "signing" ? 0 : 1} steps={locale === "ko" ? ["회수 서명", "체인 확인"] : ["Sign revocation", "Confirm on-chain"]} title={title} />}
            {endpoint.kind === "refused" ? (
                <small className="studio-revoke-note fault">
                    {t.endpointMisconfigured} — {endpoint.reason}
                </small>
            ) : note !== undefined ? (
                <small
                    className={
                        gate.kind === "owner-unreadable"
                            ? "studio-revoke-note fault"
                            : "studio-revoke-note"
                    }
                >
                    {note}
                </small>
            ) : null}
            {progress.phase === "failed" ? (
                <small className="studio-revoke-note fault">{progress.reason}</small>
            ) : submitted ? (
                <small className="studio-revoke-note" role="status">
                    {progress.phase === "done" ? t.confirmed : t.pending}{" "}
                    {/* Validated, not cast: the hash comes from the server's response body,
                        and it is about to be interpolated into a URL. */}
                    {isHash(progress.transaction) ? (
                        <a href={explorerTxUrl(progress.transaction)} target="_blank" rel="noreferrer">
                            {t.viewTransaction}
                        </a>
                    ) : null}
                </small>
            ) : null}
        </div>
    );
}

/**
 * `redactUrls` is not optional here. viem embeds the whole transport URL in every error it
 * raises, a private GIWA endpoint carries its API key in the URL *path*, and this string
 * is rendered straight into the DOM — a sink `check:logging` does not inspect.
 */
function faultLine(error: unknown, locale: Locale): string {
    if (error instanceof Error && error.message) return redactUrls(error.message);
    return COPY[locale].requestFailed;
}
