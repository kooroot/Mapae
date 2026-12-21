import {compareMarkets} from "../briefing/comparison";
import {percent, signals, signalLabel} from "../briefing/signals";
import {readVenues} from "../briefing/venues";
import type {Execution} from "./execute";
import {ToolError, type Plan, type Sample} from "./model";
import {outgoing} from "./public-web";

export async function signalReport(plan: Plan, {deps, at}: Execution): Promise<Sample[]> {
    const {db, comparison} = deps;
    if (!db || deps.upbitDisplay || !comparison?.sources.includes("hyperliquid")) throw new ToolError("offline");
    const sources = comparison.sources.filter((v) => v === "hyperliquid" || v === "binance");
    const quotes = await readVenues(db, outgoing(deps), at, {sources}, deps.development === true);
    const data = compareMarkets(sources, quotes);
    if (!data.perps.length) throw new ToolError("offline");
    const ko = plan.locale === "ko";
    const limits: [number, number] = [Number(plan.inputs[0]), Number(plan.inputs[1])];
    return signals(data, limits).flatMap(({coin, contract, premium, funding, spreadLevel, fundingLevel}) => {
        const spot = contract?.pair;
        const price = (n: number | undefined) => (n == null ? "—" : n.toLocaleString("en-US", {maximumFractionDigits: 6}) + " USDT");
        const date = (n: number) => new Date(n).toISOString().slice(0, 19).replace("T", " ") + " UTC";
        const rows: Sample[] = [];
        for (const gap of [true, false]) {
            const level = gap ? spreadLevel : fundingLevel;
            const title =
                coin + " · " + (gap ? (ko ? "현물 대비 무기한 선물" : "Perpetual vs spot") : ko ? "시간당 펀딩비" : "Hourly funding");
            const text =
                level === "missing"
                    ? gap
                        ? ko
                            ? "5분 이내의 두 시세가 모두 필요합니다."
                            : "Both quotes must be within five minutes."
                        : ko
                          ? "펀딩비를 확인할 수 없습니다."
                          : "Funding unavailable."
                    : [
                          percent(gap ? premium : funding) + " · " + signalLabel(level, ko) + " (±" + limits[gap ? 0 : 1] + "%)",
                          gap && spot ? "Binance · " + price(spot.price) + " · " + date(spot.at) : "",
                          contract ? "Hyperliquid · " + price(contract.mark) + " · " + date(contract.at) : "",
                      ]
                          .filter(Boolean)
                          .join("\n");
            rows.push({
                id: coin + (gap ? ":spread" : ":funding"),
                lines: [signalLabel(level, ko)],
                ...(level === "positive" || level === "negative" ? {matched: true} : {}),
                ...(level === "missing" ? {unavailable: true} : {checked: at}),
                output: {
                    title,
                    text,
                    links: [
                        {title: "Hyperliquid", url: "https://app.hyperliquid.xyz/trade/" + coin},
                        ...(gap ? [{title: "Binance", url: "https://www.binance.com/en/trade/" + coin + "_USDT"}] : []),
                    ],
                },
            });
        }
        return rows;
    });
}
