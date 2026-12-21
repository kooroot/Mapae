import {z} from "zod";
import type {MarketDb} from "../passkey-api";
import {boundedText, type Service} from "../service";
import {chainReader} from "./chainlink";
import {marketReader} from "./market-cache";
import type {BriefingMode, MarketAccess} from "./metrics";
import type {Performance} from "./upbit-trends";
import {MAPAE_INTERVAL, QUOTE_TTL, symbols, type Coin} from "./watch";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const fast = new Set<Coin>(["BTC", "ETH", "SOL", "DOGE", "BNB", "LINK", "AVAX", "AAVE", "UNI"]);
// A heartbeat starts the next round. Allow one minute for on-chain publication.
// https://docs.chain.link/data-feeds/overview
const FAST_MAX_AGE = (20 + 1) * MINUTE;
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
    if (!block || !quote || block.at - quote.at > (fast.has(coin) ? FAST_MAX_AGE : 360 * MINUTE)) return;
    return quote;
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

const offsets = [0, 5, 10, 60, 65, 70, 1440, 1445, 1450];
const currentRpc = "https://optimism.drpc.org/";
const archiveRpc = "https://optimism.api.onfinality.io/public";
const slot = (now: number) => now - (now % MAPAE_INTERVAL) - 15_000;
const windowTimes = (at: number) => offsets.map((m) => at - m * MINUTE);
const dayTimes = (midnight: number) => [7, 6, 5, 4, 3, 2, 1, 30, 90].map((d) => midnight - d * DAY - 1000);

// The Bedrock genesis and two-second block time are defined by the OP superchain registry.
// https://github.com/ethereum-optimism/superchain-registry/blob/main/superchain/configs/mainnet/op.toml
// Always verify both the returned height and timestamp. No extrapolated prices.
function height(at: number) {
    return 105235063 + (at - 1686068903000) / 2000;
}

async function pointsAt(db: MarketDb, times: number[]) {
    const params = times.map(() => "?").join(",");
    const rows = await db
        .prepare(`SELECT at,sample FROM market_brief_points WHERE at IN (${params})`)
        .bind(...times)
        .all<{at: number; sample: string}>();
    return new Map(rows.results.map((row) => [row.at, JSON.parse(row.sample) as Block]));
}

function calculate(points: Map<number, Block>, at: number): IndexMarket | null {
    const blocks = windowTimes(at).map((t) => points.get(t) ?? null);
    const head = blocks[0];
    if (!head) return null;
    const current = blocks.slice(0, 3),
        hourly = blocks.slice(3, 6),
        daily = blocks.slice(6);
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

// One claim and at most one OP read per minute across cron, pages and watch jobs.
// Store checked blocks once. The next 1h and 24h windows need only one new point each
// during warm-up. After a day both windows are local.
export async function observeMarket(db: MarketDb, fetcher: Service["fetcher"], now: number) {
    const at = slot(now),
        midnight = now - (now % DAY);
    const days = dayTimes(midnight);
    const keep = [...new Set([...days, ...dayTimes(midnight + DAY)])];
    const wanted = [...windowTimes(at), at - 55 * MINUTE, at - 1435 * MINUTE, ...keep];
    // On the first day, use spare minutes to prepare the next hour of comparisons.
    // Once the window is full these are all previously recorded observations.
    for (let ahead = 2 * MAPAE_INTERVAL; ahead <= 60 * MINUTE; ahead += MAPAE_INTERVAL)
        wanted.push(at - 60 * MINUTE + ahead, at - DAY + ahead);
    const windows = [at, at - MAPAE_INTERVAL, at - 2 * MAPAE_INTERVAL];
    const times = [...new Set([...wanted, ...windows.flatMap(windowTimes)])];
    const points = await pointsAt(db, times);
    const missing = wanted.find((t) => !points.has(t));
    if (missing !== undefined) {
        // Keep the current block on the low-latency reader. Historical state is a separate
        // workload. Both routes read the same contracts and never retry on the other route.
        const endpoint = missing === at ? currentRpc : archiveRpc;
        const point = await chainReader(fetcher, endpoint)(missing, height(missing), keep.includes(missing)).catch(() => null);
        if (point && point.at === missing && Object.keys(point.feeds).length) {
            await db.batch([
                db
                    .prepare("INSERT OR IGNORE INTO market_brief_points(at,sample) VALUES(?,?)")
                    .bind(point.at, JSON.stringify(point)),
                db
                    .prepare(`DELETE FROM market_brief_points WHERE at<? AND at NOT IN (${keep.map(() => "?").join(",")})`)
                    .bind(at - 1460 * MINUTE, ...keep),
            ]);
            points.set(point.at, point);
        }
    }
    const historyReady = days.every((t) => points.has(t));
    // A delayed result is labelled and is never used by an alert or a daily report.
    const complete = windows.find((t) => now - t <= QUOTE_TTL && windowTimes(t).every((time) => points.has(time)));
    const result = calculate(points, complete ?? at);
    return result && {...result, historyReady};
}

async function history(db: MarketDb, midnight: number) {
    const days = dayTimes(midnight);
    const points = await pointsAt(db, days);
    const series: Partial<Record<Major, number[]>> = {};
    for (const coin of majors) {
        const values = days.map((t) => price(points.get(t) ?? null, coin)?.usd);
        if (values.every((v) => v !== undefined)) series[coin] = values;
    }
    return Object.keys(series).length ? {midnight, series} : null;
}

export async function mapaeIndex({db}: MarketAccess, fetcher: Service["fetcher"], now: number, mode: BriefingMode) {
    if (!db) return null;
    const shared = await marketReader(db, fetcher, now, "market_brief_index");
    const [market, rates] = await Promise.all([
        shared("reference", (request) => observeMarket(db, request, now)),
        mode !== "alerts"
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
    const delayed = head.at < slot(now);
    if (delayed && mode !== "page") return null;
    const fx = rates && now - Date.parse(rates.value.date) < 7 * DAY ? rates.value : null;
    const periods: Partial<Record<Major, Performance>> = {};
    const midnight = now - (now % DAY);
    if (mode === "page" && head.historyReady) {
        const daily = await shared("history", () => history(db, midnight)).catch(() => null);
        if (daily?.value.midnight === midnight) {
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
    const {at, block, coins} = head;
    return {at, block, coins, delayed, breadth: breadth(coins), fx, periods};
}
export type MapaeIndex = NonNullable<Awaited<ReturnType<typeof mapaeIndex>>>;
