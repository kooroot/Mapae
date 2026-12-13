import {useQueries} from "@tanstack/react-query";
import {ArrowRight, ArrowUp, CircleCheck, Clock3, Plus, ShieldCheck, X} from "lucide-react";
import {useState} from "react";
import {MOCK_USDC, toTokenAmount} from "@mapae/shared";
import {explorerAddressUrl} from "../../lib/config";
import {useLocale} from "../../lib/locale";
import {Account} from "../Account";
import {BuyerInputs} from "../ApiInputs";
import {useCatalog} from "../Catalog";
import {parseBudget, units, type Product} from "../agent";
import {readQuote} from "../checkout";
import {parseValues, withValues, type Values} from "../inputs";
import {parseWatch} from "./condition";
import type {Draft} from "./draft";
import {ACTIONS, ends, inHorizon, INTERVALS, MAX_ITEMS, MAX_PAYMENTS, parsePlan, type Plan, type Action} from "./plan";
import {TaskSign} from "./TaskSign";

const ref = (p: Product) => p.shop.slug + "/" + p.item.key;
const times = {
    ko: ["한 번", "매시간", "매일", "매주"],
    en: ["Once", "Hourly", "Daily", "Weekly"],
};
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

type Props = {draft?: Draft; saved: (id: string) => void; setBusy: (busy: boolean) => void};
export function TaskEditor({draft, saved, setBusy}: Props) {
    const {locale} = useLocale(),
        ko = locale === "ko";
    const row = (product: Product) => ({product, id: crypto.randomUUID(), values: {} as Values});
    const [rows, edit] = useState(() => draft?.products.map(row) ?? []);
    const products = rows.map((r) => r.product);
    const [name, setName] = useState("");
    const [budget, setBudget] = useState(draft?.budget ?? "1.00");
    const [keep, setKeep] = useState("0"),
        [gas, setGas] = useState("100");
    const [every, setEvery] = useState(draft?.every ?? 0),
        [runs, setRuns] = useState(String(draft?.runs ?? 1));
    const [action, setAction] = useState<Action>(draft?.action ?? "collect");
    const [watch, setWatch] = useState(false);
    const [path, setPath] = useState("price"),
        [initial, setInitial] = useState("");
    const [when, setWhen] = useState(draft?.when ?? "");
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
            rows.some((r, j) => j < i && ref(product) === ref(r.product) && JSON.stringify(inputs[i]) === JSON.stringify(inputs[j])),
    );
    const amount = parseBudget(budget);
    const limit = Math.floor(MAX_PAYMENTS / Math.max(1, products.length));
    const count = Number(runs);
    const each = products.reduce((sum, p) => sum + toTokenAmount(p.item.price), 0n);
    const max = each * BigInt(Number.isSafeInteger(count) && count > 0 && count <= MAX_PAYMENTS ? count : 0);
    const enough = amount !== null && max <= amount;
    const available = catalog.products.filter((p) => !products.some((pick) => ref(pick) === ref(p)));
    const external = products.some((p) => p.shop.kind === "external");
    const canWatch = products.length >= 2 && products[0]?.shop.kind === "external";
    const watchValid = !watch || (canWatch && !!parseWatch({path, initial}));
    const mode = external ? action : "collect";
    const autoName = products
        .map((p) => p.item.name)
        .join(" + ")
        .slice(0, 60);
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
            start: when ? Date.parse(when) : Math.floor(now / 1000) * 1000,
            every,
            runs: count,
            watch: watch ? {path, initial} : undefined,
            facilitators: quotes[0]?.data?.facilitators,
            items: rows.map((r, i) => ({listing: quotes[i]?.data?.listing, values: r.values})),
        });
        if (quotes.some((q) => q.isError || q.isFetching || !q.data || q.data.facilitators.join() !== quotes[0]?.data?.facilitators.join())) {
            warn(ko ? "상품을 확인하지 못했어요. 새로고침하고 다시 시도하세요." : "Couldn’t verify the products. Refresh and try again.");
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
                            ? "상품별로 지갑 서명을 요청합니다. 모두 승인해야 등록되며 지정한 시간에 브라우저를 닫아도 실행됩니다."
                            : "Sign once per product. The task starts only after all approvals and can run with this browser closed."}
                    </p>
                    {plan.items.map(({listing, values}, i) => (
                        <div className="mk-task-line" key={i}>
                            <strong>
                                {i + 1}. {listing.name} · {listing.price} × {count} {MOCK_USDC.symbol}
                            </strong>
                            <p>
                                {listing.shop} · <code>{withValues(listing.url, values)}</code>
                            </p>
                            <span>{ko ? "수취 주소" : "Recipient"} </span>
                            <a className="mk-address" target="_blank" rel="noopener noreferrer" href={explorerAddressUrl(listing.payTo)}>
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
                            ? "일회용 결제 권한과 결과를 암호화합니다. 사용 또는 취소된 권한은 폐기하고 작업 기록과 결과는 만료 후 90일 동안 보관합니다."
                            : "One-use approvals and results are encrypted. Used and cancelled approvals are discarded. Activity and results are retained for 90 days after expiry."}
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
                        {ko ? "← 작업 수정" : "← Edit task"}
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
                                {times[locale][INTERVALS.findIndex((t) => t === every)]} × {count}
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
                    <Account>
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
                className="mk-paper mk-fields"
                onSubmit={(e) => {
                    e.preventDefault();
                    preview();
                }}
            >
                <h2>{ko ? "상품과 실행 순서" : "Products and order"}</h2>
                <label>
                    {ko ? "작업 이름" : "Task name"}
                    <input
                        type="text"
                        autoComplete="off"
                        maxLength={60}
                        placeholder={autoName || (ko ? "예) 매주 시장 조사" : "Weekly market research")}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                    />
                </label>
                {rows.map(({id, product, values}, index) => {
                    const quote = quotes[index]!,
                        fields = quote.data?.listing.fields ?? [];
                    return (
                        <div className="mk-task-item" key={id}>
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
                                    onClick={() => edit(rows.filter((r) => r.id !== id))}
                                >
                                    <X size={17} />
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
                                            edit(next);
                                        }}
                                    >
                                        <ArrowUp size={14} />
                                        {ko ? "앞으로 이동" : "Move up"}
                                    </button>
                                )}
                                {fields.length > 0 && rows.length < MAX_ITEMS && (
                                    <button type="button" className="mkt-text-button" onClick={() => edit([...rows, row(product)])}>
                                        <Plus size={14} />
                                        {ko ? "다른 입력으로 추가" : "Add with different inputs"}
                                    </button>
                                )}
                            </div>
                        </div>
                    );
                })}
                {products.length < MAX_ITEMS && (
                    <div className="mk-add-item">
                        <Plus size={17} />
                        <select
                            value=""
                            aria-label={ko ? "상품 추가" : "Add product"}
                            onChange={(e) => {
                                const selected = available.find((p) => ref(p) === e.target.value);
                                if (selected) edit([...rows, row(selected)]);
                            }}
                        >
                            <option value="" disabled>
                                {catalog.loading
                                    ? ko
                                        ? "상품 불러오는 중…"
                                        : "Loading…"
                                    : ko
                                      ? "상품 추가 · 최대 4개"
                                      : "Add a product · up to 4"}
                            </option>
                            {available.map((p) => (
                                <option key={ref(p)} value={ref(p)}>
                                    {p.shop.name} · {p.item.name} · {p.item.price} {MOCK_USDC.symbol}
                                </option>
                            ))}
                        </select>
                    </div>
                )}
                {catalog.failed && (
                    <button type="button" className="mk-retry" onClick={catalog.retry}>
                        {ko ? "상품 다시 불러오기" : "Reload products"}
                    </button>
                )}
                {catalog.more && (
                    <button className="mkt-text-button" type="button" onClick={catalog.loadMore}>
                        {ko ? "다른 상점 더 보기" : "Load more shops"}
                    </button>
                )}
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
                <h2>{ko ? "실행 일정" : "Schedule"}</h2>
                <div className="mk-switch">
                    {INTERVALS.map((v, i) => (
                        <button
                            type="button"
                            key={v}
                            aria-pressed={v === every}
                            onClick={() => {
                                setEvery(v);
                                setRuns(v === 0 ? "1" : String(Math.max(2, Number(runs) || 2)));
                            }}
                        >
                            {times[locale][i]}
                        </button>
                    ))}
                </div>
                <div className="mk-input-pair">
                    <label>
                        {ko ? "첫 실행 · 현지 시간" : "First run · local time"}
                        <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
                    </label>
                    {every !== 0 && (
                        <label>
                            {ko ? "실행 횟수" : "Runs"}
                            <input type="number" min="2" max={limit} value={runs} onChange={(e) => setRuns(e.target.value)} required />
                        </label>
                    )}
                </div>
                <p className="mkt-quiet">
                    {ko
                        ? "비워 두면 승인 직후 시작합니다. 정기 작업은 고정 간격으로 실행되며, 90일 안에 총 24건까지 결제할 수 있어요."
                        : "Leave the time blank to start after approval. Runs follow fixed intervals. Up to 24 payments within 90 days."}
                </p>
                <h2>{ko ? "실행 조건" : "Conditions"}</h2>
                <div className="mk-input-pair">
                    <label>
                        {ko ? "남겨둘 최소 잔액" : "Balance to keep"} · {MOCK_USDC.symbol}
                        <input value={keep} onChange={(e) => setKeep(e.target.value)} inputMode="decimal" required />
                    </label>
                    <label>
                        {ko ? "최대 블록 가스 사용률 · %" : "Max block gas usage · %"}
                        <input type="number" min="1" max="100" required value={gas} onChange={(e) => setGas(e.target.value)} />
                    </label>
                </div>
                <p className="mkt-quiet">
                    {ko
                        ? "시작할 때 잔액이 모자라거나 네트워크가 설정한 기준보다 혼잡하면 해당 회차를 건너뜁니다."
                        : "Skip a run if funds are low or network use exceeds your threshold at the start."}
                </p>
                {(canWatch || watch) && (
                    <label>
                        {ko ? "두 번째 상품부터 결제할 조건" : "When to buy the remaining items"}
                        <select value={watch ? "changed" : "always"} onChange={(e) => setWatch(e.target.value === "changed")}>
                            <option value="always">{ko ? "매회 구매" : "Every run"}</option>
                            <option value="changed">{ko ? "첫 API의 값이 바뀌었을 때만" : "Only when the first API’s value changes"}</option>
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
                                {ko ? "외부 API를 첫 번째에 놓고 다음 상품을 추가하세요." : "Start with an external API and add another item."}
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
                <h2>{ko ? "작업 예산" : "Task budget"}</h2>
                <label>
                    {ko ? "총예산" : "Total budget"} · {MOCK_USDC.symbol}
                    <input
                        form="mk-task-form"
                        className="mk-total"
                        autoComplete="off"
                        inputMode="decimal"
                        value={budget}
                        onChange={(e) => setBudget(e.target.value)}
                        required
                    />
                </label>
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
                            {products.length} × {count || 0}
                        </dd>
                    </div>
                    <div>
                        <dt>{ko ? "최대 결제액" : "Maximum spend"}</dt>
                        <dd>
                            {units(max)} {MOCK_USDC.symbol}
                        </dd>
                    </div>
                    <div>
                        <dt>{ko ? "실행 후 예산" : "After all runs"}</dt>
                        <dd>{enough ? units(amount! - max) + " " + MOCK_USDC.symbol : "—"}</dd>
                    </div>
                </dl>
                {duplicates && (
                    <p role="alert" className="mkt-error">
                        {ko
                            ? "같은 API를 여러 번 호출하려면 다른 입력값을 지정하세요."
                            : "Choose different inputs for each call to the same API."}
                    </p>
                )}
                {count > limit && (
                    <p role="alert" className="mkt-error">
                        {ko ? `상품 수에 따라 최대 ${limit}회까지 실행할 수 있어요.` : `Run up to ${limit} times with this many items.`}
                    </p>
                )}
                {!enough && (
                    <p role="alert" className="mkt-error">
                        {ko
                            ? "예산을 초과합니다. 상품이나 횟수를 줄이거나 예산을 직접 조정하세요."
                            : "Over budget. Reduce the items or runs, or change your budget."}
                    </p>
                )}
                {error && (
                    <p className="mkt-error" role="alert">
                        {error}
                    </p>
                )}
                <button
                    className="mkt-action mkt-action-primary"
                    type="submit"
                    form="mk-task-form"
                    disabled={
                        !watchValid ||
                        !enough ||
                        !products.length ||
                        !max ||
                        count > limit ||
                        duplicates ||
                        quotes.some((q, i) => !q.data || q.isError || q.isFetching || !inputs[i])
                    }
                >
                    {ko ? "승인 내용 검토" : "Review task"}
                    <ArrowRight size={17} />
                </button>
                <p className="mk-boundary">
                    <ShieldCheck size={17} />
                    {ko
                        ? "GIWA 테스트넷 전용입니다. 검토 단계에서는 결제가 발생하지 않아요."
                        : "GIWA testnet only. Reviewing does not authorize a payment."}
                </p>
                <p className="mk-boundary">
                    <Clock3 size={17} />
                    {ko
                        ? "각 회차에는 15분의 실행 시간이 있습니다. 놓친 회차는 다시 결제하지 않아요."
                        : "Each run has a 15-minute window. Missed purchases are skipped."}
                </p>
                <p className="mk-boundary">
                    <CircleCheck size={17} />
                    {ko
                        ? "실행 내역에서 진행 상황과 잔여 예산을 확인하고 다음 결제를 중단할 수 있어요."
                        : "Check spend and stop future purchases in Activity."}
                </p>
            </aside>
        </div>
    );
}
