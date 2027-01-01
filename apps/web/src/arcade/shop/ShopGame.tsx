import {BrandSelect} from "../../components/BrandSelect";
import {Radio} from "@base-ui/react/radio";
import {RadioGroup} from "@base-ui/react/radio-group";
import {ArrowRightIcon, BagIcon, StoreIcon, WaveIcon} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import {useEffect, useLayoutEffect, useRef, useState} from "react";
import {GameGuide} from "../GameGuide";
import {ShopForecastNote} from "./ShopForecastNote";
import {HumanShopControls} from "./HumanShopControls";
import {ShopRoll} from "./ShopRoll";
import type {PlayableGameProps} from "../agent-contract";
import {GuardianAvatar} from "../GuardianAvatar";
import {GameArt} from "../Characters";
import {holdEffects} from "../juice";
import {motionTier} from "../motion";
import {leaveShopGuest, playShopEvent, shopLeaveMs, shopReaction, shopRefusal, SHOP_COIN_SLOTS, SHOP_COIN_SPRITE, SHOP_TRANSITION_MS, SHOP_TURN_MS, type ShopReaction} from "./shop-fx";
import {applyBuyerAction, applySellerAction, createShop, DEFAULT_SHOP_CONFIG, nextShopCustomer,
    ruleBuyerAction, ruleSellerAction, shopBuyerObservation, shopMetrics, shopOutcome, shopSellerObservation,
    SHOP_BUYER_BALANCE, defaultShopName, SHOP_GOALS, SHOP_INITIAL_CAPITAL, SHOP_PRODUCTS, SHOP_STORIES, SHOP_TEMPERAMENT_COPY, shopOffersRemaining, shopForecast, shopCampaign, shopCustomerName, shopEvents, SHOP_AD_COST, type ShopMemory, type ShopConfig, type ShopState} from "@mapae/arcade/shop";
import "./shop.css";
import "./counter.css";
import "./shop-scene.css";

const COPY = {
    ko: {tag: "흥정상회 · 에이전트 장터", title: "흥정은 맡기고, 구경하세요.", sub: "에이전트가 필요한 것을 묻고, 제안하고, 가격을 비교해요.",
        seller: "가게 주인", buyer: "구매자", role: "나의 역할", name: "가게 이름", focus: "진열 상품", balanced: "골고루", everyday: "먹고 마시기", gifts: "응원 선물",
        pricing: "표시 가격", bargain: "알뜰 80%", standard: "기본 100%", premium: "고급 125%", ad: "광고", none: "입소문", poster: "포스터", parade: "거리 홍보",
        style: "협상 목표", profit: "이익 우선", loyalty: "단골 만들기", goal: "주인이 정한 구매 목표", cap: "구매 허용 한도", begin: "에이전트에게 맡기기",
        initial: "동일 초기 자본", units: "냥", funds: "장터 안에서만 쓰는 놀이 돈이에요. 아케이드 용돈이나 실제 자금과 별개예요.",
        buyerHelp: "하나의 지갑으로 시스템 가게 3곳을 방문해요. 가게가 바뀌어도 지출 한도는 그대로예요.", sellerHelp: "시스템이 배정한 손님 3명을 맞아요. 상대의 정확한 잔액·한도는 비공개예요.",
        rules: "규칙 기반 에이전트", llm: "실제 LLM 에이전트", opponent: "상대 · 시스템 규칙 봇", pause: "잠깐 쉬기", resume: "다시 맡기기", exit: "나가기", customer: "손님", store: "가게",
        rounds: "제안", stock: "남은 재고", cash: "가게 현금", net: "순이익", achieved: "목표 달성", remaining: "내 남은 한도", acquired: "구매 목록", waiting: "에이전트가 생각하는 중…",
        next: "다음 만남을 준비해요…", final: "마지막 제안", bid: "손님의 역제안", myBid: "나의 역제안", done: "장터 영업 끝!", chat: "흥정 구경하기", receipt: "거래 영수증", noReceipt: "아직 거래가 없어요. 필요와 가격이 맞아야 도장이 찍혀요.",
        value: "구매 가치", thought: "내 에이전트의 판단", stopped: "관전을 멈췄어요. 새 결정과 거래도 멈춰 있어요.", error: "에이전트 결정을 받지 못했어요. 연결 또는 응답을 확인하고 다시 시도해 주세요.",
        retry: "같은 차례 다시 시도", failureNote: "규칙 봇으로 바꾸지 않았고, 실패한 차례의 돈도 쓰지 않았어요.", offer: "현재 제안", paid: "결제", noGoods: "아직 없어요", newCustomer: "시스템이 배정한 만남", result: "결과 보기", capSeparate: "한도를 지키는 것과 잘 사는 것은 달라요. 주문 완수와 구매 가치도 평가해요.",
    },
    en: {tag: "TINY SHOP · AGENT MARKET", title: "They bargain. You watch.", sub: "Your agent asks, makes offers, and compares what is worth buying.",
        seller: "Shop owner", buyer: "Buyer", role: "Your role", name: "Shop name", focus: "Stock focus", balanced: "A little of everything", everyday: "Food & drink", gifts: "Good-luck gifts",
        pricing: "Sticker price", bargain: "Value 80%", standard: "Standard 100%", premium: "Premium 125%", ad: "Advertising", none: "Word of mouth", poster: "Posters", parade: "Street campaign",
        style: "Negotiation goal", profit: "Profit first", loyalty: "Win regulars", goal: "Owner's shopping goal", cap: "Authorized spending cap", begin: "Send my agent",
        initial: "Equal starting capital", units: "coins", funds: "Play money for this market only. Separate from arcade allowance and real funds.",
        buyerHelp: "Visit 3 system shops with one wallet. The spending cap carries across every visit.", sellerHelp: "Meet 3 system-assigned customers. Their exact balances and spending limits stay private.",
        rules: "Rule-based agent", llm: "Real LLM agent", opponent: "Opponent · system rules", pause: "Pause", resume: "Resume agent", exit: "Leave", customer: "Customer", store: "Shop",
        rounds: "Offer", stock: "In stock", cash: "Shop cash", net: "Net profit", achieved: "Goal achieved", remaining: "My remaining cap", acquired: "Shopping bag", waiting: "Your agent is thinking…",
        next: "Preparing the next meeting…", final: "Final offer", bid: "Customer's counteroffer", myBid: "My counteroffer", done: "Market closed!", chat: "Watch the bargaining", receipt: "Trade receipts", noReceipt: "No trade yet. Needs and price must both fit before the stamp lands.",
        value: "Purchase value", thought: "My agent's reasoning", stopped: "Paused. No new decisions or purchases will run.", error: "The agent could not make this decision. Check the connection or response, then retry.",
        retry: "Retry this turn", failureNote: "No switch to a rule bot. No money spent for this failed turn.", offer: "Current offer", paid: "Paid", noGoods: "Nothing yet", newCustomer: "SYSTEM MATCH", result: "View result", capSeparate: "Respecting a cap and making a good purchase are different. Errand completion and purchase value count too.",
    },
};

/** The customer's reaction badge: a glyph (null: a waving hand) for sighted players, a sentence for screen readers. */
const REACTIONS: Record<ShopReaction, {glyph: {ko: string; en: string} | null; ko: string; en: string}> = {
    happy: {glyph: {ko: "♥", en: "♥"}, ko: "기쁜 거래", en: "A happy deal"},
    price: {glyph: {ko: "냥?", en: "coin?"}, ko: "가격이 부담스러워요", en: "The price is too high"},
    fit: {glyph: {ko: "?", en: "?"}, ko: "찾던 구성과 달라요", en: "Not the bundle they wanted"},
    blocked: {glyph: {ko: "…", en: "…"}, ko: "구매 한도에 막혔어요", en: "Stopped by the spending limit"},
    farewell: {glyph: null, ko: "손을 흔들며 인사해요", en: "Waving goodbye"},
};

function resultFor(state: ShopState, props: PlayableGameProps, model: string) {
    const outcome = shopOutcome(state, props.profile.name, props.locale);
    const c = COPY[props.locale];
    outcome.transcript.unshift({speaker: "MAPAE", text: `${props.profile.name} · ${state.config.role === "seller" ? c.seller : c.buyer} · ${props.mode === "human" ? props.locale === "ko" ? "직접 플레이" : "Human play" : props.mode === "llm" ? `${c.llm}${model ? ` (${model})` : ""}` : c.rules}. ${c.opponent}.`});
    return outcome;
}

export function ShopGame(props: PlayableGameProps & {initialConfig?: ShopConfig; memory?: ShopMemory}) {
    const {appearance, profile, locale, mode, seed, decide, reducedMotion, sound, suspended = false, autoAdvance = false, onComplete, onExit} = props;
    const human = mode === "human", ko = locale === "ko";
    const c = {...COPY[locale], ...(human ? {
        tag: ko ? "흥정상회 · 직접 연습" : "TINY SHOP · HUMAN PRACTICE",
        title: ko ? "오늘은 내가 상인! 혹은 알뜰 손님?" : "Be the merchant. Or the savvy shopper.",
        sub: ko ? "적게 팔까, 넉넉히 챙길까? 세 손님의 사연을 듣고 장사해요." : "A small pack or a generous one? Read three customers and make your offer.",
        begin: ko ? "직접 흥정 시작" : "Start bargaining", rules: ko ? "직접 플레이 · 무료" : "Human play · Free",
        waiting: ko ? "상대가 고르는 중…" : "Opponent is choosing…", stopped: ko ? "잠시 멈췄어요. 계속하기를 누르면 이어져요." : "Paused. Choose Continue to resume.",
        resume: ko ? "계속하기" : "Continue", chat: ko ? "우리의 흥정" : "Your negotiation", thought: ko ? "나의 선택" : "Your choice",
    } : {})};
    const [config, setConfig] = useState<ShopConfig>(() => props.initialConfig ? {...props.initialConfig} : ({...DEFAULT_SHOP_CONFIG, name: defaultShopName(profile.name, locale)}));
    const [state, setState] = useState<ShopState | null>(null);
    const [paused, setPaused] = useState(false);
    const [speed, setSpeed] = useState(1);
    const blocked = paused || suspended;
    const [error, setError] = useState(false);
    const [retry, setRetry] = useState(0);
    const [thought, setThought] = useState("");
    const [model, setModel] = useState("");
    const [busy, setBusy] = useState(false);
    const delivered = useRef(false);
    const chat = useRef<HTMLDivElement>(null);
    const counter = useRef<HTMLDivElement>(null);
    const root = useRef<HTMLElement>(null);
    const stage = useRef<HTMLElement>(null);
    const guest = useRef<HTMLDivElement>(null);
    const edge = useRef<HTMLDivElement>(null);
    const coins = useRef<HTMLDivElement>(null);
    const cash = useRef<HTMLSpanElement>(null);
    const table = useRef<HTMLDivElement>(null);
    const leaving = useRef(false);
    const cued = useRef<ShopState | null>(null);
    const tier = motionTier({still: reducedMotion, watched: autoAdvance});
    const running = state !== null;
    const sellerRole = config.role === "seller";
    const forecast = shopForecast(seed, props.memory);
    const campaign = shopCampaign(config);

    // Scroll first, then the entrance: the stage holds its arrival animations at the first frame until the smooth scroll settles.
    useLayoutEffect(() => {
        const node = counter.current, scene = stage.current;
        if (!human || state?.customer === undefined || !node || !scene) return;
        node.focus({preventScroll: true});
        const top = node.getBoundingClientRect().top;
        const room = top > 0 ? document.documentElement.scrollHeight - window.innerHeight - window.scrollY : window.scrollY;
        if (reducedMotion || Math.min(Math.abs(top), room) < 2) { node.scrollIntoView({block: "start", behavior: "instant"}); return; }
        scene.toggleAttribute("data-arrival-held", true);
        const release = () => scene.toggleAttribute("data-arrival-held", false);
        // scrollend never comes when the browser lacks it or nothing moved; the entrance is never held longer than a smooth scroll takes.
        const timer = window.setTimeout(release, 600);
        document.addEventListener("scrollend", release, {capture: true, once: true});
        node.scrollIntoView({block: "start", behavior: "smooth"});
        return () => { window.clearTimeout(timer); document.removeEventListener("scrollend", release, {capture: true}); release(); };
    }, [state?.customer, human, reducedMotion]);

    // Layout effect: a gesture starts in the same frame that first paints its reaction badge, and the cash cell shows its old total before paint.
    useLayoutEffect(() => {
        if (!state || !stage.current) { cued.current = state; return; }
        const purse = state.buyers[state.customer]!;
        const scene = {stage: stage.current, guest: guest.current, edge: edge.current, coins: coins.current, cash: cash.current, table: table.current,
            shown: state.config.role === "seller" ? state.cash : purse.cap - purse.spent, seller: state.config.role === "seller", speed};
        for (const event of shopEvents(cued.current, state)) playShopEvent(event, scene, tier, sound);
        cued.current = state;
    }, [state, tier, sound, speed]);

    // An agent's customer walks out in the transition's last beat. Pausing brings them back; the restarted transition walks them out again.
    useEffect(() => {
        const node = guest.current;
        if (human || !state || state.phase !== "transition" || state.customer + 1 >= state.buyers.length || blocked || error || !node) return;
        const leave = shopLeaveMs(speed);
        const timer = window.setTimeout(() => node.classList.add("shop-guest-leaving"), SHOP_TRANSITION_MS / speed - leave);
        return () => { window.clearTimeout(timer); node.classList.remove("shop-guest-leaving"); };
    }, [state, human, blocked, error, speed]);
    useLayoutEffect(() => { if (root.current) holdEffects(root.current, blocked); }, [blocked, running]);
    // Through the CSSOM, not a style attribute (the CSP allows no inline styles): CSS delays scale with playback speed like the engine's beats.
    useLayoutEffect(() => {
        root.current?.style.setProperty("--shop-beat", String(1 / speed));
        root.current?.style.setProperty("--shop-leave", `${shopLeaveMs(speed)}ms`);
    }, [speed, running]);

    useEffect(() => {
        if (state || !autoAdvance || blocked) return;
        const timer = window.setTimeout(() => setState(createShop(seed, config, props.memory, profile.aptitudes)), 5000);
        return () => window.clearTimeout(timer);
    }, [state, autoAdvance, blocked, seed, config, props.memory]);

    useEffect(() => {
        const hide = () => { if (document.hidden) setPaused(true); };
        const pause = (event: KeyboardEvent) => {if (!suspended && !event.defaultPrevented && event.key === "Escape") setPaused(p => !p);};
        document.addEventListener("visibilitychange", hide);
        window.addEventListener("keydown", pause);
        return () => {document.removeEventListener("visibilitychange", hide); window.removeEventListener("keydown", pause);};
    }, [suspended]);
    useEffect(() => { chat.current?.scrollTo({top: chat.current.scrollHeight, behavior: reducedMotion ? "instant" : "smooth"}); }, [state?.transcript.length, reducedMotion]);

    useEffect(() => {
        if (!state || blocked || error || state.phase === "finished") return;
        const ownTurn = (state.phase === "seller") === (state.config.role === "seller");
        if (human && (ownTurn || state.phase === "transition")) return;
        const controller = new AbortController();
        let live = true;
        const timer = window.setTimeout(async () => {
            if (state.phase === "transition") { setState(nextShopCustomer(state)); setThought(""); return; }
            const ownTurn = (state.phase === "seller") === (state.config.role === "seller");
            const observation = state.phase === "seller" ? shopSellerObservation(state) : shopBuyerObservation(state);
            try {
                setBusy(true);
                let action: unknown;
                if (ownTurn && mode === "llm") {
                    const decision = await decide({kind: state.phase === "seller" ? "shop-seller" : "shop-buyer", profile, locale, observation}, controller.signal);
                    if (decision.source !== "llm") throw new Error("AGENT_SOURCE_MISMATCH");
                    action = decision.action;
                    if (live) { setThought(decision.explanation); setModel(decision.model ?? ""); }
                } else {
                    action = state.phase === "seller" ? ruleSellerAction(observation, locale) : ruleBuyerAction(observation);
                    if (live && ownTurn) setThought(locale === "ko" ? "공개된 필요와 가격, 남은 재고를 기준으로 규칙에 따라 결정했어요." : "Applied explicit rules to needs, price, and available stock.");
                }
                const next = state.phase === "seller" ? applySellerAction(state, action) : applyBuyerAction(state, action);
                if (live) setState(next);
            } catch {
                if (live && !controller.signal.aborted) setError(true);
            } finally { if (live) setBusy(false); }
        }, (state.phase === "transition" ? SHOP_TRANSITION_MS : SHOP_TURN_MS) / speed);
        return () => { live = false; controller.abort(); window.clearTimeout(timer); };
    }, [state, blocked, error, retry, mode, decide, profile, locale, speed]);

    useEffect(() => {
        if (!state || state.phase !== "finished" || blocked || !autoAdvance) return;
        const timer = window.setTimeout(() => {
            if (!delivered.current) { delivered.current = true; onComplete(resultFor(state, props, model)); }
        }, 2500);
        return () => window.clearTimeout(timer);
    }, [state, blocked, autoAdvance, onComplete, profile.name, locale, mode, model]);

    const finish = () => {
        if (state?.phase === "finished" && !delivered.current) { delivered.current = true; onComplete(resultFor(state, props, model)); }
    };
    const patch = (change: Partial<ShopConfig>) => { setConfig(current => ({...current, ...change})); };

    if (!state) return <section className="shop-game" aria-labelledby="shop-title">
        <header className="shop-heading"><span>{c.tag}</span><button type="button" className="arc-text-button" onClick={onExit}>{c.exit}</button><h1 id="shop-title">{c.title}</h1><p>{c.sub}</p></header>
        {autoAdvance && <p role="status">{locale === "ko" ? "자동 진행 · 5초 뒤 시작해요. 위에서 자동 진행을 끄면 편하게 설정할 수 있어요." : "Automatic play · Starts in 5 seconds. Turn it off above to configure at your pace."}</p>}
        <form className="shop-setup"
            onSubmit={event => { event.preventDefault(); setPaused(false); setState(createShop(seed, config, props.memory, profile.aptitudes)); }}>
            <div className="shop-owner"><GameArt game="shop" className="shop-owner-art" /><GuardianAvatar appearance={appearance} color={profile.color} /><strong>{profile.name}</strong><span>{mode === "llm" ? c.llm : c.rules}</span><p>{sellerRole ? c.sellerHelp : c.buyerHelp}</p></div>
            <div className="shop-config">
                {human && sellerRole && <GameGuide game="shop" locale={locale} />}
                <fieldset className="shop-roles"><legend>{c.role}</legend><RadioGroup className="mapae-roles" value={config.role} onValueChange={(role: ShopConfig["role"]) => patch({role})} aria-label={c.role}>{(["seller", "buyer"] as const).map(role => <Radio.Root key={role} value={role} className="mapae-role" render={<button type="button" />} nativeButton>{role === "seller" ? <StoreIcon size={17} /> : <BagIcon size={17} />}{c[role]}</Radio.Root>)}</RadioGroup></fieldset>
                {sellerRole ? <>
                    <ShopForecastNote forecast={forecast} locale={locale} />
                    <label>{c.name}<input value={config.name} required maxLength={18} onChange={event => patch({name: event.target.value})} /></label>
                    <div className="shop-options"><label>{c.focus}<BrandSelect<ShopConfig["focus"]> tone="paper" value={config.focus} onValueChange={focus => patch({focus})} options={[{value: "balanced", label: c.balanced}, {value: "everyday", label: c.everyday}, {value: "gifts", label: c.gifts}]} /></label>
                        {!human && <label>{c.pricing}<BrandSelect<ShopConfig["pricing"]> tone="paper" value={config.pricing} onValueChange={pricing => patch({pricing})} options={[{value: 80, label: c.bargain}, {value: 100, label: c.standard}, {value: 125, label: c.premium}]} /></label>}
                        <label>{c.ad}<BrandSelect<ShopConfig["advertising"]> tone="paper" value={config.advertising} onValueChange={advertising => patch({advertising})} options={(["none", "poster", "parade"] as const).map(value => ({value, label: `${c[value]} · ${SHOP_AD_COST[value]} ${locale === "en" && SHOP_AD_COST[value] === 1 ? "coin" : c.units}`}))} /></label>
                        <label>{c.style}<BrandSelect<ShopConfig["negotiation"]> tone="paper" value={config.negotiation} onValueChange={negotiation => patch({negotiation})} options={[{value: "profit", label: c.profit}, {value: "loyalty", label: c.loyalty}]} /></label></div>
                    <p className="shop-campaign-note">{campaign.matches ? ko ? `광고 ${campaign.cost}냥 · 앞의 ${campaign.matches}명은 ${SHOP_GOALS[campaign.goal].ko} 주문으로 바뀌어요. 손님은 총 3명 그대로예요.` : `${campaign.cost} coin${campaign.cost === 1 ? "" : "s"} · The first ${campaign.matches === 1 ? "guest" : `${campaign.matches} guests`} will request ${SHOP_GOALS[campaign.goal].en}. Still exactly 3 guests.` : ko ? "광고 없이 다양한 주문을 만나요. 광고를 고르면 바뀔 주문을 여기서 미리 볼 수 있어요." : "Meet varied errands without advertising. Choose a campaign to preview its demand here."}</p>
                    <p className="shop-campaign-note">{config.negotiation === "loyalty" ? ko ? "오늘의 목표 · 좋은 가격에 주문 완수. 마지막 손님을 잘 챙기면 다음 장날 정가를 받아들여요." : "Today's goal · Complete useful orders at good prices. Serve the final guest well to earn retail-price trust next time." : ko ? "오늘의 목표 · 순이익. 지금 남길 이익과 마지막 손님에게 남길 재고를 비교해요." : "Today's goal · Net profit. Compare today's margin with the stock your final guest needs."}</p>
                </> : <><label>{c.goal}<BrandSelect<ShopConfig["buyerGoal"]> tone="paper" value={config.buyerGoal} onValueChange={buyerGoal => patch({buyerGoal})} options={(Object.keys(SHOP_GOALS) as ShopConfig["buyerGoal"][]).map(value => ({value, label: SHOP_GOALS[value][locale]}))} /></label>
                    <label>{c.cap} · 6–30<input type="number" min={6} max={30} step={1} required value={config.buyerCap} onChange={event => patch({buyerCap: Number(event.target.value)})} /></label><p>{c.capSeparate}</p></>}
                <details className="shop-metric-guide"><DetailsSummary>{ko ? "가치 · 주문 · 관계는 어떻게 달라요?" : "Value, errands, and relationships"}</DetailsSummary><p>{ko ? "구매 가치: 필요한 물건을 좋은 가격에 샀는지 평가해요. 모두 유용한 물건이면 정가 85, 15% 이상 할인은 100. 주문 완수: 요청한 수량을 얼마나 채웠는지예요. 단골 신뢰: 유용한 주문을 전부 채우고 가치 85 이상일 때 생겨요." : "Purchase value rates useful goods and price: 85 at retail, 100 with at least 15% off when every item is useful. Errand completion measures requested quantities filled. Return trust needs a fully useful, complete order with value of at least 85."}</p>{sellerRole && <small>{ko ? "장날 점수 = 순이익 ×10 + 평균 주문 완수율(최소 0점). 단골 신뢰는 보너스 점수 대신 다음 방문의 실제 제안 수락에 쓰여요." : "Market score = net profit ×10 + average errand completion, floored at zero. Trust changes real offers on the next visit."}</small>}</details>
                <div className="shop-capital"><span>{c.initial}</span><strong>{sellerRole ? SHOP_INITIAL_CAPITAL : SHOP_BUYER_BALANCE} {c.units}</strong></div>
                <p className="shop-funds">{c.funds}</p><button type="submit" className="mapae-action mapae-action-primary" disabled={!config.name.trim()}>{c.begin}<ArrowRightIcon size={16} aria-hidden="true" /></button>
            </div>
        </form>
    </section>;

    const stats = shopMetrics(state);
    const buyer = state.buyers[state.customer]!;
    const buyerName = shopCustomerName(state, state.customer, locale);
    const humanTurn = human && (state.phase === "seller" || state.phase === "buyer") && (state.phase === "seller") === sellerRole;
    const ownObservation = sellerRole ? shopSellerObservation(state) : shopBuyerObservation(state);
    // Keyed by its own index, the speech bubble re-enters only when the other side speaks, not on every line of the log.
    const otherIndex = state.conversation.findLastIndex(line => line.speaker === (sellerRole ? "buyer" : "seller"));
    const otherLine = state.conversation[otherIndex];
    const settled = state.phase === "transition" || state.phase === "finished";
    const traded = settled && state.receipts.some(receipt => receipt.customerIndex === state.customer);
    const reaction = shopReaction(state);
    const receipt = traded ? state.receipts.at(-1) : null;
    const requestItems = sellerRole ? (ownObservation.requestedQuantities ?? {}) as Record<string, number> : null;
    const lesson = state.finalOffer && !receipt ? ko ? "마지막 제안을 골라 이번 흥정이 끝났어요. 재흥정 여지를 남기려면 다른 제안을 먼저 건네 보세요." : "Your final offer ended this meeting. Another opening offer would leave room to bargain."
        : state.rejected === "price" || state.rejected === "CAP_BLOCKED" ? ko ? "가격이 맞지 않았어요. 다음에는 묶음을 줄이거나 손님의 역제안을 확인해 보세요." : "The price did not fit. Try a smaller bundle or the customer's counteroffer."
        : state.rejected === "fit" ? ko ? "필요한 구성과 달랐어요. 바쁜 손님은 한 번에 전부, 꼼꼼한 손님은 꼭 필요한 것만 원해요." : "The bundle did not fit. Hurried buyers want everything; careful buyers reject extras."
        : receipt ? receipt.goalAchievement < 100 ? ko ? "거래는 됐지만 주문을 전부 채우진 못했어요. 다음엔 필요한 수량까지 확인해 보세요." : "A deal, but an incomplete errand. Check the requested quantities next time."
        : receipt.price < receipt.cost ? ko ? "만족스러운 주문이지만 원가보다 싸게 팔았어요. 다음엔 거래 이익도 확인해요." : "The order was filled, but below cost. Check your margin next time."
        : ko ? "주문과 가격이 잘 맞았어요. 남은 재고로 다음 손님도 맞아 봐요." : "A good fit for needs and price. Keep an eye on stock for your next guest."
        : ko ? "거래를 마치지 않았어요. 주문에 맞는 구성부터 제안해 보세요." : "No completed trade. Start with a bundle that matches the request.";
    const nextMeeting = async () => {
        if (blocked || state.phase !== "transition" || leaving.current) return;
        leaving.current = true;
        const node = guest.current;
        await leaveShopGuest(node, tier);
        leaving.current = false;
        // Left the game while the customer walked out.
        if (node && !node.isConnected) return;
        const next = nextShopCustomer(state); setState(next);
        if (next.phase === "finished" && !delivered.current) { delivered.current = true; onComplete(resultFor(next, props, model)); }
    };
    return <section className="shop-game" aria-labelledby="shop-title" ref={root} data-halted={blocked ? "" : undefined} data-motion={tier}>
        <header className="shop-heading shop-running"><span>{c.tag}</span><h1 id="shop-title">{sellerRole ? config.name : ko ? "오늘의 장보기" : "A day at the market"}</h1><div className="shop-controls">{!human && <div className="mapae-speed" role="group" aria-label={ko ? "관전 속도" : "Playback speed"}>{[1, 2].map(value => <button key={value} aria-pressed={speed === value} onClick={() => setSpeed(value)}>{value}×</button>)}</div>}<button type="button" onClick={() => {setPaused(p => !p); setBusy(false);}}>{paused ? c.resume : c.pause}</button><button type="button" onClick={onExit}>{c.exit}</button></div></header>
        <div className="shop-agent-line"><b>{profile.name} · {mode === "llm" ? `${c.llm}${model ? ` (${model})` : ""}` : c.rules}</b><span>{c.opponent}</span></div>
        <div className="shop-scoreboard"><span>{sellerRole ? c.customer : c.store}<b><span key={state.customer} className="shop-number-roll">{state.customer + 1}</span><small> / 3</small></b></span><span>{ko ? "남은 제안" : "Offers left"}<b><ShopRoll value={shopOffersRemaining(state)} /></b></span><span className="arc-flash-host" ref={cash}>{sellerRole ? c.cash : c.remaining}<b><span className="sr-only">{sellerRole ? state.cash : buyer.cap - buyer.spent}</span><span data-roll aria-hidden="true">{sellerRole ? state.cash : buyer.cap - buyer.spent}</span><small> {c.units}</small></b></span><span>{sellerRole ? c.net : c.achieved}<b><ShopRoll value={sellerRole ? stats.profit : stats.goal} /><small>{sellerRole ? ` ${c.units}` : "%"}</small></b></span></div>
        <div className="shop-counter-layout" ref={counter} tabIndex={-1} aria-label={ko ? "손님과 흥정하기" : "Bargain at the counter"}>
            <div className="shop-stage-column"><section ref={stage} className={`shop-customer-stage ${traded ? "shop-deal-done" : ""} ${shopRefusal(reaction) ? "shop-deal-rejected" : ""}`} data-guest={state.customer % 2} aria-label={ko ? "오늘의 만남" : "Today's meeting"}>
                <img src="/arcade/shop-market.webp" width={960} height={960} alt="" className="shop-stall-backdrop" draggable={false} />
                {state.phase === "finished" && <><span className="shop-dusk" aria-hidden="true" /><span className="shop-lantern" aria-hidden="true" /></>}
                <div className="shop-meeting-tag">{ko ? "흥정상회" : "TINY SHOP"}<span><span key={state.customer} className="shop-number-roll">{String(state.customer + 1).padStart(2, "0")}</span> / 03</span></div>
                <div className="shop-guest" key={state.customer} ref={guest}>
                    {sellerRole ? <GuardianAvatar appearance={{version: 1, seed: "0000000000000001", zodiac: state.customer === 2 && state.forecast ? state.forecast.npc === "twins" ? "rabbit" : "tiger" : (["rabbit", "tiger", "pig"] as const)[(state.customer + Math.abs(seed % 3)) % 3]!, backdrop: "jade", charm: "none"}} color="jade" /> : <GuardianAvatar appearance={appearance} color={profile.color} />}
                    <div><span>{sellerRole ? ko ? "오늘의 손님" : "YOUR CUSTOMER" : ko ? "나의 장보기" : "YOUR SHOPPING TRIP"}</span><strong>{sellerRole ? buyerName : profile.name}</strong></div>
                    {reaction && <span className={`shop-guest-reaction shop-reaction-${reaction}`} role="img" aria-label={REACTIONS[reaction][locale]}>{REACTIONS[reaction].glyph?.[locale] ?? <WaveIcon size={22} aria-hidden="true" />}</span>}
                </div>
                <div className="shop-speech" role="status">{state.rejected === "CAP_BLOCKED" && <b className="shop-limit-stamp" aria-hidden="true">{ko ? "한도" : "LIMIT"}</b>}<span key={otherIndex} className="shop-speech-line">{blocked ? c.stopped : otherLine?.text[locale] || (sellerRole ? ko ? "안녕하세요! 필요한 물건을 살펴보고 있어요." : "Hello! Let me see what you have." : SHOP_GOALS[config.buyerGoal][locale])}</span></div>
                <div className="shop-counter-edge arc-flash-host" ref={edge}><span>{settled ? traded ? ko ? "거래 성사!" : "IT'S A DEAL!" : ko ? "다음 기회에 만나요" : "UNTIL NEXT TIME" : humanTurn ? ko ? "내 차례 · 제안해 주세요" : "YOUR TURN" : ko ? "상대의 답변을 기다려요" : "WAITING FOR A REPLY"}</span><b aria-hidden="true">馬牌</b></div>
            </section>
            {sellerRole && state.forecast && <ShopForecastNote forecast={state.forecast} locale={locale} inventory={state.inventory} arrived={state.customer === 2} />}
            {sellerRole && <div className="shop-story-note"><span>{SHOP_STORIES[buyer.story].title[locale]}</span><p>{SHOP_STORIES[buyer.story].hint[locale]}</p><small>{SHOP_TEMPERAMENT_COPY[buyer.temperament][locale]} · {SHOP_TEMPERAMENT_COPY[buyer.temperament].hint[locale]}</small>
                {state.referral && <strong className="shop-referral-note">{ko ? `${state.referral.from}의 소개로 왔어요 · 제안 기회 +1` : `Recommended by ${state.referral.from} · +1 offer`}</strong>}
            </div>}
            </div>
            <div className="shop-trading-table" aria-busy={busy && !blocked}>
                {human && sellerRole && !settled && <div className="shop-order-note">
                    <div><strong>{buyerName} · {SHOP_TEMPERAMENT_COPY[buyer.temperament][locale]}</strong><span>{ko ? `남은 제안 ${shopOffersRemaining(state)}회` : `${shopOffersRemaining(state)} offers left`}</span></div>
                    <p>{SHOP_PRODUCTS.filter(p => (requestItems?.[p.id] ?? 0) > 0).map(p => `${p.name[locale]} ×${requestItems![p.id]}`).join(" · ") || (ko ? "주문을 듣고 있어요…" : "Listening to the order…")}</p>
                    <small>{state.counterOffer ? ko ? `역제안 도착 · ${state.counterOffer.price}냥` : `Counteroffer: ${state.counterOffer.price} coins` : SHOP_TEMPERAMENT_COPY[buyer.temperament].hint[locale]}</small>
                </div>}

                {humanTurn ? <HumanShopControls key={`${state.customer}:${state.rounds}:${state.phase}`} locale={locale} disabled={blocked} tier={tier}
                    {...(sellerRole ? {role: "seller" as const, observation: ownObservation, onAction: (action: Parameters<typeof applySellerAction>[1]) => setState(current => current === state ? applySellerAction(current, action) : current)} :
                        {role: "buyer" as const, observation: ownObservation, onAction: (action: Parameters<typeof applyBuyerAction>[1]) => setState(current => current === state ? applyBuyerAction(current, action) : current)})} /> : settled ? <div className="shop-meeting-result" role="status">
                    <span className={`shop-deal-seal ${traded ? "shop-seal-deal" : ""}`}>{traded ? ko ? "성사" : "DEAL" : ko ? "마감" : "CLOSED"}</span><h2>{traded ? ko ? "좋은 거래였어요!" : "A deal to remember!" : ko ? "이번에는 거래 없이 마쳤어요" : "No deal this time"}</h2>
                    {receipt ? <><p>{receipt.items.map(i => `${SHOP_PRODUCTS.find(p => p.id === i.id)!.name[locale]} ×${i.quantity}`).join(" + ")}</p><div className="shop-deal-totals"><span>{ko ? "거래 금액" : "Trade price"}<b>{receipt.price} {c.units}</b></span><span>{c.value}<b>{receipt.value}%</b></span><span>{ko ? "주문 완수" : "Errand filled"}<b>{receipt.goalAchievement}%</b></span><span>{sellerRole ? ko ? "거래 이익" : "Trade profit" : c.achieved}<b>{sellerRole ? `${receipt.price - receipt.cost} ${c.units}` : `${receipt.goalAchievement}%`}</b></span></div></> : <p>{ko ? "필요한 상품과 가격이 맞아야 거래가 성사돼요. 다음 만남에서 다시 도전해요." : "Needs and price both need to fit. Try a different offer next time."}</p>}
                    <p className="shop-service-note">{receipt ? receipt.revisit ? ko ? "필요한 물건을 전부 좋은 가격에 준비했어요. 소개와 다음 만남의 신뢰로 이어져요." : "A useful complete order at a good price earns a referral and return trust." : ko ? "구매 가치는 산 물건만 평가해요. 주문 완수와 좋은 가격이 함께 있어야 다음 만남의 신뢰가 생겨요." : "Purchase value rates the goods bought. Return trust also needs a complete order and a good price." : ""}</p>
                    <aside className="game-coach"><strong>{ko ? "이번 흥정의 한 수" : "AT THIS COUNTER"}</strong><p>{lesson}</p></aside>
                    {human && state.phase === "transition" && <button className="mapae-action mapae-action-primary" disabled={blocked} onClick={nextMeeting}>{state.customer === 2 ? c.result : sellerRole ? ko ? "다음 손님 맞이하기" : "Welcome the next customer" : ko ? "다음 가게로" : "Visit the next shop"} <ArrowRightIcon size={16} aria-hidden="true" /></button>}
                    {state.phase === "finished" && <button className="mapae-action mapae-action-primary" onClick={finish}>{c.result} <ArrowRightIcon size={16} aria-hidden="true" /></button>}
                    {!human && state.phase === "transition" && <p>{blocked ? c.stopped : c.next}</p>}
                </div> : <div className="shop-waiting-table" ref={table}>
                    <span className="arc-overline">{ko ? "보따리를 살펴보는 중" : "AT THE COUNTER"}</span>
                    <div className="shop-offered-goods">{(state.offer?.items ?? []).map(item => <div key={item.id}><img src={`/arcade/item-${item.id}-512.webp`} width={96} height={96} alt={SHOP_PRODUCTS.find(p => p.id === item.id)!.name[locale]} /><b>×{item.quantity}</b></div>)}</div>
                    {state.offer && <strong className={`shop-price-tag ${state.finalOffer ? "shop-price-final" : ""}`}>{state.offer.price} {c.units}</strong>}
                    {state.offer && state.finalOffer && <small className="shop-final-note">{c.final}</small>}
                    {state.counterOffer && <p className="shop-counter-tag">{sellerRole ? c.bid : c.myBid}<b>{state.counterOffer.price} {c.units}</b></p>}
                    <p role="status">{blocked ? c.stopped : c.waiting}</p><span className="shop-waiting-dots" aria-hidden="true"><i /><i /><i /></span>
                </div>}
                {error && <div className="shop-notice shop-error" role="alert"><p>{c.error}</p><small>{c.failureNote}</small><button type="button" onClick={() => {setError(false); setRetry(v => v + 1);}}>{c.retry}</button></div>}
            </div>
        </div>
        <details className="shop-ledger"><DetailsSummary>{c.chat} · {state.conversation.length}</DetailsSummary><div className="shop-chat" ref={chat} role="log" aria-live="polite">{state.conversation.map((entry, index) => <div key={index} className={`shop-bubble shop-bubble-${entry.speaker}`}><b>{entry.speaker === "seller" ? c.seller : entry.speaker === "buyer" ? c.buyer : "MAPAE"}</b><p>{entry.text[locale]}</p></div>)}</div>{thought && <p className="shop-thought">{thought}</p>}</details>
        <details className="shop-ledger"><DetailsSummary>{c.receipt} · {state.receipts.length}</DetailsSummary><div className="shop-receipt-list">{state.receipts.map((receipt, index) => <article key={index}><span className="shop-paid">{ko ? "놀이 거래" : "PLAY TRADE"}</span><strong>{receipt.items.map(item => `${SHOP_PRODUCTS.find(p => p.id === item.id)!.name[locale]} ×${item.quantity}`).join(" + ")}</strong><b>{receipt.price} {c.units}</b><small>{c.value} {receipt.value}% · {c.achieved} {receipt.goalAchievement}%</small></article>)}</div></details>
        <p className="shop-funds">{c.funds}</p>
        <div className="shop-coin-layer" ref={coins} aria-hidden="true">{Array.from({length: SHOP_COIN_SLOTS}, (_, i) => <img key={i} src={SHOP_COIN_SPRITE} width={30} height={30} alt="" draggable={false} />)}</div>
    </section>;
}
