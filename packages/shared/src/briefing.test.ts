import {expect, test} from "bun:test";
import {freshAt, MAPAE_INTERVAL, QUOTE_TTL, referenceSlot, validFeedTime} from "./briefing";

test("five-minute observations are pinned 15 seconds before the UTC boundary", () => {
    const at = Date.parse("2026-12-21T21:30:00Z");
    expect(referenceSlot(at - 1)).toBe(at - 315_000);
    expect(referenceSlot(at)).toBe(at - 15_000);
    expect(referenceSlot(at + MAPAE_INTERVAL - 1)).toBe(at - 15_000);
    expect(referenceSlot(at + MAPAE_INTERVAL)).toBe(at + 285_000);
});

test("an OP publication must exist by its block and cannot extend the separate watch window", () => {
    const at = Date.parse("2026-12-21T21:29:45Z");
    for (const coin of ["BTC", "ETH", "SOL", "DOGE", "BNB", "LINK", "AVAX", "AAVE", "UNI"]) {
        expect(validFeedTime(coin, at - 21 * 60_000, at)).toBe(true);
        expect(validFeedTime(coin, at - 21 * 60_000 - 1, at)).toBe(false);
        expect(validFeedTime(coin, at + 1, at)).toBe(false);
    }
    expect(validFeedTime("XRP", at - 360 * 60_000, at)).toBe(true);
    expect(validFeedTime("XRP", at - 360 * 60_000 - 1, at)).toBe(false);
    expect(QUOTE_TTL).toBe(15 * 60_000);
    expect(freshAt(at - QUOTE_TTL, at, QUOTE_TTL)).toBe(true);
    expect(freshAt(at - QUOTE_TTL - 1, at, QUOTE_TTL)).toBe(false);
    for (const invalid of [null, undefined, NaN, Infinity, "0", at + 60_001, at - .5])
        expect(freshAt(invalid, at, QUOTE_TTL)).toBe(false);
});
