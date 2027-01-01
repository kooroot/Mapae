import {ArrowDownIcon} from "../brand/icons";
import {useEffect, useRef, useState} from "react";
import type {Locale} from "../lib/i18n";
import {useLocale} from "../lib/locale";
import {SCENES} from "../brand/scenes";

const BOUNDARIES = [
    {key: "SCOPE", art: SCENES.assetRecipient},
    {key: "BUDGET", art: SCENES.amountCap},
    {key: "CONTROL", art: SCENES.ownerSwitch},
] as const;

type BoundaryKey = (typeof BOUNDARIES)[number]["key"];

const COPY: Record<
    Locale,
    {
        details: Record<BoundaryKey, string>;
        nextBoundary: string;
        boundariesAria: string;
    }
> = {
    en: {
        details: {
            SCOPE: "Specifies the asset to spend and the payee to pay",
            BUDGET: "The owner sets the amount and period to fit the purpose",
            CONTROL: "The permission expires, and the owner can revoke it at any time",
        },
        nextBoundary: "Show the next boundary",
        boundariesAria: "Boundaries of the delegated permission",
    },
    ko: {
        details: {
            SCOPE: "사용할 자산과 결제할 상대를 지정합니다",
            BUDGET: "소유자가 금액과 주기를 목적에 맞게 정합니다",
            CONTROL: "권한은 만료되며 소유자가 언제든 회수할 수 있습니다",
        },
        nextBoundary: "다음 경계 보기",
        boundariesAria: "위임된 권한의 경계",
    },
};

/**
 * One courier holding up its pass, three boundaries struck around it.
 *
 * Each ring is a boundary of the delegated permission, and choosing one lights its ring. On a
 * wide screen the scroll moves the pass from the promise to its boundaries; on a phone the two
 * simply follow each other. Choosing never gates Studio or performs a wallet action.
 */
export function Dial() {
    const {locale} = useLocale();
    const t = COPY[locale];
    const rootRef = useRef<HTMLDivElement>(null);
    const [selected, setSelected] = useState(0);
    const readout = useRef<HTMLParagraphElement>(null);
    const [open, setOpen] = useState(false);

    useEffect(() => {
        const root = rootRef.current?.closest<HTMLElement>(".hero-action");
        if (!root) return;

        let frame = 0;
        const update = () => {
            frame = 0;
            const distance = Math.max(root.offsetHeight - window.innerHeight, 1);
            setOpen(-root.getBoundingClientRect().top / distance > 0.35);
        };
        const schedule = () => {
            if (frame) return;
            frame = requestAnimationFrame(update);
        };

        update();
        window.addEventListener("scroll", schedule, {passive: true});
        window.addEventListener("resize", schedule);
        return () => {
            if (frame) cancelAnimationFrame(frame);
            window.removeEventListener("scroll", schedule);
            window.removeEventListener("resize", schedule);
        };
    }, []);

    /* On the pinned stage the cards are out of sight until it opens: keyboard focus opens it. */
    const openStage = () => {
        const stage = rootRef.current?.closest<HTMLElement>(".hero-action");
        if (open || !stage || !window.matchMedia("(min-width: 768px)").matches) return false;
        const travel = (stage.offsetHeight - window.innerHeight) * 0.6;
        window.scrollTo({top: window.scrollY + stage.getBoundingClientRect().top + travel, behavior: "instant"});
        return true;
    };

    const labels = locale === "ko" ? {SCOPE: ["사용 범위", "자산 · 수취인"], BUDGET: ["지출 한도", "금액 · 주기"], CONTROL: ["내 통제권", "만료 · 회수"]} : {SCOPE: ["Scope", "Asset · Payee"], BUDGET: ["Budget", "Amount · Period"], CONTROL: ["Control", "Expiry · Revoke"]};
    const current = BOUNDARIES[selected] ?? BOUNDARIES[0];

    return (
        <div className="ritual" ref={rootRef} data-open={open}>
            <button
                className="ritual-object"
                type="button"
                onClick={() => {
                    if (openStage()) return;
                    setSelected((selected + 1) % BOUNDARIES.length);
                    readout.current?.scrollIntoView({block: "nearest"});
                }}
            >
                <span className="ritual-rings" aria-hidden="true">
                    {BOUNDARIES.map((boundary, index) => <i key={boundary.key} data-active={selected === index} />)}
                </span>
                <img
                    className="ritual-pass"
                    {...SCENES.courier}
                    alt=""
                    fetchPriority="high"
                    draggable={false}
                />
                <span className="ritual-tap">
                    {locale === "ko" ? "눌러서 권한 경계 살펴보기" : "Explore the boundaries"}
                </span>
                <span className="sr-only">{labels[current.key][0]}. {t.details[current.key]}. {t.nextBoundary}</span>
            </button>

            <dl className="ritual-proof" aria-label={locale === "ko" ? "마패의 작동 원리" : "Mapae product principles"}>
                <div>
                    <dt>{locale === "ko" ? "소유자" : "OWNER"}</dt>
                    <dd>{locale === "ko" ? "범위를 정하고" : "SETS THE SCOPE"}</dd>
                </div>
                <div>
                    <dt>{locale === "ko" ? "체인" : "CHAIN"}</dt>
                    <dd>{locale === "ko" ? "한도를 지키고" : "ENFORCES IT"}</dd>
                </div>
                <div>
                    <dt>{locale === "ko" ? "에이전트" : "AGENT"}</dt>
                    <dd>{locale === "ko" ? "안에서 행동해요" : "ACTS WITHIN"}</dd>
                </div>
            </dl>

            <ol className="ritual-boundaries" aria-label={t.boundariesAria} onFocus={openStage}>
                {BOUNDARIES.map((boundary, index) => (
                    <li key={boundary.key} data-active={selected === index}>
                        <button
                            type="button"
                            onClick={() => setSelected(index)}
                            aria-pressed={selected === index}
                            aria-label={`${labels[boundary.key][0]}: ${t.details[boundary.key]}`}
                        >
                            <img {...boundary.art} alt="" loading="lazy" decoding="async" />
                            <span>{labels[boundary.key][0]}</span>
                            <strong>{labels[boundary.key][1]}</strong>
                        </button>
                    </li>
                ))}
            </ol>

            <p ref={readout} className="ritual-readout" aria-live="polite">
                <span>{labels[current.key][0]}</span>
                <strong>{labels[current.key][1]}</strong>
                <small>{t.details[current.key]}</small>
            </p>

            <div className="ritual-scroll-cue" aria-hidden="true">
                <span>{locale === "ko" ? "아래에서 더 알아보기" : "Scroll to explore"}</span>
                <ArrowDownIcon size={16} />
            </div>
        </div>
    );
}
