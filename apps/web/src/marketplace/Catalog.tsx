import {useQueries} from "@tanstack/react-query";
import {useHydrated} from "@tanstack/react-router";
import {
    ArrowRightIcon,
    ArrowUpRightIcon,
    ChevronDownIcon,
    CloseIcon,
    SearchIcon,
    VerifiedSealIcon,
} from "../brand/icons";
import {useState} from "react";
import {toTokenAmount} from "@mapae/shared";
import {useLocale} from "../lib/locale";
import {faucetUrl} from "../lib/config";
import {localizeUrl} from "../lib/i18n";
import {useDirectory} from "./Browse";
import {readShelf} from "./client";
import {shelfProducts, type Product} from "./agent";
import {productArtwork, ServiceArt} from "./MarketplaceArt";
import {MARKET_COPY} from "./copy";

const OFFICIAL = ["daily", "whales", "radar", "explorer", "wallet", "releases", "evidence"] as const;
const FREE = ["briefing", "translate", "summarize", "network", "actions", "email", "extract", "account", "receipt", "flows", "fees"] as const;
type Official = (typeof OFFICIAL)[number];
export type FreeService = (typeof FREE)[number] | Official;
const official = (name: FreeService): name is Official => OFFICIAL.some(key => key === name);

export const SERVICES = {
    ko: {
        daily: {name: "모닝 브리핑", description: "오늘의 GIWA와 관심 코인 시세, 주요 소식을 매일 정한 시간에 받으세요."},
        whales: {name: "대규모 이체 추적", description: "지정한 GIWA 주소에서 기준 금액 이상 오간 테스트 토큰을 추적합니다."},
        radar: {name: "마켓 레이더", description: "코인별 등락과 현물·선물 가격 차이, 시간당 펀딩비를 확인하세요."},
        explorer: {name: "GIWA 탐색기", description: "테스트넷의 주간 활동, 자금 이동과 프로젝트 소식을 살펴보세요."},
        wallet: {name: "지갑 분석", description: "GIWA 잔액이 얼마나 바뀌었는지, 어느 주소와 주고받았는지 확인하세요."},
        releases: {name: "릴리스 추적", description: "GitHub 정식 버전과 프로젝트 공지에 새 내용이 생기면 알려드립니다."},
        evidence: {name: "출처 비교 리서치", description: "공개 자료 2~5개에서 주제에 맞는 대목을 뽑아 출처별로 비교합니다."},
        briefing: {name: "크립토 브리핑", description: "시세, 기와 소식, 관심 코인 가격 알림"},
        translate: {name: "한영 번역", description: "한국어는 영어로, 영어는 한국어로 번역합니다."},
        summarize: {name: "핵심 요약", description: "긴 글에서 핵심 내용만 추려 읽어보세요."},
        actions: {name:"회의록에서 할 일 찾기", description:"회의 메모를 담당자와 마감일이 있는 할 일 목록으로 바꿉니다."},
        email: {name:"이메일 초안", description:"받는 사람과 용건을 적으면 제목과 본문을 작성합니다."},
        extract: {name:"문서 속 주요 정보", description:"공고나 견적서에서 날짜, 금액, 수량, 기관명을 추립니다."},
        account: {name:"결제 계정 조회", description:"지갑에 연결된 결제 주소와 테스트 토큰 잔액"},
        receipt: {name:"결제 영수증 조회", description:"트랜잭션 해시로 결제 상태와 테스트 토큰 전송 내역을 확인하세요."},
        flows: {name:"입출금 분석", description:"최근 1만 블록의 테스트 토큰 입금액, 출금액, 순증감"},
        fees: {name:"가스 비용 계산", description:"현재 가스 가격으로 실행 비용을 미리 계산합니다."},
        network: {name: "GIWA 네트워크 현황", description: "최신 블록 번호, 트랜잭션 수, 가스 사용량"},
    },
    en: {
        daily: {name: "Morning Brief", description: "Get GIWA Daily, watchlist prices and headlines at your chosen time."},
        whales: {name: "Whale Watch", description: "Track test token transfers at or above your threshold for a GIWA address."},
        radar: {name: "Market Radar", description: "Compare returns, spot and perpetual prices, and hourly funding."},
        explorer: {name: "GIWA Explorer", description: "Explore weekly activity, fund movements and GIWA project updates."},
        wallet: {name: "Wallet Analyst", description: "Review changes in GIWA balances, transfers and top counterparties."},
        releases: {name: "Release Watch", description: "Follow GitHub releases and project announcements in one place."},
        evidence: {name: "Research Agent", description: "Compare evidence from two to five public sources with direct citations."},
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
const FILTERS = ["all", "official", "free", "hosted", "external"] as const;
const COPY = {
    ko: {
        title: "마켓 둘러보기", search: "목록 검색", reset: "검색어 지우기", sort: "정렬", order: ["기본순", "낮은 가격순", "높은 가격순"],
        filters: {all: "전체", official: "공식 에이전트", free: "무료 도구", hosted: "상점", external: "API"}, free: "무료", filter: "서비스 종류",
        empty: "조건에 맞는 상품이나 도구가 없습니다.", retry: "다시 불러오기",
        error: "일부 상점을 불러오지 못했습니다.", more: "상점 더 불러오기", loading: "상점 상품을 불러오는 중", demo: "데모", official: "공식",
    },
    en: {
        title: "Browse the market", search: "Search", reset: "Clear search", sort: "Sort services", order: ["Default", "Price, low to high", "Price, high to low"],
        filters: {all: "All", official: "Official agents", free: "Free tools", hosted: "Shops", external: "APIs"}, free: "Free", filter: "Service type",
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
    const includeShops = filter !== "official" && filter !== "free";
    const agents = OFFICIAL.map(free => ({free}));
    const products = data.products.map(product => ({product}));
    // Keep the first row stable while shops load. Put the first shop row within reach.
    const rows: Entry[] = [
        ...agents.slice(0, 3), ...products.slice(0, 3), ...agents.slice(3), ...products.slice(3), ...FREE.map(free => ({free})),
    ];
    const visible = rows.filter(row => {
        const key = "free" in row ? (official(row.free) ? "official" : "free") : row.product.shop.kind;
        if (filter !== "all" && filter !== key) return false;
        const words = "free" in row ? [row.free, key === "official" ? "MAPAE 공식 에이전트 official" : "", ...Object.values(SERVICES.ko[row.free]), ...Object.values(SERVICES.en[row.free])]
            : [row.product.shop.slug, row.product.shop.name, row.product.item.name, row.product.item.key, row.product.item.description];
        return words.join(" ").normalize("NFKC").toLowerCase().includes(query);
    });
    if (sort) visible.sort((a,b) => Number(amount(a) - amount(b)) * (sort === 1 ? 1 : -1));
    return (
        <section id="services" className="mk-catalog" aria-labelledby="service-title">
            <div className="mk-heading">
                <h2 id="service-title">{t.title}</h2>
                <div className="mk-tools">
                    <div className="mk-search"><SearchIcon size={17} aria-hidden="true" /><input type="text" disabled={!hydrated} aria-label={t.search} placeholder={t.search} value={text} onChange={e => setText(e.target.value)} />
                        {text && <button type="button" aria-label={t.reset} onClick={() => setText("")}><CloseIcon size={16} /></button>}
                    </div>
                    <div className="mk-sort"><select disabled={!hydrated} aria-label={t.sort} value={sort} onChange={e => setSort(Number(e.target.value))}>
                        {t.order.map((label,i) => <option key={label} value={i}>{label}</option>)}
                    </select><ChevronDownIcon size={15} aria-hidden="true" /></div>
                </div>
            </div>
            <div className="mk-category-row">
                <div className="mk-subnav mk-filter" role="group" aria-label={t.filter}>
                    {FILTERS.map(name => <button key={name} type="button" disabled={!hydrated} aria-pressed={name === filter} onClick={() => setFilter(name)}>{t.filters[name]}</button>)}
                </div>
                <div className="mk-token-guide">
                    <span>{locale === "ko" ? "상품을 고르고 테스트 토큰으로 결제하세요." : "Choose a product and pay with test tokens."}</span>
                    <a href={localizeUrl(faucetUrl, locale) + "#tab=musdc"} target="_blank" rel="noopener noreferrer">
                        {locale === "ko" ? "테스트 토큰 받기" : "Get test tokens"} <ArrowUpRightIcon size={15} aria-hidden="true" />
                    </a>
                </div>
            </div>
            <div className="mk-grid" aria-busy={includeShops && data.loading}>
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
                            {"free" in row && official(row.free) && <span className="mk-provider">
                                MAPAE <VerifiedSealIcon size={15} aria-label={t.official} />
                                {locale === "ko" && <bdi>· {SERVICES.en[row.free].name}</bdi>}
                            </span>}
                            {product && <span className="mk-provider">
                                <bdi>{product.shop.name}</bdi>
                                {product.shop.official && <VerifiedSealIcon size={15} aria-label={t.official} />}
                                {product.shop.kind === "external" && <em>API</em>}
                            </span>}
                            <strong dir="auto">{name}</strong>
                            {description && <span className="mk-description" dir="auto">{description}</span>}
                            <span className="mk-price"><span>{product ? MARKET_COPY[locale].price(product.item.price) : t.free}</span><ArrowRightIcon size={19} aria-hidden="true" /></span>
                        </span>
                    </button>;
                })}
            </div>
            {includeShops && data.loading && <p role="status" className="mkt-quiet">{t.loading}…</p>}
            {includeShops && data.failed && <p role="alert" className="mkt-error">{t.error} <button className="mk-retry" type="button" onClick={data.retry}>{t.retry}</button></p>}
            {!visible.length && (!includeShops || (!data.loading && !data.failed)) && (
                <div className="mk-no-matches">
                    <p role="status">{t.empty}</p>
                    <button type="button" className="mkt-text-button" onClick={() => {setText(""); setFilter("all");}}>
                        {locale === "ko" ? "전체 보기" : "Show all"}
                    </button>
                </div>
            )}
            {includeShops && data.more && <button className="mapae-action mapae-action-secondary mk-more" type="button" disabled={data.loading} onClick={data.loadMore}>{t.more}</button>}
        </section>
    );
}
