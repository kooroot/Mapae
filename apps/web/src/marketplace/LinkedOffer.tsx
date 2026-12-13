import {MOCK_USDC} from "@mapae/shared";
import {useQuery} from "@tanstack/react-query";
import {useLocale} from "../lib/locale";
import type {Product} from "./agent";
import type {ProductRef} from "./checkout";
import {readShelf} from "./client";

/** A checkout link identifies a listing only. It cannot supply a price, callback, budget or payment. */
export function LinkedOffer({link, select}: {link: ProductRef; select: (product: Product) => void}) {
    const ko = useLocale().locale === "ko";
    const {data, isPending, refetch} = useQuery({queryKey: ["market-shelf", link.slug], queryFn: () => readShelf(link.slug), retry: false});
    const item = data?.items.find((row) => row.key === link.key);
    return (
        <section className="mk-link-offer">
            {isPending ? (
                <p role="status">{ko ? "공유 상품 조회 중…" : "Loading shared product…"}</p>
            ) : item && data ? (
                <>
                    <div>
                        <small>
                            {ko ? "공유 상품" : "Shared item"} · <bdi>{data.name}</bdi>
                        </small>
                        <strong dir="auto">
                            {item.name} · {item.price} {MOCK_USDC.symbol}
                        </strong>
                    </div>
                    <button
                        type="button"
                        className="mkt-action mkt-action-primary"
                        onClick={() =>
                            select({
                                shop: {slug: data.slug, name: data.name, kind: data.kind, official: false, items: data.items.length},
                                item,
                            })
                        }
                    >
                        {ko ? "결제 조건 검토" : "Review checkout"}
                    </button>
                </>
            ) : (
                <button type="button" className="mk-refresh" onClick={() => void refetch()}>
                    {ko ? "상품을 찾지 못했습니다. 다시 조회" : "Product not found. Try again"}
                </button>
            )}
            <a href="#market">{ko ? "닫기" : "Dismiss"}</a>
        </section>
    );
}
