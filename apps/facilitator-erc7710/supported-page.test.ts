import {test, expect} from "bun:test";
import {Hono} from "hono";
import {getAddress} from "viem";
import {buildErc7710SupportedPayload} from "@mapae/shared";
import {healthChecks, renderSupportedPage, wantsPage, type HealthReport} from "./supported-page";

const SIGNER = getAddress("0x3000000000000000000000000000000000000001");
const MANAGER = getAddress("0x4000000000000000000000000000000000000001");
const supported = buildErc7710SupportedPayload({facilitatorAddresses: [SIGNER], delegationManager: MANAGER});
const healthy: HealthReport = {ok: true, database: true, acceptingPayments: true, frameworkError: null, relayerFunded: true};
const at = new Date("2026-11-26T03:04:05.678Z");

test("a healthy facilitator renders every check operational and no refusal surface", async () => {
    const page = String(await renderSupportedPage({supported, health: healthy, checkedAt: at}));
    expect(page).toContain("Settling payments.");
    expect(page).not.toContain('class="down"');
    expect(page).not.toContain("verdict down");
    expect(page).toContain(SIGNER);
    expect(page).toContain(MANAGER);
    expect(page).toContain("2026-11-26 03:04:05 UTC");
});

test("each failed dependency names its own state, never a generic outage", async () => {
    const health: HealthReport = {ok: false, database: false, acceptingPayments: false, frameworkError: "framework_paused", relayerFunded: null};
    expect(healthChecks(health).map((check) => [check.up, check.state])).toEqual([
        [false, "Paused"], [false, "Unavailable"], [false, "Balance unknown"], [false, "Spent for today"],
    ]);
    const page = String(await renderSupportedPage({supported, health, checkedAt: at}));
    expect(page).toContain("verdict down");
    expect(page).toContain("4 of 4 checks failing");
    expect(healthChecks({...healthy, relayerFunded: false})[2]!.state).toBe("Out of gas");
});

test("the embedded JSON is escaped, so the document cannot close the page's markup", async () => {
    const hostile = {...supported, extensions: ["</pre><script>alert(1)</script>"]} as unknown as typeof supported;
    const page = String(await renderSupportedPage({supported: hostile, health: healthy, checkedAt: at}));
    expect(page).not.toContain("<script>");
    expect(page).toContain("&lt;/pre&gt;&lt;script&gt;");
});

test("only a caller that names text/html is given the page", async () => {
    const app = new Hono().get("/", (c) => c.text(wantsPage(c) ? "text/html" : "application/json"));
    const pick = async (accept?: string) =>
        (await app.request("/", accept === undefined ? {} : {headers: {accept}})).text();
    expect(await pick()).toBe("application/json");
    expect(await pick("*/*")).toBe("application/json");
    expect(await pick("application/json")).toBe("application/json");
    expect(await pick("application/json, text/plain, */*")).toBe("application/json");
    expect(await pick("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")).toBe("text/html");
});
