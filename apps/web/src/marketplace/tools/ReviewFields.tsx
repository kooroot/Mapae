import {ChevronDownIcon} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import type {Address} from "viem";
import {shortAddress} from "../../lib/dial";
import {useCatalog} from "../Catalog";

type Props = {
    ko: boolean;
    role: string;
    source: string;
    select: (value: string) => void;
    setRole: (role: "app" | "node") => void;
};

export function GiwaFields({ko, role, source, select, setRole}: Props) {
    const catalog = useCatalog(true);
    const products = catalog.products.map(({shop, item}) => ({
        key: shop.slug + "/" + item.key,
        label: shop.name + " · " + item.name,
    }));
    return (
        <>
            <div className="review-intro">
                <h3>GIWA Sepolia</h3>
                <p>{ko ? "공식 공지와 네트워크 상태를 확인합니다." : "Check official notices and network status."}</p>
            </div>
            <div role="group" className="kit-roles" aria-label={ko ? "내 역할" : "My role"}>
                <button type="button" aria-pressed={role === "app"} onClick={() => setRole("app")}>
                    {ko ? "앱 개발자" : "App developer"}
                </button>
                <button type="button" aria-pressed={role === "node"} onClick={() => setRole("node")}>
                    {ko ? "노드 운영자" : "Node operator"}
                </button>
            </div>
            <label className="kit-field review-product">
                <span>
                    {ko ? "상품 결제 조건" : "Product terms"} <small>{ko ? "선택" : "Optional"}</small>
                </span>
                <select value={source} onChange={(event) => select(event.target.value)}>
                    <option value="">{ko ? "상품 선택 안 함" : "No product"}</option>
                    {source && !products.some((p) => p.key === source) && <option value={source}>{source}</option>}
                    {products.map((p) => (
                        <option key={p.key} value={p.key}>
                            {p.label}
                        </option>
                    ))}
                </select>
                <ChevronDownIcon size={17} aria-hidden="true" />
            </label>
            {catalog.failed && (
                <p className="review-note" role="status">
                    {ko ? "일부 상품을 불러오지 못했습니다. " : "Some products are unavailable. "}
                    <button type="button" className="kit-link" onClick={catalog.retry}>
                        {ko ? "다시 시도" : "Retry"}
                    </button>
                </p>
            )}
            {catalog.more && (
                <button className="kit-link" type="button" disabled={catalog.loading} onClick={catalog.loadMore}>
                    {ko ? "상품 더 보기" : "More products"}
                </button>
            )}
            <p className="review-note">
                {source
                    ? ko
                        ? "서명이나 결제 없이 등록 정보와 요청 조건을 대조합니다."
                        : "Check the amount, recipient, network and token without signing or paying."
                    : ko
                      ? "지갑 연결이나 결제 없이 조회할 수 있습니다."
                      : "No wallet or payment needed."}
            </p>
        </>
    );
}

export function OrderFields({ko, owner}: {ko: boolean; owner: Address}) {
    return (
        <>
            <div className="review-intro">
                <h3>{ko ? "최근 7일" : "Last 7 days"}</h3>
                <p>
                    {ko
                        ? "최근 10단계까지 정산 내역과 수령한 결과를 대조합니다."
                        : "Compare settlement and delivery for up to 10 recent steps."}
                </p>
            </div>
            <dl className="review-values">
                <div>
                    <dt>{ko ? "내 계정" : "Account"}</dt>
                    <dd title={owner}>{shortAddress(owner)}</dd>
                </div>
                <div>
                    <dt>{ko ? "작업 범위" : "Access"}</dt>
                    <dd>{ko ? "조회만 · 재결제 없음" : "Read only · No retries"}</dd>
                </div>
            </dl>
            <details className="review-more">
                <DetailsSummary>
                    {ko ? "확인서 대조 기준" : "How receipts are checked"}
                </DetailsSummary>
                <p>
                    {ko
                        ? "이 주문의 결제 확인서(JSON)에서 네트워크, 거래 해시, 블록, 처리 상태, 토큰, 전송 횟수와 최소 단위 금액을 대조합니다. 다른 형식의 결과나 상품의 품질은 직접 확인하세요."
                        : "We compare this order’s JSON receipt with the network, hash, block, status, token, transfer count and base-unit amount. Check other responses and product quality separately."}
                </p>
            </details>
        </>
    );
}
