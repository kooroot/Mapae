import {isAddress} from "viem";
import type {Tool} from "./catalog";

const choices: [Tool, RegExp][] = [
    ["whales", /대규모\s*(?:이체|전송|입출금)|고래\s*(?:이체|추적|알림)|\bwhale watch\b/i],
    ["wallet", /지갑\s*(?:분석|활동)|\bwallet (?:analyst|analysis)\b/i],
    ["signals", /(?:선물|펀딩비|괴리율).{0,8}(?:알림|추적)|\b(?:funding|perpetual|basis) alerts?\b/i],
    ["evidence", /출처\s*비교|자료\s*비교\s*리서치|리서치\s*에이전트|자료\s*대조|research agent|compare sources/i],
    ["releases", /릴리스\s*(?:추적|알림)|release watch|release tracker|github\s*(릴리스|출시|release)|깃허브\s*릴리스/i],
    ["orders", /(?:예약\s*)?주문\s*(검수|대조|수령)|review (?:my )?scheduled orders|order reconciliation/i],
    [
        "giwa",
        /(?:기와|giwa)\s*(?:(?:(?:운영|노드)\s*)?점검|(?:상태|공지|업그레이드|장애).{0,14}(?:변경|추적|알림)|readiness|(?:(?:operations|node) )?check\b|status alerts?)/i,
    ],
    ["price", /가격\s*(변화|변동|추적|감시|알림)|price (changes?|monitor|alert)/i],
    ["stock", /재고\s*(확인|알림|감시)|stock availability|back in stock/i],
    ["notices", /공지(사항)?\s*(추적|변경|감지)|track announcements/i],
    ["changes", /(홈페이지|웹\s*페이지|사이트).{0,30}(달라|변경|감지|모니터링)|website changes?|monitor (a |the )?page/i],
    ["jobs", /채용\s*(공고|추적)|job (opening|posting|alerts?)/i],
    ["company", /기업\s*분석|company profile/i],
    ["competitors", /경쟁사\s*(분석|비교)|competitor (analysis|comparison)/i],
    ["products", /제품\s*비교|compare products/i],
    ["news", /뉴스\s*요약|news digest/i],
    ["trends", /트렌드\s*(리포트|분석)|trend report/i],
    ["compare", /문서\s*비교|compare documents/i],
    ["receipt", /영수증\s*(?:사진\s*)?(분석|인식)|receipt (analysis|scan)/i],
    ["table", /표\s*(데이터\s*)?추출|extract (a )?table/i],
    ["translation", /문서\s*번역|translate (a )?document/i],
    ["pdf", /pdf\s*(분석|요약|읽기)|analy[sz]e (a )?pdf/i],
    ["pricing", /api\s*요금|api pricing/i],
    ["api", /api\s*상태|api status/i],
    ["latency", /응답\s*속도|response time|latency/i],
    ["uptime", /사이트\s*(가동|장애|상태)|uptime/i],
    ["wallet", /지갑\s*(추적|모니터링)|wallet monitor/i],
    ["transaction", /(?:트랜잭션|거래)\s*분석|transaction analysis/i],
    ["assets", /자산\s*변동|asset changes/i],
    ["outliers", /이상\s*지출|지출\s*감지|spending alerts/i],
    ["costs", /에이전트별\s*(비용|지출)|agent spending/i],
    ["blog", /블로그\s*(글|작성)|blog post/i],
    ["social", /sns\s*(글|콘텐츠|작성)|social post/i],
    ["description", /상품\s*설명\s*(작성|만들)|product copy/i],
    ["newsletter", /뉴스레터|newsletter/i],
    ["localize", /다국어\s*콘텐츠|localized copy/i],
];
export function walletIn(text: string) {
    const matches = text.match(/\b0x[0-9a-f]{40}\b/gi);
    if (matches?.length !== 1 || !isAddress(matches[0]!) || /https?:|0x[0-9a-f]{6}/i.test(text.replace(matches[0]!, " "))) return;
    return matches[0]!;
}
export function toolIntent(text: string) {
    if (/결제|구매|상품\s*(추천|검색)|\b(buy|pay|checkout)\b/i.test(text)) return;
    if (/0x[0-9a-f]{6}/i.test(text)) {
        if (!walletIn(text)) return;
        return choices.find(([key, pattern]) => (key === "wallet" || key === "whales") && pattern.test(text))?.[0];
    }
    if (
        /(?:홈페이지|웹페이지|경쟁사|website|competitor).{0,150}(?:바뀌|변경|달라|changes?)/i.test(
            text.replace(/https?:\/\/\S+/gi, ""),
        )
    )
        return "changes" as const;
    return choices.find(([, pattern]) => pattern.test(text))?.[0];
}
