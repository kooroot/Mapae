import {showKrw} from "./MarketChoice";
import {quoteCoins} from "./topics";
import {defaults, validZone, type Coin} from "./watch";
import type {Briefing} from "./api";

export type DailyRequest = {coins: Coin[]; time?: string; zone?: string; checkTime?: boolean; checkCoins?: boolean};

/** Only routing hints. No user text or account details enter a URL, and nothing saves here. */
export function dailyRequest(raw: string): DailyRequest | undefined {
    const text = raw.normalize("NFKC").trim();
    if (
        !/브리핑|리포트|보고서|\b(?:digest|briefing|brief|report)\b/i.test(text) ||
        !/매일|매\s*아침|모닝|오늘의?\s*(?:기와|GIWA)|\b(?:daily|morning|every day)\b/i.test(text)
    )
        return;
    if (
        /0x[0-9a-f]{6}|https?:|구매|거래해|결제|주문|매수|매도|예산|지갑|입출금|송금|번역|추천|판매|상점|해지|취소|해제|중단|끄[기고]|꺼\s*줘|하지\s*마|안\s*(?:받|보내)|말고|알림함|영수증|잔액|주식|선물\s*거래/i.test(
            text,
        )
    )
        return;
    if (
        /\b(?:pay|buy|sell|order|budget|wallet|transfer|translate|shop|recommend|cancel|unsubscribe|stop|inbox|api|disable|remove|off|not|don['’]t|never|stock|stocks|receipt|balance)\b/i.test(
            text,
        )
    )
        return;
    const coins = quoteCoins(text);
    if (!coins.length && !/기와|GIWA|크립토|코인|시황|시장|브리핑|\b(?:crypto|market|briefing|morning\s+brief)\b/i.test(text)) return;
    const seoul = /한국\s*시간|서울|\bKST\b/i.test(text);
    const utc = /\bUTC\b/i.test(text);
    const zone = seoul ? "Asia/Seoul" : utc ? "UTC" : undefined;
    const unknownZone =
        (seoul && utc) ||
        /\b(?:PST|PDT|EST|EDT|CST|JST|GMT|AEST|AEDT)\b|\bUTC\s*[+-]|(?:africa|america|asia|australia|europe|pacific|atlantic|indian|etc)\/[a-z_]+|(?:미국|뉴욕|일본|도쿄|호주|시드니|런던)\s*시간/i.test(
            text,
        );
    const tokens = text.match(/\b[A-Z]{2,10}\b/g) ?? [];
    const checkCoins = tokens.some(
        (token) =>
            !coins.some((c) => c === token) &&
            !/^(?:GIWA|MAPAE|SEPOLIA|KRW|USD|AM|PM|KST|UTC|PST|PDT|EST|EDT|CST|JST|GMT|AEST|AEDT|DAILY|MORNING|CRYPTO|BRIEF|BRIEFING|DIGEST|REPORT|AT|FOR|AND|EVERY|DAY|MARKET)$/.test(
                token,
            ),
    );
    const hint: DailyRequest = {coins};
    if (checkCoins) hint.checkCoins = true;
    if (zone && !unknownZone) hint.zone = zone;
    // Do not guess at time zones, durations, ambiguous time ranges or malformed clocks.
    const clocks = [
        ...text.matchAll(
            /(?<![\d:])(?:(오전|오후|아침|저녁|밤)\s*)?(\d{1,2})\s*(?:시(?!간)(?:\s*(?:(\d{1,2})\s*분|(반)))?|:(\d{2})\s*(am|pm)?|(am|pm)\b)(?![\d:])/gi,
        ),
    ];
    const checkTime = {...hint, checkTime: true};
    if (unknownZone || clocks.length > 1) return checkTime;
    const clock = clocks[0];
    if (!clock) return /\d|오전|오후|저녁|밤/.test(text) ? checkTime : hint;
    if (/\d/.test(text.replace(clock[0], ""))) return checkTime;
    const [, prefix, h, m, half, mm, ampm, suffix] = clock;
    const marker = prefix ?? ampm ?? suffix;
    let hour = Number(h);
    const minute = half ? 30 : Number(m ?? mm ?? 0);
    if (hour > 23 || minute > 59 || (marker && (hour < 1 || hour > 12)) || (prefix && (ampm || suffix))) return checkTime;
    if (marker) {
        const afternoon = /오후|저녁|pm/i.test(marker) || (marker === "밤" && hour > 5 && hour < 12);
        hour = (hour % 12) + (afternoon ? 12 : 0);
    }
    hint.time = String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
    return hint;
}

export function newWatch(data: Briefing | undefined, preferKrw: boolean) {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const watch = defaults(validZone(zone) ? zone : "UTC");
    if (data?.mapae !== undefined) watch.period = "mapae24h";
    else if (showKrw(data, preferKrw)) watch.period = "close";
    return watch;
}
