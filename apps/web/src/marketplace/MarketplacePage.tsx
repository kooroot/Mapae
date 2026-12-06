import {Tabs} from "@base-ui/react/tabs";
import {Store, Tags} from "lucide-react";
import {useEffect, useState} from "react";
import {Lockup} from "../brand/marks";
import {Web3Providers} from "../dapp/Web3Providers";
import {appUrl, docsUrl, faucetUrl, marketplaceUrl} from "../lib/config";
import {localizeUrl} from "../lib/i18n";
import {LocaleSwitch, useLocale} from "../lib/locale";
import {Browse, HowToBuy} from "./Browse";
import {MARKET_COPY} from "./copy";
import {Sell} from "./Sell";
import "./marketplace.css";

/**
 * marketplace.mapae.io: a directory of hosted shops an agent can pay, and the place a
 * seller opens one with a wallet sign-in.
 *
 * Two views on one address. Browsing needs no wallet and reads only what the shop
 * service already publishes; selling needs a session, and everything it changes goes
 * through this origin's own API. Nothing is bought here — a buyer's agent pays at the
 * shop service, inside the limit its owner set.
 */
export function MarketplacePage() {
    return <Web3Providers><MarketScreen /></Web3Providers>;
}

const VIEWS = ["browse", "sell"] as const;
type View = (typeof VIEWS)[number];

function MarketScreen() {
    const {locale} = useLocale(), t = MARKET_COPY[locale];
    const [view, setView] = useState<View>("browse");
    // `#sell` opens the seller's view, read after hydration so the served markup still matches.
    useEffect(() => {if (location.hash === "#sell") setView("sell");}, []);
    return (
        <div className="mkt-page">
            <header className="mkt-header">
                <a className="mkt-home" href={localizeUrl(marketplaceUrl, locale)} aria-label="Mapae Marketplace"><Lockup /><span className="mkt-tag">Marketplace</span></a>
                <nav className="mkt-nav">
                    <a href={localizeUrl(appUrl, locale)}>{t.nav.studio}</a>
                    <a href={localizeUrl(faucetUrl, locale)}>{t.nav.faucet}</a>
                    <a href={docsUrl} target="_blank" rel="noopener noreferrer">{t.nav.docs}</a>
                    <LocaleSwitch />
                </nav>
            </header>
            <main className="mkt-main">
                <section className="mkt-workspace" aria-labelledby="mkt-title">
                    <div className="mkt-intro">
                        <p className="mkt-eyebrow"><span />GIWA SEPOLIA TESTNET</p>
                        <h1 id="mkt-title">{t.title}<br /><span>{t.titleEnd}</span></h1>
                        <p className="mkt-lead">{t.intro}</p>
                        <p className="mkt-testnet">{t.testnet}</p>
                    </div>
                    <HowToBuy locale={locale} />
                    <Tabs.Root className="mkt-tabs" value={view} onValueChange={(value) => setView(value as View)}>
                        <Tabs.List className="mkt-tablist" aria-label={t.tabsLabel}>
                            {VIEWS.map((name) => (
                                <Tabs.Tab key={name} value={name} className="mkt-tab">
                                    {name === "browse" ? <Tags size={17} aria-hidden="true" /> : <Store size={17} aria-hidden="true" />}
                                    <span><strong>{t.tabs[name]}</strong><small>{t.tabNote[name]}</small></span>
                                </Tabs.Tab>
                            ))}
                        </Tabs.List>
                        <Tabs.Panel value="browse" className="mkt-panel"><Browse /></Tabs.Panel>
                        <Tabs.Panel value="sell" className="mkt-panel"><Sell /></Tabs.Panel>
                    </Tabs.Root>
                </section>
            </main>
            <footer className="mkt-foot">
                <span>{t.footer}</span>
                <a href={localizeUrl(appUrl, locale)}>{t.nav.studio}</a>
                <a href={localizeUrl(faucetUrl, locale)}>{t.nav.faucet}</a>
                <a href={docsUrl} target="_blank" rel="noopener noreferrer">Docs</a>
            </footer>
        </div>
    );
}
