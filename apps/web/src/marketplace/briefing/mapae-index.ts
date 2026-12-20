import {z} from "zod";
import {boundedText, type Service} from "../service";
import {chainReader} from "./chainlink";
import {marketReader} from "./market-cache";
import type {BriefingMode, MarketAccess} from "./metrics";
import type {Performance} from "./upbit-trends";
import {QUOTE_TTL, symbols, type Coin} from "./watch";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const fast = new Set<Coin>(["BTC", "ETH", "SOL", "DOGE", "BNB", "LINK", "AVAX", "AAVE", "UNI"]);
const majors = ["BTC", "ETH"] as const;
type Major = (typeof majors)[number];
type Reader = ReturnType<typeof chainReader>;
type Block = NonNullable<Awaited<ReturnType<Reader>>>;
type Rate = {date: string; usd: number; krw: number};
export type IndexQuote = {at: number; usd: number; hour: number | null; day: number | null};
export type IndexMarket = {at: number; block: number; coins: Partial<Record<Coin, IndexQuote>>};
export type Breadth = {up: number; flat: number; down: number; score: number};

export const ECB_RATES = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
export async function euroRates(body: string, now: number): Promise<Rate | null> {
    if (!body.trimEnd().endsWith("</gesmes:Envelope>")) return null;
    const dates: string[] = [],
        dollars: string[] = [],
        won: string[] = [];
    const reader = new HTMLRewriter().on("cube", {
        element(tag) {
            const date = tag.getAttribute("time");
            if (date !== null) dates.push(date);
            const currency = tag.getAttribute("currency");
            const rate = tag.getAttribute("rate") ?? "";
            if (currency === "KRW") won.push(rate);
            if (currency === "USD") dollars.push(rate);
        },
    });
    await reader.transform(new Response(body)).text();
    const date = dates[0];
    if (!date || dates.length !== 1 || !z.iso.date().safeParse(date).success) return null;
    const age = now - Date.parse(date);
    if (age < 0 || age >= 7 * DAY) return null;
    const valid = (values: string[]) => values.length === 1 && /^\d{1,6}(?:\.\d{1,8})?$/.test(values[0]!);
    if (!valid(dollars) || !valid(won)) return null;
    const usd = Number(dollars[0]),
        krw = Number(won[0]);
    return usd > 0 && krw > 0 ? {date, usd, krw} : null;
}

export function breadth(coins: IndexMarket["coins"]): Breadth | null {
    let up = 0,
        flat = 0,
        down = 0;
    for (const coin of symbols) {
        const change = coins[coin]?.day;
        if (coin === "USDT" || change == null) continue;
        if (change > 0) up++;
        else if (change < 0) down++;
        else flat++;
    }
    const count = up + flat + down;
    if (count < 15 || majors.some((coin) => coins[coin]?.day == null)) return null;
    return {up, flat, down, score: Math.round((100 * (up + flat / 2)) / count)};
}

function price(block: Block | null, coin: Coin) {
    const quote = block?.feeds[coin];
    if (!block || !quote || block.at - quote.at > (fast.has(coin) ? 20 : 360) * MINUTE) return;
    return quote;
}

// OP Mainnet has two-second blocks. chainReader verifies both height and time on every historical call.
function historical(reader: Reader, head: Pick<Block, "at" | "block">, at: number, majorsOnly = false) {
    return reader(at, head.block - Math.ceil((head.at - at) / 2000), majorsOnly).catch(() => null);
}
function change(usd: number, base: number) {
    return Number((((usd - base) / base) * 100).toFixed(2));
}

// Require all three observations for a median. A missing baseline never means zero change.
function median(blocks: (Block | null)[], coin: Coin) {
    const values: number[] = [];
    let oldest = 0;
    for (const block of blocks) {
        const quote = price(block, coin);
        if (!block || !quote) return;
        values.push(quote.usd);
        oldest = Math.max(oldest, block.at - quote.at);
    }
    if (values.length === 3) return {usd: values.sort((a, b) => a - b)[1]!, oldest};
}

export async function observeMarket(fetcher: Service["fetcher"], now: number): Promise<IndexMarket | null> {
    const head = await chainReader(fetcher)(now);
    if (!head) return null;
    const reader = chainReader(fetcher, true);
    const past = await Promise.all(
        [5, 10, 60, 65, 70, 1440, 1445, 1450].map((m) => historical(reader, head, head.at - m * MINUTE)),
    );
    const current = [head, ...past.slice(0, 2)],
        hourly = past.slice(2, 5),
        daily = past.slice(5);
    const coins: IndexMarket["coins"] = {};
    for (const coin of symbols) {
        const latest = price(head, coin);
        const point = median(current, coin);
        if (!latest || !point) continue;
        const hour = median(hourly, coin);
        const day = median(daily, coin);
        coins[coin] = {
            at: latest.at,
            usd: point.usd,
            hour: hour && Math.max(point.oldest, hour.oldest) < 60 * MINUTE ? change(point.usd, hour.usd) : null,
            day: day ? change(point.usd, day.usd) : null,
        };
    }
    return Object.keys(coins).length ? {at: head.at, block: head.block, coins} : null;
}

async function history(fetcher: Service["fetcher"], head: IndexMarket) {
    const midnight = head.at - (head.at % DAY);
    const reader = chainReader(fetcher, true);
    const blocks = await Promise.all([7, 6, 5, 4, 3, 2, 1, 30, 90].map((d) => historical(reader, head, midnight - d * DAY, true)));
    const series: Partial<Record<Major, number[]>> = {};
    for (const coin of majors) {
        const values = blocks.map((block) => price(block, coin)?.usd);
        if (values.every((v) => v !== undefined)) series[coin] = values;
    }
    return Object.keys(series).length ? {midnight, series} : null;
}

export async function mapaeIndex({db}: MarketAccess, fetcher: Service["fetcher"], now: number, mode: BriefingMode) {
    if (!db) return null;
    const shared = await marketReader(db, fetcher, now, "market_brief_index");
    const [market, rates] = await Promise.all([
        shared("reference", (request) => observeMarket(request, now)),
        mode === "page"
            ? shared("fx", async (request) => {
                  const r = await request(ECB_RATES, {redirect: "manual", signal: AbortSignal.timeout(4500)});
                  if (r.status === 200) return euroRates(await boundedText(r, 16384), now);
                  await r.body?.cancel();
                  return null;
              }).catch(() => null)
            : null,
    ]);
    const head = market?.value;
    if (!head || head.at < now - QUOTE_TTL || head.at > now + MINUTE) return null;
    const fx = rates && now - Date.parse(rates.value.date) < 7 * DAY ? rates.value : null;
    const periods: Partial<Record<Major, Performance>> = {};
    // During the first seconds of a new UTC day the RPC head can still belong to yesterday.
    if (mode === "page" && Math.floor(head.at / DAY) === Math.floor(now / DAY)) {
        const daily = await shared("history", (request) => history(request, head)).catch(() => null);
        if (daily?.value.midnight === head.at - (head.at % DAY)) {
            for (const coin of majors) {
                const p = daily.value.series[coin],
                    usd = head.coins[coin]?.usd;
                if (p && usd)
                    periods[coin] = {
                        line: [...p.slice(0, 7), usd].map((n) => (100 * n) / p[0]!),
                        d7: change(usd, p[0]!),
                        d30: change(usd, p[7]!),
                        d90: change(usd, p[8]!),
                    };
            }
        }
    }
    return {...head, breadth: breadth(head.coins), fx, periods};
}
export type MapaeIndex = NonNullable<Awaited<ReturnType<typeof mapaeIndex>>>;
