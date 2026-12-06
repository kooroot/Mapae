import {useInfiniteQuery, useQuery} from "@tanstack/react-query";
import {ArrowUpRight, Check, ChevronDown, Copy} from "lucide-react";
import {useState} from "react";
import {appUrl, docsUrl, faucetUrl} from "../lib/config";
import {localizeUrl, type Locale} from "../lib/i18n";
import {useLocale} from "../lib/locale";
import {MarketError, readShelf, readShops} from "./client";
import {resourcePath, type ListedShop, type Shelf} from "./contract";
import {ERROR_COPY, MARKET_COPY} from "./copy";

/**
 * The public directory: every visible shop, each opening onto its items.
 *
 * A shop's items are read only when it is opened, from the shop's own manifest, so the
 * list stays one small request however many shops there are. What a buyer takes away from
 * an item is a sentence for their agent and the resource that sentence names — a path on
 * the shop service for a hosted shop, the full URL on the seller's own server for an
 * external one. Nothing is bought on this page.
 */
export function Browse() {
    const {locale} = useLocale(), t = MARKET_COPY[locale];
    const shops = useInfiniteQuery({
        queryKey: ["market-shops"],
        queryFn: ({pageParam}) => readShops(pageParam),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (last) => last.next ?? undefined,
        staleTime: 30_000,
        retry: 1,
    });
    const rows = shops.data?.pages.flatMap((page) => page.shops) ?? [];
    return (
        <div className="mkt-browse">
            <h2 className="mkt-panel-title">{t.browse.title}</h2>
            {shops.isPending && <p className="mkt-quiet">{t.browse.loading}</p>}
            {shops.isError && <p className="mkt-error" role="alert">{ERROR_COPY[errorCode(shops.error)][locale]}</p>}
            {shops.isSuccess && rows.length === 0 && <p className="mkt-quiet">{t.browse.empty}</p>}
            <div className="mkt-shops">{rows.map((shop) => <ShopRow key={shop.slug} shop={shop} />)}</div>
            {shops.hasNextPage && <button type="button" className="mkt-action mkt-action-secondary" disabled={shops.isFetchingNextPage} onClick={() => void shops.fetchNextPage()}>{t.browse.more}</button>}
        </div>
    );
}

const errorCode = (e: unknown) => e instanceof MarketError ? e.code : "unavailable";

function ShopRow({shop}: {shop: ListedShop}) {
    const {locale} = useLocale(), t = MARKET_COPY[locale];
    const [open, setOpen] = useState(false);
    const shelf = useQuery({queryKey: ["market-shelf", shop.slug], queryFn: () => readShelf(shop.slug), enabled: open, staleTime: 30_000, retry: 1});
    return (
        <details className="mkt-shop" onToggle={(event) => setOpen(event.currentTarget.open)}>
            <summary>
                <span className="mkt-shop-name"><strong>{shop.name}</strong>{shop.official && <em className="mkt-badge mkt-badge-official">{t.browse.official}</em>}{shop.kind === "external" && <em className="mkt-badge mkt-badge-external">{t.browse.external}</em>}</span>
                <span className="mkt-shop-meta"><code>/s/{shop.slug}</code><span>{t.browse.items(shop.items)}</span></span>
                <ChevronDown size={18} aria-hidden="true" />
            </summary>
            {open && shelf.isPending && <p className="mkt-quiet">{t.browse.shelfLoading}</p>}
            {shelf.isError && <p className="mkt-error" role="alert">{ERROR_COPY[errorCode(shelf.error)][locale]}</p>}
            {shelf.data && <ShelfList shelf={shelf.data} locale={locale} />}
        </details>
    );
}

/** One shop's items as a buyer reads them: name, price, what to tell the agent, and the resource to copy. */
export function ShelfList({shelf, locale}: {shelf: Shelf; locale: Locale}) {
    const t = MARKET_COPY[locale];
    if (shelf.items.length === 0) return <p className="mkt-quiet">{t.browse.shelfEmpty}</p>;
    return (
        <ul className="mkt-items">
            {shelf.origin && <li className="mkt-external-note">{t.browse.externalNote(shelf.origin)}</li>}
            {shelf.items.map((item) => {
                // An external item is paid at its own URL; the parser has already held that URL to the shop's origin.
                const path = item.url ?? resourcePath(shelf.slug, item.key);
                return (
                    <li key={item.key} className="mkt-item">
                        <div className="mkt-item-head"><strong>{item.name}</strong><span className="mkt-price">{t.price(item.price)}</span></div>
                        {item.description && <p className="mkt-item-description">{item.description}</p>}
                        <p className="mkt-say">{t.browse.say}</p>
                        <p className="mkt-prompt">{t.browse.prompt(path)}</p>
                        <div className="mkt-path"><span>{item.url ? t.browse.url : t.browse.path}</span><code>{path}</code><CopyButton value={path} label={item.url ? t.browse.copyUrl : t.browse.copy} locale={locale} /></div>
                    </li>
                );
            })}
        </ul>
    );
}

export function CopyButton({value, label, locale}: {value: string; label: string; locale: Locale}) {
    const t = MARKET_COPY[locale].browse;
    const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
    return (
        <>
            <button type="button" className="mkt-action mkt-action-secondary mkt-action-small" onClick={() => void navigator.clipboard.writeText(value).then(() => setState("copied"), () => setState("failed"))}>
                {state === "copied" ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}{state === "copied" ? t.copied : label}
            </button>
            {state === "failed" && <small className="mkt-copy-failed" role="status">{t.copyFailed}</small>}
        </>
    );
}

/** How a listed item is actually bought: by an agent, in Claude Desktop, inside its owner's limit. */
export function HowToBuy({locale}: {locale: Locale}) {
    const t = MARKET_COPY[locale].howTo;
    return (
        <section className="mkt-howto" aria-labelledby="mkt-howto-title">
            <h2 id="mkt-howto-title">{t.title}</h2>
            <ol>{t.steps.map((step) => <li key={step}>{step}</li>)}</ol>
            <p>{t.note}</p>
            <div className="mkt-links">
                <a href={localizeUrl(appUrl, locale)}>{t.studio}<ArrowUpRight size={15} aria-hidden="true" /></a>
                <a href={localizeUrl(faucetUrl, locale)}>{t.faucet}<ArrowUpRight size={15} aria-hidden="true" /></a>
                <a href={docsUrl} target="_blank" rel="noopener noreferrer">{t.docs}<ArrowUpRight size={15} aria-hidden="true" /></a>
            </div>
        </section>
    );
}
