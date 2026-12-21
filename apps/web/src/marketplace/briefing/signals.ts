import type {Comparison} from "./comparison";

// Percentage points. These are adjustable MAPAE alert levels, not exchange thresholds.
export const signalDefaults = [0.5, 0.01] as const;

export function signalLevel(value: number | undefined, limit: number): "positive" | "negative" | "normal" | "missing" {
    if (value == null || !Number.isFinite(value)) return "missing";
    if (Math.abs(value) + 1e-12 < limit) return "normal";
    return value > 0 ? "positive" : "negative";
}

export function signals(data: Comparison, [gap, hourly]: readonly [number, number] = signalDefaults) {
    return (["BTC", "ETH"] as const).map((coin) => {
        const contract = data.perps.find((p) => p.coin === coin);
        const premium = contract?.pair?.premium;
        const funding = contract?.funding;
        return {coin, contract, premium, funding, spreadLevel: signalLevel(premium, gap), fundingLevel: signalLevel(funding, hourly)};
    });
}

const signed = new Intl.NumberFormat("en-US", {maximumFractionDigits: 6, signDisplay: "exceptZero"});
export const percent = (value?: number) => (value == null ? "—" : signed.format(value) + "%");
export const signalLabel = (level: ReturnType<typeof signalLevel>, ko: boolean) =>
    ({
        missing: ko ? "비교 보류" : "Unavailable",
        normal: ko ? "기준 이내" : "In range",
        positive: ko ? "상단 도달" : "Upper limit",
        negative: ko ? "하단 도달" : "Lower limit",
    })[level];
