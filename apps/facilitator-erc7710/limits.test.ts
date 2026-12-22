import {describe, expect, test} from "bun:test";
import {readRelayerLimits} from "./limits.js";

const DAY = 500_000_000_000_000n;
const CAFE = "0xabCDeF0123456789AbcdEf0123456789aBCDEF01";
const SHOP = "0x2222222222222222222222222222222222222222";

describe("readRelayerLimits", () => {
    test("unset, a payer gets a tenth of the day, an address half, and the day is not partitioned", () => {
        expect(readRelayerLimits({})).toEqual({dailyWei: DAY, payerDailyWei: DAY / 10n, ipDailyWei: DAY / 2n, open: undefined});
        // The defaults follow the day the operator set.
        expect(readRelayerLimits({RELAYER_DAILY_WEI: "1000"})).toMatchObject({payerDailyWei: 100n, ipDailyWei: 500n});
    });

    test("listed sellers partition the day, compared without case; everyone else shares the open pool", () => {
        const listed = {RELAYER_RESERVED_SELLERS: ` ${CAFE} , ${SHOP}`};
        expect(readRelayerLimits(listed).open).toEqual({wei: DAY / 2n, reserved: new Set([CAFE.toLowerCase(), SHOP])});
        expect(readRelayerLimits({...listed, RELAYER_OPEN_DAILY_WEI: "7"}).open?.wei).toBe(7n);
    });

    test("a list that is not addresses stops the boot instead of leaving a seller unprotected", () => {
        for (const value of [`${SHOP},`, `${SHOP};${CAFE}`, "0x1234", `0x${"0".repeat(40)}`,
            // One letter in the wrong case: the checksum is what catches a mistyped address.
            CAFE.replace("ab", "AB")]) {
            expect(() => readRelayerLimits({RELAYER_RESERVED_SELLERS: value})).toThrow("RELAYER_RESERVED_SELLERS");
        }
    });

    test("a pool for unlisted sellers without a list says one thing and does another", () => {
        expect(() => readRelayerLimits({RELAYER_OPEN_DAILY_WEI: "7"})).toThrow("RELAYER_RESERVED_SELLERS");
        expect(() => readRelayerLimits({RELAYER_OPEN_DAILY_WEI: "7", RELAYER_RESERVED_SELLERS: "  "})).toThrow("RELAYER_RESERVED_SELLERS");
    });

    test("no share may exceed the day, or be nothing by default; both name the variable to set", () => {
        const env = {RELAYER_DAILY_WEI: "1000", RELAYER_RESERVED_SELLERS: SHOP};
        const tiny = {RELAYER_DAILY_WEI: "1", RELAYER_RESERVED_SELLERS: SHOP,
            RELAYER_PAYER_DAILY_WEI: "1", RELAYER_IP_DAILY_WEI: "1", RELAYER_OPEN_DAILY_WEI: "1"};
        expect(readRelayerLimits(tiny)).toMatchObject({dailyWei: 1n, payerDailyWei: 1n, ipDailyWei: 1n, open: {wei: 1n}});
        for (const name of ["RELAYER_PAYER_DAILY_WEI", "RELAYER_IP_DAILY_WEI", "RELAYER_OPEN_DAILY_WEI"]) {
            expect(readRelayerLimits({...env, [name]: "1000"})).toBeDefined();
            expect(() => readRelayerLimits({...env, [name]: "1001"})).toThrow(`${name} must not exceed RELAYER_DAILY_WEI`);
            for (const bad of ["0", "-1", "1.5", "1e3"]) {
                expect(() => readRelayerLimits({...env, [name]: bad})).toThrow(`${name} must be a positive integer`);
            }
            expect(() => readRelayerLimits({...tiny, [name]: undefined})).toThrow(`set ${name}`);
        }
        expect(() => readRelayerLimits({RELAYER_DAILY_WEI: "0"})).toThrow("RELAYER_DAILY_WEI must be a positive integer");
    });
});
