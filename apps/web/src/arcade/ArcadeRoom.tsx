import {useEffect, useRef, useState, type ReactNode} from "react";
import useEmblaCarousel from "embla-carousel-react";
import {CheckIcon, ChevronLeftIcon, ChevronRightIcon, PlayIcon} from "../brand/icons";
import {GAME_NAMES, type GameId} from "@mapae/arcade";
import type {Locale} from "../lib/i18n";
import {play, type MotionGate} from "./juice";
import "./arcade-room.css";

const GAMES: GameId[] = ["race", "shop", "stamp"];
const DESCRIPTIONS = {
    ko: {race: "갈림길을 고르고 결승선까지 달려요.", shop: "손님 마음을 읽고, 흥정으로 한 푼 더.", stamp: "톡! 탁! 도깨비만 골라 도장을 찍어요."},
    en: {race: "Choose your route and race for the finish.", shop: "Read the room. Strike a little bargain.", stamp: "Tap, stamp, repeat. Catch the cheeky goblins."},
};
const COIN_MS = 260;

/** A coin drops into the chosen cabinet: it sinks and bobs back, the slot plate flips to its new words, and the screen switches on. */
function insertCoin(cabinet: HTMLElement, gate: MotionGate) {
    play(cabinet, [{transform: "translateY(0)"}, {transform: "translateY(4px)", offset: .3}, {transform: "translateY(-3px)", offset: .65}, {transform: "translateY(0)"}], {id: "arc-coin", duration: COIN_MS, easing: "out"}, gate);
    const slot = cabinet.querySelector(".arc-room-slot > span"), crt = cabinet.querySelector(".arc-room-crt");
    if (slot) play(slot, [{opacity: 0, transform: "translateY(-70%)"}, {opacity: 1, transform: "translateY(0)"}], {id: "arc-slot", duration: "quick", delay: COIN_MS * .3, easing: "out", fill: "backwards"}, gate);
    if (crt) play(crt, [{opacity: 0, transform: "scaleY(.04)"}, {opacity: 1, transform: "scaleY(1)"}], {id: "arc-crt", duration: "base", delay: COIN_MS * .65, easing: "out", fill: "backwards", pseudoElement: "::after"}, gate);
}

/** The illustrated room stays separate from wallet permissions and game admission. */
export function ArcadeRoom({locale, selected, onSelect, reducedMotion, onPlayGuest, children}: {
    locale: Locale; selected: GameId; onPlayGuest?: (game: GameId) => void; onSelect: (game: GameId) => void;
    reducedMotion: boolean; children: ReactNode;
}) {
    const ko = locale === "ko";
    const [startIndex] = useState(GAMES.indexOf(selected));
    const [visible, setVisible] = useState(startIndex);
    const [viewport, carousel] = useEmblaCarousel({
        startIndex, align: "center", containScroll: false, duration: reducedMotion ? 0 : 25,
        active: false, breakpoints: {"(max-width: 620px)": {active: true}},
    });
    const cabinets = useRef<(HTMLButtonElement | null)[]>([]);
    const current = useRef(selected); current.current = selected;
    const resetting = useRef(false);
    const room = useRef<HTMLElement>(null);
    const coined = useRef(selected);
    const names = GAME_NAMES[locale];

    // Ambient lanterns and the humming screen pause off-screen (the halted rule stops CSS animations); reduced motion has none to pause.
    useEffect(() => {
        const node = room.current;
        if (reducedMotion || !node) return;
        const observer = new IntersectionObserver(([entry]) => {node.toggleAttribute("data-halted", !entry?.isIntersecting);});
        observer.observe(node);
        return () => {observer.disconnect(); node.removeAttribute("data-halted");};
    }, [reducedMotion]);
    // A coin per new choice, never for the choice the room opens with.
    useEffect(() => {
        if (coined.current === selected) return;
        coined.current = selected;
        const cabinet = cabinets.current[GAMES.indexOf(selected)];
        if (cabinet) insertCoin(cabinet, {still: reducedMotion});
    }, [selected, reducedMotion]);

    useEffect(() => {
        if (!carousel) return;
        const sync = () => {
            if (resetting.current || carousel.scrollSnapList().length !== GAMES.length) return;
            const index = carousel.selectedScrollSnap();
            setVisible(index); onSelect(GAMES[index]!);
        };
        const realign = () => {
            const index = GAMES.indexOf(current.current);
            // A resize must preserve the selected cabinet.
            resetting.current = true; carousel.scrollTo(index, true); resetting.current = false;
        };
        realign(); carousel.on("select", sync).on("reInit", realign);
        return () => {carousel.off("select", sync).off("reInit", realign);};
    }, [carousel, onSelect]);
    useEffect(() => {
        const index = GAMES.indexOf(selected);
        setVisible(index); carousel?.scrollTo(index, reducedMotion);
    }, [selected, carousel, reducedMotion]);

    function choose(index: number) {
        const game = GAMES[index];
        if (!game) return;
        setVisible(index); onSelect(game); carousel?.scrollTo(index, reducedMotion);
    }
    return <section className="arc-room" data-selected={selected} ref={room} aria-labelledby="arc-room-title">
        <picture className="arc-room-background"><source media="(max-width: 620px)" srcSet="/arcade/hanok-room-768.webp" /><img src="/arcade/hanok-room-1536.webp" width={1536} height={1024} alt="" fetchPriority="high" /></picture>
        <div className="arc-room-ambient" aria-hidden="true"><div className="arc-room-lanterns"><i /><i /><i /><i /><i /><i /></div></div>
        <h1 className="arc-room-sign" id="arc-room-title">{ko ? "오늘은 뭐 하고 놀까요?" : "What shall we play today?"}</h1>
        <div className="arc-room-viewport" ref={viewport}>
        <div className="arc-room-cabinets" role="group" aria-label={ko ? "놀이 선택" : "Choose a game"}>
            {GAMES.map((game, index) => <button type="button" key={game} ref={node => {cabinets.current[index] = node;}}
                className={`arc-room-cabinet arc-room-cabinet-${game}`} aria-pressed={selected === game}
                onClick={() => choose(index)}
                onKeyDown={event => {
                    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const next = event.key === "Home" ? 0 : event.key === "End" ? GAMES.length - 1 : Math.max(0, Math.min(GAMES.length - 1, index + (event.key === "ArrowRight" ? 1 : -1)));
                    choose(next); cabinets.current[next]?.focus({preventScroll: true});
                }}>
                <img src={`/arcade/cabinet-${game}-640.webp`} srcSet={`/arcade/cabinet-${game}-384.webp 384w, /arcade/cabinet-${game}-640.webp 640w`} sizes="(max-width: 620px) 48vw, (max-width: 1000px) 28vw, 300px" width={640} height={960} alt="" draggable={false} />
                <span className="arc-room-marquee" lang={locale}>{names[game]}</span>
                <span className="arc-room-crt" aria-hidden="true" />
                <span className="arc-room-slot" aria-hidden="true"><span>
                    {selected === game ? <><CheckIcon />{ko ? "선택" : "Picked"}</> : ko ? "고르기" : "Pick"}
                </span></span>
                <span className="sr-only">{DESCRIPTIONS[locale][game]}</span>
            </button>)}
        </div></div>
        <div className="arc-room-navigation" role="group" aria-label={ko ? "게임기 넘기기" : "Browse cabinets"}>
            <button type="button" aria-label={ko ? "이전 게임기" : "Previous cabinet"} disabled={visible === 0} onClick={() => choose(visible - 1)}><ChevronLeftIcon size={19} /></button>
            {GAMES.map((game, index) => <button type="button" key={game} className="arc-room-dot" aria-label={names[game]} aria-current={visible === index ? "true" : undefined} onClick={() => choose(index)}><span /></button>)}
            <button type="button" aria-label={ko ? "다음 게임기" : "Next cabinet"} disabled={visible === GAMES.length - 1} onClick={() => choose(visible + 1)}><ChevronRightIcon size={19} /></button>
        </div>
        <div className="arc-room-launch">
            <div className="arc-room-selection" role="status" aria-atomic="true">
                <strong>{names[selected]}</strong>
                <span>{DESCRIPTIONS[locale][selected]}</span>
            </div>
            {onPlayGuest && <div className="arc-entry-free">
                <button type="button" className="mapae-action mapae-action-primary" onClick={() => onPlayGuest(selected)}>
                    <PlayIcon size={17} aria-hidden="true" />{ko ? "무료로 한 판" : "Play a free round"}
                </button>
                <small>{ko ? "지갑 없이 체험 · 기록은 이 탭에만 저장" : "No wallet needed · Saved only in this tab"}</small>
            </div>}
        </div>
        {children && <div className="arc-room-dock">{children}</div>}
    </section>;
}
