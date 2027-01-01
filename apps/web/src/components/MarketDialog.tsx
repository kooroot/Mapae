import {Dialog} from "@base-ui/react/dialog";
import {CloseIcon} from "../brand/icons";
import {useRef, useState, type ReactNode} from "react";
import "./dialog.css";
import {PassEmblem} from "../brand/marks";
import {useLocale} from "../lib/locale";

type Props = {
    title: string;
    close: () => void;
    busy?: boolean;
    className: string;
    children: ReactNode;
};

export function MarketDialogHeader({title, busy}: Pick<Props, "title" | "busy">) {
    const ko = useLocale().locale === "ko";
    return (
        <div className="mk-dialog-head">
            <PassEmblem size={27} />
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close type="button" className="mk-close" disabled={busy} aria-label={ko ? "닫기" : "Close"}>
                <CloseIcon size={19} aria-hidden="true" />
            </Dialog.Close>
        </div>
    );
}

export function MarketDialog({title, close, busy, className, children}: Props) {
    const popup = useRef<HTMLDivElement>(null);
    const [opener] = useState(() =>
        typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null,
    );
    return (
        <Dialog.Root
            defaultOpen
            onOpenChange={(open, event) => {
                if (!open && busy) event.cancel();
            }}
            onOpenChangeComplete={(open) => {
                if (!open) close();
            }}
        >
            <Dialog.Portal>
                <Dialog.Backdrop className="mk-overlay" />
                <Dialog.Popup
                    ref={popup}
                    initialFocus={popup}
                    finalFocus={() => (opener?.isConnected ? opener : true)}
                    className={"mk-dialog " + className}
                >
                    <MarketDialogHeader title={title} busy={busy} />
                    {children}
                </Dialog.Popup>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
