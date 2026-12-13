import {MOCK_USDC} from "@mapae/shared";
import {Download, RefreshCw} from "lucide-react";
import {useQuery} from "@tanstack/react-query";
import {useState} from "react";
import {type Address} from "viem";
import {explorerTxUrl} from "../lib/config";
import {useLocale} from "../lib/locale";
import {units} from "./agent";
import {FieldEditor} from "./ApiInputs";
import {marketRequest} from "./client";
import type {Mine} from "./contract";
import {ordersCsv, parseReport, type SalesReport} from "./report";

const dayMs = 86_400_000;
const amount = (n: number) => units(BigInt(n));
const date = (at: number) => new Date(at).toISOString().slice(0, 10);

function DailyBars({report, days}: {report: SalesReport; days: number}) {
    const ko = useLocale().locale === "ko";
    const values = new Map(report.daily.map((r) => [r.day, r]));
    const end = Math.floor(Date.now() / dayMs),
        max = Math.max(1, ...report.daily.map((row) => row.amount));
    const [day, select] = useState<number>();
    const label = (d: number) =>
        `${date(d * dayMs)} UTC · ${amount(values.get(d)?.amount ?? 0)} ${MOCK_USDC.symbol} · ${values.get(d)?.orders ?? 0} ${ko ? "건" : "orders"}`;
    return (
        <figure className="mk-revenue">
            <figcaption>{day === undefined ? (ko ? "날짜별 정산 금액 · UTC" : "Daily settlements · UTC") : label(day)}</figcaption>
            <div>
                {Array.from({length: days}, (_, index) => {
                    const d = end + index + 1 - days;
                    const total = values.get(d)?.amount ?? 0;
                    return (
                        <button
                            key={d}
                            type="button"
                            aria-label={label(d)}
                            title={label(d)}
                            onMouseEnter={() => select(d)}
                            onFocus={() => select(d)}
                            onClick={() => select(d)}
                            aria-pressed={day === d}
                        >
                            <svg viewBox="0 0 10 100" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true">
                                <rect x="0" y={100 - (100 * total) / max} width="10" height={(100 * total) / max} rx="1" fill="currentColor" />
                            </svg>
                        </button>
                    );
                })}
            </div>
            <small>
                {date((end + 1 - days) * dayMs)}
                <span>{date(end * dayMs)}</span>
            </small>
        </figure>
    );
}

export function SellerInsights({owner, mine, wallet}: {owner: Address; mine: Mine; wallet: boolean}) {
    const ko = useLocale().locale === "ko";
    const [days, period] = useState(30);
    const [slug, shop] = useState("");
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
                    <RefreshCw size={16} />
                </button>
            </div>
            <div className="mk-buttons">
                <select aria-label={ko ? "분석 상점" : "Shop"} value={slug} onChange={(e) => shop(e.target.value)}>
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
                            <dt>{ko ? "응답 성공 / 유료 호출" : "Delivered / calls"}</dt>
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
                            ? "집계 시작 이후 웹 마켓과 예약 작업의 서명된 요청만 포함합니다. 같은 결제 계정이 기간 중 2회 이상 정산되면 재구매로 집계해요."
                            : "Includes signed web market and scheduled requests since tracking began. Repeat buyers have two or more settled orders in this period."}
                    </p>
                    {r.items.length > 0 && (
                        <details>
                            <summary>{ko ? "상품별 실적" : "Performance by item"}</summary>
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
                            <summary>{ko ? "최근 주문 · 최대 100건" : "Latest orders · up to 100"}</summary>
                            <a
                                className="mkt-text-button"
                                download="mapae-orders.csv"
                                href={"data:text/csv;charset=utf-8," + encodeURIComponent(ordersCsv(r))}
                            >
                                <Download size={14} /> CSV
                            </a>
                            {r.recent.map((o, i) => (
                                <div key={i} className="mk-report-row">
                                    <span>
                                        {names.get(o.slug + "/" + o.item) ?? o.item}
                                        <small>
                                            {new Date(o.created).toISOString().slice(0, 16).replace("T", " ")} UTC ·{" "}
                                            {o.delivered ? (ko ? "응답 성공" : "Delivered") : ko ? "응답 미확인" : "Unconfirmed delivery"}
                                        </small>
                                    </span>
                                    <b>
                                        {amount(o.price)} {MOCK_USDC.symbol}
                                    </b>
                                    {o.tx ? (
                                        <a target="_blank" rel="noopener noreferrer" href={explorerTxUrl(o.tx as `0x${string}`)}>
                                            {ko ? "정산 확인 ↗" : "Settled ↗"}
                                        </a>
                                    ) : (
                                        <small>{ko ? "정산 미확인" : "Unconfirmed"}</small>
                                    )}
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
                                            <div key={item.key}>
                                                <code>{item.url}</code>
                                                <FieldEditor
                                                    initial={
                                                        r.inputs.find(
                                                            (row) => row.slug === s.slug && row.item === item.key && row.url === item.url,
                                                        )?.fields ?? []
                                                    }
                                                    save={async (fields) => {
                                                        await marketRequest("/report", {
                                                            owner,
                                                            method: "PUT",
                                                            body: {slug: s.slug, key: item.key, url: item.url, fields},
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
