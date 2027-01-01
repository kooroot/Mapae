import {AddIcon, ArrowDownIcon, ArrowRightIcon, ArrowUpIcon, CloseIcon, LinkIcon} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import {useState} from "react";
import {catalog, chainSteps, isAI, label, languages, limit, stepTitle, type FollowUp} from "./catalog";
import {recipeSchema, type Recipe} from "./model";
import {CopyText} from "./Report";
import {shareFragment} from "./templates";

export function Path({recipe: r, ko}: {recipe: Recipe; ko: boolean}) {
    const lang = ko ? "ko" : "en";
    return (
        <div className="kit-path">
            <b>{label(r.tool, lang)}</b>
            {r.steps.map((s, i) => (
                <span key={i}>
                    <ArrowRightIcon size={14} />
                    {stepTitle(s, lang)}
                </span>
            ))}
        </div>
    );
}
export function Share({recipe, ko}: {recipe: Recipe; ko: boolean}) {
    const [details, set] = useState(false);
    const clean = recipeSchema.safeParse({
        ...recipe,
        ...(details ? {} : {name: label(recipe.tool, recipe.locale), instruction: ""}),
    });
    const url = clean.success ? location.origin + location.pathname + shareFragment(clean.data) : "";
    return (
        <details className="kit-share">
            <DetailsSummary>
                <LinkIcon size={16} />
                {ko ? "템플릿 링크 공유" : "Share a template link"}
            </DetailsSummary>
            <p className="kit-muted">
                {ko
                    ? "링크가 있으면 누구나 아래 내용을 보고 복사할 수 있습니다. 원본 자료, 주소, 실행 기록과 예약은 공유되지 않습니다."
                    : "Anyone with this link can read and copy the details below. Source inputs, addresses, run history and schedules are excluded."}
            </p>
            <label className="kit-check">
                <input type="checkbox" checked={details} onChange={(e) => set(e.target.checked)} />
                {ko ? "이름과 작성한 지시도 포함" : "Include my name for this agent and custom instructions"}
            </label>
            {clean.success ? (
                <div className="kit-preview">
                    <strong>{clean.data.name}</strong>
                    <Path recipe={recipe} ko={ko} />
                    <small>
                        {languages[recipe.locale]} · {languages[recipe.target]}
                    </small>
                    {details && <p>{recipe.instruction}</p>}
                    <div className="kit-row">
                        <CopyText key={url} ko={ko} value={url} label={ko ? "링크 복사" : "Copy link"} />
                    </div>
                </div>
            ) : (
                <p className="mkt-error" role="alert">
                    {ko ? "이름과 지시에서 민감한 정보를 지워 주세요." : "Review the name and remove sensitive information."}
                </p>
            )}
        </details>
    );
}

export function Workflow({recipe, ko, change}: {recipe: Recipe; ko: boolean; change: (v: Partial<Recipe>) => void}) {
    const ui = ko ? "ko" : "en";
    const {tool, steps} = recipe;
    const swap = (i: number, offset: number) => {
        const next = [...steps];
        [next[i], next[i + offset]] = [next[i + offset]!, next[i]!];
        change({steps: next});
    };
    const options = chainSteps.map((s) => (
        <option key={s} value={s}>
            {stepTitle(s, ui)}
        </option>
    ));
    const target = tool === "translation" || tool === "localize" || steps.some((s) => s === "translate" || s === "localize");
    return (
        <>
            <div className="kit-steps">
                {steps.map((step, i) => (
                    <div className="kit-step" key={i}>
                        <span>{i + 2}</span>
                        <select
                            value={step}
                            aria-label={(ko ? "단계 " : "Step ") + (i + 2)}
                            onChange={(e) => change({steps: steps.map((s, j) => (i === j ? (e.target.value as FollowUp) : s))})}
                        >
                            {options}
                        </select>
                        <button type="button" onClick={() => swap(i, -1)} disabled={!i} aria-label={ko ? "위로" : "Up"}>
                            <ArrowUpIcon size={15} />
                        </button>
                        <button
                            type="button"
                            onClick={() => swap(i, 1)}
                            disabled={i === steps.length - 1}
                            aria-label={ko ? "아래로" : "Down"}
                        >
                            <ArrowDownIcon size={15} />
                        </button>
                        <button
                            type="button"
                            onClick={() => change({steps: steps.filter((_, j) => i !== j)})}
                            aria-label={ko ? "단계 삭제" : "Remove step"}
                        >
                            <CloseIcon size={16} />
                        </button>
                    </div>
                ))}
                {steps.length < limit.steps && (
                    <label className="kit-add">
                        <AddIcon size={16} />
                        <select
                            aria-label={ko ? "단계 추가" : "Add step"}
                            value=""
                            onChange={(e) => change({steps: [...steps, e.target.value as FollowUp]})}
                        >
                            <option value="" disabled>
                                {ko ? "결과에 이어서 할 작업" : "Add a follow-up step"}
                            </option>
                            {options}
                        </select>
                    </label>
                )}
            </div>
            {(isAI(tool) || !!steps.length) && (
                <>
                    <div className="kit-pair">
                        <label className="kit-field">
                            {ko ? "기본 언어" : "Main language"}
                            <select value={recipe.locale} onChange={(e) => change({locale: e.target.value as Recipe["locale"]})}>
                                <option value="ko">한국어</option>
                                <option value="en">English</option>
                            </select>
                        </label>
                        {target && (
                            <label className="kit-field">
                                {ko ? "대상 언어" : "Target language"}
                                <select
                                    value={recipe.target}
                                    onChange={(e) => change({target: e.target.value as Recipe["target"]})}
                                >
                                    {Object.entries(languages).map(([k, v]) => (
                                        <option value={k} key={k}>
                                            {v}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        )}
                    </div>
                    <label className="kit-field">
                        {ko ? "추가 요청 (선택)" : "Custom instructions"}
                        <textarea
                            rows={3}
                            maxLength={600}
                            value={recipe.instruction}
                            onChange={(e) => change({instruction: e.target.value})}
                            placeholder={
                                ko
                                    ? "예) 고객이 알아야 할 변경 사항을 세 줄로 설명해 줘."
                                    : "Example: Describe changes for customers in three lines."
                            }
                        />
                    </label>
                    {catalog[tool].group === "chain" && (
                        <p className="kit-muted">
                            {ko
                                ? "AI 단계에는 공개 주소와 트랜잭션 해시를 가린 결과만 전송해요."
                                : "The AI receives results with public addresses and hashes masked."}
                        </p>
                    )}
                </>
            )}
        </>
    );
}
