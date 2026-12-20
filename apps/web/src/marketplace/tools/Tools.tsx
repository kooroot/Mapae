import {fromRequest} from "./draft";
import {
    Activity,
    ChevronRight,
    ArrowUpRight,
    BellRing,
    Blocks,
    BookOpenCheck,
    BriefcaseBusiness,
    ChartNoAxesCombined,
    Check,
    ClipboardList,
    CodeXml,
    Coins,
    FileDiff,
    FileSearch,
    Files,
    Globe2,
    Languages,
    Layers3,
    Mail,
    Newspaper,
    PackageCheck,
    PenLine,
    Radio,
    ReceiptText,
    ScanSearch,
    Search,
    ShoppingBag,
    MessagesSquare,
    SquareCode,
    Table2,
    Telescope,
    Timer,
    TrendingUp,
    Users,
    Wallet,
    X,
    type LucideIcon,
} from "lucide-react";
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

const sections: Record<Group, LucideIcon> = {
    web: Radio,
    research: Telescope,
    documents: Files,
    developers: CodeXml,
    chain: Blocks,
    writing: PenLine,
};
const art: Record<Tool, LucideIcon> = {
    price: TrendingUp,
    stock: PackageCheck,
    notices: BellRing,
    changes: FileDiff,
    jobs: BriefcaseBusiness,
    company: ScanSearch,
    competitors: Users,
    products: ShoppingBag,
    news: Newspaper,
    trends: ChartNoAxesCombined,
    pdf: FileSearch,
    compare: FileDiff,
    receipt: ReceiptText,
    table: Table2,
    translation: Languages,
    giwa: Blocks,
    api: SquareCode,
    uptime: Globe2,
    releases: Layers3,
    latency: Timer,
    pricing: Coins,
    wallet: Wallet,
    transaction: Search,
    assets: Activity,
    outliers: BellRing,
    costs: ReceiptText,
    orders: BookOpenCheck,
    blog: PenLine,
    social: MessagesSquare,
    description: ClipboardList,
    newsletter: Mail,
    localize: Languages,
};
const categories = Object.keys(groups) as Group[];
function Directory({ko}: {ko: boolean}) {
    const [active, set] = useState<Group | "all">("all"),
        [query, search] = useState("");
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
        <>
            <div className="kit-intro">
                <h1>{ko ? "도구함" : "Tools"}</h1>
                <div className="kit-search">
                    <Search size={19} />
                    <input
                        type="search"
                        value={query}
                        maxLength={80}
                        onChange={(e) => search(e.target.value)}
                        aria-label={ko ? "도구 검색" : "Search tools"}
                        placeholder={ko ? "도구 검색" : "Search tools"}
                    />
                    {query && (
                        <button type="button" aria-label={ko ? "검색 지우기" : "Clear search"} onClick={() => search("")}>
                            <X size={16} />
                        </button>
                    )}
                </div>
            </div>
            <div className="kit-directory">
                <aside aria-label={ko ? "분야" : "Categories"}>
                    <button type="button" aria-pressed={active === "all"} onClick={() => set("all")}>
                        <Layers3 size={17} />
                        {ko ? "전체 도구" : "All tools"}
                        <small>{tools.length}</small>
                    </button>
                    {categories.map((k) => {
                        const Icon = sections[k];
                        return (
                            <button type="button" aria-pressed={active === k} onClick={() => set(k)} key={k}>
                                <Icon size={17} />
                                {groups[k][t]}
                                <small>
                                    {active === k ? <Check size={14} /> : tools.filter((tool) => catalog[tool].group === k).length}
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
                            onChange={(event) => set(event.target.value as Group | "all")}
                        >
                            <option value="all">{ko ? "전체 도구" : "All tools"}</option>
                            {categories.map((item) => (
                                <option key={item} value={item}>
                                    {groups[item][t]}
                                </option>
                            ))}
                        </select>
                        <h2>{active === "all" ? (ko ? "전체 도구" : "All tools") : groups[active][t]}</h2>
                        <span aria-live="polite" className="kit-muted">
                            {hits.length}
                            {ko ? "개" : " tools"}
                        </span>
                    </div>
                    {hits.length ? (
                        <div className="kit-items">
                            {hits.map((k) => {
                                const Icon = art[k];
                                return (
                                    <a href={"#tools/" + k} key={k} data-group={catalog[k].group}>
                                        <span className="kit-icon">
                                            <Icon size={20} />
                                        </span>
                                        <div>
                                            <h3>{label(k, lang)}</h3>
                                            <p>{catalog[k].hint[t]}</p>
                                        </div>
                                        <ChevronRight size={16} />
                                    </a>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="kit-empty">
                            <p>{ko ? "일치하는 도구가 없어요." : "No matching tools."}</p>
                            <button
                                className="kit-btn"
                                type="button"
                                onClick={() => {
                                    set("all");
                                    search("");
                                }}
                            >
                                {ko ? "전체 보기" : "Show all"}
                            </button>
                        </div>
                    )}
                </section>
            </div>
        </>
    );
}
function Templates({ko}: {ko: boolean}) {
    return (
        <section className="kit-templates">
            <h1>{ko ? "작업 템플릿" : "Templates"}</h1>
            <p className="kit-lead">
                {ko
                    ? "기본 구성을 골라 내 자료와 지시를 더하세요. 저장하지 않고 먼저 실행해 볼 수 있어요."
                    : "Start with a workflow and supply your own data and directions. Try it before saving."}
            </p>
            <div className="kit-examples">
                {starters(ko ? "ko" : "en").map((seed, i) => (
                    <a key={i} href={"#tools/templates/" + i} data-group={catalog[seed.tool].group}>
                        <div className="kit-line">
                            <small>{groups[catalog[seed.tool].group][ko ? 0 : 1]}</small>
                            <ArrowUpRight size={18} />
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
    const [, route, key, ...extra] = fragment.split("/");
    const tabs = [
        ["#tools", ko ? "도구 찾기" : "Explore"],
        ["#tools/templates", ko ? "템플릿" : "Templates"],
        ["#tools/agents", ko ? "내 에이전트" : "My agents"],
    ];
    const active = route === "templates" || route === "shared" ? 1 : route === "edit" || route === "agents" ? 2 : 0;
    const seed =
        route === "shared"
            ? fromFragment(fragment)
            : route === "templates" && key && /^[0-5]$/.test(key)
              ? starters(locale)[Number(key)]
              : null;
    const tool = seed?.tool ?? (isTool(route) && !key && !isReview(route) ? route : null);
    const prepared = request && tool ? fromRequest(tool, locale, request) : undefined;
    const invalid = (
        <div className="kit-empty">
            <h2>{ko ? "이 링크를 열 수 없어요." : "Invalid tool link"}</h2>
            <a className="kit-btn" href="#tools">
                {ko ? "도구 찾기" : "Explore tools"}
            </a>
        </div>
    );
    const privateTool = tool && catalog[tool].input === "account" ? tool : null;
    const auth = (route === "agents" && !key) || (route === "edit" && uuid.safeParse(key).success) || privateTool;
    return (
        <div className="kit">
            <nav className="kit-nav" aria-label={ko ? "도구함" : "Tools"}>
                {tabs.map(([href, text], i) => (
                    <a key={href} href={href} aria-current={active === i ? "page" : undefined}>
                        {text}
                    </a>
                ))}
            </nav>
            {extra.length ? (
                invalid
            ) : fragment === "#tools" ? (
                <Directory ko={ko} />
            ) : fragment === "#tools/templates" ? (
                <Templates ko={ko} />
            ) : seed && isReview(seed.tool) ? (
                <>
                    <Directory ko={ko} />
                    <ReviewDialog ko={ko} tool={seed.tool} shared={seed} close={() => location.replace("#tools")} />
                </>
            ) : auth ? (
                <Account
                    guest={
                        <div className="kit-empty">
                            <h1>{privateTool ? label(privateTool, locale) : ko ? "내 에이전트" : "My agents"}</h1>
                            <p>
                                {privateTool === "costs"
                                    ? ko
                                        ? "로그인한 계정에서 확정된 예약 결제 비용을 확인하세요."
                                        : "Sign in to see your settled scheduled payments."
                                    : ko
                                      ? "로그인하면 저장한 도구와 실행 기록을 관리할 수 있어요."
                                      : "Sign in to manage saved agents and run history."}
                            </p>
                            <a className="kit-btn" href="#tools/templates">
                                {ko ? "템플릿 둘러보기" : "Explore templates"}
                            </a>
                        </div>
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
                <Editor ko={ko} tool={tool} prepared={prepared} seed={seed ?? undefined} shared={route === "shared"} />
            ) : (
                invalid
            )}
        </div>
    );
}
