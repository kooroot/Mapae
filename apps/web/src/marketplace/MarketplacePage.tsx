import {briefingView, viewLink, type BriefView} from "./briefing/watch";
import {Clock3, ExternalLink, LogOut, ReceiptText, Store} from "lucide-react";
import {lazy, Suspense, useEffect, useState} from "react";
import {useAccount, useDisconnect} from "wagmi";
import {MOCK_USDC, toTokenAmount} from "@mapae/shared";
import {FaucetHandoff} from "../arcade/FaucetHandoff";
import {Lockup} from "../brand/marks";
import {WalletPicker} from "../components/WalletPicker";
import {Web3Providers} from "../dapp/Web3Providers";
import {appUrl, docsUrl, faucetUrl, marketplaceUrl} from "../lib/config";
import {shortAddress} from "../lib/dial";
import {localizeUrl} from "../lib/i18n";
import {LocaleSwitch, useLocale} from "../lib/locale";
import type {Product} from "./agent";
import {productRef, type ProductRef} from "./checkout";
import {LinkedOffer} from "./LinkedOffer";
import type {Draft} from "./tasks/draft";
import {AgentDesk} from "./AgentDesk";
import {Browse, HowToBuy} from "./Browse";
import {PAY_COPY} from "./checkout-copy";
import {MARKET_COPY} from "./copy";
import type {PaymentOutcome} from "./payment";
import {lastOrder} from "./purchase-store";
import "./marketplace.css";
import "./market.css";

const Tools = lazy(() => import("./tools/Tools").then(module => ({default: module.Tools})));
const BriefingPage = lazy(() => import("./briefing/Briefing").then(module => ({default: module.BriefingPage})));
const DeveloperLab = lazy(() => import("./DeveloperLab").then(module => ({default: module.DeveloperLab})));
const TasksPage = lazy(() => import("./tasks/TasksPage").then(module => ({default: module.TasksPage})));
const Checkout = lazy(() => import("./CheckoutDialog").then(module => ({default: module.Checkout})));
const Sell = lazy(() => import("./Sell").then(module => ({default: module.Sell})));

export function MarketplacePage() {
    return <Web3Providers><MarketScreen /><FaucetHandoff /></Web3Providers>;
}

const VIEWS = ["market", "tools", "briefing", "browse", "tasks", "sell", "developers"] as const;
type View = (typeof VIEWS)[number];
const NAV = {
    ko: {market: "AI 마켓", tools:"AI 도구", briefing: "브리핑", browse: "상점 목록", tasks: "작업 관리", sell: "판매자 센터", developers:"개발자", disconnect: "지갑 연결 해제", active: "테스트넷 전용 · 실제 돈이 아니에요", loading: "불러오는 중…"},
    en: {market: "AI market", tools:"AI tools", briefing: "Briefing", browse: "Shops", tasks: "Tasks", sell: "Seller center", developers:"Developers", disconnect: "Disconnect wallet", active: "Testnet only · No real money", loading: "Loading…"},
};

function MarketScreen() {
    const {locale} = useLocale(), t = MARKET_COPY[locale], nav = NAV[locale], pay = PAY_COPY[locale];
    const {address, status} = useAccount(), {disconnect} = useDisconnect();
    const [view, setView] = useState<View>("market");
    const [toolRequest,requestTool]=useState<{route:string;message:string}>();
    const [tools,setTools]=useState("#tools");
    const [brief, setBrief] = useState<BriefView>("overview");
    const [link, setLink] = useState<ProductRef | null>(null);
    const [draft, compose] = useState<Draft>();
    const [budget, setBudget] = useState("1.00");
    const [charges, setCharges] = useState<Record<string, bigint>>({});
    const [previous, setPrevious] = useState<PaymentOutcome>();
    const [product, setProduct] = useState<Product>();
    const [receipt, setReceipt] = useState(false);
    const [storageError, setStorageError] = useState(false);
    const spent = Object.values(charges).reduce((a,b) => a + b, 0n);
    const visible = address && previous?.order.owner.toLowerCase() === address.toLowerCase() ? previous : undefined;
    const pending = visible?.order.state === "pending";

    useEffect(() => {
        function syncView() {
            const [kind, slug, key, ...extra] = location.hash.split("/");
            setLink(kind === "#buy" && !extra.length ? productRef({slug,key}) : null);
            const section = briefingView(location.hash);
            setBrief(section ?? "overview");
            if(kind==="#tools")setTools(location.hash);
            requestTool(old=>old?.route===location.hash?old:undefined);
            const next = kind==="#tools"?"tools":section ? "briefing" : VIEWS.find(name => location.hash === "#" + name) ?? "market";
            if (next !== "tasks") compose(undefined);
            setView(next);
        }
        syncView();
        addEventListener("hashchange", syncView);
        return () => removeEventListener("hashchange", syncView);
    }, []);
    useEffect(() => {window.scrollTo({top:0});},[view,brief,tools]);
    useEffect(() => {
        setReceipt(false);
        function syncOrder() {
            try {
                const order = address && lastOrder(address);
                setPrevious(current => order ? {order, delivery: current?.order.owner === order.owner && current.order.agent === order.agent ? current.delivery : undefined} : undefined);
                setStorageError(false);
            } catch {setPrevious(undefined); setStorageError(true);}
        }
        syncOrder();
        addEventListener("storage", syncOrder);
        return () => removeEventListener("storage", syncOrder);
    }, [address]);

    function update(result: PaymentOutcome | null) {
        setProduct(undefined);
        setPrevious(result ?? undefined);
        setReceipt(!!result);
        if (result?.order.state === "settled") {
            const {agent, price} = result.order;
            setCharges(old => ({...old, [agent]: toTokenAmount(price)}));
        }
    }

    function select(item: Product) {
        if (pending) {setReceipt(true); return;}
        setProduct(item);
    }

    return (
        <div className="mkt-page">
            <header className="mkt-header">
                <a className="mkt-home" href={localizeUrl(marketplaceUrl, locale)} aria-label="Mapae Marketplace"><Lockup /></a>
                <nav className="mk-tabs" aria-label={t.tabsLabel}>
                    {VIEWS.map(name => <a key={name} aria-current={name === view ? "page" : undefined} href={`#${name}`}>
                        {name === "sell" && <Store size={16} aria-hidden="true" />}{nav[name]}</a>)}
                </nav>
                <div className="mkt-nav">
                    <LocaleSwitch fragment={link ? `#buy/${link.slug}/${link.key}` : view === "market" ? "" : view === "tools" ? tools : view === "briefing" ? viewLink(brief) : "#" + view} />
                    {address ? <button className="mkt-action mkt-action-secondary mk-disconnect" type="button" title={nav.disconnect} aria-label={nav.disconnect} onClick={() => disconnect()}><code>{shortAddress(address)}</code><LogOut size={15} /></button> :
                        <WalletPicker context="marketplace" variant="header" reconnecting={status === "connecting" || status === "reconnecting"} />}
                </div>
            </header>
            <main className="mkt-main">
                <div className="mkt-workspace" hidden={view !== "market"}>
                    {link && <LinkedOffer link={link} select={select}/>}
                    {visible && <button type="button" className="mk-recent" data-pending={pending} onClick={() => setReceipt(true)}>
                        {pending ? <Clock3 size={16} /> : <ReceiptText size={16} />}{pending ? pay.pending : pay.last} · {visible.order.price} {MOCK_USDC.symbol} <ExternalLink size={14} />
                    </button>}
                    {storageError && <p role="alert" className="mkt-error">{pay.errors.storage}</p>}
                    <AgentDesk configure={(id,message)=>{requestTool({route:"#tools/"+id,message});location.hash="tools/"+id;}} visible={view === "market"} select={select} task={value => {compose(value); location.hash = "tasks";}} budget={budget} setBudget={setBudget} spent={spent} />
                </div>
                {view === "tools" && <Suspense fallback={<p className="mk-loading" role="status">{nav.loading}</p>}><Tools key={tools} fragment={tools} request={toolRequest?.route===tools?toolRequest.message:undefined}/></Suspense>}
                {view === "briefing" && <Suspense fallback={<p className="mk-loading" role="status">{nav.loading}</p>}><BriefingPage section={brief}/></Suspense>}
                {view === "developers" && <Suspense fallback={<p className="mk-loading" role="status">{nav.loading}</p>}><DeveloperLab/></Suspense>}
                {view === "tasks" && <Suspense fallback={<p className="mk-loading" role="status">{nav.loading}</p>}><TasksPage draft={draft}/></Suspense>}
                {(view === "sell" || view === "browse") && <section className="mkt-secondary" aria-labelledby="mk-secondary-title">
                    <div className="mkt-intro">
                        <p className="mkt-eyebrow"><span />GIWA SEPOLIA TESTNET</p>
                        <h1 id="mk-secondary-title">{nav[view]}</h1>
                        <p className="mkt-lead">{view === "browse" ? t.browse.intro : t.intro}</p>
                        {view === "browse" && <p className="mkt-testnet">{t.testnet}</p>}
                    </div>
                    {view === "browse" && <HowToBuy locale={locale} />}
                    <div className="mkt-tabs mkt-panel">
                        {view === "sell" ? <Suspense fallback={<p role="status">{nav.loading}</p>}><Sell /></Suspense> : <Browse select={select} />}
                    </div>
                </section>}
            </main>
            <footer className="mkt-foot">
                <span>{t.footer} · {nav.active}</span>
                <a href={localizeUrl(appUrl, locale)}>{t.nav.studio}</a>
                <a href={localizeUrl(faucetUrl, locale)}>{t.nav.faucet}</a>
                <a href={docsUrl} target="_blank" rel="noopener noreferrer">{t.nav.docs}</a>
            </footer>
            {(product || (receipt && visible)) && <Suspense fallback={<div role="status" className="mk-loading">{nav.loading}</div>}>
                <Checkout product={product} outcome={receipt || pending ? visible : undefined} paidHere={!!visible && charges[visible.order.agent] !== undefined} budget={budget} setBudget={setBudget} spent={spent} update={update}
                    close={() => {setProduct(undefined); setReceipt(false);}} />
            </Suspense>}
        </div>
    );
}
