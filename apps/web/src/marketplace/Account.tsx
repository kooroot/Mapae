import {SCENES} from "../brand/scenes";
import {FingerprintIcon, KeyIcon, LogOutIcon, SpinnerIcon, WalletIcon} from "../brand/icons";
import {createContext, useCallback, useContext, useEffect, useState, type ReactNode} from "react";
import {useAccount, useSignMessage} from "wagmi";
import {getAddress, type Address} from "viem";
import type {PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON} from "@simplewebauthn/browser";
import {WalletPicker} from "../components/WalletPicker";
import {shortAddress} from "../lib/dial";
import {useLocale} from "../lib/locale";
import {loginMarket, logoutMarket, marketAccount, marketRequest, type AccountInfo} from "./client";

async function confirmCredential(owner?: Address) {
    const {startAuthentication, startRegistration} = await import("@simplewebauthn/browser");
    const post = (action: string, credential?: unknown) =>
        marketRequest("/passkey", {owner, method: "POST", body: {action, credential}});
    if (owner) {
        const optionsJSON = (await post("enroll")) as PublicKeyCredentialCreationOptionsJSON;
        await post("register", await startRegistration({optionsJSON}));
    } else {
        const optionsJSON = (await post("options")) as PublicKeyCredentialRequestOptionsJSON;
        await post("authenticate", await startAuthentication({optionsJSON}));
    }
}

export const OnMarketLogout = createContext<(() => void) | null>(null);

type Children = (account: AccountInfo, refresh: () => void) => ReactNode;

type AccountProps = {children: Children} & (
    {guestIntro: ReactNode; guest?: ReactNode; illustration?: keyof typeof SCENES; prompt?: never} | {prompt: string; guestIntro?: never; guest?: never; illustration?: never}
);

export function Account({children, ...props}: AccountProps) {
    const {address, status} = useAccount();
    // A wallet change also discards the private panels, including any in-flight reads.
    return (
        <Session
            {...props}
            key={address ?? "visitor"}
            address={address}
            connecting={status === "connecting" || status === "reconnecting"}
        >
            {children}
        </Session>
    );
}

function Session({
    address,
    connecting,
    children,
    guest,
    guestIntro,
    illustration,
    prompt,
}: AccountProps & {address?: Address; connecting: boolean}) {
    const ko = useLocale().locale === "ko";
    const {signMessageAsync} = useSignMessage();
    const onLogout = useContext(OnMarketLogout);
    const [user, setUser] = useState<AccountInfo | null>();
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState(false);
    const [remove, setRemove] = useState(false);
    const [supported, setSupported] = useState(false);
    const matches = !user || !address || user.owner === getAddress(address);
    const active = user && matches && (!user.wallet || address) ? user : undefined;
    const refresh = useCallback(async () => {
        try {
            setUser(await marketAccount());
        } catch {
            setUser(null);
            setFailure(true);
        }
    }, []);
    useEffect(() => {
        setSupported(!!window.PublicKeyCredential && window.isSecureContext);
        void refresh();
    }, [refresh]);
    async function run(action: () => Promise<void>) {
        if (busy) return;
        setBusy(true);
        setFailure(false);
        setRemove(false);
        try {
            await action();
            await refresh();
        } catch {
            setFailure(true);
        } finally {
            setBusy(false);
        }
    }
    if (user === undefined || connecting)
        return (
            <p role="status" className="mkt-quiet">
                {ko ? "계정 확인 중…" : "Checking account…"}
            </p>
        );
    if (prompt && active) return children(active, refresh);
    const image = !active && illustration && SCENES[illustration];
    return (
        <>
            <section className="mk-account" data-guest={!active || undefined} data-welcome={!!image || undefined}>
                {image && <img {...image} alt="" />}
                {active ? (
                    <div>
                        <h2 className="mkt-panel-title">
                            <KeyIcon size={17} aria-hidden="true" /> <code>{shortAddress(active.owner)}</code>
                        </h2>
                        <p className="mkt-quiet">
                            {active.wallet
                                ? ko
                                    ? `지갑으로 로그인 · 패스키 ${active.keys}개`
                                    : `Wallet sign-in · ${active.keys} ${active.keys === 1 ? "passkey" : "passkeys"}`
                                : ko
                                  ? "패스키로 로그인했어요. 작업 승인과 상점 수정에는 지갑 로그인이 필요해요."
                                  : "Signed in with a passkey. Use wallet sign-in to approve tasks or edit shops."}
                        </p>
                    </div>
                ) : !matches ? (
                    <p className="mkt-quiet">
                        {ko
                            ? "로그인한 계정과 연결한 지갑이 다릅니다. 연결한 지갑으로 다시 로그인하세요."
                            : "The connected wallet has changed. Sign in with that wallet."}
                    </p>
                ) : prompt ? (
                    <p className="mkt-quiet">{prompt}</p>
                ) : (
                    guestIntro
                )}
                <div className="mk-buttons">
                    {!address ? (
                        <WalletPicker context="marketplace" reconnecting={connecting} />
                    ) : (
                        !active?.wallet && (
                            <button
                                type="button"
                                disabled={busy}
                                className="mapae-action mapae-action-primary"
                                onClick={() =>
                                    void run(() =>
                                        loginMarket(address, (message) => signMessageAsync({account: address, message})),
                                    )
                                }
                            >
                                <WalletIcon size={16} />
                                {ko ? "지갑으로 로그인" : "Sign in with wallet"}
                            </button>
                        )
                    )}
                    {supported && !active && (
                        <button
                            type="button"
                            className="mapae-action mapae-action-secondary"
                            disabled={busy}
                            onClick={() => void run(() => confirmCredential())}
                        >
                            <FingerprintIcon size={17} />
                            {ko ? "패스키로 로그인" : "Use a passkey"}
                        </button>
                    )}
                    {active?.wallet && supported && active.keys < 5 && (
                        <button
                            type="button"
                            disabled={busy}
                            className="mapae-action mapae-action-secondary"
                            onClick={() => void run(() => confirmCredential(active.owner))}
                        >
                            <FingerprintIcon size={17} />
                            {ko ? "패스키 추가" : "Add passkey"}
                        </button>
                    )}
                    {active?.wallet && active.keys > 0 && (
                        <button type="button" className="mkt-text-button" disabled={busy} onClick={() => setRemove(true)}>
                            {ko ? "패스키 삭제" : "Remove passkeys"}
                        </button>
                    )}
                    {user && (
                        <button
                            type="button"
                            className="mkt-text-button"
                            disabled={busy}
                            onClick={() => void run(async () => {
                                await logoutMarket(user.owner);
                                onLogout?.();
                            })}
                        >
                            <LogOutIcon size={15} /> {ko ? "로그아웃" : "Sign out"}
                        </button>
                    )}
                    {busy && <SpinnerIcon className="mapae-spinner" size={17} aria-label={ko ? "확인 중" : "Checking"} />}
                </div>
                {remove && active?.wallet && (
                    <div className="mk-buttons">
                        <p>
                            {ko
                                ? "등록된 패스키를 모두 삭제하고 패스키로 로그인한 기기에서 로그아웃할까요?"
                                : "Remove every passkey and end all passkey sessions?"}
                        </p>
                        <button
                            type="button"
                            className="mapae-action mapae-action-primary"
                            onClick={() =>
                                void run(async () => {
                                    await marketRequest("/passkey", {
                                        owner: active.owner,
                                        method: "POST",
                                        body: {action: "remove"},
                                    });
                                })
                            }
                        >
                            {ko ? "모두 삭제" : "Remove all"}
                        </button>
                        <button type="button" className="mkt-text-button" onClick={() => setRemove(false)}>
                            {ko ? "취소" : "Cancel"}
                        </button>
                    </div>
                )}
                {failure && (
                    <p role="alert" className="mkt-error">
                        {ko
                            ? "계정 확인을 완료하지 못했어요. 지갑이나 패스키를 확인하고 다시 시도하세요."
                            : "Couldn’t confirm your account. Check your wallet or passkey and try again."}
                    </p>
                )}
            </section>
            {active ? children(active, refresh) : guest}
        </>
    );
}
