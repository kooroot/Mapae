import {venueNames} from "@mapae/shared/briefing";

export type Venue = keyof typeof venueNames;
export const venues = Object.keys(venueNames) as Venue[];
export type VenueAccess = {sources: Venue[]; cmcKey?: string; geckoKey?: string};

export function marketSettings(
    env: Pick<Env, "MARKET_COMPARISON_SOURCES" | "COINGECKO_PRO_API_KEY" | "CMC_PRO_API_KEY" | "UPBIT_KRW_DISPLAY">,
) {
    const selected = new Set(env.MARKET_COMPARISON_SOURCES?.split(",").map((s) => s.trim().toLowerCase()));
    const upbitDisplay = env.UPBIT_KRW_DISPLAY === "true";
    const sources = upbitDisplay ? [] : venues.filter((venue) => selected.has(venue));
    const cmcKey = env.CMC_PRO_API_KEY?.trim();
    // A CMC key assigned to market comparison must not switch off MAPAE prices, alerts or their cron.
    return {
        cmcKey: sources.includes("coinmarketcap") ? undefined : cmcKey,
        upbitDisplay,
        comparison: {sources, cmcKey, geckoKey: env.COINGECKO_PRO_API_KEY?.trim()},
    };
}
