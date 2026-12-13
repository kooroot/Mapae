import {MOCK_USDC} from "@mapae/shared";
import {parseMarketplaceManifest, MARKETPLACE_MANIFEST_PATH, type ManifestParseResult} from "@mapae/shared/marketplace";
import {useQuery} from "@tanstack/react-query";
import {ArrowUpRight, CheckCircle2, Download, Play, XCircle} from "lucide-react";
import {useState, type ReactNode} from "react";
import {docsUrl, marketplaceUrl} from "../lib/config";
import {localizeUrl} from "../lib/i18n";
import {useLocale} from "../lib/locale";
import type {Product} from "./agent";
import {BuyerInputs} from "./ApiInputs";
import {CopyButton} from "./Browse";
import {useCatalog} from "./Catalog";
import {readQuote, type Listing} from "./checkout";
import {marketRequest} from "./client";
import {parseValues, withValues, type Values} from "./inputs";
import "./developer.css";

const key = (p: Product) => p.shop.slug + "/" + p.item.key;
const stages = ["listing", "facilitator", "resource", "offer"] as const;
type Check = {ok: boolean; stage: (typeof stages)[number]; code?: string; status?: number; elapsed: number};
const hints = {
    LISTING_CHANGED: ["상품 정보를 새로 불러오세요.", "Reload the listing."],
    NO_SIGNERS: ["결제 중계 서버에서 서명자 목록을 확인하세요.", "Check signer availability on the facilitator."],
    SELLER_UNAVAILABLE: ["판매자 서버에서 요청에 응답하는지 확인하세요.", "Check that the seller endpoint is available."],
    NOT_PAYMENT_REQUIRED: ["미결제 GET 요청에 HTTP 402를 반환하세요.", "Return HTTP 402 on an unpaid GET."],
    SELLER_OFFER_INVALID: ["결제 조건의 네트워크와 토큰, x402 응답 형식을 확인하세요.", "Check the network, token and x402 response format."],
    FACILITATOR_UNTRUSTED: ["결제 중계 서버의 서명자 목록을 갱신하세요.", "Refresh the seller’s facilitator signer list."],
    MANAGER_MISMATCH: ["GIWA에 배포된 DelegationManager 주소를 확인하세요.", "Check the GIWA DelegationManager address."],
    OFFER_MISMATCH: ["등록한 가격과 수취인이 실제 결제 조건과 일치해야 합니다.", "Match the listed price and payee exactly."],
    UNAVAILABLE: ["잠시 후 다시 검사하세요.", "Try again shortly."],
};

function Diagnostic({listing, values}: {listing: Listing; values: Values}) {
    const ko = useLocale().locale === "ko";
    const [result, show] = useState<Check>(),
        [busy, setBusy] = useState(false);
    const valid = !!parseValues(listing.fields ?? [], values);
    const labels = ko
        ? ["등록 상품 확인", "결제 중계 서버 확인", "HTTP 402 응답", "가격·수취인·네트워크 일치"]
        : ["Published listing", "Facilitator signers", "HTTP 402 response", "Price, payee and network"];
    async function run() {
        if (busy || !valid) return;
        show(undefined);
        setBusy(true);
        const start = performance.now();
        try {
            const response = (await marketRequest("/diagnose", {method: "POST", body: {listing, values}, timeout: 32_000})) as Check;
            if (!stages.includes(response?.stage) || typeof response.ok !== "boolean") throw new Error();
            show({...response, elapsed: Math.round(performance.now() - start)});
        } catch {
            show({ok: false, stage: "listing", code: "UNAVAILABLE", elapsed: Math.round(performance.now() - start)});
        } finally {
            setBusy(false);
        }
    }
    const index = result ? stages.indexOf(result.stage) : -1;
    return (
        <>
            <button className="mkt-action mkt-action-primary" type="button" disabled={!valid || busy} onClick={() => void run()}>
                <Play size={16} />
                {busy ? (ko ? "검사 중…" : "Testing…") : ko ? "결제 없이 API 검사" : "Test without paying"}
            </button>
            <div className="mk-lab-results" role="status" aria-busy={busy}>
                {labels.map((label, i) => (
                    <div key={label}>
                        {i < index || (i === index && result?.ok) ? (
                            <CheckCircle2 size={17} />
                        ) : i === index ? (
                            <XCircle size={17} className="mk-lab-error" />
                        ) : (
                            <span>{i + 1}</span>
                        )}
                        {label}
                    </div>
                ))}
                {result && (
                    <>
                        <strong>
                            {result.ok ? (ko ? "구매 조건 검증 통과" : "Offer verified") : result.code} ·{" "}
                            {result.status && `HTTP ${result.status} · `}
                            {result.elapsed} ms
                        </strong>
                        {!result.ok && <p>{(hints[result.code as keyof typeof hints] ?? hints.UNAVAILABLE)[ko ? 0 : 1]}</p>}
                    </>
                )}
            </div>
        </>
    );
}

function Examples({listing, values}: {listing?: Listing; values: Values}) {
    const {locale} = useLocale(),
        ko = locale === "ko";
    const [python, setPython] = useState(true);
    const file = python ? "mapae.py" : "mapae.mjs";
    const args = listing && JSON.stringify(listing.slug) + ", " + JSON.stringify(listing.key);
    const fields = listing?.fields ?? [];
    const inputs = fields.length ? ", " + JSON.stringify(Object.fromEntries(fields.map((k) => [k, values[k] || "<" + k + ">"]))) : "";
    const code = python
        ? [
              "import mapae",
              "",
              'print(mapae.data("network"))',
              ...(args
                  ? [
                        `item = mapae.quote(${args})["listing"]`,
                        `print(mapae.diagnose(item${inputs}))`,
                        `print(mapae.checkout_url(${args}, "${locale}"))`,
                    ]
                  : ["print(mapae.shops())"]),
          ].join("\n")
        : [
              'import * as mapae from "./mapae.mjs";',
              "",
              'console.log(await mapae.data("network"));',
              ...(args
                  ? [
                        `const { listing } = await mapae.quote(${args});`,
                        `console.log(await mapae.diagnose(listing${inputs}));`,
                        `console.log(mapae.checkoutUrl(${args}, "${locale}"));`,
                    ]
                  : ["console.log(await mapae.shops());"]),
          ].join("\n");
    return (
        <section className="mk-paper mk-fields">
            <h2>{ko ? "SDK로 연결하기" : "Connect with an SDK"}</h2>
            <div className="mk-switch">
                <button type="button" aria-pressed={python} onClick={() => setPython(true)}>
                    Python
                </button>
                <button type="button" aria-pressed={!python} onClick={() => setPython(false)}>
                    JavaScript
                </button>
            </div>
            <p>
                {ko
                    ? `${file}을 예제와 같은 폴더에 저장한 뒤 ${python ? "Python 3.10 이상" : "Node.js 20 이상 또는 Bun"}으로 실행하세요.`
                    : `Save ${file} next to your example and run it with ${python ? "Python 3.10+" : "Node.js 20+ or Bun"}.`}
            </p>
            <pre tabIndex={0}>
                <code>{code}</code>
            </pre>
            <div className="mk-buttons">
                <a className="mkt-action mkt-action-secondary mkt-action-small" href={`/sdk/${file}`} download={file}>
                    <Download size={15} />
                    {file}
                </a>
                <CopyButton key={code} value={code} locale={locale} label={ko ? "예제 복사" : "Copy example"} />
            </div>
            {listing && (
                <a
                    className="mk-doc-link"
                    href={localizeUrl(marketplaceUrl, locale) + "#buy/" + listing.slug + "/" + listing.key}
                    target="_blank"
                    rel="noreferrer"
                >
                    {ko ? "구매자 결제 링크 미리보기" : "Preview checkout link"} <ArrowUpRight size={15} />
                </a>
            )}
            <p>
                {ko
                    ? "공개 조회와 진단은 지갑 없이 가능합니다. 구매는 마켓에서 최신 조건을 확인한 뒤 직접 승인하세요."
                    : "Public reads and diagnostics need no wallet. Buyers review current terms and approve payment in the marketplace."}
            </p>
            <a className="mk-doc-link" href={docsUrl + "/operations/seller-guide"} target="_blank" rel="noreferrer">
                @mapae/seller · {ko ? "TypeScript 판매자 가이드" : "TypeScript seller guide"} <ArrowUpRight size={15} />
            </a>
        </section>
    );
}

function ProductProbe({product, children}: {product?: Product; children: ReactNode}) {
    const ko = useLocale().locale === "ko";
    const [values, change] = useState<Values>({});
    const {data, isPending, refetch, isError} = useQuery({
        queryKey: ["lab-quote", product && key(product)],
        enabled: !!product,
        queryFn: ({signal}) => readQuote(product!, signal),
        refetchOnWindowFocus: false,
        retry: false,
    });
    const listing = data?.listing;
    return (
        <>
            <div className="mk-paper mk-fields">
                {children}
                {listing ? (
                    <>
                        <div className="mk-lab-endpoint">
                            <b>GET</b>
                            <code>{withValues(listing.url, values)}</code>
                            <strong>
                                {listing.price} {MOCK_USDC.symbol}
                            </strong>
                            <code>{listing.payTo}</code>
                        </div>
                        <BuyerInputs fields={listing.fields ?? []} values={values} change={change} />
                        <Diagnostic key={JSON.stringify([listing, values])} listing={listing} values={values} />
                    </>
                ) : product && isPending ? (
                    <p role="status">{ko ? "상품 조회 중…" : "Reading listing…"}</p>
                ) : (
                    isError && (
                        <button type="button" className="mk-refresh" onClick={() => void refetch()}>
                            {ko ? "상품 또는 결제 중계 서버 재확인" : "Retry listing and facilitator"}
                        </button>
                    )
                )}
            </div>
            <Examples listing={listing} values={values} />
        </>
    );
}

function ManifestCheck() {
    const ko = useLocale().locale === "ko";
    const [raw, set] = useState(""),
        [result, show] = useState<ManifestParseResult>();
    function check() {
        try {
            if (new TextEncoder().encode(raw).length > 65536) throw new Error();
            show(parseMarketplaceManifest(JSON.parse(raw)));
        } catch {
            show({ok: false, reason: "malformed"});
        }
    }
    return (
        <section className="mk-paper mk-fields">
            <h2>{ko ? "판매자 등록 파일 검사" : "Check a seller manifest"}</h2>
            <p>
                {ko
                    ? "등록할 JSON을 붙여 넣으세요. 이 브라우저에서만 검사하며 상점은 생성되지 않습니다."
                    : "Paste public JSON to validate it in this browser. This check does not register a shop."}
            </p>
            <label>
                {MARKETPLACE_MANIFEST_PATH} · 64 KiB
                <textarea
                    value={raw}
                    maxLength={65536}
                    spellCheck={false}
                    rows={5}
                    placeholder='{"version": 1, …}'
                    onChange={(e) => {
                        set(e.target.value);
                        show(undefined);
                    }}
                />
            </label>
            <div className="mk-buttons">
                <button className="mkt-action mkt-action-secondary" type="button" disabled={!raw.trim()} onClick={check}>
                    {ko ? "등록 형식 검사" : "Check format"}
                </button>
                <a className="mk-doc-link" href="#sell">
                    {ko ? "판매자 센터" : "Seller center"} ↗
                </a>
            </div>
            {result && (
                <div role="status">
                    {result.ok ? (
                        <>
                            <strong>
                                {result.manifest.name} · {ko ? "등록 가능 경로" : "Listable routes"} {result.manifest.endpoints.length} ·{" "}
                                {ko ? "제외" : "Skipped"} {result.manifest.skipped}
                            </strong>
                            {!result.manifest.owner && (
                                <p className="mkt-error">{ko ? "owner에 소유자 지갑 주소를 넣으세요." : "Add the owner wallet address."}</p>
                            )}
                            {!result.manifest.endpoints.length && (
                                <p className="mkt-error">{ko ? "등록할 수 있는 GET 경로가 필요합니다." : "Add a listable GET endpoint."}</p>
                            )}
                            {result.manifest.endpoints.map((item) => (
                                <p key={item.path}>
                                    GET {item.path} · {item.price} {MOCK_USDC.symbol}
                                </p>
                            ))}
                        </>
                    ) : (
                        <p className="mkt-error">
                            {ko ? "등록 불가" : "Invalid manifest"} · {result.reason}
                        </p>
                    )}
                </div>
            )}
        </section>
    );
}

export function DeveloperLab() {
    const ko = useLocale().locale === "ko";
    const catalog = useCatalog(true);
    const [selected, select] = useState("");
    const current = selected ? catalog.products.find((p) => key(p) === selected) : catalog.products[0];
    return (
        <section className="mk-space mk-lab">
            <header className="mk-space-head">
                <div>
                    <p className="mkt-eyebrow">
                        <span />
                        MAPAE · DEVELOPER
                    </p>
                    <h1>{ko ? "개발자 도구" : "Developer tools"}</h1>
                    <p>
                        {ko
                            ? "등록된 API의 결제 조건을 검사하고 내 앱에서 마켓을 연결하세요."
                            : "Test a listed API’s payment terms and connect your application to Mapae."}
                    </p>
                </div>
            </header>
            <div className="mk-lab-grid">
                <ProductProbe key={current ? key(current) : "loading"} product={current}>
                    <h2>{ko ? "x402 연결 진단" : "x402 diagnostics"}</h2>
                    <label>
                        {ko ? "마켓 상품" : "Marketplace product"}
                        <select
                            disabled={!catalog.products.length}
                            value={current ? key(current) : ""}
                            onChange={(e) => select(e.target.value)}
                        >
                            {!current && <option value="">{ko ? "상품 선택" : "Choose a product"}</option>}
                            {catalog.products.map((p) => (
                                <option key={key(p)} value={key(p)}>
                                    {p.shop.name} · {p.item.name}
                                </option>
                            ))}
                        </select>
                    </label>
                    {catalog.failed && (
                        <button type="button" className="mk-refresh" onClick={catalog.retry}>
                            {ko ? "다시 조회" : "Retry"}
                        </button>
                    )}
                    {catalog.more && (
                        <button type="button" className="mk-refresh" disabled={catalog.loading} onClick={catalog.loadMore}>
                            {ko ? "상점 더 보기" : "Load more shops"}
                        </button>
                    )}
                </ProductProbe>
            </div>
            <ManifestCheck />
        </section>
    );
}
