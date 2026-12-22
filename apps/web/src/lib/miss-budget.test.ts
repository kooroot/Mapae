import {expect, test} from "bun:test";
import {RetryLater, retryAfter, spendMiss} from "./miss-budget";
import {rateLimiter} from "./test-rate-limits";

const from = (address?: string) => new Request("https://mapae.io/x", {headers: address ? {"CF-Connecting-IP": address} : {}});

test("a network is counted as one caller, before everyone: past its own minute it takes nothing from the shared one", async () => {
    const network = rateLimiter(2), all = rateLimiter(3);
    for (const address of ["2001:db8:1:2::1", "2001:DB8:1:2:ffff::9"]) expect(await spendMiss(from(address), {network, all})).toBe(true);
    for (let i = 0; i < 5; i++) expect(await spendMiss(from(`2001:db8:1:2::${i}`), {network, all})).toBe(false);
    expect([...network.counts]).toEqual([["2001:db8:1:2::/64", 7]]); expect([...all.counts]).toEqual([["all", 2]]);
    // No platform address, as in local dev: only everyone's count applies.
    expect(await spendMiss(from(), {network, all})).toBe(true); expect(network.counts.size).toBe(1);
    const spent = await spendMiss(from("192.0.2.1"), {network, all}).catch((cause: unknown) => cause);
    expect(spent).toBeInstanceOf(RetryLater); expect(retryAfter(spent)).toBe("60");
});

test("a limiter that is missing or fails lets nothing through", async () => {
    const open = rateLimiter(9), broken = {limit: async () => {throw new Error("offline");}};
    for (const budget of [{}, {network: open}, {all: open}, {network: broken, all: open}, {network: open, all: broken}]) {
        const failed = await spendMiss(from("192.0.2.1"), budget).catch((cause: unknown) => cause);
        expect(failed).toBeInstanceOf(Error); expect(failed).not.toBeInstanceOf(RetryLater); expect(retryAfter(failed)).toBe("5");
    }
});
