import {MOCK_USDC} from "@mapae/shared";
import {formatListingPrice} from "@mapae/shared/marketplace";
import {useQuery} from "@tanstack/react-query";
import {ArrowRightIcon, ArrowUpRightIcon, RefreshIcon} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import {useState} from "react";
import {isHash, type Address, type Hex} from "viem";
import {explorerTxUrl} from "../../lib/config";
import {useLocale} from "../../lib/locale";
import {Account} from "../Account";
import {marketRequest, MarketError} from "../client";
import {record} from "../checkout";
import {parsePage} from "./model";
import {OrderToggle, ResultPanel} from "./ResultPanel";

function Lookup({owner, refresh}: {owner: Address; refresh: () => void}) {
    const ko = useLocale().locale === "ko";
    const [value, setValue] = useState("");
    const [busy, setBusy] = useState(false);
    const [found, setFound] = useState<Hex>();
    const [failure, setFailure] = useState("");
    async function find() {
        if (busy || !isHash(value)) return;
        setBusy(true);
        setFailure("");
        setFound(undefined);
        try {
            const data = await marketRequest("/orders", {owner, method: "POST", body: {action: "locate", tx: value}, timeout: 45_000});
            if (!record(data) || typeof data.tx !== "string" || !isHash(data.tx) || data.tx.toLowerCase() !== value.toLowerCase())
                throw new Error("invalid_order");
            setFound(data.tx);
            refresh();
        } catch (e) {
            setFailure(
                e instanceof MarketError && e.code === "not_found"
                    ? ko
                        ? "이 계정에 일치하는 마켓 주문이 없습니다."
                        : "No matching market order for this account."
                    : ko
                      ? "정산을 확인하지 못했습니다. 다시 결제하지 말고 잠시 후 확인해 주세요."
                      : "Settlement is not confirmed. Check again later without paying again.",
            );
        } finally {
            setBusy(false);
        }
    }
    return (
        <details
            className="mk-delivery mk-order-search"
            onToggle={(e) => {
                if (!e.currentTarget.open) setFound(undefined);
            }}
        >
            <DetailsSummary>{ko ? "트랜잭션 해시로 주문 찾기" : "Find by transaction hash"}</DetailsSummary>
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    void find();
                }}
            >
                <input
                    aria-label={ko ? "GIWA 트랜잭션 해시" : "GIWA transaction hash"}
                    placeholder="0x…"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={busy}
                    maxLength={66}
                    value={value}
                    aria-invalid={!!value && !isHash(value)}
                    onChange={(e) => {
                        setValue(e.target.value.trim());
                        setFound(undefined);
                        setFailure("");
                    }}
                />
                <button className="mapae-action mapae-action-secondary" disabled={busy || !isHash(value)} type="submit">
                    {busy ? (ko ? "확인 중…" : "Checking…") : ko ? "주문 찾기" : "Find order"}
                </button>
            </form>
            {value && !isHash(value) && (
                <p className="mkt-quiet">
                    {ko ? "0x로 시작하는 66자리 해시를 입력하세요." : "Enter a 66-character hash starting with 0x."}
                </p>
            )}
            {failure && (
                <p className="mkt-error" role="alert">
                    {failure}
                </p>
            )}
            {found && <ResultPanel key={found} tx={found} owner={owner} />}
        </details>
    );
}

function History({owner}: {owner: Address}) {
    const ko = useLocale().locale === "ko";
    const [page, setPage] = useState(0);
    const [checking, setChecking] = useState(false);
    const [notice, setNotice] = useState("");
    const query = useQuery({
        queryKey: ["buyer-orders", owner, page],
        retry: false,
        gcTime: 0,
        queryFn: async () => parsePage(await marketRequest("/orders", {owner, method: "POST", body: {action: "list", page}})),
    });
    async function reconcile() {
        if (checking) return;
        setChecking(true);
        setNotice("");
        try {
            const data = await marketRequest("/orders", {owner, method: "POST", body: {action: "reconcile"}, timeout: 60_000});
            if (!record(data) || typeof data.found !== "number" || !Number.isInteger(data.found) || data.found < 0 || data.found > 3)
                throw new Error("invalid_count");
            await query.refetch();
            setNotice(
                data.found
                    ? ko
                        ? "정산을 확인한 주문 " + data.found + "건을 찾았습니다."
                        : "Settled orders found · " + data.found
                    : ko
                      ? "새로 확인된 주문이 없습니다. 다시 결제하지 말고 잠시 후 확인해 주세요."
                      : "No new confirmation yet. Check again later without paying again.",
            );
        } catch {
            setNotice(ko ? "정산을 조회하지 못했습니다. 잠시 후 다시 확인해 주세요." : "Unable to verify settlement. Check again later.");
        } finally {
            setChecking(false);
        }
    }
    return (
        <>
            <div className="mk-line mk-orders-note">
                <p>
                    {ko
                        ? "정산 기록이 있는 즉시 구매와 예약 주문입니다. 결과는 본인만 열 수 있습니다."
                        : "Settled purchases and scheduled orders. Only you can open your results."}
                </p>
                <button className="mk-refresh" type="button" disabled={query.isFetching} onClick={() => void query.refetch()}>
                    <RefreshIcon size={15} />
                    {ko ? "새로고침" : "Refresh"}
                </button>
            </div>
            {query.data?.pending && !query.isError && (
                <div className="mk-pending-orders">
                    <span>
                        {ko
                            ? "판매자가 보낸 결제 기록 중 정산 확인이 필요한 건이 있습니다."
                            : "Some submitted orders still need settlement verification."}
                    </span>
                    <button
                        className="mapae-action mapae-action-secondary mapae-action-small"
                        type="button"
                        disabled={checking || query.isFetching}
                        onClick={() => void reconcile()}
                    >
                        {checking ? (ko ? "확인 중…" : "Checking…") : ko ? "정산 다시 확인" : "Check settlement"}
                    </button>
                </div>
            )}
            {notice && page === 0 && (
                <p role="status" className="mkt-quiet">
                    {notice}
                </p>
            )}
            <Lookup owner={owner} refresh={() => void query.refetch()} />
            {query.isPending && <p role="status">{ko ? "주문을 찾고 있습니다." : "Loading orders…"}</p>}
            {query.isError && (
                <p role="alert" className="mkt-error">
                    {ko ? "주문을 불러오지 못했습니다. 로그인 상태를 확인해 주세요." : "Check your sign-in and refresh the list."}
                </p>
            )}
            {query.data &&
                !query.isError &&
                (query.data.orders.length ? (
                    <ol className="mk-orders-list">
                        {query.data.orders.map((row) => (
                            <li key={row.tx}>
                                <div className="mk-line">
                                    <strong>
                                        <bdi>{row.shop || row.slug}</bdi> · <bdi>{row.name || row.key}</bdi>
                                    </strong>
                                    <b>
                                        {formatListingPrice(BigInt(row.price))} {MOCK_USDC.symbol}
                                    </b>
                                </div>
                                <div className="mk-line">
                                    <span>
                                        {row.source === "task" ? (ko ? "예약" : "Scheduled") : ko ? "즉시 구매" : "One-time"} ·{" "}
                                        {new Date(row.created).toLocaleString(ko ? "ko-KR" : "en-GB", {
                                            dateStyle: "medium",
                                            timeStyle: "short",
                                        })}
                                    </span>
                                    <a className="mkt-text-button" target="_blank" rel="noopener noreferrer" href={explorerTxUrl(row.tx)}>
                                        {ko ? "트랜잭션" : "Transaction"} <ArrowUpRightIcon size={14} />
                                    </a>
                                </div>
                                {row.progress !== "open" && (
                                    <span className="mk-order-progress" data-state={row.progress}>
                                        {row.progress === "received"
                                            ? ko
                                                ? "수령 확인"
                                                : "Receipt acknowledged"
                                            : row.progress === "requested"
                                              ? ko
                                                  ? "재전달 요청 중"
                                                  : "Redelivery requested"
                                              : ko
                                                ? "판매자 답변 도착"
                                                : "Seller replied"}
                                    </span>
                                )}
                                <OrderToggle owner={owner} tx={row.tx} />
                            </li>
                        ))}
                    </ol>
                ) : (
                    <p className="mk-notice">
                        {ko
                            ? "이 페이지에 확인된 주문이 없습니다. 정산 중인 구매는 마켓의 최근 결제에서 확인해 주세요."
                            : "No settled orders on this page. Check pending payments in Market."}
                    </p>
                ))}
            {(page > 0 || query.data?.more) && (
                <div className="mk-buttons">
                    <button type="button" className="mapae-action mapae-action-secondary" disabled={!page} onClick={() => setPage(page - 1)}>
                        {ko ? "이전" : "Previous"}
                    </button>
                    <span>{page + 1}</span>
                    <button
                        type="button"
                        className="mapae-action mapae-action-secondary"
                        disabled={!query.data?.more}
                        onClick={() => setPage(page + 1)}
                    >
                        {ko ? "다음" : "Next"}
                    </button>
                </div>
            )}
        </>
    );
}

export function OrdersPage() {
    const ko = useLocale().locale === "ko";
    return (
        <section className="mk-space mk-orders">
            <header className="mk-space-head">
                <h1>{ko ? "내 주문" : "My orders"}</h1>
                <a className="mk-head-link" href="#tasks">
                    {ko ? "작업 관리" : "Manage tasks"}
                    <ArrowRightIcon size={15} aria-hidden="true" />
                </a>
            </header>
            <Account
                illustration="ticket"
                guestIntro={
                    <div>
                        <h2 className="mkt-panel-title">{ko ? "주문 내역과 결제 결과" : "Receipts and order results"}</h2>
                        <p className="mkt-quiet">{ko
                            ? "구매에 쓴 계정으로 로그인하세요. 결제가 끝난 주문은 다시 결제하지 않고 저장된 결과를 확인할 수 있습니다."
                            : "Sign in with the account you used to buy. Open saved results for paid orders without paying again."}</p>
                    </div>
                }
            >
                {(account) => <History key={account.owner} owner={account.owner} />}
            </Account>
        </section>
    );
}
