export const groups = {
    web: ["웹 모니터링", "Web monitoring"],
    research: ["AI 리서치", "AI research"],
    documents: ["문서 처리", "Documents"],
    developers: ["개발자 도구", "Developer tools"],
    chain: ["GIWA 온체인", "GIWA on-chain"],
    writing: ["콘텐츠 제작", "Content creation"],
} as const;
export type Group = keyof typeof groups;
export type Language = "ko" | "en";
type Input = "page" | "sources" | "document" | "pair" | "text" | "repository" | "address" | "transaction" | "account" | "listing";
type Definition = {group: Group; input: Input; title: [string, string]; hint: [string, string]};
export const catalog = {
    price: {
        group: "web",
        input: "page",
        title: ["가격 변동 감지", "Price changes"],
        hint: ["상품 가격이 이전 확인 때와 어떻게 달라졌는지 봐요.", "Track listed prices and compare them with the last check."],
    },
    stock: {
        group: "web",
        input: "page",
        title: ["재고 확인", "Stock availability"],
        hint: ["구매 가능, 품절, 예약 상태를 구분해요.", "Detect availability, sold-out and preorder notices."],
    },
    notices: {
        group: "web",
        input: "page",
        title: ["공지사항 추적", "Announcement tracker"],
        hint: ["새로 올라온 공지와 원문 링크를 모아요.", "Find new announcements and their source links."],
    },
    changes: {
        group: "web",
        input: "page",
        title: ["웹페이지 변경 감지", "Page changes"],
        hint: ["본문에서 추가되거나 사라진 문장을 찾아요.", "See which lines appeared or disappeared."],
    },
    jobs: {
        group: "web",
        input: "page",
        title: ["채용 공고 추적", "Job tracker"],
        hint: ["직무 키워드에 맞는 새 공고를 찾아요.", "Track new vacancies by role or keyword."],
    },
    company: {
        group: "research",
        input: "sources",
        title: ["기업 분석", "Company profile"],
        hint: ["공개 자료에서 사업, 고객, 근거를 정리해요.", "Map business activities, customers and evidence."],
    },
    competitors: {
        group: "research",
        input: "sources",
        title: ["경쟁사 비교", "Competitor comparison"],
        hint: ["여러 회사의 강점과 차이를 항목별로 비교해요.", "Compare positioning, strengths and gaps across companies."],
    },
    products: {
        group: "research",
        input: "sources",
        title: ["제품 비교", "Product comparison"],
        hint: ["기능, 가격, 조건을 출처에 맞춰 대조해요.", "Compare features, listed prices and terms with sources."],
    },
    news: {
        group: "research",
        input: "sources",
        title: ["뉴스 요약", "News digest"],
        hint: ["기사별 사건과 날짜를 출처와 함께 요약해요.", "Summarize events, dates and sources across articles."],
    },
    trends: {
        group: "research",
        input: "sources",
        title: ["트렌드 리포트", "Trend report"],
        hint: ["자료마다 반복되는 주제와 반대 근거를 살펴요.", "Find recurring themes and counterexamples across sources."],
    },
    pdf: {
        group: "documents",
        input: "document",
        title: ["PDF 분석", "PDF analysis"],
        hint: ["핵심 주장과 수치, 확인할 부분을 페이지별로 정리해요.", "Extract key points, figures and questions by page."],
    },
    compare: {
        group: "documents",
        input: "pair",
        title: ["문서 비교", "Document comparison"],
        hint: ["두 버전의 추가·삭제 문장과 달라진 조건을 비교해요.", "Review additions, deletions and changed terms."],
    },
    receipt: {
        group: "documents",
        input: "document",
        title: ["영수증 분석", "Receipt analysis"],
        hint: ["사진이나 문서에서 항목, 합계, 날짜를 읽어요.", "Read line items, totals and dates from images or documents."],
    },
    table: {
        group: "documents",
        input: "document",
        title: ["표 데이터 추출", "Table extraction"],
        hint: ["문서의 행과 열을 표로 만들고 CSV로 내려받아요.", "Reconstruct a table and download the rows as CSV."],
    },
    translation: {
        group: "documents",
        input: "document",
        title: ["다국어 문서 번역", "Document translation"],
        hint: ["원문의 항목과 숫자를 보존해 번역해요.", "Translate while retaining structure and numbers."],
    },
    giwa: {
        group: "developers",
        input: "listing",
        title: ["GIWA 운영 점검", "GIWA readiness check"],
        hint: ["기와 공지, 서비스 상태, 상품별 x402 결제 조건", "Check GIWA notices, service status and a listing’s x402 offer."],
    },
    api: {
        group: "developers",
        input: "page",
        title: ["API 상태 점검", "API status"],
        hint: ["공개 GET 응답 코드와 JSON 형식을 확인해요.", "Check a public GET response and validate JSON."],
    },
    uptime: {
        group: "developers",
        input: "page",
        title: ["웹사이트 가동 확인", "Site availability"],
        hint: ["접속 성공과 중단, 복구 시점을 확인해요.", "Track availability, interruptions and recovery."],
    },
    releases: {
        group: "developers",
        input: "repository",
        title: ["GitHub 릴리스 추적", "GitHub releases"],
        hint: ["최근 정식 버전과 출시 일자, 변경 내역을 찾아요.", "Follow the latest stable release, date and notes."],
    },
    latency: {
        group: "developers",
        input: "page",
        title: ["응답 속도 분석", "Response times"],
        hint: ["세 차례 응답의 중앙값과 범위를 비교해요.", "Measure median time to headers and range over three requests."],
    },
    pricing: {
        group: "developers",
        input: "page",
        title: ["API 요금 변경 감지", "API pricing changes"],
        hint: ["요금표의 비용, 호출 단위, 무료 한도를 추적해요.", "Watch pricing, request units and free tiers."],
    },
    wallet: {
        group: "chain",
        input: "address",
        title: ["지갑 모니터링", "Wallet monitor"],
        hint: ["공개 주소의 ETH와 테스트 토큰 잔액을 추적해요.", "Monitor ETH and test token balances for an address."],
    },
    transaction: {
        group: "chain",
        input: "transaction",
        title: ["거래 분석", "Transaction analysis"],
        hint: ["해시로 처리 상태, 가스 사용량, 토큰 전송을 확인해요.", "Inspect a hash for status, gas used and token transfers."],
    },
    assets: {
        group: "chain",
        input: "address",
        title: ["자산 변동 리포트", "Asset changes"],
        hint: ["최근 1만 블록의 순이동과 구간별 입출금을 봐요.", "See net flows and intervals over the last 10,000 blocks."],
    },
    outliers: {
        group: "chain",
        input: "address",
        title: ["이상 지출 감지", "Spending alerts"],
        hint: ["정한 금액 이상의 테스트 토큰 출금을 찾아요.", "Identify outgoing transfers at or above your threshold."],
    },
    orders: {
        group: "chain",
        input: "account",
        title: ["내 예약 주문 검수", "Review scheduled orders"],
        hint: ["최근 7일간의 정산, 수령 내역, 결제 확인서 대조", "Check settlement, delivery and receipt details separately for the past seven days."],
    },
    costs: {
        group: "chain",
        input: "account",
        title: ["에이전트별 비용 분석", "Agent spending"],
        hint: ["내 예약 결제에서 에이전트별로 확정된 지출을 집계해요.", "Group confirmed spending from your scheduled purchases by agent."],
    },
    blog: {
        group: "writing",
        input: "text",
        title: ["블로그 글 작성", "Blog post"],
        hint: ["제공한 사실로 제목과 소제목이 있는 글을 만들어요.", "Draft a structured article from your notes."],
    },
    social: {
        group: "writing",
        input: "text",
        title: ["SNS 콘텐츠", "Social posts"],
        hint: ["같은 주제로 짧은 게시물 세 가지를 만들어요.", "Create three short variations for social channels."],
    },
    description: {
        group: "writing",
        input: "text",
        title: ["상품 설명", "Product copy"],
        hint: ["특징과 사용 장면을 중심으로 소개문을 만들어요.", "Turn features and use cases into a listing."],
    },
    newsletter: {
        group: "writing",
        input: "text",
        title: ["뉴스레터", "Newsletter"],
        hint: ["제목과 미리보기, 본문을 함께 작성해요.", "Draft a subject, preview and newsletter body."],
    },
    localize: {
        group: "writing",
        input: "text",
        title: ["다국어 콘텐츠", "Localized copy"],
        hint: ["두 언어로 독자에 맞는 소개문을 만들어요.", "Adapt a message for readers in two languages."],
    },
} as const satisfies Record<string, Definition>;
export type Tool = keyof typeof catalog;
export const tools = Object.keys(catalog) as Tool[];
export const isTool = (v: unknown): v is Tool => typeof v === "string" && Object.hasOwn(catalog, v);
export const isAI = (tool: Tool) => ["research", "documents", "writing"].includes(catalog[tool].group);
export const isReview = (tool: Tool) => tool === "giwa" || tool === "orders";
export const label = (tool: Tool, lang: Language) => catalog[tool].title[lang === "ko" ? 0 : 1];
export const chainSteps = ["summarize", "translate", "blog", "social", "description", "newsletter", "localize"] as const;
export type FollowUp = (typeof chainSteps)[number];
export function stepTitle(step: FollowUp, locale: Language) {
    if (step === "summarize") return locale === "ko" ? "핵심 요약" : "Summary";
    if (step === "translate") return locale === "ko" ? "번역" : "Translation";
    return label(step, locale);
}
export const languages = {
    ko: "한국어",
    en: "English",
    ja: "日本語",
    zh: "中文",
    fr: "Français",
    de: "Deutsch",
    es: "Español",
    vi: "Tiếng Việt",
} as const;
export const limit = {sources: 5, text: 16_000, agents: 12, schedules: 5, steps: 3, history: 30, lines: 120};
