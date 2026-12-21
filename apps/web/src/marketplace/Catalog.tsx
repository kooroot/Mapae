import {useQueries} from "@tanstack/react-query";
import {useHydrated} from "@tanstack/react-router";
import {ArrowRight, BadgeCheck, ChevronDown, Search, X} from "lucide-react";
import {useState} from "react";
import {toTokenAmount} from "@mapae/shared";
import {useLocale} from "../lib/locale";
import {useDirectory} from "./Browse";
import {readShelf} from "./client";
import {shelfProducts, type Product} from "./agent";
import {productArtwork, ServiceArt} from "./MarketplaceArt";
import {MARKET_COPY} from "./copy";

const FREE = ["briefing", "translate", "summarize", "network", "actions", "email", "extract", "account", "receipt", "flows", "fees"] as const;
export type FreeService = (typeof FREE)[number];

export const SERVICES = {
    ko: {
        briefing: {name: "크립토 브리핑", description: "시세, 기와 소식, 관심 코인 가격 알림"},
        translate: {name: "한영 번역", description: "한국어는 영어로, 영어는 한국어로 번역합니다."},
        summarize: {name: "핵심 요약", description: "긴 글에서 핵심 내용만 추려 읽어보세요."},
        actions: {name:"회의록에서 할 일 찾기", description:"회의 메모를 담당자와 마감일이 있는 할 일 목록으로 바꿉니다."},
        email: {name:"이메일 초안", description:"받는 사람과 용건을 적으면 제목과 본문을 작성합니다."},
        extract: {name:"문서 속 주요 정보", description:"공고나 견적서에서 날짜, 금액, 수량, 기관명을 추립니다."},
        account: {name:"결제 계정 조회", description:"지갑에 연결된 결제 주소와 테스트 토큰 잔액"},
        receipt: {name:"결제 영수증 조회", description:"거래 해시로 결제 상태와 테스트 토큰 전송 내역을 확인하세요."},
        flows: {name:"입출금 분석", description:"최근 1만 블록의 테스트 토큰 입금액, 출금액, 순증감"},
        fees: {name:"가스 비용 계산", description:"현재 가스 가격으로 실행 비용을 미리 계산합니다."},
        network: {name: "GIWA 네트워크 현황", description: "최신 블록 번호, 거래 건수, 가스 사용량"},
    },
    en: {
        briefing: {name: "Crypto briefing", description: "Follow prices, GIWA updates and blockchain news. Set alerts and daily briefings."},
        translate: {name: "Korean ↔ English", description: "Translate a message or a passage between Korean and English."},
        summarize: {name: "Text summary", description: "Get the key points from a long article, email or note."},
        actions: {name:"Meeting action items", description:"Turn notes into a checklist with owners and due dates."},
        email: {name:"Email draft", description:"Create a subject and a polite email from your notes."},
        extract: {name:"Document facts", description:"Find dates, amounts, quantities and organizations in a document."},
        account: {name:"Payer account", description:"Find the payment account linked to a wallet and check its test token balance."},
        receipt: {name:"Payment receipt", description:"Check a transaction and its test token transfers on GIWA."},
        flows: {name:"Account cash flow", description:"Compare test token transfers over the last 10,000 blocks."},
        fees: {name:"Gas calculator", description:"Estimate execution costs at the current gas price."},
        network: {name: "GIWA network report", description: "Check the latest block, transaction count and gas usage."},
    },
};
const FILTERS = ["all", "free", "hosted", "external"] as const;
const COPY = {
    ko: {
        title: "마켓 둘러보기", search: "목록 검색", reset: "검색어 지우기", sort: "정렬", order: ["기본순", "낮은 가격순", "높은 가격순"],
        filters: {all: "전체", free: "무료 도구", hosted: "상점 상품", external: "외부 API"}, free: "무료", filter: "서비스 종류",
        empty: "조건에 맞는 상품이나 도구가 없습니다.", retry: "다시 불러오기",
        error: "일부 상점을 불러오지 못했습니다.", more: "상점 더 불러오기", loading: "상점 상품을 불러오는 중", demo: "데모", official: "공식",
    },
    en: {
        title: "Browse the market", search: "Search", reset: "Clear search", sort: "Sort services", order: ["Default", "Price, low to high", "Price, high to low"],
        filters: {all: "All", free: "Free", hosted: "Shop items", external: "APIs"}, free: "Free", filter: "Service type",
        empty: "No matching products or tools.", retry: "Reload shops",
        error: "Some shop listings could not be loaded.", more: "Load more shops", loading: "Loading shop items", demo: "Demo", official: "Official",
    },
};

const SHOP_BATCH = 8;

/** Read only a bounded set of shelves, sharing the shop directory and cache with the directory view. */
export function useCatalog(visible: boolean) {
    const directory = useDirectory(visible);
    const [count, setCount] = useState(SHOP_BATCH);
    const rows = directory.data?.pages.flatMap(page => page.shops) ?? [];
    const shops = visible ? rows.slice(0, count) : [];
    const shelves = useQueries({queries: shops.map(shop => ({
        queryKey: ["market-shelf", shop.slug], queryFn: () => readShelf(shop.slug), staleTime: 30_000, retry: 1,
    }))});
    const products = shelves.flatMap((result, index) => result.data ? shelfProducts(shops[index]!, result.data) : []);
    return {
        products, loading: directory.isPending || directory.isFetchingNextPage || shelves.some(result => result.isPending),
        failed: directory.isError || shelves.some(result => result.isError),
        retry: () => {void directory.refetch(); for (const result of shelves) if (result.isError) void result.refetch();},
        more: count < rows.length || directory.hasNextPage,
        loadMore: () => {
            if (count >= rows.length && directory.hasNextPage) void directory.fetchNextPage();
            setCount(n => n + SHOP_BATCH);
        },
    };
}

export type CatalogData = ReturnType<typeof useCatalog>;
type Entry = {free: FreeService} | {product: Product};

function amount(row: Entry) {return "free" in row ? 0n : toTokenAmount(row.product.item.price);}

export function Catalog({data, choose, select}: {data: CatalogData; choose: (service: FreeService) => void; select: (item: Product) => void}) {
    const {locale} = useLocale(), t = COPY[locale], services = SERVICES[locale];
    const hydrated = useHydrated();
    const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");
    const [text, setText] = useState("");
    const [sort, setSort] = useState(0);
    const query = text.trim().normalize("NFKC").toLowerCase();
    const rows: Entry[] = [...FREE.slice(0, 3).map(free => ({free})), ...data.products.map(product => ({product})), ...FREE.slice(3).map(free => ({free}))];
    const visible = rows.filter(row => {
        if (filter !== "all" && filter !== ("free" in row ? "free" : row.product.shop.kind)) return false;
        const words = "free" in row ? [row.free, ...Object.values(SERVICES.ko[row.free]), ...Object.values(SERVICES.en[row.free])]
            : [row.product.shop.slug, row.product.shop.name, row.product.item.name, row.product.item.key, row.product.item.description];
        return words.join(" ").normalize("NFKC").toLowerCase().includes(query);
    });
    if (sort) visible.sort((a,b) => Number(amount(a) - amount(b)) * (sort === 1 ? 1 : -1));
    return (
        <section id="services" className="mk-catalog" aria-labelledby="service-title">
            <div className="mk-heading">
                <h2 id="service-title">{t.title}</h2>
                <div className="mk-tools">
                    <div className="mk-search"><Search size={17} aria-hidden="true" /><input type="text" disabled={!hydrated} aria-label={t.search} placeholder={t.search} value={text} onChange={e => setText(e.target.value)} />
                        {text && <button type="button" aria-label={t.reset} onClick={() => setText("")}><X size={16} /></button>}
                    </div>
                    <div className="mk-sort"><select disabled={!hydrated} aria-label={t.sort} value={sort} onChange={e => setSort(Number(e.target.value))}>
                        {t.order.map((label,i) => <option key={label} value={i}>{label}</option>)}
                    </select><ChevronDown size={15} aria-hidden="true" /></div>
                </div>
            </div>
            <div className="mk-subnav mk-filter" role="group" aria-label={t.filter}>
                {FILTERS.map(name => <button key={name} type="button" disabled={!hydrated} aria-pressed={name === filter} onClick={() => setFilter(name)}>{t.filters[name]}</button>)}
            </div>
            <div className="mk-grid">
                {visible.map(row => {
                    const product = "product" in row ? row.product : null;
                    const {name, description} = "free" in row ? services[row.free] : row.product.item;
                    const kind = "free" in row ? row.free : productArtwork(row.product);
                    return <button className="mk-product" type="button" disabled={!hydrated} data-art={kind} key={product ? product.shop.slug + "/" + product.item.key : kind}
                        onClick={() => "free" in row ? choose(row.free) : select(row.product)}>
                        <span className="mk-product-visual"><ServiceArt kind={kind} />
                            {product?.shop.official && product.shop.slug.startsWith("demo-") && <span className="mk-demo">{t.demo}</span>}
                        </span>
                        <span className="mk-product-info">
                            {product && <span className="mk-provider">
                                <bdi>{product.shop.name}</bdi>
                                {product.shop.official && <BadgeCheck size={15} aria-label={t.official} />}
                                {product.shop.kind === "external" && <em>API</em>}
                            </span>}
                            <strong dir="auto">{name}</strong>
                            {description && <span className="mk-description" dir="auto">{description}</span>}
                            <span className="mk-price"><span>{product ? MARKET_COPY[locale].price(product.item.price) : t.free}</span><ArrowRight size={19} aria-hidden="true" /></span>
                        </span>
                    </button>;
                })}
            </div>
            {data.loading && <p role="status" className="mkt-quiet">{t.loading}…</p>}
            {data.failed && <p role="alert" className="mkt-error">{t.error} <button className="mk-retry" type="button" onClick={data.retry}>{t.retry}</button></p>}
            {!visible.length && !data.loading && !data.failed && (
                <div className="mk-no-matches">
                    <p role="status">{t.empty}</p>
                    <button type="button" className="mkt-text-button" onClick={() => {setText(""); setFilter("all");}}>
                        {locale === "ko" ? "전체 보기" : "Show all"}
                    </button>
                </div>
            )}
            {data.more && <button className="mkt-action mkt-action-secondary mk-more" type="button" disabled={data.loading} onClick={data.loadMore}>{t.more}</button>}
        </section>
    );
}
