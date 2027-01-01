import {MarketDialog} from "../components/MarketDialog";
import "./checkout.css";
import {useQuery} from "@tanstack/react-query";
import {ArrowUpRightIcon, ClockIcon, ConfirmedIcon, SpinnerIcon} from "../brand/icons";
import {DetailsSummary} from "../components/DetailsSummary";
import {useEffect, useRef, useState} from "react";
import {useAccount, useConfig} from "wagmi";
import {MOCK_USDC, toTokenAmount} from "@mapae/shared";
import {WalletPicker} from "../components/WalletPicker";
import {explorerAddressUrl, explorerTxUrl, faucetUrl} from "../lib/config";
import {arcadeToFaucetFragment} from "../lib/faucet-handoff";
import {localizeUrl} from "../lib/i18n";
import {useLocale} from "../lib/locale";
import {shortAddress} from "../lib/dial";
import {marketRequest, readShelf} from "./client";
import {Terms} from "./orders/OrderEvidence";
import {BuyerInputs} from "./ApiInputs";
import {Account} from "./Account";
import {confirmation} from "./orders/evidence";
import {accepts, inspectResult} from "./orders/model";
import {ResultPanel} from "./orders/ResultPanel";
import {parseValues, withValues, type Values} from "./inputs";
import {parseBudget, units, type Product} from "./agent";
import {CopyButton} from "./Browse";
import {PAY_COPY} from "./checkout-copy";
import {readQuote, ticketCode, type ProductRef} from "./checkout";
import {buyerBalance, PaymentError, purchase, type PaymentErrorCode, type PaymentOutcome, type PaymentPhase} from "./payment";
import {clearOrder, lastOrder, saveOrder} from "./purchase-store";
import {findSettlement, verifyOrder} from "./settlement";

type Budget = {budget: string; setBudget: (value: string) => void; spent: bigint};
type Change = {update: (result: PaymentOutcome | null) => void};
type Props = Budget & Change & {paidHere: boolean; link: ProductRef | null; product?: Product; outcome?: PaymentOutcome; close: () => void};

export function Checkout({product, link, outcome, close, update, paidHere, ...budget}: Props) {
    const {locale} = useLocale(), t = PAY_COPY[locale];
    const [busy, setBusy] = useState(false);
    const title = outcome ? t.receipt : t.review;
    const args = {...budget, update, setBusy};
    return <MarketDialog title={title} close={close} busy={busy} className="mk-checkout">
        {outcome ? <div className="mk-dialog-body mk-receipt-body">
            <Receipt key={outcome.order.agent} paidHere={paidHere} outcome={outcome} close={close} {...args} />
        </div> : product ? <Review product={product} {...args} />
            : link && <LinkedReview key={link.slug + "/" + link.key} link={link} {...args} />}
    </MarketDialog>;
}

type ReviewProps = Budget & Change & {setBusy: (value: boolean) => void};

// A link selects an item only. Resolve the shelf, then verify its quote before enabling payment.
function LinkedReview({link, ...props}: ReviewProps & {link: ProductRef}) {
    const ko = useLocale().locale === "ko";
    const shelf = useQuery({queryKey: ["market-shelf", link.slug], queryFn: () => readShelf(link.slug), staleTime: 30_000, retry: false});
    const shop = shelf.data;
    const item = shop?.items.find((row) => row.key === link.key);
    if (!shop || !item) return <div className="mk-dialog-actions">
        {shelf.isFetching ? <p role="status">{ko ? "상품 확인 중…" : "Checking product…"}</p> :
            <><p role="alert">{ko ? "이 상품을 찾을 수 없습니다." : "Product not found."}</p>
            <button type="button" className="mapae-action mapae-action-primary" onClick={() => void shelf.refetch()}>{ko ? "다시 조회" : "Try again"}</button></>}
    </div>;
    return <Review {...props} product={{shop:{slug:shop.slug, name:shop.name, kind:shop.kind, official:false, items:shop.items.length},item}} />;
}

function AddressLink({value}: {value: string}) {
    return <a className="mk-address" href={explorerAddressUrl(value)} target="_blank" rel="noopener noreferrer">{value}<ArrowUpRightIcon size={13} aria-hidden="true" /></a>;
}

function Review({product, budget, setBudget, spent, update, setBusy}: ReviewProps & {product: Product}) {
    const {locale} = useLocale(), t = PAY_COPY[locale];
    const {address, connector, status} = useAccount();
    const config = useConfig();
    const ko = locale === "ko";
    const budgetInput = useRef<HTMLInputElement>(null);
    const [values, setValues] = useState<Values>({});
    const active = useRef<AbortController | null>(null);
    const [phase, setPhase] = useState<PaymentPhase>();
    const [error, setError] = useState<PaymentErrorCode>();
    const quote = useQuery({
        queryKey: ["market-quote", product], queryFn: ({signal}) => readQuote(product, signal),
        retry: false, gcTime: 0, refetchOnReconnect: false,
    });
    const funds = useQuery({
        queryKey: ["market-funds", address], enabled: !!address,
        queryFn: () => buyerBalance(address!), retry: false, gcTime: 0, refetchOnReconnect: false,
    });
    const total = parseBudget(budget), price = toTokenAmount(product.item.price);
    const left = total === null ? -1n : total - spent - price;
    const short = funds.isSuccess && funds.data.balance < price;
    const validated = parseValues(quote.data?.listing.fields ?? [], values);
    const ready = !!validated && !!address && !!connector && !!funds.data && !funds.isFetching && !funds.isError && !short &&
        !!quote.data && !quote.isFetching && !quote.isError && left >= 0n;
    const faucet = localizeUrl(faucetUrl, locale) + (connector?.id === "browser-key" && address ?
        arcadeToFaucetFragment("musdc", address, location.origin) : "#tab=musdc");
    useEffect(() => {
        setError(undefined);
        return () => active.current?.abort();
    }, [address, connector?.uid]);

    async function approve() {
        if (active.current || !ready || !address || !connector || !quote.data || total === null) return;
        const control = new AbortController();
        active.current = control;
        setBusy(true); setError(undefined); setPhase("offer");
        try {
            const result = await purchase({...quote.data, values: validated}, total - spent, {config, connector, owner: address, locale, signal: control.signal, phase: setPhase});
            update(result);
        } catch (e) {
            const code = e instanceof PaymentError ? e.code : "network";
            if (code === "funds") void funds.refetch();
            setError(code);
        } finally {
            active.current = null;
            setBusy(false); setPhase(undefined);
        }
    }

    const listing = !quote.isError && quote.data?.listing;
    function actions() {
        if (!phase && left < 0n) {
            return <button type="button" className="mapae-action mapae-action-primary" onClick={() => {budgetInput.current?.focus(); budgetInput.current?.select();}}>
                {ko ? "예산 수정" : "Edit budget"}
            </button>;
        }
        if (!phase && !address) return <>
            <WalletPicker context="marketplace" reconnecting={status === "reconnecting" || status === "connecting"} />
            <p>{ko ? "지갑을 연결한 뒤 테스트 토큰 결제를 승인하세요." : "Connect your wallet to approve a payment with test tokens."}</p>
            <a className="mk-head-link" target="_blank" rel="noopener noreferrer" href={faucet}>
                {ko ? "테스트 토큰 받기" : "Get test tokens"} <ArrowUpRightIcon size={15} aria-hidden="true" />
            </a>
        </>;
        if (!phase && (short || funds.isError)) return <>
            {short && <a className="mapae-action mapae-action-primary" target="_blank" rel="noopener noreferrer" href={faucet}>
                {t.fund}<ArrowUpRightIcon size={17} aria-hidden="true" />
            </a>}
            <button type="button" className={short ? "mk-retry" : "mapae-action mapae-action-primary"} onClick={() => void funds.refetch()} disabled={funds.isFetching}>
                {ko ? "잔액 다시 확인" : "Check balance again"}
            </button>
        </>;
        return <>
            <button key="approve" type="button" className="mapae-action mapae-action-primary" onClick={() => void approve()} disabled={!!phase || !ready}>
                {phase ? <span role="status"><SpinnerIcon size={16} className="mapae-spinner" />{t.phases[phase]}</span> : t.buy(product.item.price)}
            </button>
            {listing && !listing.external && <p>{t.hosted}</p>}
        </>;
    }
    return <>
        <div className="mk-dialog-body">
            <div className="mk-order-title">
                <div className="mk-merchant"><bdi>{product.shop.name}</bdi> <span>·</span> <bdi>{product.item.name}</bdi></div>
                <h3 aria-label={t.cost + " " + product.item.price + " " + MOCK_USDC.symbol}>
                    {product.item.price} <span>{MOCK_USDC.symbol}</span>
                </h3>
                <p>{t.fee}</p>
            </div>
            {quote.isFetching && <p role="status" className="mkt-quiet">{t.check}</p>}
            {quote.isError && <div className="mkt-error" role="alert">{t.unavailable}<button type="button" className="mk-retry" onClick={() => void quote.refetch()}>{t.retry}</button></div>}
            {listing && <>
                <BuyerInputs fields={listing.fields ?? []} values={values} change={setValues} disabled={!!phase}/>
                <Terms terms={listing}/>
                {listing.external && <div className="mk-warning"><code dir="ltr">{withValues(listing.url, validated ?? undefined)}</code>{t.external}</div>}
                <details className="mk-payment-detail">
                    <DetailsSummary>
                        {t.recipient}
                        <span dir="ltr">{shortAddress(listing.payTo)}</span>
                    </DetailsSummary>
                    <dl className="mk-details">
                        <div><dt>{t.recipient}</dt><dd><AddressLink value={listing.payTo} /></dd></div>
                        {!listing.external && <div><dt>{t.destination}</dt><dd><code>{listing.url}</code></dd></div>}
                        {address && <div><dt>{t.wallet}</dt><dd><AddressLink value={address} /></dd></div>}
                        {funds.data && <div><dt>{t.payer}</dt><dd><AddressLink value={funds.data.payer} /></dd></div>}
                    </dl>
                    {product.item.description && <p dir="auto">{product.item.description}</p>}
                </details>
                <div className="mk-totals">
                    <label className="mk-line"><span>{t.limit}</span><span className="mk-amount">
                        <input ref={budgetInput} inputMode="decimal" aria-label={t.limit} aria-invalid={left < 0n} autoComplete="off" value={budget} onChange={e => setBudget(e.target.value)} disabled={!!phase} /> {MOCK_USDC.symbol}
                    </span></label>
                    {spent > 0n && <p className="mk-line"><span>{t.spend}</span><b>{units(spent)} {MOCK_USDC.symbol}</b></p>}
                    {left >= 0n && <p className="mk-line"><span>{t.after}</span><b>{units(left)} {MOCK_USDC.symbol}</b></p>}
                </div>
                {left < 0n && <p className="mkt-error" role="alert">{t.blocked}</p>}
                {address && <div className="mk-line mk-account-funds">
                    <span>{t.wallet} · {shortAddress(address)}</span>
                    {funds.isFetching ? <span role="status">{t.reading}</span> : funds.isError ? <span role="alert">{ko ? "잔액을 불러오지 못했습니다." : "Balance unavailable."}</span>
                        : funds.data && <span>{t.balance} · <b>{units(funds.data.balance)} {MOCK_USDC.symbol}</b></span>}
                </div>}
                {short && <p className="mk-warning" role="status">{t.errors.funds}</p>}
                {address && funds.isSuccess && !short && left >= 0n && <p className="mk-payment-note">{t.boundary}</p>}
                <p className="mk-payment-note">{ko ? "결과는 64 KiB까지 암호화해 90일간 보관합니다. ‘내 주문’에서 다시 확인할 수 있습니다."
                    : "Results of up to 64 KiB are stored encrypted for 90 days. Find them in My orders."}</p>
                {error && !(error === "funds" && short) && <p className="mkt-error" role="alert">
                    {error === "funds" ? (ko ? "승인 시점에 잔액이 부족해 결제를 중단했습니다." : "Payment stopped because the balance was too low at approval.") : t.errors[error]}
                </p>}
            </>}
        </div>
        {listing && <div className="mk-dialog-actions mk-confirm">{actions()}</div>}
    </>;
}

function Receipt({outcome, update, close, budget, spent, setBusy, paidHere}: Budget & Change & {paidHere: boolean; outcome: PaymentOutcome; close: () => void; setBusy: (value: boolean) => void}) {
    const {locale} = useLocale(), t = PAY_COPY[locale];
    const {order, delivery} = outcome;
    const [checking, setChecking] = useState(false);
    const [message, setMessage] = useState("");
    const [expired, setExpired] = useState(false);
    const [open, setOpen] = useState(false);
    const ko = locale === "ko";
    const stored = order.state === "settled" && !outcome.proof;
    const pending = order.state === "pending" && !!order.transaction && !expired;
    // A record restored from browser storage is only a pointer. Check the chain before showing confirmation.
    const check = useQuery({
        queryKey: ["market-receipt", order], enabled: stored || pending, retry: false, gcTime: 0, refetchOnWindowFocus:false,
        refetchInterval: q => pending && !q.state.data && q.state.dataUpdateCount + q.state.errorUpdateCount < 8 ? 15_000 : false,
        queryFn: () => verifyOrder(order, order.transaction!),
    });
    const proof = outcome.proof ?? (!check.isError && check.data);
    useEffect(() => {
        if (!pending || !proof || checking) return;
        const confirmed = {...order, state:"settled" as const};
        try { if (lastOrder(order.owner)?.agent===order.agent) saveOrder(confirmed); } catch { /* The saved reference still points to this order. */ }
        void marketRequest("/confirm",{method:"POST",body:{hash:proof.transactionHash}}).catch(()=>{});
        update({...outcome, order:confirmed, proof});
    },[checking, order, outcome, pending, proof, update]);
    const settled = order.state === "settled" && !!proof && proof.transactionHash === order.transaction;
    const total = parseBudget(budget);
    const price = Number(toTokenAmount(order.price));
    const preview = settled && delivery && accepts(inspectResult(delivery, {...order, price, tx: proof.transactionHash, pay_to:order.payTo}, delivery.hosted, delivery, proof.settledAt))
        && confirmation(delivery, proof, price).state !== "mismatch";
    const code = preview && delivery?.hosted && ticketCode(delivery.text, order, order.transaction);

    async function recover() {
        if (checking) return;
        setChecking(true); setBusy(true); setMessage("");
        try {
            const result = await findSettlement(order);
            if (result.kind === "settled") {
                if (lastOrder(order.owner)?.agent === order.agent) saveOrder(result.order);
                await marketRequest("/confirm", {method: "POST", body: {hash: result.order.transaction}}).catch(() => {});
                update({...outcome, order: result.order, proof: result.proof});
            } else if (result.kind === "expired") {
                clearOrder(order); setExpired(true);
            } else setMessage(t.pendingNote);
        } catch {setMessage(t.errors.network);}
        finally {setChecking(false); setBusy(false);}
    }
    if (expired) return <><p role="status" className="mk-notice">{t.expired}</p><button type="button" className="mapae-action mapae-action-primary" onClick={() => {update(null); close();}}>{t.clearing}</button></>;
    return <>
        <div className={settled ? "mk-receipt mapae-success" : "mk-receipt"} data-state={settled ? "settled" : "pending"}>
            {settled ? <ConfirmedIcon size={24} /> : <ClockIcon size={24} />}
            <strong role="status">{settled ? t.confirmed : t.pending}</strong>
            <b>{order.price} {MOCK_USDC.symbol}</b>
            <code>{order.slug} / {order.key}</code>
            <small>{t.fee}</small>
        </div>
        <dl className="mk-details">
            <div><dt>{t.payer}</dt><dd><AddressLink value={order.payer} /></dd></div>
            <div><dt>{t.recipient}</dt><dd><AddressLink value={order.payTo} /></dd></div>
            {settled && order.transaction && <div><dt>{t.tx}</dt><dd><a className="mk-address" target="_blank" rel="noopener noreferrer" href={explorerTxUrl(order.transaction)}>{order.transaction}<ArrowUpRightIcon size={13} /></a></dd></div>}
            {settled && paidHere && total !== null && total >= spent && <div><dt>{t.current}</dt><dd>{units(total - spent)} {MOCK_USDC.symbol}</dd></div>}
        </dl>
        {stored && !settled && (check.isFetching ? <p role="status">{t.phases.verifying}</p> :
            <p role="alert" className="mk-warning">{t.unverified} <button type="button" className="mk-retry" onClick={() => void check.refetch()}>{t.retry}</button></p>)}
        {order.state === "pending" && <><p className="mk-warning" role="status">{message || t.pendingNote}</p>
            <button className="mapae-action mapae-action-primary" type="button" onClick={() => void recover()} disabled={checking}>{checking && <SpinnerIcon size={16} className="mapae-spinner" />}{t.recovery}</button></>}
        {preview && delivery ? <div className="mk-delivery">
            {code && <div className="mk-ticket">{t.gift}<strong>{code}</strong><CopyButton value={code} label={t.copyCode} locale={locale} /></div>}
            <div className="mk-line"><strong>{t.delivery}</strong><CopyButton value={delivery.text} label={t.save} locale={locale} /></div>
            {code ? <details><DetailsSummary>{t.details}</DetailsSummary><pre dir="auto">{delivery.text}</pre></details> : <pre dir="auto">{delivery.text}</pre>}
        </div> : <p className="mkt-quiet">{!settled ? t.noAnswer : delivery?.truncated ? t.truncated : t.missing}</p>}
        {settled && order.transaction && <>
            <details className="mk-delivery" onToggle={e => setOpen(e.currentTarget.open)}>
                <DetailsSummary>{ko ? "결과 확인 및 복구" : "Check or recover result"}</DetailsSummary>
                {open && <Account prompt={ko ? "구매한 지갑으로 로그인하면 결제 없이 결과를 다시 확인할 수 있습니다."
                    : "Sign in with the purchasing wallet to recover the result without paying again."}>
                    {account => account.owner === order.owner
                        ? <ResultPanel owner={account.owner} tx={order.transaction!}/>
                        : <p role="alert">{ko ? "구매한 지갑으로 로그인해 주세요." : "Sign in with the purchasing wallet."}</p>}
                </Account>}
            </details>
            <a className="mk-head-link" href="#orders" onClick={close}>{ko ? "내 주문" : "My orders"} <ArrowUpRightIcon size={15}/></a>
        </>}
        {settled && <button className="mapae-action mapae-action-primary" type="button" onClick={close}>{locale === "ko" ? "완료" : "Done"}</button>}
    </>;
}
