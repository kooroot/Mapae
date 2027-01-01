import {useQueries} from "@tanstack/react-query";
import {AddIcon, ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, CloseIcon} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import {useLayoutEffect, useRef, useState} from "react";
import {MOCK_USDC, toTokenAmount} from "@mapae/shared";
import {explorerAddressUrl} from "../../lib/config";
import {useLocale} from "../../lib/locale";
import {Account} from "../Account";
import {Terms} from "../orders/OrderEvidence";
import {BuyerInputs} from "../ApiInputs";
import {useCatalog} from "../Catalog";
import {parseBudget, units, type Product} from "../agent";
import {readQuote} from "../checkout";
import {parseValues, withValues, type Values} from "../inputs";
import {parseWatch} from "./condition";
import type {Draft} from "./draft";
import {ACTIONS, ends, inHorizon, INTERVALS, MAX_ITEMS, MAX_PAYMENTS, parsePlan, type Plan, type Action} from "./plan";
import {ProductPicker} from "./ProductPicker";
import {TaskSchedule, times} from "./TaskSchedule";
import {TaskSign} from "./TaskSign";

const ref = (p: Product) => p.shop.slug + "/" + p.item.key;
const modes = {
    ko: {
        collect: "결과 모으기",
        summarize: "결과 모아 요약",
        translate: "결과 모아 번역",
        actions: "할 일 정리",
        email: "이메일 초안 작성",
        extract: "주요 정보 추출",
    },
    en: {
        collect: "Collect results",
        summarize: "Combine and summarize",
        translate: "Combine and translate",
        actions: "List action items",
        email: "Draft an email",
        extract: "Extract facts",
    },
};
export function timeLabel(ts: number, ko: boolean) {
    return new Date(ts).toLocaleString(ko ? "ko-KR" : "en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
    });
}

type Props = {draft?: Draft; remember: (draft?: Draft) => void; saved: (id: string) => void; setBusy: (busy: boolean) => void};
export function TaskEditor({draft, remember, saved, setBusy}: Props) {
    const {locale} = useLocale(),
        ko = locale === "ko";
    const row = (product: Product) => ({product, id: crypto.randomUUID(), values: {} as Values});
    const [rows, edit] = useState(() => draft?.products.map(row) ?? []);
    const products = rows.map((r) => r.product);
    const [resumed] = useState(() => !!draft?.editing);
    const [name, setName] = useState(draft?.editing?.name ?? "");
    const [budget, setBudget] = useState(draft?.budget ?? "1.00");
    const [schedule, setSchedule] = useState({
        every: draft?.every ?? 0,
        runs: String(draft?.runs ?? 1),
        when: draft?.when,
        keep: draft?.editing?.keep ?? "0",
        gas: draft?.editing?.gas ?? "100",
    });
    const {every, runs, when, keep, gas} = schedule;
    const [action, setAction] = useState<Action>(draft?.action ?? "collect");
    const [watch, setWatch] = useState(draft?.editing?.watch ?? false);
    const [path, setPath] = useState(draft?.editing?.watch ? "" : "price"),
        [initial, setInitial] = useState("");
    useLayoutEffect(() => {
        if (!rows.length && !name && budget === "1.00" && !every && when === undefined && gas === "100" && keep === "0" && !watch) {
            remember();
            return;
        }
        remember({
            products: rows.map(row => row.product), budget, every, runs, action, when,
            editing: {name, keep, gas, watch},
        });
    }, [rows, name, budget, every, runs, when, keep, gas, action, watch, remember]);
    const [plan, review] = useState<Plan>();
    const [error, warn] = useState("");
    const [signing, active] = useState(false);
    const catalog = useCatalog(!plan);
    const unique = [...new Map(products.map((p) => [ref(p), p])).values()];
    const reads = useQueries({
        queries: unique.map((product) => ({
            queryKey: ["task-quote", product],
            queryFn: ({signal}: {signal: AbortSignal}) => readQuote(product, signal),
            retry: false,
            staleTime: 30_000,
            gcTime: 0,
            refetchOnWindowFocus: false,
            enabled: !plan,
        })),
    });
    const quotes = products.map((p) => reads[unique.findIndex((item) => ref(item) === ref(p))]!);
    const inputs = rows.map(({values}, index) => parseValues(quotes[index]?.data?.listing.fields ?? [], values));
    const duplicates = rows.some(
        ({product}, i) =>
            inputs[i] &&
            rows.some(
                (r, j) => j < i && ref(product) === ref(r.product) && JSON.stringify(inputs[i]) === JSON.stringify(inputs[j]),
            ),
    );
    const amount = parseBudget(budget);
    const limit = Math.floor(MAX_PAYMENTS / Math.max(1, products.length));
    const count = Number(runs);
    const each = products.reduce((sum, p) => sum + toTokenAmount(p.item.price), 0n);
    const max = each * BigInt(Number.isSafeInteger(count) && count > 0 && count <= MAX_PAYMENTS ? count : 0);
    const validRuns = Number.isInteger(count) && (every === 0 ? count === 1 : count >= 2) && count <= limit;
    const enough = amount !== null && amount > 0n && max <= amount;
    const invalidConditions =
        parseBudget(keep) === null || !Number.isInteger(Number(gas)) || Number(gas) < 1 || Number(gas) > 100;
    const available = catalog.products.filter((p) => !products.some((pick) => ref(pick) === ref(p)));
    const external = products.some((p) => p.shop.kind === "external");
    const canWatch = products.length >= 2 && products[0]?.shop.kind === "external";
    const watchValid = !watch || (canWatch && !!parseWatch({path, initial}));
    const mode = external ? action : "collect";
    const autoName = products
        .map((p) => p.item.name)
        .join(" + ")
        .slice(0, 60);
    const focusAt = useRef<number | null>(null);
    useLayoutEffect(() => {
        if (focusAt.current === null) return;
        const selected = rows[Math.min(focusAt.current, rows.length - 1)];
        focusAt.current = null;
        const target = selected
            ? document.getElementById(selected.id)
            : document.querySelector<HTMLElement>(".mk-add-item :is(input,button)");
        target?.focus();
    }, [rows]);
    function changeProducts(next: typeof rows, index: number) {
        focusAt.current = index;
        edit(next);
    }
    function addProduct(product: Product) {
        changeProducts([...rows, row(product)], rows.length);
    }
    function preview() {
        const now = Date.now();
        const next = parsePlan({
            id: crypto.randomUUID(),
            name: name.trim() || autoName,
            locale,
            budget,
            keep,
            maxGas: Number(gas),
            action: mode,
            start: when === undefined ? Math.floor(now / 1000) * 1000 : Date.parse(when),
            every,
            runs: count,
            watch: watch ? {path, initial} : undefined,
            facilitators: quotes[0]?.data?.facilitators,
            items: rows.map((r, i) => ({listing: quotes[i]?.data?.listing, values: r.values})),
        });
        if (
            quotes.some(
                (q) =>
                    q.isError || q.isFetching || !q.data || q.data.facilitators.join() !== quotes[0]?.data?.facilitators.join(),
            )
        ) {
            warn(
                ko
                    ? "상품을 확인하지 못했어요. 새로고침하고 다시 시도하세요."
                    : "Couldn’t verify the products. Refresh and try again.",
            );
            return;
        }
        if (!next || !inHorizon(next, now) || (when && next.start < now)) {
            warn(
                ko
                    ? "작업 이름, 입력값, 예산, 날짜를 확인하세요. 마지막 실행은 90일 이내여야 해요."
                    : "Check the name, inputs, budget and time. All runs must finish within 90 days.",
            );
            return;
        }
        warn("");
        review(next);
        window.scrollTo({top: 0});
    }
    if (plan)
        return (
            <div className="mk-work-grid">
                <section className="mk-paper">
                    <h2>{ko ? "승인 내용 확인" : "Review permissions"}</h2>
                    <p className="mkt-quiet">
                        {ko
                            ? "GIWA 테스트넷에서 상품마다 한 번씩 서명합니다. 모두 승인하면 브라우저를 닫아도 예약한 시간에 실행됩니다."
                            : "Sign once per product on the GIWA testnet. After all approvals, the task runs on schedule even with your browser closed."}
                    </p>
                    {plan.items.map(({listing, values}, i) => (
                        <div className="mk-task-line" key={i}>
                            <strong>
                                {i + 1}. {listing.name} · {listing.price} × {count} {MOCK_USDC.symbol}
                            </strong>
                            <p>
                                {listing.shop} · <code>{withValues(listing.url, values)}</code>
                            </p>
                            <Terms terms={listing}/>
                            <span>{ko ? "수취 주소" : "Recipient"} </span>
                            <a
                                className="mk-address"
                                target="_blank"
                                rel="noopener noreferrer"
                                href={explorerAddressUrl(listing.payTo)}
                            >
                                {listing.payTo}
                            </a>
                        </div>
                    ))}
                    <p className="mk-warning">
                        {ko
                            ? "각 결제는 따로 정산됩니다. 뒤의 상품이 실패해도 앞서 정산된 금액은 그대로입니다. 승인한 가격이나 판매자가 바뀌면 구매를 중단합니다."
                            : "Each purchase settles separately. Earlier charges stand if a later step fails. A change in seller or price stops the purchase."}
                    </p>
                    <p className="mkt-quiet">
                        {ko
                            ? "일회용 결제 권한과 결과를 암호화합니다. 사용·취소한 권한은 폐기합니다. 작업 기록과 결과는 만료 후 90일까지 보관합니다. 결과는 건당 64 KiB까지 ‘내 주문’에서 다시 볼 수 있습니다."
                            : "One-use approvals and results are encrypted. Used and cancelled approvals are discarded. Activity and results are retained for 90 days after expiry. View results of up to 64 KiB each in My orders."}
                    </p>
                    {plan.watch && (
                        <p className="mk-warning">
                            {ko
                                ? "첫 API는 매회 결제합니다. 아래 값이 바뀔 때만 다음 상품을 결제하고 결과 처리를 실행합니다. 비교할 값이 없으면 건너뜁니다."
                                : "The first API is paid on each run. Further purchases and processing require a change. Missing values skip these steps."}
                            <br />
                            <code>{plan.watch.path}</code> · {ko ? "첫 비교 기준" : "First reference"} {plan.watch.initial} ·{" "}
                            {ko ? "이후 직전 회차와 비교" : "Then compare with the previous run"}
                        </p>
                    )}
                    {plan.action !== "collect" && (
                        <p className="mk-warning">
                            {ko
                                ? "외부 API 응답의 앞부분을 합쳐 최대 1,800자까지 Cloudflare Workers AI에 보냅니다. AI 한도에 도달하면 원문만 제공됩니다."
                                : "Up to 1,800 characters from external API results will go to Cloudflare Workers AI. If the quota is reached, only the originals are available."}
                        </p>
                    )}
                    <button className="mkt-text-button" type="button" disabled={signing} onClick={() => review(undefined)}>
                        <ArrowLeftIcon size={16} aria-hidden="true" />{ko ? "작업 수정" : "Edit task"}
                    </button>
                </section>
                <aside className="mk-paper mk-summary">
                    <h2>{plan.name}</h2>
                    <dl className="mk-facts">
                        <div>
                            <dt>{ko ? "첫 실행" : "First run"}</dt>
                            <dd>{when ? timeLabel(plan.start, ko) : ko ? "승인 직후" : "After approval"}</dd>
                        </div>
                        <div>
                            <dt>{ko ? "일정" : "Schedule"}</dt>
                            <dd>
                                {times[locale][INTERVALS.findIndex((t) => t === every)]}
                                {count > 1 && (ko ? ` · 총 ${count}회` : ` · ${count} runs`)}
                            </dd>
                        </div>
                        <div>
                            <dt>{ko ? "수행 작업" : "Action"}</dt>
                            <dd>{modes[locale][plan.action]}</dd>
                        </div>
                        <div>
                            <dt>{ko ? "남겨둘 최소 잔액" : "Reserve"}</dt>
                            <dd>
                                {keep} {MOCK_USDC.symbol}
                            </dd>
                        </div>
                        <div>
                            <dt>{ko ? "블록 가스 사용률" : "Block gas usage"}</dt>
                            <dd>≤ {gas}%</dd>
                        </div>
                        <div>
                            <dt>{ko ? "권한 만료" : "Expires"}</dt>
                            <dd>{timeLabel(ends(plan), ko)}</dd>
                        </div>
                        <div>
                            <dt>{ko ? "총예산" : "Budget"}</dt>
                            <dd>
                                {budget} {MOCK_USDC.symbol}
                            </dd>
                        </div>
                        <div>
                            <dt>{ko ? "최대 결제액" : "Maximum spend"}</dt>
                            <dd>
                                {units(max)} {MOCK_USDC.symbol}
                            </dd>
                        </div>
                    </dl>
                    <Account
                        guestIntro={
                            <p className="mkt-quiet">
                                {ko
                                    ? "결제할 지갑으로 로그인하세요. 로그인 서명으로는 결제가 승인되지 않습니다."
                                    : "Sign in with the wallet you’ll use to pay. Signing in does not authorize payments."}
                            </p>
                        }
                    >
                        {(user) => (
                            <TaskSign
                                user={user}
                                plan={plan}
                                saved={saved}
                                setBusy={(busy) => {
                                    active(busy);
                                    setBusy(busy);
                                }}
                            />
                        )}
                    </Account>
                </aside>
            </div>
        );
    return (
        <div className="mk-work-grid">
            <form
                id="mk-task-form"
                className="mk-task-form mk-fields"
                onSubmit={(e) => {
                    e.preventDefault();
                    preview();
                }}
            >
                {resumed && (
                    <p className="mkt-quiet">{ko ? "이 탭에서 작성하던 작업입니다. 상품 가격을 다시 확인하세요."
                        : "Restored in this tab. Check product prices again."}
                        {(external || watch) && (ko ? " API 입력과 비교 조건은 다시 입력하세요." : " Re-enter API inputs and comparison values.")}
                    </p>
                )}
                <div className="mk-item-head">
                    <h2>{ko ? "구매할 상품" : "Products"}</h2>
                    <span>
                        {rows.length
                            ? ko
                                ? `${rows.length} / ${MAX_ITEMS}개 선택`
                                : `${rows.length} of ${MAX_ITEMS} selected`
                            : ko
                              ? `최대 ${MAX_ITEMS}개`
                              : `Up to ${MAX_ITEMS} items`}
                    </span>
                </div>
                {rows.map(({id, product, values}, index) => {
                    const quote = quotes[index]!,
                        fields = quote.data?.listing.fields ?? [];
                    return (
                        <div className="mk-task-item" id={id} key={id} tabIndex={-1} role="group" aria-label={product.item.name}>
                            <div className="mk-line">
                                <span className="mk-seq">{index + 1}</span>
                                <div>
                                    <b>{product.item.name}</b>
                                    <small>
                                        {product.shop.name} · {product.item.price} {MOCK_USDC.symbol}
                                    </small>
                                </div>
                                <button
                                    className="mk-close"
                                    type="button"
                                    aria-label={(ko ? "제거 " : "Remove ") + product.item.name}
                                    onClick={() => changeProducts(rows.filter((r) => r.id !== id), index)}
                                >
                                    <CloseIcon size={17} />
                                </button>
                            </div>
                            {quote.isPending && <small role="status">{ko ? "상품 확인 중…" : "Verifying…"}</small>}
                            {quote.isError && (
                                <button type="button" className="mk-retry" onClick={() => void quote.refetch()}>
                                    {ko ? "상품 다시 확인" : "Retry listing"}
                                </button>
                            )}
                            <BuyerInputs
                                fields={fields}
                                values={values}
                                change={(v) => edit(rows.map((r) => (r.id === id ? {...r, values: v} : r)))}
                            />
                            <div className="mk-buttons">
                                {index > 0 && (
                                    <button
                                        type="button"
                                        className="mkt-text-button"
                                        onClick={() => {
                                            const next = [...rows];
                                            next.splice(index - 1, 0, next.splice(index, 1)[0]!);
                                            changeProducts(next, index - 1);
                                        }}
                                    >
                                        <ArrowUpIcon size={14} />
                                        {ko ? "앞으로 이동" : "Move up"}
                                    </button>
                                )}
                                {fields.length > 0 && rows.length < MAX_ITEMS && (
                                    <button type="button" className="mkt-text-button" onClick={() => addProduct(product)}>
                                        <AddIcon size={14} />
                                        {ko ? "다른 입력으로 추가" : "Add with different inputs"}
                                    </button>
                                )}
                            </div>
                        </div>
                    );
                })}
                {products.length < MAX_ITEMS && (
                    <>
                        {!!available.length && <ProductPicker products={available} add={addProduct} />}
                        {catalog.loading && (
                            <p className="mkt-quiet" role="status">
                                {ko ? "상품 불러오는 중…" : "Loading products…"}
                            </p>
                        )}
                        {catalog.failed && (
                            <button type="button" className="mk-retry" onClick={catalog.retry}>
                                {ko ? "상품 다시 불러오기" : "Reload products"}
                            </button>
                        )}
                        {!catalog.loading && !catalog.failed && !products.length && !available.length && (
                            <p className="mkt-quiet" role="status">
                                {ko
                                    ? "현재 이 상점들에서 예약할 수 있는 상품이 없습니다."
                                    : "No products in these shops are available to schedule."}
                            </p>
                        )}
                        {catalog.more && (
                            <button
                                className="mkt-text-button"
                                type="button"
                                disabled={catalog.loading}
                                onClick={catalog.loadMore}
                            >
                                {ko ? "다른 상점 더 보기" : "Load more shops"}
                            </button>
                        )}
                    </>
                )}
                <label>
                    <span>
                        {ko ? "작업 이름" : "Task name"} <small>{ko ? "(선택)" : "(optional)"}</small>
                    </span>
                    <input
                        type="text"
                        autoComplete="off"
                        maxLength={60}
                        placeholder={autoName || (ko ? "비워 두면 상품명으로 저장됩니다" : "Uses the product name if left blank")}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                    />
                </label>
                {external && (
                    <label>
                        {ko ? "결과 처리" : "After purchase"}
                        <select value={mode} onChange={(e) => setAction(e.target.value as Action)}>
                            {ACTIONS.map((m) => (
                                <option key={m} value={m}>
                                    {modes[locale][m]}
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                <TaskSchedule value={schedule} change={setSchedule} limit={limit} />
                {(canWatch || watch) && (
                    <label>
                        {ko ? "두 번째 상품부터 결제할 조건" : "When to buy the remaining items"}
                        <select value={watch ? "changed" : "always"} onChange={(e) => setWatch(e.target.value === "changed")}>
                            <option value="always">{ko ? "매회 구매" : "Every run"}</option>
                            <option value="changed">
                                {ko ? "첫 API의 값이 바뀌었을 때만" : "Only when the first API’s value changes"}
                            </option>
                        </select>
                    </label>
                )}
                {watch && (
                    <>
                        <div className="mk-input-pair">
                            <label>
                                {ko ? "첫 API의 JSON 경로" : "JSON field in the first API"}
                                <input
                                    value={path}
                                    maxLength={64}
                                    placeholder="data.price"
                                    required
                                    onChange={(e) => setPath(e.target.value)}
                                />
                            </label>
                            <label>
                                {ko ? "첫 비교 기준값" : "Initial value"}
                                <input
                                    value={initial}
                                    maxLength={19}
                                    inputMode="decimal"
                                    placeholder="12.50"
                                    required
                                    onChange={(e) => setInitial(e.target.value)}
                                />
                            </label>
                        </div>
                        <p className="mkt-quiet">
                            {ko
                                ? "첫 API는 매번 결제합니다. 첫 회는 기준값과, 이후에는 직전 회차와 비교합니다. 값이 같거나 확인되지 않으면 나머지 결제와 AI 처리를 건너뜁니다."
                                : "The first API is paid each run. Compare against the initial value, then the previous run. Identical or unavailable values skip the remaining purchases and AI processing."}
                        </p>
                        {!canWatch && (
                            <p role="alert" className="mkt-error">
                                {ko
                                    ? "외부 API를 첫 번째에 놓고 다음 상품을 추가하세요."
                                    : "Start with an external API and add another item."}
                            </p>
                        )}
                        {canWatch && initial && !watchValid && (
                            <p role="alert" className="mkt-error">
                                {ko
                                    ? "예시처럼 필드명과 0 이상인 숫자를 입력하세요. data.price · 12.50"
                                    : "Use a field such as data.price and a nonnegative number such as 12.50."}
                            </p>
                        )}
                    </>
                )}
            </form>
            <aside className="mk-paper mk-summary mk-fields">
                <div>
                    <h2>
                        <label htmlFor="mk-total">{ko ? "총예산" : "Total budget"}</label>
                    </h2>
                    <p className="mkt-quiet">
                        {ko ? "모든 회차를 합친 결제 한도입니다." : "Your spending limit across all runs."}
                    </p>
                </div>
                <div className="mk-money">
                    <input
                        id="mk-total"
                        form="mk-task-form"
                        className="mk-total"
                        autoComplete="off"
                        inputMode="decimal"
                        value={budget}
                        onChange={(e) => setBudget(e.target.value)}
                        aria-invalid={!enough}
                        aria-describedby="mk-currency"
                        required
                    />
                    <span id="mk-currency">{MOCK_USDC.symbol}</span>
                </div>
                <div aria-live="polite">
                    {products.length ? (
                        <dl className="mk-facts">
                            <div>
                                <dt>{ko ? "회당 금액" : "Per run"}</dt>
                                <dd>
                                    {units(each)} {MOCK_USDC.symbol}
                                </dd>
                            </div>
                            <div>
                                <dt>{ko ? "결제 건수" : "Payments"}</dt>
                                <dd>
                                    {validRuns
                                        ? ko
                                            ? `${products.length}건 × ${count}회`
                                            : `${products.length} × ${count}`
                                        : "—"}
                                </dd>
                            </div>
                            {validRuns && enough && (
                                <div>
                                    <dt>{ko ? "남는 예산" : "Remaining budget"}</dt>
                                    <dd>
                                        {units(amount! - max)} {MOCK_USDC.symbol}
                                    </dd>
                                </div>
                            )}
                            <div>
                                <dt>{ko ? "최대 결제액" : "Maximum spend"}</dt>
                                <dd>{validRuns ? units(max) + " " + MOCK_USDC.symbol : "—"}</dd>
                            </div>
                        </dl>
                    ) : (
                        <p className="mk-empty-total">
                            {ko ? "상품을 고르면 결제액이 표시됩니다." : "Choose a product to see the cost here."}
                        </p>
                    )}
                </div>
                {duplicates && (
                    <p role="alert" className="mkt-error">
                        {ko
                            ? "같은 API를 여러 번 호출하려면 다른 입력값을 지정하세요."
                            : "Choose different inputs for each call to the same API."}
                    </p>
                )}
                {!validRuns && (
                    <p role="alert" className="mkt-error">
                        {ko ? `실행 횟수는 2회부터 ${limit}회까지입니다.` : `Choose between 2 and ${limit} runs.`}
                    </p>
                )}
                {invalidConditions && (
                    <p role="alert" className="mkt-error">
                        {ko
                            ? "실행 조건에서 최소 잔액과 가스 사용률(1~100%)을 확인하세요."
                            : "Check the reserve and gas limit (1–100%) under run conditions."}
                    </p>
                )}
                {!enough && (
                    <p role="alert" className="mkt-error">
                        {amount === null || amount === 0n
                            ? ko
                                ? "예산은 0보다 크고 10,000 미만이어야 합니다. 소수점 아래 여섯 자리까지 입력할 수 있습니다."
                                : "Enter a budget above 0 and below 10,000 with up to six decimal places."
                            : ko
                              ? `예산이 ${units(max - amount)} ${MOCK_USDC.symbol} 부족합니다. 예산, 상품 또는 횟수를 조정하세요.`
                              : `Over budget by ${units(max - amount)} ${MOCK_USDC.symbol}. Adjust your budget, products or runs.`}
                    </p>
                )}
                {error && (
                    <p className="mkt-error" role="alert">
                        {error}
                    </p>
                )}
                <button
                    className="mapae-action mapae-action-primary"
                    type="submit"
                    form="mk-task-form"
                    disabled={
                        !watchValid ||
                        !enough ||
                        !products.length ||
                        !max ||
                        !validRuns ||
                        invalidConditions ||
                        when === "" ||
                        duplicates ||
                        quotes.some((q, i) => !q.data || q.isError || q.isFetching || !inputs[i])
                    }
                >
                    {ko ? "승인 내용 검토" : "Review task"}
                    <ArrowRightIcon size={17} />
                </button>
                <p className="mk-review-note">
                    {ko
                        ? "GIWA 테스트넷 전용 · 검토 단계에서는 결제되지 않습니다."
                        : "GIWA testnet only. Reviewing does not authorize a payment."}
                </p>
                <details className="mk-run-help">
                    <DetailsSummary>
                        {ko ? "실행 시간과 중단 방법" : "Timing and cancellation"}
                    </DetailsSummary>
                    <p>
                        {ko
                            ? "예정 시각부터 15분 안에 실행하지 못한 회차는 건너뜁니다. 실행 내역에서 남은 예산을 보고 다음 결제를 중단할 수 있습니다."
                            : "Runs missed by more than 15 minutes are skipped. Check your remaining budget and stop future purchases in Activity."}
                    </p>
                </details>
            </aside>
        </div>
    );
}
