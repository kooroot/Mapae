import {GIWA_NODE, SOURCES} from "../briefing/topics";
import {fromRequest} from "./draft";
import {
    ActivityIcon,
    ArrowRightIcon,
    BagIcon,
    BlocksIcon,
    BroadcastIcon,
    CheckIcon,
    ChevronRightIcon,
    CloseIcon,
    CodeToolsIcon,
    CoinsIcon,
    CompareIcon,
    ConsoleIcon,
    ConversationIcon,
    DeliveryIcon,
    DocumentsIcon,
    EvidenceIcon,
    InspectIcon,
    LayersIcon,
    MailIcon,
    MarketChartIcon,
    NewsIcon,
    PeopleIcon,
    ReceiptIcon,
    ResearchIcon,
    RingingBellIcon,
    SearchDocumentIcon,
    SearchIcon,
    SiteStatusIcon,
    TableIcon,
    TasksIcon,
    TimerIcon,
    TranslateIcon,
    TrendIcon,
    WalletIcon,
    WorkIcon,
    WritingIcon,
    type MapaeIcon,
} from "../../brand/icons";
import {useState} from "react";
import {useLocale} from "../../lib/locale";
import {Account} from "../Account";
import {catalog, groups, isTool, isReview, label, tools, type Group, type Tool} from "./catalog";
import {Editor} from "./Editor";
import {Agents} from "./Library";
import {Path} from "./Recipe";
import {fromFragment, starters} from "./templates";
import {ReviewDialog} from "./ReviewDialog";
import {uuid} from "./model";
import "./tools.css";

const sections: Record<Group, MapaeIcon> = {
    web: BroadcastIcon,
    research: ResearchIcon,
    documents: DocumentsIcon,
    developers: CodeToolsIcon,
    chain: BlocksIcon,
    writing: WritingIcon,
};
const art: Record<Tool, MapaeIcon> = {
    price: TrendIcon,
    stock: DeliveryIcon,
    notices: RingingBellIcon,
    changes: CompareIcon,
    jobs: WorkIcon,
    evidence: EvidenceIcon,
    signals: ActivityIcon,
    whales: ResearchIcon,
    company: InspectIcon,
    competitors: PeopleIcon,
    products: BagIcon,
    news: NewsIcon,
    trends: MarketChartIcon,
    pdf: SearchDocumentIcon,
    compare: CompareIcon,
    receipt: ReceiptIcon,
    table: TableIcon,
    translation: TranslateIcon,
    giwa: BlocksIcon,
    api: ConsoleIcon,
    uptime: SiteStatusIcon,
    releases: LayersIcon,
    latency: TimerIcon,
    pricing: CoinsIcon,
    wallet: WalletIcon,
    transaction: SearchIcon,
    assets: ActivityIcon,
    outliers: RingingBellIcon,
    costs: ReceiptIcon,
    orders: EvidenceIcon,
    blog: WritingIcon,
    social: ConversationIcon,
    description: TasksIcon,
    newsletter: MailIcon,
    localize: TranslateIcon,
};
const categories = Object.keys(groups) as Group[];
type Filter = {group: Group | "all"; query: string};

function Directory({ko, filter, change}: {ko: boolean; filter: Filter; change: (next: Filter) => void}) {
    const {group: active, query} = filter;
    const t = ko ? 0 : 1;
    const lang = ko ? "ko" : "en";
    const terms = query.toLowerCase().trim().split(/\s+/);
    const hits = tools
        .filter((key) => {
            const def = catalog[key];
            const text = [key, ...def.title, ...def.hint, ...groups[def.group]].join(" ").toLowerCase();
            return (active === "all" || def.group === active) && terms.every((q) => text.includes(q));
        })
        .sort((a, b) => Number(isReview(b)) - Number(isReview(a)));
    return (
        <div className="kit-directory">
            <aside aria-label={ko ? "분야" : "Categories"}>
                <button type="button" aria-pressed={active === "all"} onClick={() => change({...filter, group: "all"})}>
                    <LayersIcon size={17} />
                    {ko ? "전체 도구" : "All tools"}
                    <small>{tools.length}</small>
                </button>
                {categories.map((k) => {
                    const Icon = sections[k];
                    return (
                        <button type="button" aria-pressed={active === k} onClick={() => change({...filter, group: k})} key={k}>
                            <Icon size={17} />
                            {groups[k][t]}
                            <small>
                                {active === k ? <CheckIcon size={14} /> : tools.filter((tool) => catalog[tool].group === k).length}
                            </small>
                        </button>
                    );
                })}
            </aside>
            <section className="kit-index">
                <div className="kit-line">
                    <select
                        className="kit-category"
                        aria-label={ko ? "분야" : "Categories"}
                        value={active}
                        onChange={(event) => change({...filter, group: event.target.value as Filter["group"]})}
                    >
                        <option value="all">{ko ? "전체 도구" : "All tools"}</option>
                        {categories.map((item) => (
                            <option key={item} value={item}>
                                {groups[item][t]}
                            </option>
                        ))}
                    </select>
                    <h2>
                        {query.trim()
                            ? ko
                                ? "검색 결과"
                                : "Search results"
                            : active === "all"
                              ? ko
                                  ? "전체 도구"
                                  : "All tools"
                              : groups[active][t]}
                    </h2>
                    <span aria-live="polite" className="kit-muted">
                        {hits.length}
                        {ko ? "개" : hits.length === 1 ? " tool" : " tools"}
                    </span>
                </div>
                {hits.length ? (
                    <div className="kit-items">
                        {hits.map((k) => {
                            const Icon = art[k];
                            return (
                                <a href={"#tools/" + k} key={k}>
                                    <span className="kit-icon">
                                        <Icon size={20} />
                                    </span>
                                    <div>
                                        <h3>{label(k, lang)}</h3>
                                        <p>{catalog[k].hint[t]}</p>
                                    </div>
                                    <ChevronRightIcon size={16} />
                                </a>
                            );
                        })}
                    </div>
                ) : (
                    <div className="kit-empty">
                        <p>{ko ? "일치하는 도구가 없어요." : "No matching tools."}</p>
                        <button className="mapae-action mapae-action-secondary" type="button" onClick={() => change({group: "all", query: ""})}>
                            {ko ? "전체 보기" : "Show all"}
                        </button>
                    </div>
                )}
            </section>
        </div>
    );
}
function Templates({ko}: {ko: boolean}) {
    return (
        <section className="kit-templates">
            <p className="kit-lead">
                {ko
                    ? "템플릿을 고르고 내 자료를 넣으면 저장하기 전에 결과를 볼 수 있습니다."
                    : "Choose a template and try it with your own data before saving."}
            </p>
            <div className="kit-examples">
                {starters(ko ? "ko" : "en").map((seed, i) => (
                    <a key={i} href={"#tools/templates/" + i}>
                        <div className="kit-line">
                            <small>{groups[catalog[seed.tool].group][ko ? 0 : 1]}</small>
                            <ArrowRightIcon size={18} />
                        </div>
                        <h2>{seed.name}</h2>
                        <Path recipe={seed} ko={ko} />
                        <p>{seed.instruction}</p>
                    </a>
                ))}
            </div>
        </section>
    );
}
export function Tools({fragment, request}: {fragment: string; request?: string}) {
    const {locale} = useLocale(),
        ko = locale === "ko";
    const [filter, change] = useState<Filter>({group: "all", query: ""});
    const [, route, key, ...extra] = fragment.split("/");
    const tabs = [
        ["#tools", ko ? "도구 찾기" : "Explore"],
        ["#tools/templates", ko ? "템플릿" : "Templates"],
        ["#tools/agents", ko ? "내 에이전트" : "My agents"],
    ];
    const list = tabs.some(([href]) => href === fragment);
    const seed =
        route === "shared"
            ? fromFragment(fragment)
            : route === "templates" && key && /^[0-5]$/.test(key)
              ? starters(locale)[Number(key)]
              : null;
    const node = fragment === "#tools/releases/giwa";
    const tool = node ? "releases" : (seed?.tool ?? (isTool(route) && !key && !isReview(route) ? route : null));
    const prepared = node
        ? fromRequest("releases", locale, GIWA_NODE + " " + SOURCES[locale] + "/giwa-chain/readme.md")
        : request && tool
          ? fromRequest(tool, locale, request)
          : undefined;
    const invalid = (
        <div className="kit-empty">
            <h1>{ko ? "이 도구를 찾을 수 없습니다" : "Tool not found"}</h1>
            <a className="mapae-action mapae-action-secondary" href="#tools">
                {ko ? "도구 찾기" : "Explore tools"}
            </a>
        </div>
    );
    const privateTool = tool && catalog[tool].input === "account" ? tool : null;
    const auth = (route === "agents" && !key) || (route === "edit" && uuid.safeParse(key).success) || privateTool;
    const directory = <Directory ko={ko} filter={filter} change={change} />;
    return (
        <div className="mk-space kit">
            {list && (
                <>
                    <header className="mk-space-head kit-intro">
                        <h1>{ko ? "도구함" : "Tools"}</h1>
                        {fragment === "#tools" && (
                            <div className="kit-search">
                                <SearchIcon size={18} aria-hidden="true" />
                                <input
                                    type="search"
                                    value={filter.query}
                                    maxLength={80}
                                    onChange={(e) => change({...filter, query: e.target.value})}
                                    aria-label={ko ? "도구 검색" : "Search tools"}
                                    placeholder={ko ? "이름이나 용도로 검색" : "Search by name or purpose"}
                                />
                                {filter.query && (
                                    <button
                                        type="button"
                                        aria-label={ko ? "검색 지우기" : "Clear search"}
                                        onClick={() => change({...filter, query: ""})}
                                    >
                                        <CloseIcon size={16} aria-hidden="true" />
                                    </button>
                                )}
                            </div>
                        )}
                    </header>
                    <nav className="mk-subnav" aria-label={ko ? "도구함" : "Tools"}>
                        {tabs.map(([href, text]) => (
                            <a key={href} href={href} aria-current={href === fragment ? "page" : undefined}>
                                {text}
                            </a>
                        ))}
                    </nav>
                </>
            )}
            {extra.length ? (
                invalid
            ) : fragment === "#tools" ? (
                directory
            ) : fragment === "#tools/templates" ? (
                <Templates ko={ko} />
            ) : seed && isReview(seed.tool) ? (
                <>
                    {directory}
                    <ReviewDialog key={fragment} ko={ko} tool={seed.tool} shared={seed} close={() => location.replace("#tools")} />
                </>
            ) : auth ? (
                <Account
                    key={fragment}
                    illustration="courier"
                    guestIntro={
                        <div>
                            {list ? (
                                <h2>{ko ? "저장한 도구와 실행 기록" : "Saved tools and run history"}</h2>
                            ) : (
                                <h1>{privateTool ? label(privateTool, locale) : ko ? "내 에이전트" : "My agents"}</h1>
                            )}
                            <p className="mkt-quiet">
                                {privateTool === "costs"
                                    ? ko
                                        ? "로그인하면 최근 30일간 정산된 예약 결제 금액을 확인할 수 있습니다."
                                        : "Sign in to see settled scheduled payments from the last 30 days."
                                    : ko
                                      ? "로그인하면 예약 일정을 바꾸고 이전 결과를 다시 볼 수 있습니다."
                                      : "Sign in to edit schedules and revisit earlier results."}
                            </p>
                        </div>
                    }
                    guest={
                        <a className="mk-head-link" href={list ? "#tools/templates" : "#tools"}>
                            {list ? (ko ? "템플릿 둘러보기" : "Explore templates") : ko ? "도구 목록으로" : "All tools"}
                            <ChevronRightIcon size={15} aria-hidden="true" />
                        </a>
                    }
                >
                    {(user) =>
                        privateTool ? (
                            <Editor
                                key={user.owner}
                                ko={ko}
                                tool={privateTool}
                                prepared={prepared}
                                owner={user.owner}
                                seed={seed ?? undefined}
                                shared={route === "shared"}
                            />
                        ) : (
                            <Agents key={user.owner} owner={user.owner} ko={ko} edit={route === "edit" ? key : undefined} />
                        )
                    }
                </Account>
            ) : tool ? (
                <Editor key={fragment} ko={ko} tool={tool} prepared={prepared} seed={seed ?? undefined} shared={route === "shared"} />
            ) : (
                invalid
            )}
        </div>
    );
}
