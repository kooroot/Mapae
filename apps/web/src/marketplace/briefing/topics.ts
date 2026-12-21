import {symbols, type Coin} from "./watch";

export const BRIEFING_URL = "https://marketplace.mapae.io/api/marketplace/briefing";
export const GIWA_NODE = "giwa-io/node";
export const SOURCES = {
    btc: "https://bitcoincore.org",
    eth: "https://blog.ethereum.org",
    status: "https://status.giwa.io",
    explorer: "https://sepolia-explorer.giwa.io",
    ko: "https://docs.giwa.io/notices",
    en: "https://docs.giwa.io/notices/en",
    upbit: "https://upbit.com/exchange?code=CRIX.UPBIT.KRW-",
    trends: "https://www.upbit.com/trends",
    market: "https://coinmarketcap.com/",
    ecb: "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html",
    oracle: "https://docs.chain.link/data-feeds/price-feeds/addresses?network=optimism",
    blocks: "https://optimistic.etherscan.io/block/",
    sentiment: "https://coinmarketcap.com/charts/fear-and-greed-index/",
};

export const SENTIMENT = ["Extreme Fear", "Fear", "Neutral", "Greed", "Extreme Greed"] as const;
export const STATUS = ["none", "minor", "major", "critical", "maintenance"] as const;
export const NETWORK = ["operational", "degraded_performance", "partial_outage", "major_outage", "under_maintenance"] as const;
export type Topic = "overview" | "giwa" | "btc" | "eth" | "market" | "trends" | "comparison" | "security";

const names: Record<Coin, RegExp> = {
    BTC: /비트\s*코인(?!\s*캐시)|\bbitcoin(?!\s*cash)\b/i,
    ETH: /이더리움|\bethereum\b/i,
    SOL: /솔라나|\bsolana\b/i,
    XRP: /리플|\bripple\b/i,
    DOGE: /도지(?:코인)?|\bdogecoin\b/i,
    BNB: /바이낸스\s*코인|\bbinance coin\b/i,
    ADA: /에이다|카르다노|\bcardano\b/i,
    TRX: /트론|\btron\b/i,
    LINK: /체인링크|\bchainlink\b/i,
    AVAX: /아발란체|\bavalanche\b/i,
    SUI: /수이(?:코인)?/,
    DOT: /폴카닷|\bpolkadot\b/i,
    LTC: /라이트코인|\blitecoin\b/i,
    BCH: /비트\s*코인\s*캐시|\bbitcoin cash\b/i,
    AAVE: /에이브/,
    UNI: /유니스왑|\buniswap\b/i,
    XLM: /스텔라루멘|\bstellar\b/i,
    NEAR: /니어프로토콜|\bnear protocol\b/i,
    SHIB: /시바이누|\bshiba inu\b/i,
    USDT: /테더|\btether\b/i,
};
export function quoteCoins(request: string) {
    const text = request.normalize("NFKC");
    const words = text.match(/[a-z0-9]+/gi) ?? [];
    return symbols.filter(
        (symbol) =>
            names[symbol].test(text) ||
            words.some(
                (word) => word === symbol || (!["NEAR", "LINK", "DOT", "UNI"].includes(symbol) && word.toUpperCase() === symbol),
            ),
    );
}

export function asksSentiment(request: string) {
    return /공포[\s·와&]*탐욕|공포\s*지수|fear (?:and|&) greed/i.test(request);
}

export function priceCurrency(request: string) {
    if (/업비트|원화|\b(?:upbit|krw)\b/i.test(request)) return "KRW";
    if (/글로벌|달러|코인마켓캡|\b(?:usd|coinmarketcap|global)\b/i.test(request)) return "USD";
}

/** A fixed, public read. Never turn a product search, budget, or wallet request into this tool. */
export function briefingTopic(request: string): Topic | undefined {
    const text = request.normalize("NFKC").trim().toLowerCase();
    if (
        /0x[\da-f]{6}|예산|상품|구매|결제|매수|매도|추천|번역|상점|판매|지갑|송금|가스비|수수료|\b(?:buy|sell|order|budget|pay|wallet|translate|gas|shop|listing|product|api)\b/.test(
            text.replace(/미결제\s*약정/g, ""),
        )
    )
        return;
    const exchange =
        /코인마켓캡|코인게코|바이낸스(?!\s*코인)|크라켄|비트스탬프|거래소별|출처별|\b(?:coinmarketcap|coingecko|binance(?! coin)|kraken|bitstamp)\b/.test(
            text,
        );
    const dex = /하이퍼리퀴드|\bhyperliquid\b/.test(text);
    if (
        (dex && /펀딩|미결제\s*약정|무기한|동향|\b(?:funding|open interest|perps?|perpetuals?)\b/.test(text)) ||
        (exchange && /시장\s*동향|등락률|가격\s*차이|시세\s*비교|\b(?:returns?|price (?:spread|gap)|market trends?)\b/.test(text))
    )
        return "comparison";
    if (/비교|\bcompare\b/.test(text)) return;
    if (/^(?:시장\s*동향|market trends?)\s*[?!.]*$/.test(text)) return "market";
    if (
        /상승\s*지수|(?:마패|mapae)\s*(?:지수|(?:시장\s*)?동향|index|breadth)|\bmarket breadth\b/.test(text) &&
        !/업비트|upbit/.test(text)
    )
        return "market";
    const coins = quoteCoins(request);
    const btc = coins.includes("BTC");
    const eth = coins.includes("ETH");
    const giwa = /기와|\bgiwa(?![a-z])/.test(text);
    const sentiment = asksSentiment(text);
    const crypto = /크립토|가상\s*(?:자산|화폐)|암호\s*화폐|블록\s*체인|코인|\b(?:crypto(?:currency)?|blockchain)(?![a-z])/.test(
        text,
    );
    const market = /시세|가격|시황|등락|얼마|현재가|시장|심리|price|market|sentiment|how much/.test(text);
    const news =
        /브리핑|공지|소식|뉴스|이슈|정보|업그레이드|하드포크|릴리스|장애|점검|업데이트|동향|brief|news|notice|issue|incident|outage|upgrade|release|update|headline/.test(
            text,
        );
    if (giwa && (news || /서비스 상태|기와 상태|giwa status/.test(text))) return btc || eth || crypto ? "overview" : "giwa";
    if (
        priceCurrency(text) === "KRW" &&
        /동향|트렌드|거래\s*대금|상승률|하락률|순위|급등|급락|기간별|(?:7|30|90)\s*일\s*(?:등락|변동|상승|하락)|\b(?:trends?|rankings?|turnover|gainers?|losers?|market breadth|volume leaders|(?:7|30|90)[ -]?day (?:changes?|returns?))\b/.test(
            text,
        )
    )
        return "trends";
    const venue = /업비트|코인마켓캡|\b(?:upbit|coinmarketcap)\b/.test(text);
    if (sentiment || (market && (coins.length || crypto || venue)) || (coins.length && priceCurrency(text) && !news))
        return news ? "overview" : "market";
    if (crypto && !btc && !eth && /보안|security/.test(text)) return "security";
    if (!news) return;
    if (btc !== eth) return btc ? "btc" : "eth";
    if (btc || crypto) return "overview";
}
/** These requests only open a local view. A chat prompt can never change a subscription. */
export function personalTopic(request: string) {
    const text = request.normalize("NFKC").trim().toLowerCase();
    if (
        /0x[\da-f]{6}|구매|판매|추천|결제|상품|매수|매도|번역|상점|\b(?:buy|sell|pay|shop|order|translate|product|recommend)\b/.test(
            text,
        )
    )
        return;
    if (/알림함|내\s*대시보드|(?:crypto|briefing|my) inbox|my dashboard/.test(text)) return "inbox";
    if (/(?:기와|giwa)\s*(?:탐색기|네트워크\s*동향|생태계|explorer)/.test(text)) return "explorer";
    if (/(?:마켓|시장|코인)\s*레이더|전\s*종목\s*(?:등락|변동)|\b(?:market|coin|crypto) radar\b/.test(text)) return "radar";
    if (
        /관심\s*(?:코인|종목|목록)|(?:급등락|급등|급락|시세|가격|변동률|코인|크립토|푸시)\s*알림|(?:매일|아침|모닝|개인|맞춤)\s*(?:크립토\s*)?브리핑|watch\s*list|(?:price|crypto|push|coin) alerts?|(?:morning|daily|custom) (?:crypto )?(?:digest|brief)/.test(
            text,
        )
    )
        return "watch";
    if (/자금\s*(?:흐름|이동|분석)|온체인\s*(?:분석|송금|입출금)|(?:funds?|token|on.chain|cash)\s*flows?/.test(text))
        return "flows";
}
