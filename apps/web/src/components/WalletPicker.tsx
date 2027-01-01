import {Dialog} from "@base-ui/react/dialog";
import {useHydrated} from "@tanstack/react-router";
import {ShieldCheckIcon, SpinnerIcon, WalletIcon} from "../brand/icons";
import {arcadeSectionPath} from "../arcade/sections";
import {exportBrowserKey} from "../lib/browser-key-connector";
import {FAUCET_HANDOFF_COPY} from "../lib/faucet-handoff";
import {MarketDialogHeader} from "./MarketDialog";
import {WalletPickerOptions, type ExportState, type ExportStep} from "./BrowserKeyEntry";
import {useEffect, useState} from "react";
import {useConnect} from "wagmi";
import {appUrl, faucetUrl, marketplaceUrl} from "../lib/config";
import {localizePath, localizeUrl} from "../lib/i18n";
import "./wallet-picker.css";
import "./brand-controls.css";
import {useLocale} from "../lib/locale";

/**
 * Wallet discovery and the confirmation flow are identical across all surfaces.
 * `browserKeyHref` (the faucet) sends "play without installing" to the Arcade's own origin instead of making a key here:
 * a key made on this origin would be a second address the Arcade never uses.
 */
export function WalletPicker({reconnecting = false, context = "arcade", variant = "primary", browserKeyHref}: {reconnecting?: boolean; context?: "arcade" | "studio" | "faucet" | "marketplace"; variant?: "primary" | "secondary" | "header"; browserKeyHref?: string}) {
    const {locale} = useLocale(); const ko = locale === "ko";
    const hydrated = useHydrated();
    const {connectors, connectAsync, isPending} = useConnect();
    const [open, setOpen] = useState(false);
    const [selected, setSelected] = useState("");
    const [error, setError] = useState("");
    const [browserWallet, setBrowserWallet] = useState(false);
    const [exportState, setExportState] = useState<ExportState>("idle");
    /** The browser key is a fallback, never a "named" wallet: it must not hide an injected one. */
    const named = connectors.filter(c => c.id !== "injected" && c.id !== "browser-key");
    const injected = connectors.find(c => c.id === "injected");
    const browserKey = connectors.find(c => c.id === "browser-key");
    useEffect(() => {
        let active = true;
        void injected?.getProvider().then(provider => {if (active) setBrowserWallet(!!provider);}).catch(() => {if (active) setBrowserWallet(false);});
        return () => {active = false;};
    }, [injected]);
    const wallets = named.length ? named : browserWallet && injected ? [injected] : [];
    const busy = isPending || reconnecting;
    const destination = context === "arcade" ? `https://mapae.io${localizePath("/arcade", locale)}` : localizeUrl(context === "faucet" ? faucetUrl : context === "marketplace" ? marketplaceUrl : appUrl, locale);
    const mobileDestination = destination.startsWith("https://") ? destination.slice(8) : `${context === "faucet" || context === "marketplace" ? context : "app"}.mapae.io${localizePath("/", locale)}`;
    const connect = async (wallet: (typeof connectors)[number]) => {
        setSelected(wallet.uid); setError("");
        try {await connectAsync({connector: wallet}); setOpen(false);}
        catch {setError(ko ? "연결이 완료되지 않았어요. 지갑에서 요청을 확인하고 다시 시도해 주세요." : "Connection was not completed. Check your wallet and try again.");}
    };
    /** Exactly the 0x-prefixed 32-byte hex, only after the second tap. */
    const exportKey = (step: ExportStep) => {
        if (step !== "confirm") {setExportState(step === "ask" ? "confirm" : "idle"); return;}
        const key = exportBrowserKey();
        if (!key) {setExportState("missing"); return;}
        navigator.clipboard.writeText(key).then(() => setExportState("copied"), () => setExportState("failed"));
    };
    const button = [
        "mapae-action",
        variant === "secondary" ? "mapae-action-secondary" : "mapae-action-primary",
        variant === "header" ? "mapae-action-small" : context === "arcade" ? "arc-entry-connect" : "",
    ].filter(Boolean).join(" ");
    return <Dialog.Root open={open} onOpenChange={next => {
        setOpen(next);
        if (next) {setError(""); setExportState("idle");}
    }}>
        <Dialog.Trigger className={button} disabled={!hydrated || busy} aria-busy={!hydrated || busy}>
            {busy ? <SpinnerIcon size={18} className="mapae-spinner" aria-hidden="true" /> : <WalletIcon size={18} aria-hidden="true" />}
            {busy ? ko ? "지갑 연결 확인 중…" : "Connecting…" : ko ? "지갑 연결" : "Connect wallet"}
        </Dialog.Trigger>
        <Dialog.Portal>
            <Dialog.Backdrop className="mk-overlay" />
            <Dialog.Popup className="mk-dialog mk-wallet">
                <MarketDialogHeader title={ko ? "지갑 선택" : "Choose wallet"} />
                <Dialog.Description>{context === "arcade" ? ko ? "같은 지갑이면, 어디서든 나의 전령들과 이어서." : "The same wallet brings your guardians to every device." : context === "faucet" ? ko ? "연결한 지갑 주소로 받을 곳을 정해요. 연결만으로는 아무것도 보내지 않아요." : "Your wallet address decides where tokens arrive. Connecting sends nothing." : context === "marketplace" ? ko ? "지갑 연결과 로그인에는 비용이 들지 않습니다. 결제는 별도 승인이 필요합니다." : "Connecting and signing in are free. Payments need separate approval." : ko ? "연결한 지갑으로 결제 권한을 만들고 관리해요." : "Connect to create and manage spending permissions."}</Dialog.Description>
                <WalletPickerOptions locale={ko ? "ko" : "en"} wallets={wallets.map(wallet => ({uid: wallet.uid, icon: wallet.icon, label: wallet.id === "injected" ? ko ? "이 브라우저의 지갑" : "Browser wallet" : wallet.name}))}
                    busy={busy} selected={selected} error={error} mobileHref={`https://link.metamask.io/dapp/${mobileDestination}`}
                    onPick={uid => {const wallet = wallets.find(w => w.uid === uid); if (wallet) void connect(wallet);}}
                    browserKey={browserKey && {label: context === "marketplace" || context === "studio" ? ko ? "브라우저 지갑 사용" : "Use browser wallet" : undefined, away: browserKeyHref ? {...FAUCET_HANDOFF_COPY[locale].arcadeKeyEntry, exportHref: new URL(arcadeSectionPath("wallet", locale), browserKeyHref).href} : undefined, busy: busy && selected === browserKey.uid, exportState, onPlay: () => browserKeyHref ? location.assign(browserKeyHref) : void connect(browserKey), onExport: exportKey}} />
                {context !== "marketplace" && <p className="arc-wallet-assurance"><ShieldCheckIcon size={17} aria-hidden="true" />{ko ? "연결·로그인 서명에는 결제나 가스비가 없어요" : "Connecting and signing in do not spend funds or gas"}</p>}
            </Dialog.Popup>
        </Dialog.Portal>
    </Dialog.Root>;
}
