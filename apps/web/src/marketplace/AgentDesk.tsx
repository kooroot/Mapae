import {toolIntent, walletIn} from "./tools/intent";
import {label as toolLabel,type Tool as KitTool} from "./tools/catalog";
import {
    ArrowRightIcon,
    ArrowUpIcon,
    BudgetIcon,
    CloseIcon,
    DeleteIcon,
    EditIcon,
    SpinnerIcon,
    StopIcon,
} from "../brand/icons";
import {useHydrated} from "@tanstack/react-router";
import {lazy, Suspense, useEffect, useRef, useState} from "react";
import {MOCK_USDC, toTokenAmount} from "@mapae/shared";
import {useLocale} from "../lib/locale";
import {AgentError, askAgent, CANDIDATE_LIMIT, parseBudget, projectCandidate, PROMPT_LIMIT, requestLimit, searchCandidates, sensitiveInput, units, type AgentRequest, type Product, type Tool} from "./agent";
import {ASSISTANT_COPY} from "./assistant-copy";
import {CopyButton} from "./Browse";
import {Catalog, SERVICES, useCatalog, type FreeService} from "./Catalog";
import {detectDataTool, isDataTool, type DataTool} from "./data-tools";
import type {TextTool} from "./agent";
import {MARKET_COPY} from "./copy";
import {draftFromSearch, type Draft} from "./tasks/draft";
import {dailyRequest, type DailyRequest} from "./briefing/daily-request";
import {viewLink, type BriefView} from "./briefing/watch";
import {briefingTopic, personalTopic, type Topic} from "./briefing/topics";
import {MarketLandscape} from "./MarketplaceArt";

const BriefingReply = lazy(() => import("./briefing/Briefing").then(module => ({default: module.BriefingReply})));
const NetworkReport = lazy(() => import("./NetworkReport").then(module => ({default: module.NetworkReport})));

type Reply =
    | {action:"tool";name:KitTool}
    | {action: "briefing"; topic: Topic}
    | {action: "open-briefing"; section: Exclude<BriefView,"overview"|"daily">}
    | {action: TextTool; answer: string}
    | {action:"data"; name: DataTool; value?: string}
    | {action: "help"} | {action: "network"}
    | {action: "search"; products: Product[]; limit: bigint; partial: boolean; unready: boolean}
    | {action: "error"; message: string};
interface Turn {id: number; request: string; tool: Tool; reply: Reply}

export type Configure = (tool: KitTool, message: string) => void;
function ResponseBody({turn, select, task,configure}: {turn: Turn;configure:Configure; select: (product: Product) => void; task: (draft: Draft) => void}) {
    const {locale} = useLocale(), t = ASSISTANT_COPY[locale];
    const {reply} = turn;
    if (reply.action === "tool") return <button type="button" className="mapae-action mapae-action-secondary" onClick={()=>configure(reply.name,turn.request)}>{toolLabel(reply.name,locale)} · {locale==="ko"?"작업 검토":"Review task"} <ArrowRightIcon size={16} aria-hidden="true" /></button>;
    if (reply.action === "error") return <p role="alert" className="mkt-error">{reply.message}</p>;
    if (reply.action === "open-briefing") {
        const label = locale === "ko"
            ? {explorer:"GIWA 탐색기 열기", radar:"마켓 레이더에서 전 종목 비교하기", watch:"관심 코인과 급등락 알림, 매일 브리핑 설정하기", flows:"GIWA 자금 흐름 분석하기", inbox:"내 알림함 열기"}
            : {explorer:"Open GIWA Explorer", radar:"Compare all coins in Market Radar", watch:"Set up your watchlist, price alerts and daily briefing", flows:"Analyze GIWA token flows", inbox:"Open your inbox"};
        return <a className="mapae-action mapae-action-secondary" href={viewLink(reply.section)}>{label[reply.section]} <ArrowRightIcon size={16} aria-hidden="true" /></a>;
    }
    if (reply.action === "briefing") return <Suspense fallback={<p role="status">{t.busy}</p>}><BriefingReply topic={reply.topic} request={turn.request} /></Suspense>;
    if (reply.action === "data") return <Suspense fallback={<p role="status">{t.busy}</p>}><NetworkReport name={reply.name} value={reply.value} /></Suspense>;
    if (reply.action === "network") return <Suspense fallback={<p role="status">{t.busy}</p>}><NetworkReport /></Suspense>;
    if (reply.action === "help") return <p>{t.help}</p>;
    if (reply.action === "search") {
        const choices = reply.products.filter(p => toTokenAmount(p.item.price) <= reply.limit);
        return <>
            <p>{choices.length ? t.result : reply.products.length ? t.over : reply.unready ? t.unready : t.none}</p>
            {choices.length || reply.products.length ? <small>{t.range} · {units(reply.limit)} {MOCK_USDC.symbol}</small> : null}
            {!choices.length && reply.products.length > 0 && <>
                {reply.products.slice(0, 3).map(({item, shop}) => <p key={shop.slug + "/" + item.key}>
                    <bdi>{item.name}</bdi> · {MARKET_COPY[locale].price(item.price)}
                </p>)}
                <p>{t.topUp}</p>
            </>}
            {choices.map(product => <button type="button" key={product.shop.slug + "/" + product.item.key} className="mk-match" onClick={() => select(product)}>
                <span><bdi>{product.item.name}</bdi><small><bdi>{product.shop.name}</bdi>{product.item.description && <> · <bdi>{product.item.description}</bdi></>}</small></span>
                <b>{MARKET_COPY[locale].price(product.item.price)}</b><ArrowRightIcon size={17} aria-hidden="true" />
            </button>)}
            {choices.length > 0 && <button type="button" className="mapae-action mapae-action-secondary mk-plan-search"
                onClick={() => task(draftFromSearch(turn.request,choices,reply.limit))}>
                {locale === "ko" ? "추천 상품으로 작업 만들기" : "Plan a task from these results"} <ArrowRightIcon size={15} aria-hidden="true" />
            </button>}
            {reply.partial && <small>{t.catalogPartial}</small>}
        </>;
    }
    return <>
        <div className="mk-prose" dir="auto">{reply.answer}</div>
        <div className="mk-line"><small>{t.textNote}</small><CopyButton value={reply.answer} label={locale === "ko" ? "결과 복사" : "Copy result"} locale={locale} /></div>
    </>;
}

export function AgentDesk({visible, select, task, budget, setBudget, spent,configure,openDaily}: {openDaily: (request?: DailyRequest) => void;configure:Configure;visible: boolean; task: (draft: Draft) => void; select: (product: Product) => void; budget: string; setBudget: (amount: string) => void; spent: bigint}) {
    const {locale} = useLocale(), t = ASSISTANT_COPY[locale];
    const hydrated = useHydrated();
    const data = useCatalog(visible);
    const [prompt, setPrompt] = useState("");
    const [tool, setTool] = useState<Tool>("ask");
    const [turns, setTurns] = useState<Turn[]>([]);
    const [active, setActive] = useState("");
    const [error, setError] = useState("");
    const input = useRef<HTMLTextAreaElement>(null);
    const composer = useRef<HTMLFormElement>(null);
    const thread = useRef<HTMLDivElement>(null);
    const seq = useRef(0), inFlight = useRef<AbortController | null>(null);
    const total = parseBudget(budget);
    const remaining = total === null || total < spent ? 0n : total - spent;
    const budgetError = total === null ? t.limit : total < spent ? t.tooSmall : "";
    const busy = !!active;
    useEffect(() => () => {inFlight.current?.abort();}, []);
    useEffect(() => {
        if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
    }, [turns, active]);

    useEffect(() => {
        if (!visible && inFlight.current) cancel();
    }, [visible]);

    function openProduct(product: Product) {
        if (inFlight.current) cancel();
        select(product);
    }

    function focusInput() {
        input.current?.focus({preventScroll: true});
        composer.current?.scrollIntoView({block: "center", behavior: "instant"});
    }

    function append(request: string, mode: Tool, reply: Reply) {
        const turn = {id: ++seq.current, request, tool: mode, reply};
        setTurns(old => [...old.slice(-5), turn]);
    }

    function choose(choice: FreeService | "ask") {
        if (inFlight.current) return;
        setError("");
        if (choice === "daily") {openDaily(); return;}
        if (choice === "radar" || choice === "explorer") {location.hash = viewLink(choice); return;}
        if (choice === "wallet" || choice === "whales" || choice === "releases" || choice === "evidence") {
            location.hash = "tools/" + choice; return;
        }
        if (choice === "briefing") {location.hash = "briefing"; return;}
        if (isDataTool(choice)) append(SERVICES[locale][choice].name, "ask", {action:"data",name:choice});
        else {
            setTool(choice);
            if (choice === "ask") setPrompt(t.placeholders.ask);
        }
        focusInput();
    }

    function cancel() {
        inFlight.current?.abort();
        inFlight.current = null;
        setPrompt(active);
        setActive("");
    }

    async function submit() {
        if (inFlight.current || !prompt.trim() || prompt.length > PROMPT_LIMIT) return;
        const message = prompt.trim();
        const kit=tool==="ask"&&toolIntent(message);
        if (kit === "whales" || kit === "wallet" || kit === "releases" || kit === "signals" || kit === "evidence") {
            const address = (kit === "wallet" || kit === "whales") && walletIn(message);
            if (sensitiveInput(address ? message.replace(address," ") : message)) {setError(t.invalid); return;}
            setPrompt(""); setError(""); append(message,"ask",{action:"tool",name:kit});
            return;
        }
        const daily = tool === "ask" && dailyRequest(message);
        if (daily) {
            if (sensitiveInput(message)) {setError(t.invalid); return;}
            setError(""); setPrompt(""); openDaily(daily);
            return;
        }
        const section = tool === "ask" && kit !== "giwa" && personalTopic(message);
        if (section) {
            if (sensitiveInput(message)) {setError(t.invalid); return;}
            setPrompt(""); setError("");
            append(message, "ask", {action:"open-briefing",section});
            return;
        }
        const topic = tool === "ask" && kit !== "giwa" && briefingTopic(message);
        if (topic) {
            if (sensitiveInput(message)) {setError(t.invalid); return;}
            setPrompt(""); setError("");
            append(message, "ask", {action: "briefing", topic});
            return;
        }
        const read = tool === "ask" && detectDataTool(message);
        if (read) {
            setPrompt(""); setError("");
            append(message, "ask", {action:"data",name:read.tool, value:"value" in read ? read.value : undefined});
            return;
        }
        if(kit){
            if(sensitiveInput(message)){setError(t.invalid);return;}
            setPrompt("");setError("");append(message,"ask",{action:"tool",name:kit});return;
        }
        const cap = tool === "ask" ? requestLimit(message, remaining) : remaining;
        if (tool === "ask" && data.loading && data.products.length === 0) {setError(t.unready); return;}
        if (tool === "ask" && (budgetError || cap === null)) {setError(budgetError || t.limit); return;}
        const previous = turns.at(-1);
        const products = tool === "ask" ? searchCandidates(data.products, message, cap ?? remaining) : [];
        const request: AgentRequest = {
            locale, prompt: message, tool, candidates: products.map(projectCandidate),
            previous: tool === "ask" && previous?.reply.action === "search" ? previous.request.slice(0, 400) : "",
        };
        const gate = new AbortController();
        inFlight.current = gate;
        setActive(message); setError(""); setPrompt("");
        try {
            const result = await askAgent(request, gate.signal);
            if (gate.signal.aborted) return;
            if (result.action === "search") {
                const limit = cap ?? 0n;
                if (limit < remaining) setBudget(units(limit + spent));
                append(message, tool, {action: "search", limit, products: result.matches.map(i => products[i]!),
                    partial: data.more || data.products.length > CANDIDATE_LIMIT, unready: data.loading || data.failed});
            } else append(message, tool, result);
            setTool("ask");
        } catch (e) {
            if (gate.signal.aborted) return;
            const code = e instanceof AgentError ? e.code : "offline";
            if (code === "invalid") {setPrompt(message); setError(t.invalid);}
            else append(message, tool, {action: "error", message: t[code]});
        } finally {
            if (inFlight.current === gate) {inFlight.current = null; setActive("");}
        }
    }

    return <>
        <section className="mk-agent" aria-labelledby="mkt-title">
            <MarketLandscape />
            <div className="mk-intro">
                <h1 id="mkt-title">{t.heading}</h1>
            </div>
            <div className="mk-console">
                {(turns.length > 0 || busy) && <div className="mk-conversation">
                    <div className="mk-line"><strong>{t.label}</strong>
                        <button type="button" className="mk-refresh" disabled={busy} onClick={() => {setTurns([]); setError(""); focusInput();}}><DeleteIcon size={14} />{t.clear}</button>
                    </div>
                    <div className="mk-thread" role="log" aria-label={t.label} ref={thread}>
                        {turns.map(turn => <article className="mk-turn" key={turn.id}>
                            <div className="mk-user"><bdi>{turn.request}</bdi>
                                {turn.reply.action !== "data" && <button type="button" aria-label={t.edit} disabled={busy} onClick={() => {setTool(turn.tool); setPrompt(turn.request); focusInput();}}><EditIcon size={14} /></button>}
                            </div>
                            <div className="mk-answer"><ResponseBody configure={configure} turn={turn} select={openProduct} task={task} /></div>
                        </article>)}
                        {busy && <div className="mk-turn"><div className="mk-user"><bdi>{active}</bdi></div><div className="mk-working"><SpinnerIcon className="mapae-spinner" size={16} />{t.busy}</div></div>}
                    </div>
                </div>}
                <form className="mk-composer" ref={composer} onSubmit={e => {e.preventDefault(); void submit();}}>
                    {tool !== "ask" && <button type="button" className="mk-tool-label" disabled={busy} onClick={() => setTool("ask")} aria-label={t.newTool}>{t.tools[tool]}<CloseIcon size={14} /></button>}
                    <textarea ref={input} disabled={!hydrated} value={prompt} readOnly={busy} aria-label={t.input} aria-describedby="mk-privacy" placeholder={t.placeholders[tool]}
                        rows={1} autoComplete="off" spellCheck={false} onChange={e => {setPrompt(e.target.value); setError("");}} onKeyDown={e => {
                            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (tool === "ask" || e.ctrlKey || e.metaKey)) {
                                e.preventDefault(); void submit();
                            }
                        }} />
                    <div className="mk-compose-actions">
                        <label className="mk-budget"><BudgetIcon size={16} aria-hidden="true" /><span>{t.cap}</span>
                            <input disabled={!hydrated} aria-label={t.cap} inputMode="decimal" autoComplete="off" aria-invalid={!!budgetError} readOnly={busy} value={budget} onChange={e => {setBudget(e.target.value); setError("");}} />{MOCK_USDC.symbol}
                        </label>
                        {spent === 0n && <span className="mk-currency-note"><span>GIWA Sepolia · </span>{locale === "ko" ? "테스트넷" : "Testnet"}</span>}
                        {spent > 0n && <span className="mk-spent">{t.spent} {units(spent)} · {t.left} {units(remaining)} {MOCK_USDC.symbol}</span>}
                        {prompt.length > 1400 && <span className="mk-count">{prompt.length}/{PROMPT_LIMIT}{t.characters}</span>}
                        {busy ? <button key="cancel" className="mk-send" type="button" aria-label={t.cancel} onClick={cancel}><StopIcon size={15} /></button> :
                            <button key="submit" className="mk-send" type="submit" aria-label={t.send} disabled={!prompt.trim() || prompt.length > PROMPT_LIMIT}><ArrowUpIcon size={22} /></button>}
                    </div>
                </form>
                {(error || budgetError) && <p className="mkt-error" role="alert">{error || budgetError}</p>}
                <nav className="mk-shortcuts" aria-label={locale === "ko" ? "바로가기" : "Shortcuts"}>
                    <button type="button" disabled={!hydrated || busy} onClick={() => prompt.trim() ? focusInput() : choose("ask")}>{prompt.trim() ? (locale === "ko" ? "요청 편집" : "Edit request") : t.tools.ask}</button>
                    <a href="#tools/giwa">{locale === "ko" ? "GIWA 점검" : "GIWA check"}</a>
                    <a href="#tools/orders">{locale === "ko" ? "예약 주문 검수" : "Order review"}</a>
                    <a href="#tools">{locale === "ko" ? "전체 도구" : "All tools"}<ArrowRightIcon size={14} aria-hidden="true" /></a>
                </nav>
                <p id="mk-privacy" className="mk-privacy">{t.privacy}</p>
            </div>
        </section>
        <Catalog data={data} choose={choose} select={openProduct} />
    </>;
}
