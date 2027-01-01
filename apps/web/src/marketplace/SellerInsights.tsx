import {MOCK_USDC} from "@mapae/shared";
import {ArrowUpRightIcon, ChevronLeftIcon, ChevronRightIcon, DownloadIcon, RefreshIcon} from "../brand/icons";
import {DetailsSummary} from "../components/DetailsSummary";
import {useQuery} from "@tanstack/react-query";
import {useState} from "react";
import {type Address} from "viem";
import {explorerTxUrl} from "../lib/config";
import {useLocale} from "../lib/locale";
import {units} from "./agent";
import {FieldEditor} from "./ApiInputs";
import {SaleCheck} from "./orders/OrderEvidence";
import {Redelivery} from "./orders/Redelivery";
import {marketRequest} from "./client";
import type {Mine} from "./contract";
import {ordersCsv, parseReport, type SalesReport} from "./report";

const dayMs = 86_400_000;
const amount = (n: number) => units(BigInt(n));
const date = (at: number) => new Date(at).toISOString().slice(0, 10);

function DailyBars({report, days}: {report: SalesReport; days: number}) {
    const ko = useLocale().locale === "ko";
    const values = new Map(report.daily.map((r) => [r.day, r]));
    const end = Math.floor(Date.now() / dayMs);
    const start = end - days + 1;
    const max = Math.max(1, ...report.daily.map((row) => row.amount));
    const [index, select] = useState(days - 1);
    const selected = values.get(start + index);
    const orders = selected?.orders ?? 0;
    const title = ko ? "날짜별 정산 금액" : "Daily settlements";
    const label = `${date((start + index) * dayMs)} UTC · ${amount(selected?.amount ?? 0)} ${MOCK_USDC.symbol} · ${orders}${ko ? "건" : orders === 1 ? " order" : " orders"}`;
    return (
        <figure className="mk-revenue">
            <figcaption>
                <div>
                    <strong>{title}</strong>
                    <span aria-live="polite">{label}</span>
                </div>
                <button type="button" aria-label={ko ? "전날" : "Previous day"} disabled={index === 0} onClick={() => select(index - 1)}>
                    <ChevronLeftIcon size={17} aria-hidden="true" />
                </button>
                <button type="button" aria-label={ko ? "다음 날" : "Next day"} disabled={index === days - 1} onClick={() => select(index + 1)}>
                    <ChevronRightIcon size={17} aria-hidden="true" />
                </button>
            </figcaption>
            <div className="mk-daily-bars" data-days={days}>
                {Array.from({length: days}, (_, i) => {
                    const height = (100 * (values.get(start + i)?.amount ?? 0)) / max;
                    return (
                        <span key={i} aria-hidden="true" data-selected={index === i}>
                            <svg viewBox="0 0 10 100" preserveAspectRatio="none">
                                <rect x="0" y={100 - height} width="10" height={height} rx="1" fill="currentColor" />
                            </svg>
                        </span>
                    );
                })}
                <input
                    type="range"
                    min={0}
                    max={days - 1}
                    value={index}
                    aria-label={title}
                    aria-valuetext={label}
                    onChange={(e) => select(e.currentTarget.valueAsNumber)}
                    onPointerMove={(e) => {
                        if (e.pointerType !== "mouse" || e.buttons) return;
                        const {left, width} = e.currentTarget.getBoundingClientRect();
                        select(Math.max(0, Math.min(days - 1, Math.floor(((e.clientX - left) / width) * days))));
                    }}
                />
            </div>
            <small>
                {date(start * dayMs)}
                <span>{date(end * dayMs)}</span>
            </small>
        </figure>
    );
}

export function SellerInsights({owner, mine, wallet}: {owner: Address; mine: Mine; wallet: boolean}) {
    const ko = useLocale().locale === "ko";
    const [days, period] = useState(30);
    const [slug, shop] = useState("");
    const [sent, setSent] = useState("");
    const query = useQuery({
        queryKey: ["seller-report", owner, days, slug, mine.shops.map((v) => v.slug)],
        queryFn: async () => parseReport(await marketRequest("/report", {method: "POST", owner, body: {days, slug}})),
        retry: false,
        gcTime: 0,
        refetchOnWindowFocus: false,
    });
    const r = query.data;
    const names = new Map(mine.shops.flatMap((s) => s.items.map((i) => [s.slug + "/" + i.key, i.name] as const)));
    return (
        <section className="mk-report">
            <div className="mk-line">
                <h2 className="mkt-panel-title">{ko ? "판매 분석" : "Sales analytics"}</h2>
                <button
                    className="mk-refresh"
                    type="button"
                    disabled={query.isFetching}
                    onClick={() => void query.refetch()}
                    aria-label={ko ? "분석 새로고침" : "Refresh report"}
                >
                    <RefreshIcon size={16} />
                </button>
            </div>
            <div className="mk-buttons">
                <select aria-label={ko ? "분석 상점" : "Shop"} value={slug} onChange={(e) => {setSent("");shop(e.target.value);}}>
                    <option value="">{ko ? "모든 상점" : "All shops"}</option>
                    {mine.shops.map((s) => (
                        <option key={s.slug} value={s.slug}>
                            {s.name}
                        </option>
                    ))}
                </select>
                {[7, 30, 90].map((d) => (
                    <button key={d} type="button" aria-pressed={days === d} className="mkt-text-button" onClick={() => period(d)}>
                        {d}
                        {ko ? "일" : "d"}
                    </button>
                ))}
            </div>
            {query.isError && (
                <p className="mkt-error" role="alert">
                    {ko ? "통계를 불러오지 못했어요. 다시 로그인하거나 새로고침하세요." : "Cannot load sales. Sign in again or retry."}
                </p>
            )}
            {query.isPending && <p role="status">{ko ? "정산 내역을 확인하는 중…" : "Reading sales…"}</p>}
            {r && (
                <>
                    {sent && <p role="status">{ko ? "주문 결과를 보냈습니다." : "Result sent."} {sent}</p>}
                    {r.requests.length > 0 && <section className="mk-redeliver">
                        <h3>{ko ? "재전달 요청" : "Redelivery requests"} · {r.requests.length}</h3>
                        {wallet ? <>
                            <p>{ko ? "기간과 관계없이 먼저 요청한 주문부터 최대 100건을 표시합니다." : "Up to 100 open requests, oldest first, across all dates."}</p>
                            {r.requests.map(row => <Redelivery key={row.tx + row.revision} owner={owner} request={row}
                                name={names.get(row.slug + "/" + row.key) ?? row.key}
                                onSent={() => {setSent(row.tx.slice(0, 10) + "…" + row.tx.slice(-8));void query.refetch();}}/>)}
                        </> : <p>{ko ? "판매자 지갑으로 로그인하면 답변할 수 있습니다." : "Sign in with the seller wallet to reply."}</p>}
                    </section>}
                    <dl className="mk-stats">
                        <div>
                            <dt>{ko ? "정산 금액" : "Settled"}</dt>
                            <dd>
                                {amount(r.amount)} <small>{MOCK_USDC.symbol}</small>
                            </dd>
                        </div>
                        <div>
                            <dt>{ko ? "정산 주문" : "Settled orders"}</dt>
                            <dd>{r.orders}</dd>
                        </div>
                        <div>
                            <dt>{ko ? "응답 성공 / 유료 호출" : "HTTP success / calls"}</dt>
                            <dd>
                                {r.delivered} / {r.calls}
                            </dd>
                        </div>
                        <div>
                            <dt>{ko ? "재구매 / 구매 계정" : "Repeat / buyers"}</dt>
                            <dd>
                                {r.repeat} / {r.buyers}
                            </dd>
                        </div>
                    </dl>
                    {r.orders > 0 && <DailyBars key={slug + days} report={r} days={days} />}
                    <p className="mkt-quiet">
                        {ko
                            ? "집계를 시작한 뒤 마켓과 예약 작업에서 결제를 서명한 요청 중 응답을 받았거나 정산이 확인된 것만 포함합니다. 선택한 기간에 두 건 이상 정산된 결제 계정은 재구매로 집계합니다."
                            : "Includes signed web market and scheduled requests since tracking began, once they are delivered or settled. Repeat buyers have two or more settled orders in this period."}
                    </p>
                    {r.items.length > 0 && (
                        <details>
                            <DetailsSummary>{ko ? "상품별 실적" : "Performance by item"}</DetailsSummary>
                            {r.items.map((i) => (
                                <div key={i.slug + i.item} className="mk-report-row">
                                    <span>
                                        {names.get(i.slug + "/" + i.item) ?? i.item}
                                        <small>{i.slug}</small>
                                    </span>
                                    <span>
                                        {i.orders} / {i.calls} {ko ? "정산 / 호출" : "settled / calls"}
                                    </span>
                                    <b>
                                        {amount(i.amount)} {MOCK_USDC.symbol}
                                    </b>
                                </div>
                            ))}
                        </details>
                    )}
                    {r.recent.length > 0 && (
                        <details>
                            <DetailsSummary>{ko ? "최근 주문 · 최대 100건" : "Latest orders · up to 100"}</DetailsSummary>
                            <a
                                className="mkt-text-button"
                                download="mapae-orders.csv"
                                href={"data:text/csv;charset=utf-8," + encodeURIComponent(ordersCsv(r))}
                            >
                                <DownloadIcon size={14} /> CSV
                            </a>
                            {r.recent.map((o, i) => (
                                <div key={o.tx ?? i} className="mk-report-row">
                                    <span>
                                        {names.get(o.slug + "/" + o.item) ?? o.item}
                                        <small>
                                            {new Date(o.created).toISOString().slice(0, 16).replace("T", " ")} UTC ·{" "}
                                            {o.http ? "HTTP " + o.http : o.delivered ? (ko ? "응답 성공" : "HTTP success") : ko ? "응답 미확인" : "No response recorded"}
                                        </small>
                                        {o.tx && <small>{o.received !== null ? (ko ? "수령 확인" : "Receipt acknowledged")
                                            : o.requested !== null ? (ko ? "재전달 요청" : "Redelivery requested")
                                            : o.replied !== null ? (ko ? "재전달 완료 · 수령 미확인" : "Resent · not acknowledged")
                                            : (ko ? "수령 미확인" : "Not acknowledged")}</small>}
                                    </span>
                                    <b>
                                        {amount(o.price)} {MOCK_USDC.symbol}
                                    </b>
                                    {o.tx ? (
                                        <a target="_blank" rel="noopener noreferrer" href={explorerTxUrl(o.tx as `0x${string}`)}>
                                            {ko ? "트랜잭션" : "Transaction"} <ArrowUpRightIcon size={15} aria-hidden="true" />
                                        </a>
                                    ) : (
                                        <small>{ko ? "정산 미확인" : "Unconfirmed"}</small>
                                    )}
                                    {o.tx && <SaleCheck tx={o.tx} owner={owner}/>}
                                </div>
                            ))}
                        </details>
                    )}
                    {wallet &&
                        mine.shops
                            .filter((s) => s.kind === "external" && s.status !== "suspended" && (!slug || s.slug === slug))
                            .map((s) => (
                                <section key={s.slug} className="mk-endpoints">
                                    <h3>{s.name} · API</h3>
                                    {s.items
                                        .filter((i) => i.state !== "suspended")
                                        .map((item) => (
                                            <div key={item.key + "/" + item.url}>
                                                <code>{item.url}</code>
                                                <FieldEditor
                                                    initial={r.inputs.find(row => row.slug === s.slug && row.item === item.key && row.url === item.url)}
                                                    save={async (fields, terms) => {
                                                        await marketRequest("/report", {
                                                            owner,
                                                            method: "PUT",
                                                            body: {slug: s.slug, key: item.key, url: item.url, fields, ...terms},
                                                        });
                                                        await query.refetch();
                                                    }}
                                                />
                                            </div>
                                        ))}
                                </section>
                            ))}
                </>
            )}
        </section>
    );
}
