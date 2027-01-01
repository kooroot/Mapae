import type {ReactElement, SVGProps} from "react";
import {ARROW_RIGHT_PATH, CHEVRON_DOWN_PATH, SEARCH_PATH} from "./navigation-paths";

type IconProps = Pick<SVGProps<SVGSVGElement>, "aria-hidden" | "aria-label" | "className" | "role"> & {
    size?: number;
};

export type MapaeIcon = (props: IconProps) => ReactElement;

// Mapae uses a 20-unit grid. Slightly heavier strokes keep small controls legible.
// Icons next to text are decorative. Give a standalone status an accessible label.
function Glyph({size = 18, className, line, ink, ...props}: IconProps & {line?: string; ink?: string}) {
    const labelled = Boolean(props["aria-label"]);
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            className={className ? "mapae-icon " + className : "mapae-icon"}
            width={size}
            height={size}
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth={size <= 16 ? 1.8 : size >= 24 ? 1.55 : 1.65}
            strokeLinecap="round"
            strokeLinejoin="round"
            focusable="false"
            role={labelled ? "img" : undefined}
            aria-hidden={labelled ? undefined : true}
            {...props}
        >
            {line && <path d={line} />}
            {ink && <path d={ink} fill="currentColor" fillRule="evenodd" stroke="none" />}
        </svg>
    );
}

// Navigation and windows

export const ArrowLeftIcon: MapaeIcon = props => <Glyph {...props} line="M16.75 10H3.25m5.5-5.5L3.25 10l5.5 5.5" />;
export const ArrowRightIcon: MapaeIcon = props => <Glyph {...props} line={ARROW_RIGHT_PATH} />;
export const ArrowUpIcon: MapaeIcon = props => <Glyph {...props} line="M10 16.75V3.25m-5.5 5.5L10 3.25l5.5 5.5" />;
export const ArrowDownIcon: MapaeIcon = props => <Glyph {...props} line="M10 3.25v13.5m-5.5-5.5 5.5 5.5 5.5-5.5" />;
export const ArrowUpRightIcon: MapaeIcon = props => <Glyph {...props} line="M4.5 15.5l11-11m-9 0h9v9" />;
export const SwapIcon: MapaeIcon = props => <Glyph {...props} line="M2.5 6.25h14.75L14 3M17.5 13.75H2.75L6 17" />;
export const SortDescendingIcon: MapaeIcon = props => (
    <Glyph {...props} line="M5 3v14m-3-3 3 3 3-3M10 4h7.5M10 8h5.5M10 12h3.25" />
);
export const ChevronLeftIcon: MapaeIcon = props => <Glyph {...props} line="M12.25 4.75 7 10l5.25 5.25" />;
export const ChevronRightIcon: MapaeIcon = props => <Glyph {...props} line="M7.75 4.75 13 10l-5.25 5.25" />;
export const ChevronUpIcon: MapaeIcon = props => <Glyph {...props} line="M4.75 12.25 10 7l5.25 5.25" />;
export const ChevronDownIcon: MapaeIcon = props => <Glyph {...props} line={CHEVRON_DOWN_PATH} />;
export const OpenExternalIcon: MapaeIcon = props => (
    <Glyph {...props} line="M15.5 11v3.25A2.75 2.75 0 0 1 12.75 17H5.5A2.5 2.5 0 0 1 3 14.5V7.25A2.75 2.75 0 0 1 5.75 4.5H9M9.25 10.75 17 3m-5.25 0H17v5.25" />
);
export const MenuIcon: MapaeIcon = props => <Glyph {...props} line="M3 5h14M3 10h14M3 15h9.5" />;
export const CloseIcon: MapaeIcon = props => <Glyph {...props} line="M4.75 4.75l10.5 10.5m0-10.5L4.75 15.25" />;
export const SearchIcon: MapaeIcon = props => <Glyph {...props} line={SEARCH_PATH} />;
export const AddIcon: MapaeIcon = props => <Glyph {...props} line="M3.75 10h12.5M10 3.75v12.5" />;
export const MinusIcon: MapaeIcon = props => <Glyph {...props} line="M3.75 10h12.5" />;
export const CheckIcon: MapaeIcon = props => <Glyph {...props} line="M3.5 10.25l4.25 4.25L16.5 5.75" />;
export const EmptyStepIcon: MapaeIcon = props => (
    <Glyph {...props} line="M17.5 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z" />
);
export const RefreshIcon: MapaeIcon = props => (
    <Glyph {...props} line="M17 3.5v4.75h-4.75M3 16.5v-4.75h4.75M16.7 8a7 7 0 0 0-12.94-1.2M3.3 12a7 7 0 0 0 12.94 1.2" />
);
export const SpinnerIcon: MapaeIcon = props => <Glyph {...props} line="M10 2.5a7.5 7.5 0 1 1-7.2 5.4" />;
export const LogOutIcon: MapaeIcon = props => (
    <Glyph {...props} line="M9 3H5a2.5 2.5 0 0 0-2.5 2.5v9A2.5 2.5 0 0 0 5 17h4M8 10h9.5m-3.75-3.75L17.5 10l-3.75 3.75" />
);
export const LinkIcon: MapaeIcon = props => (
    <Glyph {...props} line="M8 5.25 9.5 3.75a4.75 4.75 0 0 1 6.75 6.75L14.75 12M5.25 8l-1.5 1.5a4.75 4.75 0 0 0 6.75 6.75l1.5-1.5M7.5 12.5l5-5" />
);
export const ShareIcon: MapaeIcon = props => (
    <Glyph {...props} line="M6.25 7.5H5A2.5 2.5 0 0 0 2.5 10v5A2.5 2.5 0 0 0 5 17.5h10a2.5 2.5 0 0 0 2.5-2.5v-5A2.5 2.5 0 0 0 15 7.5h-1.25M10 12V2m-3.5 3.5L10 2l3.5 3.5" />
);
export const CopyIcon: MapaeIcon = props => (
    <Glyph {...props} line="M6.5 8.75A2.25 2.25 0 0 1 8.75 6.5h6.5a2.25 2.25 0 0 1 2.25 2.25v6.5a2.25 2.25 0 0 1-2.25 2.25h-6.5a2.25 2.25 0 0 1-2.25-2.25ZM3.5 13.25a2.5 2.5 0 0 1-1-2V5a2.5 2.5 0 0 1 2.5-2.5h6.25a2.5 2.5 0 0 1 2 1" />
);
export const DownloadIcon: MapaeIcon = props => (
    <Glyph {...props} line="M10 2.25v10.5M6.25 9 10 12.75 13.75 9M3 12.5V15a2.25 2.25 0 0 0 2.25 2.25h9.5A2.25 2.25 0 0 0 17 15v-2.5" />
);
export const SaveImageIcon: MapaeIcon = props => (
    <Glyph {...props} line="M10 2.5V13M5.75 8.75 10 13l4.25-4.25M3.25 17h13.5" />
);
export const PlayIcon: MapaeIcon = props => (
    <Glyph {...props} ink="M5 4.06c0-1.34 1.32-2.08 2.47-1.4l9.72 5.89c1.14.69 1.14 2.21 0 2.9l-9.72 5.89C6.32 18.02 5 17.28 5 15.94Z" />
);
export const PauseIcon: MapaeIcon = props => (
    <Glyph {...props} ink="M4 4.5a1.25 1.25 0 0 1 1.25-1.25h1.5A1.25 1.25 0 0 1 8 4.5v11a1.25 1.25 0 0 1-1.25 1.25h-1.5A1.25 1.25 0 0 1 4 15.5Zm8 0a1.25 1.25 0 0 1 1.25-1.25h1.5A1.25 1.25 0 0 1 16 4.5v11a1.25 1.25 0 0 1-1.25 1.25h-1.5A1.25 1.25 0 0 1 12 15.5Z" />
);
export const StopIcon: MapaeIcon = props => (
    <Glyph {...props} ink="M3.5 5.75A2.25 2.25 0 0 1 5.75 3.5h8.5a2.25 2.25 0 0 1 2.25 2.25v8.5a2.25 2.25 0 0 1-2.25 2.25h-8.5a2.25 2.25 0 0 1-2.25-2.25Z" />
);

// Status, approvals and account access

export const InfoIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M17.75 10a7.75 7.75 0 1 1-15.5 0 7.75 7.75 0 0 1 15.5 0ZM9 9.25h1v4.5h1"
        ink="M11 6.4a1.1 1.1 0 1 1-2.2 0 1.1 1.1 0 0 1 2.2 0"
    />
);
export const AttentionIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M17.75 10a7.75 7.75 0 1 1-15.5 0 7.75 7.75 0 0 1 15.5 0ZM10 6v4.5"
        ink="M11.1 13.75a1.1 1.1 0 1 1-2.2 0 1.1 1.1 0 0 1 2.2 0"
    />
);
export const HelpIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M17.75 10a7.75 7.75 0 1 1-15.5 0 7.75 7.75 0 0 1 15.5 0ZM7.7 7.6C8.1 5 12.5 5 12.5 7.7c0 1.9-2.5 1.85-2.5 3.25"
        ink="M11 14a1 1 0 1 1-2 0 1 1 0 0 1 2 0"
    />
);
export const ConfirmedIcon: MapaeIcon = props => (
    <Glyph {...props} line="M17.75 10a7.75 7.75 0 1 1-15.5 0 7.75 7.75 0 0 1 15.5 0ZM6.5 10.1l2.3 2.3 4.8-4.8" />
);
export const SuccessIcon: MapaeIcon = props => (
    <Glyph {...props} ink="M18.25 10a8.25 8.25 0 1 1-16.5 0 8.25 8.25 0 0 1 16.5 0ZM5.78 10.69l2.51 2.51a.96.96 0 0 0 1.36 0l4.86-4.86a.96.96 0 0 0-1.36-1.36L8.97 11.16l-1.83-1.83a.96.96 0 0 0-1.36 1.36Z" />
);
export const FailureIcon: MapaeIcon = props => (
    <Glyph {...props} ink="M18.25 10a8.25 8.25 0 1 1-16.5 0 8.25 8.25 0 0 1 16.5 0ZM7.86 6.53a.94.94 0 1 0-1.33 1.33L8.67 10l-2.14 2.14a.94.94 0 1 0 1.33 1.33L10 11.33l2.14 2.14a.94.94 0 1 0 1.33-1.33L11.33 10l2.14-2.14a.94.94 0 1 0-1.33-1.33L10 8.67Z" />
);
export const WarningIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M8.3 3.75a1.95 1.95 0 0 1 3.4 0l6.22 10.62A1.85 1.85 0 0 1 16.31 17H3.69a1.85 1.85 0 0 1-1.61-2.63ZM10 7v3.5"
        ink="M11 13.45a1 1 0 1 1-2 0 1 1 0 0 1 2 0"
    />
);
export const VerifiedSealIcon: MapaeIcon = props => (
    <Glyph {...props} line="M7.5 4.5v-.25A2.5 2.5 0 0 1 10 1.75a2.5 2.5 0 0 1 2.5 2.5v.25M17 11.25a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM6.9 11.25l2.05 2.05 4.3-4.3" />
);
export const ShieldCheckIcon: MapaeIcon = props => (
    <Glyph {...props} line="M3.25 5.25C5.7 4.8 8.2 3.5 10 2c1.8 1.5 4.3 2.8 6.75 3.25V9c0 4.42-2.68 7.14-6.75 9-4.07-1.86-6.75-4.58-6.75-9ZM7.1 9.65l2.1 2.1 3.9-3.9" />
);
export const RevokeIcon: MapaeIcon = props => (
    <Glyph {...props} line="M3.25 6.5V9c0 4.42 2.68 7.14 6.75 9 1.58-.72 2.95-1.57 4-2.62M6.55 4.2A15.8 15.8 0 0 0 10 2c1.8 1.5 4.3 2.8 6.75 3.25V9c0 1.12-.18 2.16-.53 3.1M2.25 2.25l15.5 15.5" />
);
export const ShieldQuestionIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M3.25 5.25C5.7 4.8 8.2 3.5 10 2c1.8 1.5 4.3 2.8 6.75 3.25V9c0 4.42-2.68 7.14-6.75 9-4.07-1.86-6.75-4.58-6.75-9ZM8.25 7.85C8.8 6 12 6.3 12 8c0 1.33-2 1.54-2 2.48"
        ink="M10.99 13.2a.99.99 0 1 1-1.98 0 .99.99 0 0 1 1.98 0"
    />
);
export const KeyIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M8.15 8.22A5 5 0 1 0 11.8 11.85L13.65 10V7.8h2.25V5.65H18V2h-3.65Z"
        ink="M7.3 13.85a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0"
    />
);
export const LockIcon: MapaeIcon = props => (
    <Glyph {...props} line="M5.75 8V6.25a4.25 4.25 0 0 1 8.5 0V8M5 8.25h10c1.38 0 2.25 1 2.25 2.38v4.62c0 1.37-1 2.5-2.5 2.5h-9.5c-1.5 0-2.5-1.13-2.5-2.5v-4.62c0-1.38.87-2.38 2.25-2.38ZM10 12v2.25" />
);
export const PrivateLockIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M6 9V6a4 4 0 1 1 8 0v3"
        ink="M5 7.5h10A2.5 2.5 0 0 1 17.5 10v5.5A2.5 2.5 0 0 1 15 18H5a2.5 2.5 0 0 1-2.5-2.5V10A2.5 2.5 0 0 1 5 7.5ZM10 10.25a1.7 1.7 0 0 0-.81 3.2l-.27 1.79h2.16l-.27-1.79a1.7 1.7 0 0 0-.81-3.2Z"
    />
);
export const FingerprintIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2.5 10a7.5 7.5 0 0 1 13-5.12M17.3 8.25a15.4 15.4 0 0 1-.42 6.25M2.25 13.3 2 14.5m2.75 2c.8-2 .75-4.15.75-6.5a4.5 4.5 0 0 1 9 0c0 2.5-.05 5.25-1.5 7.5M7.7 17.5a22 22 0 0 0 .86-6.88 1.44 1.44 0 0 1 2.88 0c0 1.66.05 3.02-.24 4.54" />
);
export const VerifiedUserIcon: MapaeIcon = props => (
    <Glyph {...props} line="M11 6.25a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM2 16.75c0-2.5 2.28-4.25 5.5-4.25.72 0 1.4.08 2 .25M12 14.5l2 2 4.25-4.25" />
);
export const PeopleIcon: MapaeIcon = props => (
    <Glyph {...props} line="M10.75 6.25a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM1.75 16.5c.2-2.34 2.28-4.25 5.5-4.25s5.3 1.91 5.5 4.25M13 3.25a3.1 3.1 0 0 1 0 6M14.8 12.3c2.03.66 3.3 2.19 3.45 4.2" />
);
export const AgentIcon: MapaeIcon = props => (
    <Glyph {...props} line="M3.5 9.5a4 4 0 0 1 4-4h5a4 4 0 0 1 4 4v3.25c0 2.28-1.78 4-4 4h-5c-2.22 0-4-1.72-4-4ZM10 5V2.5M1.5 10v2m17-2v2M7.5 10.25v1.5m5-1.5v1.5" />
);
export const PhoneIcon: MapaeIcon = props => (
    <Glyph {...props} line="M4.5 4.25A2.25 2.25 0 0 1 6.75 2h6.5a2.25 2.25 0 0 1 2.25 2.25v11.5A2.25 2.25 0 0 1 13.25 18h-6.5a2.25 2.25 0 0 1-2.25-2.25ZM8.75 14.75h2.5" />
);

// Wallet, commerce and the market

export const WalletIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2.25 6.25c0-1.12.75-2.05 1.88-2.25l9-1.7c1.15-.21 1.87.51 1.87 1.65V5.5M2.25 6v8.25A2.75 2.75 0 0 0 5 17h10.5a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2H2.25ZM17.5 9.25h-3.75a2.25 2.25 0 0 0 0 4.5h3.75" />
);
export const PaymentCardsIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2 8.75A2.25 2.25 0 0 1 4.25 6.5h11.5A2.25 2.25 0 0 1 18 8.75v6.5a2.25 2.25 0 0 1-2.25 2.25H4.25A2.25 2.25 0 0 1 2 15.25ZM4 3h12M2.25 10H17.5M5.25 14.25h2.5" />
);
export const CoinsIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M12.75 7.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0ZM15.75 8.1a5.5 5.5 0 1 1-7.5 7.9"
        ink="M5.7 5.95h3.1v3.1H5.7Z"
    />
);
export const BudgetIcon: MapaeIcon = props => (
    <Glyph {...props} line="M17.75 10a7.75 7.75 0 1 1-15.5 0 7.75 7.75 0 0 1 15.5 0ZM12.1 6.8H9.2c-2.45 0-2.55 3-.2 3h2c2.5 0 2.45 3.25 0 3.25H7.75M10 5v1.6m0 6.65v1.7" />
);
export const BitcoinIcon: MapaeIcon = props => (
    <Glyph {...props} line="M6.5 4.5v11M4.5 4.5h7.25a2.75 2.75 0 1 1 0 5.5H7m4.75 0h.6a2.75 2.75 0 1 1 0 5.5H4.5M8.5 2v2.25m3-2.25v2.25m-3 11.5V18m3-2.25V18" />
);
export const ReceiptIcon: MapaeIcon = props => (
    <Glyph {...props} line="M3.75 17.75v-14A1.75 1.75 0 0 1 5.5 2h9a1.75 1.75 0 0 1 1.75 1.75v14l-3.1-1.9-3.15 1.9-3.15-1.9ZM7.25 6h5.5m-5.5 3.25h5.5M7.25 12.5H10" />
);
export const BagIcon: MapaeIcon = props => (
    <Glyph {...props} line="M5 6h10a1.65 1.65 0 0 1 1.64 1.5l.89 8A2.2 2.2 0 0 1 15.3 18H4.7a2.2 2.2 0 0 1-2.23-2.5l.89-8A1.65 1.65 0 0 1 5 6ZM6.5 8V5.5a3.5 3.5 0 0 1 7 0V8" />
);
export const StoreIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2 8.25Q5 6.75 6.25 3h7.5Q15 6.75 18 8.25c-1.1 1.65-3.7 1.65-5.15.12-1.55 1.56-4.15 1.56-5.7 0C5.7 9.9 3.1 9.9 2 8.25ZM3.75 9.5v7.75h12.5V9.5M8 17v-4.5h4V17" />
);
export const DeliveryIcon: MapaeIcon = props => (
    <Glyph {...props} line="M9 17.5 2.5 14V6L10 2l7.5 4v3.25M3 6l7 3.8L17 6M10 10v3.5M6.5 4l6.75 3.75M12.25 15.5l2 2L18 13.75" />
);
export const WorkIcon: MapaeIcon = props => (
    <Glyph {...props} line="M7 5.5V4a1.75 1.75 0 0 1 1.75-1.75h2.5A1.75 1.75 0 0 1 13 4v1.5M4.25 5.5h11.5A2.25 2.25 0 0 1 18 7.75v7a2.25 2.25 0 0 1-2.25 2.25H4.25A2.25 2.25 0 0 1 2 14.75v-7A2.25 2.25 0 0 1 4.25 5.5ZM2 9.25q8 3 16 0M10 10.75v2" />
);
export const TicketIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2 7.5V5.75A1.75 1.75 0 0 1 3.75 4h12.5A1.75 1.75 0 0 1 18 5.75V7.5a2.5 2.5 0 0 0 0 5v1.75A1.75 1.75 0 0 1 16.25 16H3.75A1.75 1.75 0 0 1 2 14.25V12.5a2.5 2.5 0 0 0 0-5ZM12 4.25v2m0 2.75v2m0 2.75v2" />
);
export const StampIcon: MapaeIcon = props => (
    <Glyph {...props} line="M7.5 9c.2-1.4-1-2.72-1-4a3.5 3 0 1 1 7 0c0 1.28-1.2 2.6-1 4M5.5 9h9a2.5 2.5 0 0 1 2.5 2.5V14H3v-2.5A2.5 2.5 0 0 1 5.5 9ZM4 17.5h12" />
);
export const FaucetIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M9.3 2.1C7.6 4.6 3.5 9.14 3.5 12.25a5.8 5.8 0 0 0 11.6 0c0-1.13-.53-2.77-1.22-3.83M6.7 12.25a2.6 2.6 0 0 0 2.6 2.6"
        ink="M15.25 1.4c.88 1.05 2.1 2.62 2.1 3.72a2.1 2.1 0 0 1-4.2 0c0-1.1 1.22-2.67 2.1-3.72"
    />
);
export const CoffeeIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2.5 6.75h12v5.75a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5ZM14.5 7H16a2.25 2.25 0 0 1 2.25 2.25v.5a3 3 0 0 1-3 3h-.75M6.75 2v1.5M10.25 2v1.5" />
);
export const ActivityIcon: MapaeIcon = props => (
    <Glyph {...props} line="M1.75 10h3.6l2.6-6.75 4.1 13.5 2.6-6.75h3.6" />
);
export const BarsIcon: MapaeIcon = props => (
    <Glyph {...props} ink="M2.5 11.25a.75.75 0 0 1 .75-.75h1.5a.75.75 0 0 1 .75.75v5a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1-.75-.75ZM8.5 7.5a.75.75 0 0 1 .75-.75h1.5a.75.75 0 0 1 .75.75v8.75a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1-.75-.75ZM14.5 3.75a.75.75 0 0 1 .75-.75h1.5a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1-.75-.75Z" />
);
export const MarketChartIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2.25 10l5.5-5.25 4.5 3.75 5.5-5.5M3.25 14v3m4.5-6.75V17m4.5-4.5V17m4.5-8v8" />
);
export const TrendIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2 15.25l5.75-6 3.5 3.25 6.5-7.5M12.5 5h5.25v5.25" />
);
export const GaugeIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M3.25 15.5a8 8 0 1 1 13.5 0M4 9l1.5.5M10 4.5V6m.75 5.25 3-3"
        ink="M11.65 12a1.65 1.65 0 1 1-3.3 0 1.65 1.65 0 0 1 3.3 0"
    />
);
export const LimitIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M17.75 10a7.75 7.75 0 1 1-15.5 0 7.75 7.75 0 0 1 15.5 0ZM5.75 10a4.25 4.25 0 0 1 4.7-4.23M10 11l3.75-3.75"
        ink="M11.5 11a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0"
    />
);

// Time, communication and preferences

export const BellIcon: MapaeIcon = props => (
    <Glyph {...props} line="M7.75 16.5c.95 1.75 3.55 1.75 4.5 0M4.25 8.25a5.75 5.75 0 0 1 11.5 0c0 2 .32 3.15 1.32 4.35.56.68.22 1.4-.7 1.4H3.63c-.92 0-1.26-.72-.7-1.4 1-1.2 1.32-2.35 1.32-4.35Z" />
);
export const RingingBellIcon: MapaeIcon = props => (
    <Glyph {...props} line="M8.25 16.75q1.75 2 3.5 0M5 8.75a5 5 0 0 1 10 0c0 1.9.42 3.02 1.28 4.1.45.56.15 1.15-.6 1.15H4.32c-.75 0-1.05-.59-.6-1.15C4.58 11.77 5 10.65 5 8.75ZM1.75 6.5Q2.3 3.96 4.5 2.25m11 0q2.2 1.71 2.75 4.25" />
);
export const CalendarIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M4.75 4h10.5A2.25 2.25 0 0 1 17.5 6.25v9a2.25 2.25 0 0 1-2.25 2.25H4.75a2.25 2.25 0 0 1-2.25-2.25v-9A2.25 2.25 0 0 1 4.75 4ZM6.5 2v3.5M13.5 2v3.5M2.75 8.25h14.5"
        ink="M6 11h2.25v2.25H6ZM10 11h2.25v2.25H10Z"
    />
);
export const ScheduleIcon: MapaeIcon = props => (
    <Glyph {...props} line="M7.5 17H5a2.5 2.5 0 0 1-2.5-2.5V6.25A2.25 2.25 0 0 1 4.75 4h9.5a2.25 2.25 0 0 1 2.25 2.25V7M6 2v3.5M13 2v3.5M3 8.25h6.25M18.25 13.75a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM13.75 11.75v2.15l1.35.8" />
);
export const ClockIcon: MapaeIcon = props => (
    <Glyph {...props} line="M17.75 10a7.75 7.75 0 1 1-15.5 0 7.75 7.75 0 0 1 15.5 0ZM10 5.5V10l3.25 2" />
);
export const WaitingIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M10 2.25a7.75 7.75 0 1 0 7.75 7.75M10 5.75V10h4.25"
        ink="M14.6 3.55a.95.95 0 1 1-1.9 0 .95.95 0 0 1 1.9 0M17.4 6.25a.95.95 0 1 1-1.9 0 .95.95 0 0 1 1.9 0"
    />
);
export const HistoryIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2.5 3.5v4.75h4.75M2.85 8c1.2-3.55 4.2-5.5 7.4-5.5a7.5 7.5 0 1 1-6.85 10.55M10.25 6.25v4l2.85 1.85" />
);
export const TimerIcon: MapaeIcon = props => (
    <Glyph {...props} line="M16.75 11.25a6.75 6.75 0 1 1-13.5 0 6.75 6.75 0 0 1 13.5 0ZM8 1.75h4M15.25 6.5l1.5-1.5M10 11.25l2.25-2.75" />
);
export const RestartTimerIcon: MapaeIcon = props => (
    <Glyph {...props} line="M3.25 5.5v4h4M3.5 9.5a6.75 6.75 0 1 1 .2 4.25M8 1.75h4M10.5 8v3.5l2 1.25" />
);
export const LanguageIcon: MapaeIcon = props => (
    <Glyph {...props} line="M17.75 10a7.75 7.75 0 1 1-15.5 0 7.75 7.75 0 0 1 15.5 0ZM13.25 10c0 4.25-1.55 7.75-3.25 7.75S6.75 14.25 6.75 10 8.3 2.25 10 2.25s3.25 3.5 3.25 7.75ZM2.25 10h15.5" />
);
export const SiteStatusIcon: MapaeIcon = props => (
    <Glyph {...props} line="M17.55 8.25a7.75 7.75 0 0 0-15.2 3.1M4.3 15.25a7.75 7.75 0 0 0 12.85-2.25M2.5 10h4l2.1-3.4 3.05 7.1 2.05-3.2h4.05" />
);
export const TranslateIcon: MapaeIcon = props => (
    <Glyph {...props} line="M1.75 4.25H12M7 2v2M10 4.5C9.7 8 7.54 11.25 2.5 13.5M4.5 7.25c1.25 2.46 2.5 3.64 4.3 4.6M10.25 17.5 14 8l3.75 9.5m-6.1-3.25h4.7" />
);
export const MailIcon: MapaeIcon = props => (
    <Glyph {...props} line="M4.5 4h11A2.5 2.5 0 0 1 18 6.5v7a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 2 13.5v-7A2.5 2.5 0 0 1 4.5 4ZM2.75 5l6 5.25a1.85 1.85 0 0 0 2.5 0l6-5.25" />
);
export const ConversationIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2 5a2.5 2.5 0 0 1 2.5-2.5h7A2.5 2.5 0 0 1 14 5v4a2.5 2.5 0 0 1-2.5 2.5h-5L2 14ZM9.5 14.5h4.25L18 17V8.5c0-.8-.3-1.46-1-2" />
);
export const SettingsIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2.5 5.75h3m5.5 0h6.5M14.5 14.25h3m-15 0H9M11 5.75a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0ZM14.5 14.25a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0Z" />
);
export const LimitsIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M2.5 6h15M2.5 14h15"
        ink="M5 3.5a1.5 1.5 0 0 1 3 0v5a1.5 1.5 0 0 1-3 0ZM12 11.5a1.5 1.5 0 0 1 3 0v5a1.5 1.5 0 0 1-3 0Z"
    />
);
export const StarIcon: MapaeIcon = props => (
    <Glyph {...props} line="M9.27 2.6q.73-1.45 1.46 0l2.04 4.18 4.6.68q1.54.21.44 1.3l-3.34 3.28.8 4.6q.26 1.55-1.11.82L10 15.25l-4.16 2.21q-1.37.73-1.11-.82l.8-4.6-3.34-3.28q-1.1-1.09.44-1.3l4.6-.68Z" />
);
export const BroadcastIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M6.5 6.5a5 5 0 0 0 0 7m7-7a5 5 0 0 1 0 7M4 4a8.5 8.5 0 0 0 0 12M16 4a8.5 8.5 0 0 1 0 12"
        ink="M11.75 10a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0"
    />
);
export const SoundIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2 7.5h3.25L10 3.75v12.5L5.25 12.5H2ZM13.25 7.25c1.35 1.35 1.35 4.15 0 5.5M15.75 4.75c2.75 2.75 2.75 7.75 0 10.5" />
);
export const MuteIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2 7.5h3.25L10 3.75v12.5L5.25 12.5H2ZM13.5 7.75 18 12.25m0-4.5-4.5 4.5" />
);

// Documents and developer tools

export const ClipboardIcon: MapaeIcon = props => (
    <Glyph {...props} line="M6.5 4H5A1.75 1.75 0 0 0 3.25 5.75v10.5C3.25 17.25 4 18 5 18h10a1.75 1.75 0 0 0 1.75-1.75V5.75A1.75 1.75 0 0 0 15 4h-1.5M8 2h4a1.5 1.5 0 0 1 1.5 1.5V6h-7V3.5A1.5 1.5 0 0 1 8 2Z" />
);
export const TasksIcon: MapaeIcon = props => (
    <Glyph {...props} line="M6.5 4H5A1.75 1.75 0 0 0 3.25 5.75v10.5C3.25 17.25 4 18 5 18h10a1.75 1.75 0 0 0 1.75-1.75V5.75A1.75 1.75 0 0 0 15 4h-1.5M8 2h4a1.5 1.5 0 0 1 1.5 1.5V6h-7V3.5A1.5 1.5 0 0 1 8 2ZM7 10h6m-6 3.5h4" />
);
export const ChecklistIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2.25 6l1.9 1.9L7.5 4.5M2.25 14l1.9 1.9 3.35-3.4M10.5 6.25h7m-7 8h7" />
);
export const JournalIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2 3.75q4-1 8 1.25 4-2.25 8-1.25V16q-4-1.13-8 1.25Q6 14.87 2 16ZM10 5v12" />
);
export const EvidenceIcon: MapaeIcon = props => (
    <Glyph {...props} line="M9.75 17q-3.6-2-7.75-1V3.75q4-1 8 1.25 4-2.25 8-1.25V10M10 5v12m2.5-3 2 2 3.5-3.5" />
);
export const DocumentsIcon: MapaeIcon = props => (
    <Glyph {...props} line="M7 3.5A1.75 1.75 0 0 1 8.75 1.75H13l4 4v7A1.75 1.75 0 0 1 15.25 14.5h-6.5A1.75 1.75 0 0 1 7 12.75ZM13 2v4h3.75M3 5.75v10.5c0 1.1.9 1.75 2 1.75h8.25" />
);
export const SearchDocumentIcon: MapaeIcon = props => (
    <Glyph {...props} line="M8.5 17.75H5a1.75 1.75 0 0 1-1.75-1.75V4A1.75 1.75 0 0 1 5 2.25h6.75l4 4v1.5M11.5 2.5v4h3.75M15.75 12.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Zm-.9 2.4 3 3" />
);
export const CompareIcon: MapaeIcon = props => (
    <Glyph {...props} line="M5.25 2h6.5l4.5 4.5v9.75A1.75 1.75 0 0 1 14.5 18H5.25a1.75 1.75 0 0 1-1.75-1.75V3.75A1.75 1.75 0 0 1 5.25 2ZM6.75 8h4.5M9 5.75v4.5M6.75 14h6.5" />
);
export const UploadIcon: MapaeIcon = props => (
    <Glyph {...props} line="M6.5 17.75H5a1.75 1.75 0 0 1-1.75-1.75V4A1.75 1.75 0 0 1 5 2.25h6.75l5 5V16A1.75 1.75 0 0 1 15 17.75h-1.5M11.5 2.5v4.75h4.75M10 18v-7.5m-3 3 3-3 3 3" />
);
export const PermissionIcon: MapaeIcon = props => (
    <Glyph {...props} line="M7 17.75H5A1.75 1.75 0 0 1 3.25 16V4A1.75 1.75 0 0 1 5 2.25h6.5l4 4M11.25 2.5v4h4M17.75 11.25a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0ZM13 13.25l-4.25 4.5M10.5 16l1.5 1.5" />
);
export const RestoreKeyIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2 3.5v4.25h4.25M2.5 7.5a7.75 7.75 0 1 1-.15 4.25M14 9a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM10.55 10.45 7 14m.95-1 1 1" />
);
export const WritingIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M3 16.75 5 8.5l10.5-5.75 1.75 1.75-5.75 10.25L3 16.75Zm.25-.25L9 10.75M12 5l3 3M12.5 17.25H18"
        ink="M10.4 10.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0"
    />
);
export const EditIcon: MapaeIcon = props => (
    <Glyph {...props} line="M3.5 12.75 13.25 3a1.8 1.8 0 0 1 2.55 0L17 4.2a1.8 1.8 0 0 1 0 2.55L7.25 16.5 2.5 17.5ZM11.5 4.75l3.75 3.75M11 17.25h6.5" />
);
export const SaveIcon: MapaeIcon = props => (
    <Glyph {...props} line="M4.75 2.5H13l4.5 4.25v8.5a2.25 2.25 0 0 1-2.25 2.25H4.75a2.25 2.25 0 0 1-2.25-2.25V4.75A2.25 2.25 0 0 1 4.75 2.5ZM6.5 2.75V7h5.75V2.75M6 17v-5.75h8V17" />
);
export const DeleteIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2.5 5H17.5M7 4.5V3.25A1.5 1.5 0 0 1 8.5 1.75h3a1.5 1.5 0 0 1 1.5 1.5V4.5M4.25 5.25l.7 10.5A2.2 2.2 0 0 0 7.15 18h5.7a2.2 2.2 0 0 0 2.2-2.25l.7-10.5M8.25 9l.15 5M11.75 9l-.15 5" />
);
export const TableIcon: MapaeIcon = props => (
    <Glyph {...props} line="M4.25 3h11.5A2.25 2.25 0 0 1 18 5.25v9.5A2.25 2.25 0 0 1 15.75 17H4.25A2.25 2.25 0 0 1 2 14.75v-9.5A2.25 2.25 0 0 1 4.25 3ZM2 7.75h16M2 12.25h16M7 8v8.75" />
);
export const NewsIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M15.25 7.25H18V15a2.25 2.25 0 0 1-4.5 0V3H2v12a2.25 2.25 0 0 0 2.25 2.25h11.5M5.25 6.5h5M5.25 13.75h5"
        ink="M4.75 9h6v2.5h-6Z"
    />
);
export const CodeIcon: MapaeIcon = props => <Glyph {...props} line="M7 5.5 2.5 10 7 14.5M13 5.5l4.5 4.5-4.5 4.5" />;
export const CodeToolsIcon: MapaeIcon = props => (
    <Glyph {...props} line="M5.5 6.5 2 10l3.5 3.5m9-7L18 10l-3.5 3.5M11.5 3.25l-3 13.5" />
);
export const ConsoleIcon: MapaeIcon = props => (
    <Glyph {...props} line="M4.5 3h11A2.5 2.5 0 0 1 18 5.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 2 14.5v-9A2.5 2.5 0 0 1 4.5 3ZM5.5 7l3 3-3 3m5 .25h4" />
);
export const InspectIcon: MapaeIcon = props => (
    <Glyph {...props} line="M2.25 6.25V4.5A2.25 2.25 0 0 1 4.5 2.25h1.75m7.5 0h1.75a2.25 2.25 0 0 1 2.25 2.25v1.75m0 7.5v1.75a2.25 2.25 0 0 1-2.25 2.25h-1.75m-7.5 0H4.5a2.25 2.25 0 0 1-2.25-2.25v-1.75M12.5 9.25a3.25 3.25 0 1 1-6.5 0 3.25 3.25 0 0 1 6.5 0Zm-.75 2.5 2.5 2.5" />
);
export const BlocksIcon: MapaeIcon = props => (
    <Glyph {...props} line="M10 1.75 17.5 6v8L10 18.25 2.5 14V6ZM3 6.25l7 4 7-4M10 10.25v7.5M6.25 4 13.5 8.25" />
);
export const LayersIcon: MapaeIcon = props => (
    <Glyph {...props} line="M10 2 18 6 10 10 2 6ZM2 10l8 4 8-4M2 14l8 4 8-4" />
);

// Arcade and exploration

export const ArcadeIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M7 5h6c2.7 0 3.6 1.7 4.2 4.5l.9 4.3c.6 3-1.7 4.1-3.5 2.2l-2.1-2.3h-5L5.4 16C3.6 17.9 1.3 16.8 1.9 13.8l.9-4.3C3.4 6.7 4.3 5 7 5ZM5 9.5h3.6M6.8 7.7v3.6"
        ink="M14.7 7.3a1 1 0 1 0 0 2 1 1 0 1 0 0-2M12.4 9.7a1 1 0 1 0 0 2 1 1 0 1 0 0-2"
    />
);
export const GuardianIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M10 9.5c-1.9 0-3.1 1.4-4.6 3.9C3.8 16 5.7 18 8 17.3l2-.6 2 .6c2.3.7 4.2-1.3 2.6-3.9C13.1 10.9 11.9 9.5 10 9.5Z"
        ink="M6.1 2c2.5-.7 3.7 4.7 1.3 5.3C4.9 8 3.7 2.6 6.1 2ZM13.9 2c-2.5-.7-3.7 4.7-1.3 5.3 2.5.7 3.7-4.7 1.3-5.3ZM2 6.6c2.1-1.1 4.1 3.2 2 4.2-2.1 1.1-4.1-3.2-2-4.2ZM18 6.6c-2.1-1.1-4.1 3.2-2 4.2 2.1 1.1 4.1-3.2 2-4.2Z"
    />
);
export const CompassIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M10 2a8 8 0 1 0 0 16 8 8 0 1 0 0-16Z"
        ink="M14.3 5.7 11.8 11.8 5.7 14.3 8.2 8.2ZM10 9a1 1 0 1 0 0 2 1 1 0 1 0 0-2"
    />
);
export const LocateIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M10 3a7 7 0 1 0 0 14 7 7 0 1 0 0-14ZM10 1.5v4M10 14.5v4M1.5 10h4M14.5 10h4"
        ink="M10 8.3a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 1 0 0-3.4"
    />
);
export const FlagIcon: MapaeIcon = props => (
    <Glyph {...props} line="M4 18V3.5c5-3 7.7 2.8 13-.4v8c-5.3 3.2-8-2.6-13 .4" />
);
export const CrownIcon: MapaeIcon = props => (
    <Glyph {...props} line="M4 13 2.2 5.7 7 8.6 10 3l3 5.6 4.8-2.9L16 13ZM5 16.5h10" />
);
export const TrophyIcon: MapaeIcon = props => (
    <Glyph {...props} line="M5.5 2.5h9v4.8a4.5 4.5 0 0 1-9 0ZM5.5 5H2v1.3c0 2.6 1.5 4.2 5 4.3M14.5 5H18v1.3c0 2.6-1.5 4.2-5 4.3M10 12v5.5M6.5 17.5h7" />
);
export const DrawIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M4 4l9-2a2.5 2.5 0 0 1 3 2l2 9a2.5 2.5 0 0 1-2 3l-9 2a2.5 2.5 0 0 1-3-2l-2-9a2.5 2.5 0 0 1 2-3Z"
        ink="M6.2 6.3a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 1 0 0-2.6M10 8.7a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 1 0 0-2.6M13.8 11.1a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 1 0 0-2.6"
    />
);
export const BurstIcon: MapaeIcon = props => <Glyph {...props} line="M11.5 1.8 3.7 11h5.6l-.8 7.2L16.3 9h-5.6Z" />;
export const BatteryIcon: MapaeIcon = props => (
    <Glyph
        {...props}
        line="M4 5h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM18 8.5v3"
        ink="M4.7 7.5h4v5h-4Z"
    />
);
export const WaveIcon: MapaeIcon = props => (
    <Glyph {...props} line="M7 11V4a1.5 1.5 0 0 1 3 0v5M10 4V3a1.5 1.5 0 0 1 3 0v6M13 6a1.5 1.5 0 0 1 3 0v4.5C16 15 14.5 18 10 18c-2 0-3.7-1.1-5-3.3l-2.7-4.6c-.8-1.5.9-2.9 2.1-1.8L7 11" />
);
export const ResearchIcon: MapaeIcon = props => (
    <Glyph {...props} line="M7 6.2 15.6 2l2.6 6.2-9.2 3ZM7.4 7.2l-5 2.5 1.2 3 5.1-2M10.5 11l-4 6.5M10.5 11l4 6.5" />
);
