export const groups = {
    web: ["웹 모니터링", "Web monitoring"],
    research: ["리서치·시장", "Research & markets"],
    documents: ["문서 처리", "Documents"],
    developers: ["개발자 도구", "Developer tools"],
    chain: ["GIWA 온체인", "GIWA on-chain"],
    writing: ["콘텐츠 제작", "Content creation"],
} as const;
export type Group = keyof typeof groups;
export type Language = "ko" | "en";
type Input = "page" | "sources" | "document" | "pair" | "text" | "repository" | "address" | "transaction" | "account" | "listing" | "market";
type Definition = {group: Group; input: Input; title: [string, string]; hint: [string, string]};
export const catalog = {
    price: {
        group: "web",
        input: "page",
        title: ["가격 변동 감지", "Price changes"],
        hint: ["지난번에 확인한 가격과 현재 판매가를 비교합니다.", "Track listed prices and compare them with the last check."],
    },
    stock: {
        group: "web",
        input: "page",
        title: ["재고 확인", "Stock availability"],
        hint: ["구매 가능, 품절, 예약 판매 여부를 확인합니다.", "Detect availability, sold-out and preorder notices."],
    },
    notices: {
        group: "web",
        input: "page",
        title: ["공지사항 추적", "Announcement tracker"],
        hint: ["새 공지의 제목과 원문 링크를 모읍니다.", "Find new announcements and their source links."],
    },
    changes: {
        group: "web",
        input: "page",
        title: ["웹페이지 변경 감지", "Page changes"],
        hint: ["페이지에서 추가되거나 삭제된 문장을 표시합니다.", "See which lines appeared or disappeared."],
    },
    jobs: {
        group: "web",
        input: "page",
        title: ["채용 공고 추적", "Job tracker"],
        hint: ["원하는 직무가 포함된 새 채용 공고를 찾습니다.", "Track new vacancies by role or keyword."],
    },
    evidence: {
        group: "research",
        input: "sources",
        title: ["출처 비교 리서치", "Research Agent"],
        hint: ["자료 2~5개의 공통 주제와 출처별 근거를 비교합니다.", "Compare themes and trace each finding to its source across two to five pages."],
    },
    signals: {
        group: "research",
        input: "market",
        title: ["현물·선물 차이 알림", "Spot and perpetual alerts"],
        hint: ["BTC·ETH의 현물 대비 가격 차이와 시간당 펀딩비를 점검합니다.", "Check BTC and ETH perpetual premiums and hourly funding against your thresholds."],
    },
    company: {
        group: "research",
        input: "sources",
        title: ["기업 분석", "Company profile"],
        hint: ["공개 자료를 바탕으로 주요 사업과 고객층을 정리합니다.", "Map business activities, customers and evidence."],
    },
    competitors: {
        group: "research",
        input: "sources",
        title: ["경쟁사 비교", "Competitor comparison"],
        hint: ["회사별 강점과 차이점을 같은 기준으로 비교합니다.", "Compare positioning, strengths and gaps across companies."],
    },
    products: {
        group: "research",
        input: "sources",
        title: ["제품 비교", "Product comparison"],
        hint: ["제품별 기능과 가격, 이용 조건을 나란히 비교합니다.", "Compare features, listed prices and terms with sources."],
    },
    news: {
        group: "research",
        input: "sources",
        title: ["뉴스 요약", "News digest"],
        hint: ["각 기사의 주요 사건과 날짜를 출처와 함께 정리합니다.", "Summarize events, dates and sources across articles."],
    },
    trends: {
        group: "research",
        input: "sources",
        title: ["트렌드 리포트", "Trend report"],
        hint: ["여러 자료에 반복해서 등장하는 주제와 반대 근거를 찾습니다.", "Find recurring themes and counterexamples across sources."],
    },
    pdf: {
        group: "documents",
        input: "document",
        title: ["PDF 분석", "PDF analysis"],
        hint: ["주요 주장과 수치, 확인이 필요한 대목을 페이지별로 정리합니다.", "Extract key points, figures and questions by page."],
    },
    compare: {
        group: "documents",
        input: "pair",
        title: ["문서 비교", "Document comparison"],
        hint: ["두 문서에서 바뀐 조건과 추가·삭제된 문장을 찾습니다.", "Review additions, deletions and changed terms."],
    },
    receipt: {
        group: "documents",
        input: "document",
        title: ["영수증 분석", "Receipt analysis"],
        hint: ["사진이나 문서에서 결제일, 품목, 합계를 읽습니다.", "Read line items, totals and dates from images or documents."],
    },
    table: {
        group: "documents",
        input: "document",
        title: ["표 데이터 추출", "Table extraction"],
        hint: ["문서에서 표를 추출해 CSV로 내려받을 수 있습니다.", "Reconstruct a table and download the rows as CSV."],
    },
    translation: {
        group: "documents",
        input: "document",
        title: ["다국어 문서 번역", "Document translation"],
        hint: ["원문의 항목과 숫자를 유지하며 선택한 언어로 번역합니다.", "Translate while retaining structure and numbers."],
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
        hint: ["공개 GET 요청의 응답 코드와 JSON 형식을 확인합니다.", "Check a public GET response and validate JSON."],
    },
    uptime: {
        group: "developers",
        input: "page",
        title: ["웹사이트 가동 확인", "Site availability"],
        hint: ["사이트 접속 여부와 중단·복구 시점을 확인합니다.", "Track availability, interruptions and recovery."],
    },
    releases: {
        group: "developers",
        input: "repository",
        title: ["릴리스 추적", "Release Watch"],
        hint: ["GitHub 정식 릴리스와 프로젝트 공지를 함께 추적합니다.", "Follow stable GitHub releases and project announcements together."],
    },
    latency: {
        group: "developers",
        input: "page",
        title: ["응답 속도 분석", "Response times"],
        hint: ["세 번 측정한 응답 시간의 중앙값과 범위를 보여줍니다.", "Measure median time to headers and range over three requests."],
    },
    pricing: {
        group: "developers",
        input: "page",
        title: ["API 요금 변경 감지", "API pricing changes"],
        hint: ["호출당 요금, 과금 단위, 무료 한도의 변화를 추적합니다.", "Watch pricing, request units and free tiers."],
    },
    wallet: {
        group: "chain",
        input: "address",
        title: ["지갑 분석", "Wallet Analyst"],
        hint: ["주소별 잔액 변화와 테스트 토큰 입출금, 주요 상대 주소를 확인합니다.", "Inspect balance changes, test token transfers and counterparties for one address."],
    },
    transaction: {
        group: "chain",
        input: "transaction",
        title: ["트랜잭션 분석", "Transaction analysis"],
        hint: ["트랜잭션 해시로 처리 상태, 가스 사용량, 토큰 전송을 확인합니다.", "Inspect a hash for status, gas used and token transfers."],
    },
    assets: {
        group: "chain",
        input: "address",
        title: ["자산 변동 리포트", "Asset changes"],
        hint: ["최근 1만 블록의 구간별 입출금과 순증감을 비교합니다.", "See net flows and intervals over the last 10,000 blocks."],
    },
    whales: {
        group: "chain",
        input: "address",
        title: ["대규모 이체 추적", "Whale Watch"],
        hint: ["지정한 지갑에서 기준 금액 이상의 테스트 토큰 입출금을 추적합니다.", "Watch incoming and outgoing test token transfers at or above your threshold."],
    },
    outliers: {
        group: "chain",
        input: "address",
        title: ["이상 지출 감지", "Spending alerts"],
        hint: ["설정한 금액 이상의 테스트 토큰 출금을 찾습니다.", "Identify outgoing transfers at or above your threshold."],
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
        hint: ["확정된 예약 결제 금액을 에이전트별로 합산합니다.", "Group confirmed spending from your scheduled purchases by agent."],
    },
    blog: {
        group: "writing",
        input: "text",
        title: ["블로그 글 작성", "Blog post"],
        hint: ["메모를 바탕으로 제목과 소제목이 있는 글을 작성합니다.", "Draft a structured article from your notes."],
    },
    social: {
        group: "writing",
        input: "text",
        title: ["SNS 콘텐츠", "Social posts"],
        hint: ["한 가지 주제로 짧은 게시물 세 편을 작성합니다.", "Create three short variations for social channels."],
    },
    description: {
        group: "writing",
        input: "text",
        title: ["상품 설명", "Product copy"],
        hint: ["제품의 특징과 사용 예를 담은 소개문을 작성합니다.", "Turn features and use cases into a listing."],
    },
    newsletter: {
        group: "writing",
        input: "text",
        title: ["뉴스레터", "Newsletter"],
        hint: ["메일 제목과 미리보기 문구, 본문을 한 번에 작성합니다.", "Draft a subject, preview and newsletter body."],
    },
    localize: {
        group: "writing",
        input: "text",
        title: ["다국어 콘텐츠", "Localized copy"],
        hint: ["두 언어로 각 독자에 맞는 소개문을 작성합니다.", "Adapt a message for readers in two languages."],
    },
} as const satisfies Record<string, Definition>;
export type Tool = keyof typeof catalog;
export const tools = Object.keys(catalog) as Tool[];
export const isTool = (v: unknown): v is Tool => typeof v === "string" && Object.hasOwn(catalog, v);
export const isAI = (tool: Tool) => tool !== "evidence" && tool !== "signals" && ["research", "documents", "writing"].includes(catalog[tool].group);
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
