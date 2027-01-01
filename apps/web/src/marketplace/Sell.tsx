import {
    AddIcon,
    ArrowRightIcon,
    ArrowUpRightIcon,
    AttentionIcon,
    RefreshIcon,
    SpinnerIcon,
} from "../brand/icons";
import {DetailsSummary} from "../components/DetailsSummary";
import {useCallback, useEffect, useState, type FormEvent, type ReactNode} from "react";
import type {Address} from "viem";
import {SellerInsights} from "./SellerInsights";
import {Account} from "./Account";
import {shortAddress} from "../lib/dial";
import type {Locale} from "../lib/i18n";
import {useLocale} from "../lib/locale";
import {CopyButton} from "./Browse";
import {connectServer, createShop, MarketError, readMine, saveItem, updateShop} from "./client";
import {
    checkItemDraft, checkServerDraft, checkShopDraft, manifestSnippet, newServerRefusal, resourcePath,
    type ExternalShop, type HostedShop, type Item, type ItemState, type MarketPageError, type Mine, type ServerImport, type ShopStatus,
} from "./contract";
import {ERROR_COPY, MARKET_COPY} from "./copy";

/**
 * The seller's side: connect, sign in, then a dashboard of the wallet's own shops.
 *
 * The dashboard holds no truth of its own. Every change is sent, and then the wallet's
 * shops are read again from the service, so what is on screen is always what the service
 * stored — including a status only the operator can change. The checks in the forms repeat
 * the service's rules to save a round trip; the service still decides.
 *
 * There are two ways to sell. A hosted shop is edited here, item by item. A seller's own
 * server is only pointed at: its items are whatever its manifest says, read by the Worker,
 * so the page offers a refresh and no item form.
 */

/** Where a hosted shop's own page lives. A link only: the page never fetches it. */
const SHOP_ORIGIN = "https://seller.mapae.io";

/** Run one change, then re-read the shops. Rejects with the `MarketError` the change produced. */
type Act = (change: (owner: Address) => Promise<unknown>) => Promise<void>;
/**
 * What the last read of a server did, and where to put it. It is held above the dashboard,
 * not in the form that asked: connecting the wallet's last allowed shop removes that form
 * on the very re-read that follows, and the count of routes left out would go with it.
 */
type Imports = {imported: ServerImport | null; onImported: (result: ServerImport | null) => void};

const codeOf = (e: unknown): MarketPageError => e instanceof MarketError ? e.code : "unavailable";

export function Sell() {
    const {locale} = useLocale();
    const ko = locale === "ko";
    const t = MARKET_COPY[locale];
    return (
        <div className="mkt-sell">
            <Account
                illustration="stall"
                guestIntro={
                    <div>
                        <h2 className="mkt-panel-title">{ko ? "내 상점 관리" : "Manage your shops"}</h2>
                        <p className="mkt-quiet">{t.intro}</p>
                    </div>
                }
                guest={
                    <div className="mkt-sell-options">
                        <section>
                            <h2>{ko ? "상품 직접 등록" : "List individual products"}</h2>
                            <p>{ko ? "상점 이름과 정산 주소를 등록한 뒤 상품 설명과 가격을 입력합니다. 결제가 끝나면 구매자에게 주문 코드가 발급됩니다." :
                                "Choose a shop name and payout address, then add descriptions and prices. Buyers receive an order code after payment."}</p>
                        </section>
                        <section>
                            <h2>{ko ? "내 서버의 API 연결" : "Connect your own API"}</h2>
                            <p>{ko ? "서버에 공개한 mapae.json에서 유료 API 목록을 가져옵니다. 요청과 결제는 판매자 서버가 직접 처리합니다." :
                                "Import paid endpoints from your server’s mapae.json. Your server handles requests and payments directly."}</p>
                            <a className="mk-head-link" href="#developers">{ko ? "등록 파일 검사" : "Check your manifest"}<ArrowRightIcon size={15} aria-hidden="true" /></a>
                        </section>
                    </div>
                }
            >
                {(user, refresh) => <SellerHome key={user.owner} owner={user.owner} wallet={user.wallet} refresh={refresh}/>}
            </Account>
        </div>
    );
}

function SellerHome({owner, wallet, refresh}: {owner: Address; wallet: boolean; refresh: () => void}) {
    const {locale} = useLocale();
    const [mine, setMine] = useState<Mine | null>(null);
    const [error, setError] = useState<MarketPageError | null>(null);
    const [imported, setImported] = useState<ServerImport | null>(null);
    const load = useCallback(async () => {
        try {setMine(await readMine(owner)); setError(null);}
        catch (e) {
            if (codeOf(e) === "login_required") {setMine(null); refresh();}
            else setError(codeOf(e));
        }
    }, [owner, refresh]);
    useEffect(() => {void load();}, [load]);
    const act: Act = async change => {
        try {await change(owner);}
        catch (e) {if (codeOf(e) === "login_required") refresh(); throw e;}
        await load();
    };
    return <>
        {error && <ErrorLine code={error} locale={locale} />}
        {!mine && !error && <p className="mkt-quiet">{MARKET_COPY[locale].sell.loading}</p>}
        {mine && mine.shops.length > 0 && <SellerInsights mine={mine} owner={owner} wallet={wallet}/>}
        {mine && !wallet && mine.shops.map(shop => <section className="mkt-card" key={shop.slug}>
            <h3>{shop.name}</h3><StatusBadge kind="shop" state={shop.status} locale={locale}/>
            {shop.items.map(item => <p className="mkt-quiet" key={item.key}>{item.name} · {MARKET_COPY[locale].price(item.price)}</p>)}
        </section>)}
        {mine && wallet && <Dashboard mine={mine} owner={owner} act={act} imported={imported} onImported={setImported} />}
    </>;
}

function ErrorLine({code, locale}: {code: MarketPageError; locale: Locale}) {
    return <p className="mkt-error" role="alert"><AttentionIcon size={16} aria-hidden="true" />{ERROR_COPY[code][locale]}</p>;
}

/** The standing of a shop or an item, in its own words. `listed` is the quiet one; the others are set apart. */
export function StatusBadge(props: ({kind: "shop"; state: ShopStatus} | {kind: "item"; state: ItemState}) & {locale: Locale}) {
    const t = MARKET_COPY[props.locale].sell;
    return <em className="mkt-badge" data-state={props.state}>{props.kind === "shop" ? t.status[props.state] : t.itemState[props.state]}</em>;
}

export function Dashboard({mine, owner, act, imported, onImported}: {mine: Mine; owner: Address; act: Act} & Imports) {
    const {locale} = useLocale(), t = MARKET_COPY[locale].sell;
    const closed = mine.settings.registration === "closed", full = mine.shops.length >= mine.limits.shops;
    return (
        <>
            <div className="mkt-dash-head">
                <h2 className="mkt-panel-title">{t.yourShops}</h2>
                <span className="mkt-quota">{t.shopQuota(mine.shops.length, mine.limits.shops)}</span>
            </div>
            {mine.shops.length === 0 && !closed && <p className="mkt-quiet">{t.noShops}</p>}
            {mine.shops.map((shop) => shop.kind === "external"
                ? <ServerCard key={shop.slug} shop={shop} act={act} imported={imported?.shop.slug === shop.slug ? imported : null} onImported={onImported} />
                : <ShopCard key={shop.slug} shop={shop} itemLimit={mine.limits.items} act={act} />)}
            {closed
                ? <div className="mkt-notice"><strong>{t.closed.title}</strong><p>{t.closed.body}</p></div>
                : full
                    ? <p className="mkt-quiet">{t.shopLimit}</p>
                    : (
                        <div className="mkt-register">
                            <details name="registration">
                                <DetailsSummary>{t.newShop}</DetailsSummary>
                                {mine.settings.review === "on" && <p className="mkt-quiet">{t.review}</p>}
                                <ShopForm initial={{slug: "", name: "", payTo: owner}} isNew submit={t.create} onSave={(shop) => act((o) => createShop(o, shop))} />
                            </details>
                            <details name="registration">
                                <DetailsSummary>{t.server.title}</DetailsSummary>
                                {mine.settings.review === "on" && <p className="mkt-quiet">{t.review}</p>}
                                <ServerGuide owner={owner} locale={locale} />
                                <ServerForm act={act} taken={mine.shops.map((shop) => shop.slug)} onImported={onImported} />
                            </details>
                        </div>
                    )}
        </>
    );
}

/** A form's own progress and failure: `run` reports whether the change went through. */
function useSubmit() {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<MarketPageError | null>(null);
    const run = async (change: () => Promise<void>): Promise<boolean> => {
        setBusy(true); setError(null);
        try {await change(); return true;} catch (e) {setError(codeOf(e)); return false;} finally {setBusy(false);}
    };
    return {busy, error, setError, run};
}

function Field({label, hint, children}: {label: string; hint?: string; children: ReactNode}) {
    return <label className="mkt-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

function ShopForm({initial, isNew, submit, onSave, onCancel}: {
    initial: {slug: string; name: string; payTo: string}; isNew: boolean; submit: string;
    onSave: (shop: {slug: string; name: string; payTo: string}) => Promise<void>; onCancel?: () => void;
}) {
    const {locale} = useLocale(), t = MARKET_COPY[locale].sell;
    const [draft, setDraft] = useState(initial);
    const {busy, error, setError, run} = useSubmit();
    const onSubmit = async (event: FormEvent) => {
        event.preventDefault();
        const checked = checkShopDraft(draft, isNew);
        if ("error" in checked) {setError(checked.error); return;}
        if (await run(() => onSave(checked.value)) && isNew) setDraft(initial);
    };
    return (
        <form className="mkt-form" noValidate onSubmit={(event) => void onSubmit(event)}>
            {isNew && <Field label={t.slug} hint={t.slugHint}><input type="text" value={draft.slug} maxLength={40} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(e) => setDraft({...draft, slug: e.target.value.toLowerCase()})} /></Field>}
            <Field label={t.name} hint={t.nameHint}><input type="text" value={draft.name} maxLength={120} autoComplete="off" onChange={(e) => setDraft({...draft, name: e.target.value})} /></Field>
            {/* No maxLength here: a browser would cut a pasted private key down to 42 characters, which reads as a valid address. The whole value must reach the check. */}
            <Field label={t.payTo} hint={t.payToHint}><input type="text" className="mkt-mono" value={draft.payTo} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(e) => setDraft({...draft, payTo: e.target.value})} /></Field>
            {error && <ErrorLine code={error} locale={locale} />}
            <div className="mkt-form-actions">
                <button type="submit" className="mapae-action mapae-action-primary" disabled={busy}>{busy ? t.saving : submit}</button>
                {onCancel && <button type="button" className="mapae-action mapae-action-secondary" disabled={busy} onClick={onCancel}>{t.cancel}</button>}
            </div>
        </form>
    );
}

/** How a seller's own server gets listed, with the one line that proves it is theirs already carrying their address. */
export function ServerGuide({owner, locale}: {owner: Address; locale: Locale}) {
    const t = MARKET_COPY[locale].sell.server, snippet = manifestSnippet(owner, t.snippetName);
    return (
        <>
            <p className="mkt-quiet">{t.intro}</p>
            <ol className="mkt-steps">{t.steps.map((step) => <li key={step}>{step}</li>)}</ol>
            <div className="mkt-snippet">
                <span>{t.snippetLabel}</span>
                <pre><code>{snippet}</code></pre>
                <CopyButton value={snippet} label={t.copySnippet} locale={locale} />
            </div>
        </>
    );
}

/** What the last read of a server did. A skipped route is said out loud: the seller's manifest still lists it, and the shop does not. */
function ImportLine({result, locale}: {result: ServerImport; locale: Locale}) {
    const t = MARKET_COPY[locale].sell.server;
    return <p className="mkt-status-note" role="status">{t.imported(result.imported)}{result.skipped > 0 && ` ${t.skipped(result.skipped)}`}</p>;
}

/** A new server only. What the read did is shown on the shop's own card, which appears when this succeeds. */
function ServerForm({act, taken, onImported}: {act: Act; taken: readonly string[]; onImported: Imports["onImported"]}) {
    const {locale} = useLocale(), t = MARKET_COPY[locale].sell;
    const [draft, setDraft] = useState({slug: "", origin: ""});
    const {busy, error, setError, run} = useSubmit();
    const onSubmit = async (event: FormEvent) => {
        event.preventDefault();
        const checked = checkServerDraft(draft, taken);
        if ("error" in checked) {setError(checked.error); return;}
        const {slug, origin} = checked.value;
        if (await run(() => act(async (o) => onImported(await connectServer(o, slug, origin))))) setDraft({slug: "", origin: ""});
    };
    return (
        <form className="mkt-form" noValidate onSubmit={(event) => void onSubmit(event)}>
            <Field label={t.slug} hint={t.server.slugHint}><input type="text" value={draft.slug} maxLength={40} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(e) => setDraft({...draft, slug: e.target.value.toLowerCase()})} /></Field>
            <Field label={t.server.origin} hint={t.server.originHint}><input type="url" className="mkt-mono" inputMode="url" value={draft.origin} maxLength={300} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="https://" onChange={(e) => setDraft({...draft, origin: e.target.value})} /></Field>
            {error && <ErrorLine code={newServerRefusal(error)} locale={locale} />}
            <div className="mkt-form-actions">
                <button type="submit" className="mapae-action mapae-action-primary" disabled={busy}>{busy && <SpinnerIcon size={17} className="mapae-spinner" aria-hidden="true" />}{busy ? t.server.connecting : t.server.connect}</button>
            </div>
        </form>
    );
}

/** A seller's own server as a shop: where it is, what was read from it, and a way to read it again. */
export function ServerCard({shop, act, imported, onImported}: {shop: ExternalShop & {items: Item[]}; act: Act} & Imports) {
    const {locale} = useLocale(), t = MARKET_COPY[locale], s = t.sell;
    const {busy, error, run} = useSubmit();
    const refresh = () => {
        onImported(null);
        void run(() => act(async (o) => onImported(await connectServer(o, shop.slug, shop.origin))));
    };
    return (
        <section className="mkt-card mkt-owned" aria-label={shop.name}>
            <div className="mkt-owned-head">
                <div>
                    <h3>{shop.name}<StatusBadge kind="shop" state={shop.status} locale={locale} /><em className="mkt-badge mkt-badge-external">{t.browse.external}</em></h3>
                    <p className="mkt-owned-meta"><code>{shop.origin}</code><code>/s/{shop.slug}</code></p>
                </div>
                {shop.status !== "suspended" && (
                    <div className="mkt-owned-actions">
                        <button type="button" className="mapae-action mapae-action-secondary mapae-action-small" disabled={busy} onClick={refresh}>
                            {busy ? <SpinnerIcon size={15} className="mapae-spinner" aria-hidden="true" /> : <RefreshIcon size={15} aria-hidden="true" />}{busy ? s.server.connecting : s.server.refresh}
                        </button>
                    </div>
                )}
            </div>
            {s.statusNote[shop.status] && <p className="mkt-status-note" data-state={shop.status}>{s.statusNote[shop.status]}</p>}
            {error && <ErrorLine code={error} locale={locale} />}
            {imported && <ImportLine result={imported} locale={locale} />}
            <div className="mkt-dash-head"><h4>{s.items}</h4></div>
            {shop.items.length === 0 && <p className="mkt-quiet">{s.server.noItems}</p>}
            <ul className="mkt-owned-items">
                {shop.items.map((item) => (
                    <li key={item.key} className="mkt-owned-item">
                        <div className="mkt-item-head"><strong>{item.name}<StatusBadge kind="item" state={item.state} locale={locale} /></strong><span className="mkt-price">{t.price(item.price)}</span></div>
                        <p className="mkt-owned-meta"><code>{item.url?.slice(shop.origin.length)}</code>{item.payTo && <span>{s.payTo} <code>{shortAddress(item.payTo)}</code></span>}</p>
                        {item.state === "suspended" && <p className="mkt-status-note" data-state="suspended">{s.suspendedItem}</p>}
                    </li>
                ))}
            </ul>
            <p className="mkt-delivery">{s.server.note}</p>
        </section>
    );
}

function ShopCard({shop, itemLimit, act}: {shop: HostedShop & {items: Item[]}; itemLimit: number; act: Act}) {
    const {locale} = useLocale(), t = MARKET_COPY[locale].sell;
    const [editing, setEditing] = useState(false);
    const [adding, setAdding] = useState(false);
    const locked = shop.status === "suspended";
    return (
        <section className="mkt-card mkt-owned" aria-label={shop.name}>
            <div className="mkt-owned-head">
                <div>
                    <h3>{shop.name}<StatusBadge kind="shop" state={shop.status} locale={locale} /></h3>
                    <p className="mkt-owned-meta"><code>/s/{shop.slug}</code><span>{t.payTo} <code>{shortAddress(shop.payTo)}</code></span></p>
                </div>
                <div className="mkt-owned-actions">
                    {shop.status === "listed" && <a className="mkt-text-link" href={`${SHOP_ORIGIN}/s/${shop.slug}`} target="_blank" rel="noopener noreferrer">{t.viewShop}<ArrowUpRightIcon size={14} aria-hidden="true" /></a>}
                    {!locked && !editing && <button type="button" className="mapae-action mapae-action-secondary mapae-action-small" onClick={() => setEditing(true)}>{t.editShop}</button>}
                </div>
            </div>
            {t.statusNote[shop.status] && <p className="mkt-status-note" data-state={shop.status}>{t.statusNote[shop.status]}</p>}
            {editing && <ShopForm initial={{slug: shop.slug, name: shop.name, payTo: shop.payTo}} isNew={false} submit={t.save} onCancel={() => setEditing(false)}
                onSave={async ({name, payTo}) => {await act((o) => updateShop(o, shop.slug, {name, payTo})); setEditing(false);}} />}
            <div className="mkt-dash-head">
                <h4>{t.items}</h4>
                <span className="mkt-quota">{t.itemQuota(shop.items.length, itemLimit)}</span>
            </div>
            {shop.items.length === 0 && <p className="mkt-quiet">{t.noItems}</p>}
            <ul className="mkt-owned-items">{shop.items.map((item) => <ItemRow key={item.key} slug={shop.slug} item={item} locked={locked} act={act} />)}</ul>
            {!locked && (adding
                ? <ItemForm isNew initial={{key: "", name: "", description: "", price: "", listed: true}} onCancel={() => setAdding(false)}
                    onSave={async ({key, ...item}) => {await act((o) => saveItem(o, shop.slug, key, item)); setAdding(false);}} />
                : shop.items.length >= itemLimit
                    ? <p className="mkt-quiet">{t.itemLimit}</p>
                    : <button type="button" className="mapae-action mapae-action-secondary mapae-action-small" onClick={() => setAdding(true)}><AddIcon size={15} aria-hidden="true" />{t.addItem}</button>)}
            <p className="mkt-delivery">{t.delivery}</p>
        </section>
    );
}

type ItemValues = {key: string; name: string; description: string; price: string; listed: boolean};

function ItemRow({slug, item, locked, act}: {slug: string; item: Item; locked: boolean; act: Act}) {
    const {locale} = useLocale(), t = MARKET_COPY[locale], s = t.sell;
    const [editing, setEditing] = useState(false);
    const {busy, error, run} = useSubmit();
    const listed = item.state === "listed", frozen = locked || item.state === "suspended";
    const save = (values: Omit<ItemValues, "key">) => act((o) => saveItem(o, slug, item.key, values));
    if (editing) return (
        <li className="mkt-owned-item">
            <ItemForm isNew={false} initial={{key: item.key, name: item.name, description: item.description, price: item.price, listed}} onCancel={() => setEditing(false)}
                onSave={async ({key: _key, ...values}) => {await save(values); setEditing(false);}} />
        </li>
    );
    return (
        <li className="mkt-owned-item">
            <div className="mkt-item-head"><strong>{item.name}<StatusBadge kind="item" state={item.state} locale={locale} /></strong><span className="mkt-price">{t.price(item.price)}</span></div>
            {item.description && <p className="mkt-item-description">{item.description}</p>}
            <p className="mkt-owned-meta"><code>{resourcePath(slug, item.key)}</code></p>
            {item.state === "suspended" && <p className="mkt-status-note" data-state="suspended">{s.suspendedItem}</p>}
            {!frozen && (
                <div className="mkt-form-actions">
                    <button type="button" className="mapae-action mapae-action-secondary mapae-action-small" disabled={busy} onClick={() => setEditing(true)}>{s.editItem}</button>
                    <button type="button" className="mapae-action mapae-action-secondary mapae-action-small" disabled={busy}
                        onClick={() => void run(() => save({name: item.name, description: item.description, price: item.price, listed: !listed}))}>{listed ? s.delist : s.relist}</button>
                </div>
            )}
            {error && <ErrorLine code={error} locale={locale} />}
        </li>
    );
}

function ItemForm({initial, isNew, onSave, onCancel}: {initial: ItemValues; isNew: boolean; onSave: (item: ItemValues) => Promise<void>; onCancel: () => void}) {
    const {locale} = useLocale(), t = MARKET_COPY[locale].sell;
    const [draft, setDraft] = useState(initial);
    const {busy, error, setError, run} = useSubmit();
    const onSubmit = async (event: FormEvent) => {
        event.preventDefault();
        const checked = checkItemDraft(draft, isNew);
        if ("error" in checked) {setError(checked.error); return;}
        await run(() => onSave({...checked.value, listed: draft.listed}));
    };
    return (
        <form className="mkt-form" noValidate onSubmit={(event) => void onSubmit(event)}>
            {isNew && <Field label={t.key} hint={t.keyHint}><input type="text" value={draft.key} maxLength={40} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(e) => setDraft({...draft, key: e.target.value.toLowerCase()})} /></Field>}
            <Field label={t.itemName} hint={t.nameHint}><input type="text" value={draft.name} maxLength={120} autoComplete="off" onChange={(e) => setDraft({...draft, name: e.target.value})} /></Field>
            <Field label={t.description} hint={t.descriptionHint}><input type="text" value={draft.description} maxLength={400} autoComplete="off" onChange={(e) => setDraft({...draft, description: e.target.value})} /></Field>
            <Field label={t.priceLabel} hint={t.priceHint}><input type="text" className="mkt-mono" inputMode="decimal" value={draft.price} maxLength={32} autoComplete="off" onChange={(e) => setDraft({...draft, price: e.target.value})} /></Field>
            <label className="mkt-check"><input type="checkbox" checked={draft.listed} onChange={(e) => setDraft({...draft, listed: e.target.checked})} /><span>{t.listed}</span></label>
            {error && <ErrorLine code={error} locale={locale} />}
            <div className="mkt-form-actions">
                <button type="submit" className="mapae-action mapae-action-primary" disabled={busy}>{busy ? t.saving : t.save}</button>
                <button type="button" className="mapae-action mapae-action-secondary" disabled={busy} onClick={onCancel}>{t.cancel}</button>
            </div>
        </form>
    );
}
