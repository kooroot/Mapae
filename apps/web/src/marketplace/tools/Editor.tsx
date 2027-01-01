import {GIWA_NODE, SOURCES} from "../briefing/topics";
import {MOCK_USDC} from "@mapae/shared";
import {ARCADE_PAY_TO} from "@mapae/arcade/tickets";
import {trackEngagement} from "../../arcade/engagement/client";
import {DocumentDiff} from "./DocumentDiff";
import type {Draft} from "./draft";
import {
    ArrowLeftIcon,
    CheckIcon,
    ChevronRightIcon,
    ClockIcon,
    PlayIcon,
    SaveIcon,
    SpinnerIcon,
} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import {useState, useRef} from "react";
import type {Address} from "viem";
import {useAccount} from "wagmi";
import {Account} from "../Account";
import {catalog, isAI, label, limit, type Tool} from "./catalog";
import {preview, save} from "./client";
import {DocumentInput} from "./DocumentInput";
import {failure, issue} from "./messages";
import {
    planSchema,
    recipeOf,
    scheduleSchema,
    type Plan,
    type Recipe,
    type Result,
    type SavedAgent,
    type Schedule as Settings,
} from "./model";
import {Path, Share, Workflow} from "./Recipe";
import {Report} from "./Report";
import {Schedule} from "./ScheduleFields";
import {createPlan, defaults} from "./templates";

function examples(tool: Tool, ko: boolean): string[] {
    const def = catalog[tool];
    if (tool === "whales" || tool === "wallet") return [ARCADE_PAY_TO];
    if (tool === "evidence")
        return [
            ko ? "https://ethereum.org/ko/developers/docs/networks/" : "https://ethereum.org/developers/docs/networks/",
            ko
                ? "https://docs.giwa.io/get-started/connect-to-giwa.md"
                : "https://docs.giwa.io/giwa-chain/en/get-started/connect-to-giwa.md",
        ];
    if (def.input === "repository") return [GIWA_NODE];
    if (def.input === "sources")
        return ["https://docs.mapae.io/tech/02-payment-flows", "https://docs.mapae.io/tech-english/02-payment-flows"];
    if (tool === "api") return ["https://mapae.io/api/arcade/engagement/health"];
    if (tool === "uptime" || tool === "changes" || tool === "latency") return ["https://docs.mapae.io/tech/02-payment-flows"];
    if (tool === "table")
        return [ko ? "품목,수량,단가\n노트,3,2500\n연필,5,800" : "Item,Qty,Unit price\nNotebook,3,2.50\nPencil,5,0.80"];
    if (tool === "receipt")
        return [
            ko
                ? "마패 문구점 2026-12-14\n노트 3개 7500원\n연필 5개 4000원\n합계 11500원"
                : "Mapae Stationery 2026-12-14\nNotebook x 3 $7.50\nPencil x 5 $4.00\nTotal $11.50",
        ];
    if (def.input === "pair")
        return ko
            ? ["접수 마감 3월 10일\n참가비 3만원", "접수 마감 3월 15일\n참가비 2만원\n학생 할인 가능"]
            : ["Deadline March 10\nFee $30", "Deadline March 15\nFee $20\nStudent discount available"];
    if (def.input === "document" || def.input === "text")
        return [
            ko
                ? "마패에서 웹페이지가 바뀌면 알림을 받을 수 있습니다. 매일 오전 8시에 변경 사항을 요약하고 알림함에서 확인할 수 있습니다."
                : "Mapae can watch public pages. Schedule a daily digest for 8 am and check updates in your inbox.",
        ];
    return [];
}
function ConnectedAddress({ko, choose}: {ko: boolean; choose: (value: Address) => void}) {
    const {address} = useAccount();
    if (!address) return null;
    return (
        <button type="button" className="kit-link" onClick={() => choose(address)}>
            {ko ? "내 지갑 주소 입력" : "Use my address"}
        </button>
    );
}

type Props = {
    ko: boolean;
    tool: Tool;
    seed?: Recipe;
    agent?: SavedAgent;
    owner?: Address;
    shared?: boolean;
    prepared?: Draft;
};
export function Editor({ko, tool, seed, owner, agent, shared, prepared}: Props) {
    const lang = ko ? "ko" : "en",
        t = ko ? 0 : 1;
    const {input, group, hint} = catalog[tool];
    const [draft, setDraft] = useState<Plan>(() => agent?.plan ?? prepared?.plan ?? {...createPlan(tool, lang), ...seed});
    const [schedule, setSchedule] = useState<Settings>(
        () =>
            agent?.schedule ??
            prepared?.schedule ?? {...defaults(), notify: group === "writing" || group === "documents" ? "always" : "changed"},
    );
    const [source, setSource] = useState(() => (input === "pair" ? "" : draft.inputs.join("\n")));
    const [compare, setCompare] = useState(() => (input === "pair" ? (draft.inputs[1] ?? "") : ""));
    const [left, setLeft] = useState(() => (input === "pair" ? (draft.inputs[0] ?? "") : ""));
    const [reading, setReading] = useState<number>();
    const [result, setResult] = useState<Result>();
    const [error, setError] = useState("");
    const [busy, setBusy] = useState<"preview" | "save">();
    const [reference, remember] = useState(agent ? {id: agent.id, revision: agent.revision} : undefined);
    const [saved, setSaved] = useState(false);
    const [open, setOpen] = useState(!!agent || !!seed || !!prepared);
    const report = useRef<HTMLDivElement>(null);
    const messages = useRef<HTMLDivElement>(null);
    const addresses = input === "page" || input === "sources",
        multi = addresses && (group === "web" || group === "research");
    const file = input === "document" || input === "pair";
    const count = input === "pair" ? left.length + compare.length : source.length;
    const sample = examples(tool, ko);
    const ai = isAI(tool) || !!draft.steps.length;
    function reset() {
        setResult(undefined);
        setSaved(false);
        setError("");
    }
    function change(v: Partial<Recipe>) {
        reset();
        setDraft((old) => ({...old, ...v, ...(!isAI(tool) && v.steps?.length === 0 ? {instruction: ""} : {})}));
    }
    const inputs = () =>
        input === "market"
            ? draft.inputs
            : input === "account"
              ? []
              : input === "pair"
                ? [left, compare]
                : addresses
                  ? source
                        .split(/\r?\n/)
                        .map((s) => s.trim())
                        .filter(Boolean)
                  : [source];
    async function submit(account?: Address) {
        if (busy || reading !== undefined) return;
        setError("");
        setSaved(false);
        const parsed = planSchema.safeParse({...draft, inputs: inputs()});
        if (!parsed.success) {
            const code = parsed.error.issues[0]?.message ?? "";
            setError(
                !draft.name.trim()
                    ? ko
                        ? "에이전트 이름을 입력해 주세요."
                        : "Enter an agent name."
                    : count > limit.text
                      ? issue("length", ko)
                      : input !== "account" && inputs().every((s) => !s.trim())
                        ? ko
                            ? "먼저 자료를 입력하세요."
                            : "Enter source information first."
                        : issue(code, ko),
            );
            requestAnimationFrame(() => messages.current?.scrollIntoView({block: "center"}));
            return;
        }
        if (account && !scheduleSchema.safeParse(schedule).success) {
            setError(ko ? "예약 설정을 확인하세요." : "Check the schedule.");
            return;
        }
        setBusy(account ? "save" : "preview");
        try {
            if (account) {
                remember(await save(account, parsed.data, schedule, reference));
                setSaved(true);
                trackEngagement({event: "market_tool_saved", locale: ko ? "ko" : "en"});
            } else {
                setResult(undefined);
                const answer = await preview(parsed.data, input === "account" ? owner : undefined);
                setResult(answer);
                trackEngagement({event: "market_tool_preview", locale: ko ? "ko" : "en"});
                requestAnimationFrame(() => report.current?.focus({preventScroll: false}));
            }
        } catch (e) {
            setError(failure(e, ko));
            requestAnimationFrame(() => messages.current?.scrollIntoView({block: "center"}));
        } finally {
            setBusy(undefined);
        }
    }

    const saveControls = (account: Address) => (
        <>
            <p className="kit-muted">
                {ko
                    ? "입력과 설정은 암호화해 저장하고, 결과는 30일간 보관해요."
                    : "Inputs and settings are stored encrypted. Results are kept for 30 days."}
                {ai && (ko ? " 예약 실행에도 AI 한도가 적용돼요." : " Scheduled runs share AI limits.")}
            </p>
            {reference && (
                <p className="kit-muted">
                    {ko ? "수정하면 다음 실행이 새 비교 기준이 됩니다." : "The next run sets a new baseline after edits."}
                </p>
            )}
            <button
                className="mapae-action mapae-action-primary"
                type="button"
                disabled={!!busy || saved || reading !== undefined}
                onClick={() => void submit(account)}
            >
                <SaveIcon size={16} />
                {reference ? (ko ? "수정 저장" : "Save changes") : ko ? "에이전트 저장" : "Save agent"}
            </button>
            {saved && (
                <a className="kit-success" role="status" href="#tools/agents">
                    <CheckIcon size={16} />
                    {ko ? "저장했어요. 내 에이전트 열기" : "Saved. Open My agents"}
                    <ChevronRightIcon size={16} />
                </a>
            )}
        </>
    );
    const docs = (second: boolean) => {
        const first = input === "pair";
        const value = first ? (second ? compare : left) : source;
        const edit = (text: string) => {
            reset();
            (first ? (second ? setCompare : setLeft) : setSource)(text);
        };
        const text = first
            ? (ko ? "문서 " : "Document ") + (second ? "B" : "A")
            : input === "text"
              ? ko
                  ? "참고 자료와 요청"
                  : "Brief and facts"
              : ko
                ? "분석할 원문"
                : "Source text";
        return (
            <div className="kit-field" key={text}>
                <strong>{text}</strong>
                {file && (
                    <DocumentInput
                        ko={ko}
                        disabled={!!busy || reading !== undefined}
                        onBusy={(yes) => setReading(yes ? Number(second) : undefined)}
                        onText={edit}
                    />
                )}
                <textarea
                    rows={first ? 5 : 8}
                    disabled={reading === Number(second)}
                    value={value}
                    onChange={(e) => edit(e.target.value)}
                    aria-label={text}
                    placeholder={ko ? "여기에 텍스트를 붙여 넣거나 직접 입력하세요." : "Paste or enter your source text."}
                />
            </div>
        );
    };
    const needsCount = ["evidence", "products", "competitors", "trends"].includes(tool);
    const mainLabel = addresses
        ? (ko ? "공개 HTTPS 주소" : "Public HTTPS URL") +
          (multi ? (needsCount ? (ko ? " (2~5개)" : " (2–5)") : ko ? " (최대 5개)" : " (up to 5)") : "")
        : input === "repository"
          ? ko
              ? "GitHub 소유자/저장소"
              : "GitHub owner/repository"
          : input === "transaction"
            ? ko
                ? "GIWA 트랜잭션 해시"
                : "GIWA transaction hash"
            : ko
              ? "GIWA 공개 주소"
              : "GIWA public address";
    const placeholder = addresses
        ? "https://example.com/" + (multi ? "\nhttps://example.org/" : "")
        : input === "repository"
          ? "ethereum/go-ethereum"
          : "0x…";
    const title = agent?.plan.name ?? seed?.name ?? label(tool, lang);
    return (
        <div className="kit-editor">
            <a className="kit-back" href={agent ? "#tools/agents" : seed && !shared ? "#tools/templates" : "#tools"}>
                <ArrowLeftIcon size={15} aria-hidden="true" />
                {agent
                    ? ko
                        ? "내 에이전트"
                        : "My agents"
                    : seed && !shared
                      ? ko
                          ? "템플릿 목록"
                          : "Templates"
                      : ko
                        ? "도구 목록"
                        : "All tools"}
            </a>
            <h1>{title}</h1>
            <p className="kit-lead">{hint[t]}</p>
            {prepared && (
                <p className="kit-note">
                    {ko
                        ? "자료와 실행 일정을 확인한 뒤 실행하거나 저장하세요."
                        : "Check the sources and schedule before running or saving this draft."}
                </p>
            )}
            {shared && (
                <p className="kit-note">
                    {ko
                        ? "공유받은 템플릿입니다. 지시와 각 단계를 확인하고 내 자료를 입력하세요. 실행과 예약은 직접 선택해야 합니다."
                        : "Shared template. Review all instructions and steps before entering your data. No run or schedule starts automatically."}
                </p>
            )}
            <div className="kit-grid">
                <section className="kit-paper">
                    <fieldset disabled={!!busy}>
                        <div className="kit-line">
                            <h2>{title === label(tool, lang) ? (ko ? "입력" : "Input") : label(tool, lang)}</h2>
                            {input === "address" && !source && (
                                <ConnectedAddress ko={ko} choose={(address) => {
                                    reset();
                                    setSource(address);
                                }} />
                            )}
                            {sample.length > 0 && !source && !left && !compare && (
                                <button
                                    className="kit-link"
                                    type="button"
                                    onClick={() => {
                                        reset();
                                        if (input === "pair") {
                                            setLeft(sample[0]!);
                                            setCompare(sample[1]!);
                                        } else {
                                            setSource(sample.join("\n"));
                                            if (!draft.focus && tool === "releases")
                                                setDraft({...draft, focus: SOURCES[lang] + "/giwa-chain/readme.md"});
                                            if (!draft.focus && tool === "evidence") setDraft({...draft, focus: "Sepolia"});
                                        }
                                    }}
                                >
                                    {input === "address"
                                        ? ko ? "마패 아케이드 주소로 예시 입력" : "Use the MAPAE Arcade example"
                                        : ko ? "예시 입력" : "Try an example"}
                                </button>
                            )}
                        </div>
                        {file || input === "text" ? (
                            <>
                                {docs(false)}
                                {input === "pair" && docs(true)}
                                <div className="kit-meter" data-over={count > limit.text}>
                                    {count.toLocaleString("en-US")} / 16,000
                                </div>
                                {input === "pair" && left && compare && count <= limit.text && (
                                    <DocumentDiff before={left} after={compare} ko={ko} />
                                )}
                            </>
                        ) : input === "market" ? (
                            <>
                                {[
                                    ko ? "가격 차이 · 절댓값 %" : "Absolute premium · %",
                                    ko ? "시간당 펀딩비 · 절댓값 %" : "Absolute hourly funding · %",
                                ].map((title, i) => (
                                    <label key={i} className="kit-field">
                                        {title}
                                        <input
                                            type="text"
                                            inputMode="decimal"
                                            maxLength={10}
                                            value={draft.inputs[i]}
                                            onChange={(e) => {
                                                reset();
                                                setDraft({
                                                    ...draft,
                                                    inputs: draft.inputs.map((x, j) => (j === i ? e.target.value : x)),
                                                });
                                            }}
                                        />
                                    </label>
                                ))}
                                <p className="kit-muted">
                                    {ko
                                        ? "BTC·ETH의 Binance USDT 현물과 Hyperliquid 무기한 선물 표시 가격을 비교합니다. 누락되거나 시각이 맞지 않는 항목은 보류합니다."
                                        : "BTC and ETH spot on Binance versus Hyperliquid perpetual marks in USDT. Missing or misaligned observations stay unassessed."}
                                </p>
                            </>
                        ) : input === "account" ? (
                            <p className="kit-note">
                                {ko
                                    ? "내 계정의 최근 30일간 확정된 예약 결제만 분석해요."
                                    : "Analyzes confirmed scheduled payments from your account over the last 30 days."}
                            </p>
                        ) : (
                            <label className="kit-field">
                                {mainLabel}
                                {multi ? (
                                    <textarea
                                        rows={4}
                                        placeholder={placeholder}
                                        value={source}
                                        autoCapitalize="none"
                                        spellCheck={false}
                                        onChange={(e) => {
                                            reset();
                                            setSource(e.target.value);
                                        }}
                                    />
                                ) : (
                                    <input
                                        type="text"
                                        placeholder={placeholder}
                                        value={source}
                                        autoCapitalize="none"
                                        spellCheck={false}
                                        onChange={(e) => {
                                            reset();
                                            setSource(e.target.value);
                                        }}
                                    />
                                )}
                            </label>
                        )}
                        {addresses && (
                            <p className="kit-muted">
                                {multi ? (ko ? "한 줄에 주소 하나를 입력하세요. " : "One URL per line. ") : ""}
                                {ko
                                    ? "수집이 허용된 페이지만 확인합니다. 로그인, 리디렉션 또는 JavaScript가 필요한 페이지는 읽을 수 없습니다."
                                    : "Use permitted public URLs. No sign-in, redirects or page scripts."}
                            </p>
                        )}
                        {(group === "web" ||
                            input === "sources" ||
                            tool === "pricing" ||
                            tool === "outliers" ||
                            tool === "whales" ||
                            tool === "releases") && (
                            <label className="kit-field">
                                {tool === "releases"
                                    ? ko
                                        ? "프로젝트 공지 URL (선택)"
                                        : "Announcement URL (optional)"
                                    : tool === "whales"
                                      ? ko
                                          ? `건별 입출금 기준 · ${MOCK_USDC.symbol}`
                                          : `Incoming or outgoing threshold · ${MOCK_USDC.symbol}`
                                      : tool === "outliers"
                                        ? ko
                                            ? `건별 출금 기준 · ${MOCK_USDC.symbol}`
                                            : `Per-transfer threshold · ${MOCK_USDC.symbol}`
                                        : group === "research"
                                          ? ko
                                              ? "우선 살펴볼 키워드 (선택)"
                                              : "Prioritize keyword (optional)"
                                          : ko
                                            ? "포함할 키워드 (선택)"
                                            : "Match keyword (optional)"}
                                <input
                                    type="text"
                                    maxLength={120}
                                    value={draft.focus}
                                    onChange={(e) => {
                                        reset();
                                        setDraft({...draft, focus: e.target.value});
                                    }}
                                />
                            </label>
                        )}
                        {tool === "whales" && (
                            <p className="kit-muted">
                                {ko
                                    ? "GIWA Sepolia에서 지정한 주소의 테스트 토큰 이체를 확인합니다. 첫 실행은 최근 1만 블록, 이후에는 이전에 확인한 블록 다음부터 읽습니다."
                                    : "Checks test token transfers for this address on GIWA Sepolia, starting with the latest 10,000 blocks and continuing after the last check."}
                            </p>
                        )}
                        <Workflow recipe={recipeOf(draft)} ko={ko} change={change} />
                        <p className="kit-muted">
                            {ai
                                ? ko
                                    ? "입력한 자료와 요청을 Cloudflare AI에 보냅니다. 개인정보와 인증 정보는 빼주세요."
                                    : "Running sends the source and instructions to Cloudflare AI. Remove personal data and credentials."
                                : ko
                                  ? "결제나 지갑 서명 없이 실행할 수 있습니다."
                                  : "Runs require no payment or spending approval."}
                        </p>
                        <button
                            disabled={reading !== undefined}
                            className="mapae-action mapae-action-primary kit-wide"
                            type="button"
                            onClick={() => void submit()}
                        >
                            {busy === "preview" ? <SpinnerIcon className="mapae-spinner" size={17} /> : <PlayIcon size={15} />}
                            {busy === "preview" ? (ko ? "실행 중…" : "Running…") : ko ? "지금 실행" : "Run now"}
                        </button>
                    </fieldset>
                    <div aria-live="polite" ref={messages}>
                        {error && (
                            <p role="alert" className="mkt-error">
                                {error}
                            </p>
                        )}
                    </div>
                </section>
                <aside className="kit-options">
                    {(result || busy === "preview") && (
                        <section className="kit-outputs" ref={report} tabIndex={-1} aria-label={ko ? "실행 결과" : "Result"}>
                            <h2>{ko ? "실행 결과" : "Result"}</h2>
                            {result ? (
                                <Report key={result.at} result={result} ko={ko} />
                            ) : (
                                <p role="status" className="kit-muted">
                                    {ko ? "처리 중…" : "Running…"}
                                </p>
                            )}
                        </section>
                    )}
                    {draft.steps.length > 0 && <Path recipe={draft} ko={ko} />}
                    <details className="kit-save" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
                        <DetailsSummary>
                            <ClockIcon size={16} />
                            {ko ? "에이전트로 저장 · 예약" : "Save agent and schedule"}
                        </DetailsSummary>
                        {open && (
                            <fieldset disabled={!!busy}>
                                <label className="kit-field">
                                    {ko ? "에이전트 이름" : "Agent name"}
                                    <input
                                        type="text"
                                        maxLength={56}
                                        value={draft.name}
                                        onChange={(e) => change({name: e.target.value})}
                                    />
                                </label>
                                <Schedule
                                    firstMatch={tool === "whales" || tool === "signals"}
                                    ko={ko}
                                    schedule={schedule}
                                    change={(v) => {
                                        setSaved(false);
                                        setSchedule({...schedule, ...v});
                                    }}
                                />
                                {owner ? (
                                    saveControls(owner)
                                ) : (
                                    <Account
                                        guestIntro={
                                            <div>
                                                <p className="mkt-quiet">
                                                    {ko
                                                        ? "설정과 실행 기록을 저장하려면 로그인하세요."
                                                        : "Sign in to save these settings and keep a run history."}
                                                </p>
                                            </div>
                                        }
                                    >
                                        {(a) => saveControls(a.owner)}
                                    </Account>
                                )}
                            </fieldset>
                        )}
                    </details>
                    <Share recipe={recipeOf(draft)} ko={ko} />
                    {(addresses || group === "chain" || input === "repository") && (
                        <p className="kit-muted">
                            {ko
                                ? "‘지금 실행’은 한 번만 확인합니다. 이전 결과와 비교하려면 에이전트로 저장한 뒤 ‘내 에이전트’에서 실행하세요."
                                : "Run now checks once. To compare results over time, save the tool and run it from My agents."}
                        </p>
                    )}
                </aside>
            </div>
        </div>
    );
}
