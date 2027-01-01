import {AddIcon} from "../../brand/icons";
import {useState} from "react";
import {MOCK_USDC} from "@mapae/shared";
import {useLocale} from "../../lib/locale";
import type {Product} from "../agent";
import {productArtwork, ServiceArt} from "../MarketplaceArt";

const PAGE_SIZE = 4;

export function ProductPicker({products, add}: {products: Product[]; add: (product: Product) => void}) {
    const ko = useLocale().locale === "ko";
    const [text, search] = useState("");
    const [shown, show] = useState(PAGE_SIZE);
    const query = text.trim().normalize("NFKC").toLowerCase();
    const matches = query
        ? products.filter(({item, shop}) =>
              [item.name, shop.name, shop.slug, item.key].join(" ").normalize("NFKC").toLowerCase().includes(query),
          )
        : products;
    return (
        <div className="mk-add-item" role="group" aria-label={ko ? "상품 추가" : "Add product"}>
            {(products.length > PAGE_SIZE || text) && (
                <input
                    type="search"
                    aria-label={ko ? "상품 또는 상점 검색" : "Search products or shops"}
                    placeholder={ko ? "상품 또는 상점 검색" : "Search products or shops"}
                    value={text}
                    onChange={(event) => {
                        search(event.target.value);
                        show(PAGE_SIZE);
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") event.preventDefault();
                    }}
                />
            )}
            {matches.slice(0, shown).map((product) => {
                const {shop, item} = product;
                return (
                    <button
                        type="button"
                        className="mk-pick"
                        key={shop.slug + "/" + item.key}
                        onClick={() => {
                            if (matches.length === 1) search("");
                            add(product);
                        }}
                    >
                        <ServiceArt kind={productArtwork(product)} />
                        <span>
                            <strong>
                                <bdi>{item.name}</bdi>
                            </strong>
                            <small>
                                <bdi>{shop.name}</bdi>
                            </small>
                        </span>
                        <span className="mk-pick-price">
                            {item.price} {MOCK_USDC.symbol}
                        </span>
                        <AddIcon size={18} aria-hidden="true" />
                    </button>
                );
            })}
            {matches.length > shown && (
                <button type="button" className="mkt-text-button" onClick={() => show(shown + PAGE_SIZE)}>
                    {ko ? "상품 더 보기" : "Show more products"}
                </button>
            )}
            {!matches.length && (
                <p role="status" className="mkt-quiet">
                    {ko ? "불러온 상품 중에 일치하는 항목이 없습니다." : "No matches in the loaded products."}
                </p>
            )}
        </div>
    );
}
