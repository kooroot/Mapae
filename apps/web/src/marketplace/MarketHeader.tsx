import {Menu} from "@base-ui/react/menu";
import {
    BagIcon,
    BellIcon,
    CheckIcon,
    ChecklistIcon,
    ChevronDownIcon,
    CodeIcon,
    LogOutIcon,
    ReceiptIcon,
    StoreIcon,
} from "../brand/icons";
import {useRef} from "react";
import {useAccount, useDisconnect} from "wagmi";
import {Lockup} from "../brand/marks";
import {WalletPicker} from "../components/WalletPicker";
import {marketplaceUrl} from "../lib/config";
import {shortAddress} from "../lib/dial";
import {localizeUrl} from "../lib/i18n";
import {LocaleSwitch, useLocale} from "../lib/locale";
import {MARKET_COPY} from "./copy";
import {viewLink} from "./briefing/watch";
import "./navigation.css";

const PRIMARY = ["market", "tools", "briefing"] as const;
const MORE = ["orders", "tasks", "browse", "sell", "developers"] as const;
const ICONS = {orders: ReceiptIcon, browse: BagIcon, tasks: ChecklistIcon, sell: StoreIcon, developers: CodeIcon};
export const VIEWS = [...PRIMARY, ...MORE];
export type View = (typeof VIEWS)[number];

export const NAV = {
    ko: {
        market: "마켓",
        tools: "도구",
        briefing: "브리핑",
        more: "더보기",
        inbox: "내 대시보드 · 알림함",
        browse: "상점 목록",
        orders: "내 주문",
        tasks: "작업 관리",
        sell: "판매자 센터",
        developers: "개발자",
        disconnect: "지갑 연결 해제",
        loading: "불러오는 중…",
    },
    en: {
        market: "Market",
        tools: "Tools",
        briefing: "Briefing",
        more: "More",
        inbox: "My dashboard and inbox",
        browse: "Shops",
        orders: "My orders",
        tasks: "Tasks",
        sell: "Seller center",
        developers: "Developers",
        disconnect: "Disconnect wallet",
        loading: "Loading…",
    },
};

export function MarketHeader({view, fragment}: {view: View; fragment: string}) {
    const {locale} = useLocale();
    const nav = NAV[locale];
    const {address, status} = useAccount();
    const {disconnect} = useDisconnect();
    const inbox = fragment === viewLink("inbox");
    const navigating = useRef(false);
    return (
        <header className="mkt-header">
            <a className="mkt-home" href={localizeUrl(marketplaceUrl, locale)} aria-label="Mapae Marketplace">
                <Lockup />
            </a>
            <nav className="mk-tabs" aria-label={MARKET_COPY[locale].tabsLabel}>
                {PRIMARY.map((name) => (
                    <a key={name} href={"#" + name} aria-current={view === name && !inbox ? "page" : undefined}>
                        {nav[name]}
                    </a>
                ))}
                <Menu.Root
                    modal={false}
                    onOpenChange={(_, details) => {
                        navigating.current = details.reason === "item-press";
                    }}
                >
                    <Menu.Trigger type="button" className="mk-menu-trigger" data-active={MORE.some((name) => name === view)}>
                        {nav.more}
                        <ChevronDownIcon size={15} aria-hidden="true" />
                    </Menu.Trigger>
                    <Menu.Portal>
                        <Menu.Positioner className="mk-menu-positioner" sideOffset={4} align="end" collisionPadding={12}>
                            <Menu.Popup
                                className="mk-menu"
                                aria-label={nav.more}
                                finalFocus={() => {
                                    if (!navigating.current) return true;
                                    document.getElementById("market-content")?.focus({preventScroll: true});
                                    return false;
                                }}
                            >
                                {MORE.map((name) => {
                                    const Icon = ICONS[name];
                                    return (
                                        <Menu.LinkItem
                                            key={name}
                                            href={"#" + name}
                                            closeOnClick
                                            aria-current={name === view ? "page" : undefined}
                                        >
                                            <Icon size={18} aria-hidden="true" />
                                            {nav[name]}
                                            {name === view && <CheckIcon size={16} aria-hidden="true" />}
                                        </Menu.LinkItem>
                                    );
                                })}
                            </Menu.Popup>
                        </Menu.Positioner>
                    </Menu.Portal>
                </Menu.Root>
            </nav>
            <div className="mkt-nav">
                <a
                    href={viewLink("inbox")}
                    className="mk-inbox"
                    aria-current={inbox ? "page" : undefined}
                    title={nav.inbox}
                    aria-label={nav.inbox}
                >
                    <BellIcon size={20} aria-hidden="true" />
                </a>
                <LocaleSwitch fragment={fragment} />
                {address ? (
                    <button
                        className="mapae-action mapae-action-secondary mk-disconnect"
                        type="button"
                        title={nav.disconnect}
                        aria-label={`${shortAddress(address)} · ${nav.disconnect}`}
                        onClick={() => disconnect()}
                    >
                        <code>{shortAddress(address)}</code>
                        <LogOutIcon size={15} aria-hidden="true" />
                    </button>
                ) : (
                    <WalletPicker
                        context="marketplace"
                        variant="header"
                        reconnecting={status === "connecting" || status === "reconnecting"}
                    />
                )}
            </div>
        </header>
    );
}
