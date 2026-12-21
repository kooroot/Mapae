import {briefingView, viewLink, type BriefView} from "./briefing/watch";
import {MarketChoice} from "./briefing/MarketChoice";
import {ArrowRight, Clock3, ExternalLink, ReceiptText} from "lucide-react";
import {lazy, Suspense, useEffect, useState} from "react";
import {useAccount} from "wagmi";
import {MOCK_USDC, toTokenAmount} from "@mapae/shared";
import {FaucetHandoff} from "../arcade/FaucetHandoff";
import {MarketHeader, NAV, VIEWS, type View} from "./MarketHeader";
import {Web3Providers} from "../dapp/Web3Providers";
import {appUrl, docsUrl, faucetUrl} from "../lib/config";
import {localizeUrl} from "../lib/i18n";
import {useLocale} from "../lib/locale";
import type {Product} from "./agent";
import {productRef, type ProductRef} from "./checkout";
import type {Draft} from "./tasks/draft";
import {AgentDesk} from "./AgentDesk";
import {Browse, HowToBuy} from "./Browse";
import {PAY_COPY} from "./checkout-copy";
import {MARKET_COPY} from "./copy";
import type {PaymentOutcome} from "./payment";
import {lastOrder} from "./purchase-store";
import "./marketplace.css";
import "./market.css";
import "./dialog.css";

const ReviewDialog = lazy(() => import("./tools/ReviewDialog").then(module => ({default: module.ReviewDialog})));
const Tools = lazy(() => import("./tools/Tools").then(module => ({default: module.Tools})));
const BriefingPage = lazy(() => import("./briefing/Briefing").then(module => ({default: module.BriefingPage})));
const DeveloperLab = lazy(() => import("./DeveloperLab").then(module => ({default: module.DeveloperLab})));
const TasksPage = lazy(() => import("./tasks/TasksPage").then(module => ({default: module.TasksPage})));
const Checkout = lazy(() => import("./CheckoutDialog").then(module => ({default: module.Checkout})));
const Sell = lazy(() => import("./Sell").then(module => ({default: module.Sell})));

export function MarketplacePage() {
    return <Web3Providers><MarketChoice><MarketScreen /></MarketChoice><FaucetHandoff /></Web3Providers>;
}

function MarketScreen() {
    const {locale} = useLocale(), t = MARKET_COPY[locale], nav = NAV[locale], pay = PAY_COPY[locale];
    const {address} = useAccount();
    const [view, setView] = useState<View>("market");
    const [toolRequest,requestTool]=useState<{route:string;message:string}>();
    const [review,setReview] = useState<{tool:"giwa"|"orders"; listing?:string; hash:string; from:string}>();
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
        function syncView(event?: HashChangeEvent) {
            const [kind, slug, key, ...extra] = location.hash.split("/");
            const listing = kind === "#tools" && slug === "giwa" && extra.length === 1 ? productRef({slug:key,key:extra[0]}) : null;
            if (location.hash === "#tools/giwa" || location.hash === "#tools/orders" || listing) {
                const from = event ? new URL(event.oldURL).hash || "#market" : "#tools";
                const hash = location.hash;
                setLink(null);
                // Private history must reload on return. Keep public search and editor inputs in place.
                if (from === "#tools/agents" || from.startsWith("#tools/edit/") || from.startsWith("#tools/shared/")) setTools("#tools");
                setReview(previous => ({tool: slug === "orders" ? "orders" : "giwa", hash,
                    listing: listing ? listing.slug + "/" + listing.key : undefined, from: previous?.from ?? from}));
                if (!event) setView("tools");
                return;
            }
            setReview(undefined);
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

    function clearSelection() {
        setProduct(undefined);
        if (link) {
            setLink(null);
            location.replace("#market");
        }
    }

    function update(result: PaymentOutcome | null) {
        clearSelection();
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
            <MarketHeader view={view} fragment={review ? review.hash : link ? `#buy/${link.slug}/${link.key}` : view === "market" ? "" : view === "tools" ? tools : view === "briefing" ? viewLink(brief) : "#" + view} />
            <main id="market-content" tabIndex={-1} className="mkt-main" aria-label={nav[view]}>
                <div className="mkt-workspace" hidden={view !== "market"}>
                    {visible && <button type="button" className="mk-recent" data-pending={pending} onClick={() => setReceipt(true)}>
                        {pending ? <Clock3 size={16} /> : <ReceiptText size={16} />}{pending ? pay.pending : pay.last} · {visible.order.price} {MOCK_USDC.symbol} <ExternalLink size={14} />
                    </button>}
                    {storageError && <p role="alert" className="mkt-error">{pay.errors.storage}</p>}
                    <AgentDesk configure={(id,message)=>{requestTool({route:"#tools/"+id,message});location.hash="tools/"+id;}} visible={view === "market"} select={select} task={value => {compose(value); location.hash = "tasks";}} budget={budget} setBudget={setBudget} spent={spent} />
                </div>
                {view === "tools" && <Suspense fallback={<p className="mk-loading" role="status">{nav.loading}</p>}><Tools fragment={tools} request={toolRequest?.route===tools?toolRequest.message:undefined}/></Suspense>}
                {view === "briefing" && <Suspense fallback={<p className="mk-loading" role="status">{nav.loading}</p>}><BriefingPage section={brief}/></Suspense>}
                {view === "developers" && <Suspense fallback={<p className="mk-loading" role="status">{nav.loading}</p>}><DeveloperLab/></Suspense>}
                {view === "tasks" && <Suspense fallback={<p className="mk-loading" role="status">{nav.loading}</p>}><TasksPage draft={draft}/></Suspense>}
                {(view === "sell" || view === "browse") && <section className="mk-space mkt-secondary" aria-labelledby="mk-secondary-title">
                    <header className="mk-space-head">
                        <h1 id="mk-secondary-title">{nav[view]}</h1>
                        <a className="mk-head-link" href={view === "browse" ? "#sell" : "#browse"}>
                            {view === "browse" ? nav.sell : nav.browse}<ArrowRight size={16} aria-hidden="true" />
                        </a>
                    </header>
                    {view === "sell" ? <Suspense fallback={<p role="status">{nav.loading}</p>}><Sell /></Suspense> :
                        <div className="mkt-directory">
                            <Browse select={select} />
                            <aside className="mkt-purchase-guide">
                                <h2 className="mkt-panel-title">{locale === "ko" ? "결제 안내" : "Before you buy"}</h2>
                                <p>{t.browse.intro}</p>
                                <p>{t.testnet}</p>
                                <HowToBuy locale={locale} />
                            </aside>
                        </div>}
                </section>}
            </main>
            <footer className="mkt-foot">
                <span>{t.footer}</span>
                <a href={localizeUrl(appUrl, locale)}>{t.nav.studio}</a>
                <a href={localizeUrl(faucetUrl, locale)}>{t.nav.faucet}</a>
                <a href={docsUrl} target="_blank" rel="noopener noreferrer">{t.nav.docs}</a>
            </footer>
            {review && <Suspense fallback={<div role="status" className="mk-loading">{nav.loading}</div>}>
                <ReviewDialog key={review.hash} ko={locale === "ko"} tool={review.tool} listing={review.listing}
                    request={toolRequest?.route === review.hash ? toolRequest.message : undefined}
                    close={() => location.replace(review.from)} />
            </Suspense>}
            {(product || link || (receipt && visible)) && <Suspense fallback={<div role="status" className="mk-loading">{nav.loading}</div>}>
                <Checkout link={link} product={product} outcome={receipt || pending ? visible : undefined} paidHere={!!visible && charges[visible.order.agent] !== undefined} budget={budget} setBudget={setBudget} spent={spent} update={update}
                    close={() => {clearSelection(); setReceipt(false);}} />
            </Suspense>}
        </div>
    );
}
