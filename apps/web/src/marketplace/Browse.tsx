import {useInfiniteQuery, useQuery} from "@tanstack/react-query";
import {ArrowUpRight, Check, ChevronDown, Copy} from "lucide-react";
import {useState} from "react";
import {appUrl, docsUrl, faucetUrl} from "../lib/config";
import {localizeUrl, type Locale} from "../lib/i18n";
import {useLocale} from "../lib/locale";
import {parseListingPrice} from "@mapae/shared/marketplace";
import type {Product} from "./agent";
import {MarketError, readShelf, readShops} from "./client";
import {resourcePath, type ListedShop, type Shelf, type ShelfItem} from "./contract";
import {ERROR_COPY, MARKET_COPY} from "./copy";

/** The catalog and directory share a single paged list and per-shop queries. */
export function useDirectory(enabled = true) {
    return useInfiniteQuery({
        enabled,
        queryKey: ["market-shops"],
        queryFn: ({pageParam}) => readShops(pageParam),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (last) => last.next ?? undefined,
        staleTime: 30_000,
        retry: 1,
    });
}

type Selection = {select: (product: Product) => void};

export function Browse({select}: Selection) {
    const {locale} = useLocale(), t = MARKET_COPY[locale];
    const shops = useDirectory();
    const rows = shops.data?.pages.flatMap((page) => page.shops) ?? [];
    return (
        <section className="mkt-browse" aria-label={t.browse.title}>
            {shops.isPending && <p className="mkt-quiet">{t.browse.loading}</p>}
            {shops.isError && <p className="mkt-error" role="alert">{ERROR_COPY[errorCode(shops.error)][locale]}</p>}
            {shops.isSuccess && rows.length === 0 && <p className="mkt-quiet">{t.browse.empty}</p>}
            <div className="mkt-shops">{rows.map((shop) => <ShopRow key={shop.slug} shop={shop} select={select} />)}</div>
            {shops.hasNextPage && <button type="button" className="mkt-action mkt-action-secondary" disabled={shops.isFetchingNextPage} onClick={() => void shops.fetchNextPage()}>{t.browse.more}</button>}
        </section>
    );
}

const errorCode = (e: unknown) => e instanceof MarketError ? e.code : "unavailable";

function ShopRow({shop, select}: {shop: ListedShop} & Selection) {
    const {locale} = useLocale(), t = MARKET_COPY[locale];
    const [open, setOpen] = useState(false);
    const shelf = useQuery({queryKey: ["market-shelf", shop.slug], queryFn: () => readShelf(shop.slug), enabled: open, staleTime: 30_000, retry: 1});
    return (
        <details className="mkt-shop" onToggle={(event) => setOpen(event.currentTarget.open)}>
            <summary>
                <span className="mkt-shop-name"><strong>{shop.name}</strong>{shop.official && <em className="mkt-badge mkt-badge-official">{t.browse.official}</em>}{shop.kind === "external" && <em className="mkt-badge mkt-badge-external">{t.browse.external}</em>}</span>
                <code>/s/{shop.slug}</code>
                <span className="mkt-shop-meta">{t.browse.items(shop.items)}</span>
                <ChevronDown size={18} aria-hidden="true" />
            </summary>
            {open && shelf.isPending && <p className="mkt-quiet">{t.browse.shelfLoading}</p>}
            {shelf.isError && <p className="mkt-error" role="alert">{ERROR_COPY[errorCode(shelf.error)][locale]}</p>}
            {shelf.data && <ShelfList shelf={shelf.data} locale={locale} select={item => select({shop, item})} />}
        </details>
    );
}

/** One shop's items as a buyer reads them: name, price, what to tell the agent, and the resource to copy. */
export function ShelfList({shelf, locale, select}: {shelf: Shelf; locale: Locale; select: (item: ShelfItem) => void}) {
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
                        {parseListingPrice(item.price) !== null && <button type="button" className="mkt-action mkt-action-primary mkt-action-small mk-buy" onClick={() => select(item)}>
                            {t.browse.review}<ArrowUpRight size={15} aria-hidden="true" />
                        </button>}
                        <details className="mkt-agent-path">
                            <summary>{t.browse.say}<ChevronDown size={15} aria-hidden="true" /></summary>
                            <p className="mkt-prompt">{t.browse.prompt(path)}</p>
                            <div className="mkt-path"><span>{item.url ? t.browse.url : t.browse.path}</span><code>{path}</code><CopyButton value={path} label={item.url ? t.browse.copyUrl : t.browse.copy} locale={locale} /></div>
                        </details>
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
            <button type="button" className="mkt-action mkt-action-secondary mkt-action-small" onClick={async () => {
                try {await navigator.clipboard.writeText(value); setState("copied");} catch {setState("failed");}
            }}>
                {state === "copied" ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}{state === "copied" ? t.copied : label}
            </button>
            {state === "failed" && <small className="mkt-copy-failed" role="status">{t.copyFailed}</small>}
        </>
    );
}

/** Instructions for buyers who also use a desktop agent. */
export function HowToBuy({locale}: {locale: Locale}) {
    const t = MARKET_COPY[locale].howTo;
    return (
        <details className="mkt-howto">
            <summary>{t.title}<ChevronDown size={16} aria-hidden="true" /></summary>
            <ol>{t.steps.map((step) => <li key={step}>{step}</li>)}</ol>
            <p>{t.note}</p>
            <div className="mkt-links">
                <a href={localizeUrl(appUrl, locale)}>{t.studio}<ArrowUpRight size={15} aria-hidden="true" /></a>
                <a href={localizeUrl(faucetUrl, locale)}>{t.faucet}<ArrowUpRight size={15} aria-hidden="true" /></a>
                <a href={docsUrl} target="_blank" rel="noopener noreferrer">{t.docs}<ArrowUpRight size={15} aria-hidden="true" /></a>
            </div>
        </details>
    );
}
