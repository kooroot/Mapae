import {expect, test} from "bun:test";
import {tokenHash} from "../../lib/siwe-session";
import {marketplaceApi, MARKETPLACE_ORIGIN as origin, MARKET_SITE, type MarketplaceApiDependencies} from "../api";
import {defaults} from "../briefing/watch";
import {readInbox, saveWatch} from "../briefing/store";
import {marketTestDb} from "../market-test-db";
import {vault} from "../tasks/vault";
import {limit} from "./catalog";
import type {Plan, Schedule} from "./model";
import {consumeTools, dispatchTools, runAgent} from "./schedule";
import {claim, controlAgent, finish, listAgents, readRun, saveAgent, ttl} from "./store";
import {nextCheck} from "./time";
import {createPlan} from "./templates";

const now = Date.parse("2026-12-14T10:10:30Z"),
    minute = 60_000,
    hour = 60 * minute;
const owner = "0x" + "12".repeat(20),
    other = "0x" + "02".repeat(20),
    taskKey = "12".repeat(32);
const plan: Plan = {
    name: "Laptop alerts",
    locale: "ko",
    target: "en",
    tool: "price",
    inputs: ["https://store.example.org/sale"],
    focus: "",
    instruction: "",
    steps: [],
};
const schedule: Schedule = {cadence: "hourly", zone: "UTC", time: "08:11", day: 1, notify: "changed", push: true};
async function setup() {
    const state = marketTestDb();
    const {db, repo} = state,
        key = await vault(taskKey);
    const messages: string[] = [];
    let value = "$35";
    const deps: MarketplaceApiDependencies = {
        db,
        repo,
        taskKey,
        now,
        jobs: {send: async (id) => messages.push(String(id))},
        fetcher: async (url) => {
            if (url.includes("dns-query?")) return Response.json({Status: 0, Answer: [{type: 1, data: "93.184.216.34"}]});
            if (url.endsWith("robots.txt")) return new Response(null, {status: 404});
            return new Response("<div>Sale " + value + "</div>", {headers: {"content-type": "text/html"}});
        },
    };
    return {...state, deps, key, messages, set: (v: string) => (value = v), [Symbol.dispose]: () => state[Symbol.dispose]()};
}
test("local calendar slots handle hour offsets, weekdays and DST without duplicating a day", () => {
    expect(nextCheck(schedule, now)).toBe(Date.parse("2026-12-14T10:11:00Z"));
    expect(nextCheck({...schedule, zone: "Asia/Kathmandu", time: "08:01"}, now)).toBe(Date.parse("2026-12-14T10:16:00Z"));
    expect(nextCheck({...schedule, cadence: "weekly", zone: "Asia/Seoul"}, now)).toBe(Date.parse("2026-12-20T23:11:00Z"));
    expect(nextCheck({...schedule, cadence: "daily", zone: "America/New_York", time: "08:00"}, Date.parse("2026-03-07T13:00Z"))).toBe(
        Date.parse("2026-03-08T12:00Z"),
    );
    expect(nextCheck({...schedule, cadence: "manual"}, now)).toBeNull();
});
test("queue, baseline, duplicate control, change alert, read and retention work together", async () => {
    using s = await setup();
    const {db, key, deps, messages} = s;
    await saveWatch(db, key, owner, defaults("UTC"), null, now);
    const ref = await saveAgent(s, owner, {plan, schedule}, now);
    await dispatchTools(deps, now);
    expect(messages).toHaveLength(0);
    const run = async (at: number) => {
        deps.now = at;
        await dispatchTools(deps, at);
        expect(messages).toEqual(["tools:" + ref.id]);
        const msg = messages.pop()!;
        await Promise.all([consumeTools(deps, msg), consumeTools(deps, msg)]);
        return listAgents(s, owner, at);
    };
    const first = await run(now + minute);
    expect(first.runs).toHaveLength(1);
    expect(first.runs[0]?.unread).toBeFalse();
    expect((await run(now + hour + minute)).runs[0]?.changed).toBeFalse();
    s.set("$15");
    const third = await run(now + 2 * hour + minute);
    expect(third.runs[0]?.unread).toBeTrue();
    expect(third.runs[0]?.changed).toBeTrue();
    const inbox = await readInbox(db, key, owner, deps.now!, Number.MAX_SAFE_INTEGER);
    expect(inbox.messages.map((m) => m.content)).toEqual([{kind: "tools", failed: false}]);
    const id = third.runs[0]!.id;
    await expect(readRun(s, other, id, deps.now!)).rejects.toThrow("stale");
    const result = await readRun(s, owner, id, deps.now!);
    expect(result.result?.outputs[0]?.text).toContain("− $35");
    expect((await listAgents(s, owner, deps.now!)).runs[0]?.unread).toBeFalse();
    expect((await listAgents(s, other, deps.now!)).agents).toBeEmpty();
    for (const table of ["market_tool_agents", "market_tool_runs", "market_brief_messages"]) {
        const raw = JSON.stringify(s.sqlite.query("SELECT * FROM " + table).all());
        for (const v of ["$15", "$35", plan.name, "store.example.org"]) expect(raw).not.toContain(v);
    }
    const later = now + ttl + 3 * hour + 27 * minute;
    await expect(readRun(s, owner, id, later)).rejects.toThrow("stale");
    await dispatchTools(deps, later);
    expect(s.sqlite.query("SELECT * FROM market_tool_runs").all()).toBeEmpty();
});
test("an unsuccessful observation preserves the last price, failures alert once, recoveries notify", async () => {
    using s = await setup();
    const {id} = await saveAgent(s, owner, {plan, schedule}, now);
    const tick = async (n: number, text: string) => {
        s.deps.now = now + minute + n * hour;
        s.set(text);
        await runAgent(s.deps, s, id);
        return (await listAgents(s, owner, s.deps.now)).runs[0]!;
    };
    await tick(0, "$22");
    expect((await tick(1, "Loading")).unread).toBeTrue();
    expect((await tick(2, "Loading")).unread).toBeFalse();
    const recovered = await tick(3, "$40");
    expect(recovered.unread).toBeTrue();
    expect((await readRun(s, owner, recovered.id, s.deps.now!)).result?.outputs[0]?.text).toContain("$22");
});
test("ownership, pausing, stale claims, deletion, limits and passkey-safe controls", async () => {
    using s = await setup();
    const ref = await saveAgent(s, owner, {plan, schedule}, now);
    const {id, revision} = ref;
    const task = (await claim(s, id, now + minute))!;
    await expect(controlAgent(s, other, id, revision, "delete", now)).rejects.toThrow("stale");
    await controlAgent(s, owner, id, revision, "pause", now + minute);
    await finish(s, task, {failure: "fetch"}, false, now + minute);
    expect((await listAgents(s, owner, now + minute)).runs).toBeEmpty();
    expect(await claim(s, id, now + 2 * minute)).toBeNull();
    await controlAgent(s, owner, id, revision, "resume", now + 2 * minute);
    const edited = await saveAgent(s, owner, {plan, schedule}, now, ref);
    await expect(saveAgent(s, owner, {plan, schedule}, now, ref)).rejects.toThrow("stale");
    for (let i = 1; i < limit.schedules; i++) await saveAgent(s, owner, {plan, schedule}, now);
    await expect(saveAgent(s, owner, {plan, schedule}, now)).rejects.toThrow("agent_limit");
    for (let i = limit.schedules; i < limit.agents; i++) await saveAgent(s, owner, {plan, schedule: {...schedule, cadence: "manual"}}, now);
    await expect(saveAgent(s, owner, {plan, schedule: {...schedule, cadence: "manual"}}, now)).rejects.toThrow("agent_limit");
    await runAgent(s.deps, s, id, {owner, revision: edited.revision, actor: "manual"});
    expect((await listAgents(s, owner, now)).runs).toHaveLength(1);
    await controlAgent(s, owner, id, edited.revision, "delete", now);
    expect((await listAgents(s, owner, now)).runs).toBeEmpty();
});
test("public preview has no authority to save, private endpoints use origin-bound session ownership", async () => {
    using s = await setup();
    const token = "ab".repeat(32);
    await s.repo.session(await tokenHash(token), {owner, origin, expires_at: now + hour});
    const send = (route: string, body: unknown, actor?: string) =>
        marketplaceApi(
            new Request(origin + "/api/marketplace/" + route, {
                method: "POST",
                headers: {
                    Origin: origin,
                    "Content-Type": "application/json",
                    "CF-Connecting-IP": "192.0.2.6",
                    ...(actor ? {"X-Mapae-Wallet": actor, Cookie: MARKET_SITE.sessionCookie + "=" + token} : {}),
                },
                body: JSON.stringify(body),
            }),
            s.deps,
        );
    expect((await send("tools", {action: "preview", plan})).status).toBe(200);
    const save = {action: "save", plan, schedule};
    expect((await send("tools", save)).status).toBe(401);
    expect((await send("agents", save)).status).toBe(401);
    expect((await send("agents", save, other)).status).toBe(401);
    expect((await send("agents", {...save, owner: other}, owner)).status).toBe(400);
    expect((await send("agents", save, owner)).status).toBe(200);
    expect((await listAgents(s, owner, now)).agents[0]?.plan).toEqual(plan);
    expect((await send("tools", {action: "preview", plan: {...plan, tool: "costs", inputs: []}})).status).toBe(401);
    const orders = createPlan("orders", "ko");
    const review = {action: "preview", plan: orders};
    expect((await send("tools", review)).status).toBe(401);
    expect((await send("agents", review, other)).status).toBe(401);
    expect((await send("agents", {...review, owner: other}, owner)).status).toBe(400);
    expect((await send("agents", {...review, plan: {...orders, steps: ["summarize"]}}, owner)).status).toBe(400);
    expect((await send("agents", {action: "save", plan: orders, schedule: {...schedule, notify: "always"}}, owner)).status).toBe(
        400,
    );
    const preview = await send("agents", review, owner);
    expect(preview.status).toBe(200);
    expect(preview.headers.get("cache-control")).toContain("no-store");
    expect(await preview.json()).toMatchObject({ai: false, review: "orders", change: "initial"});
    expect(s.sqlite.query("SELECT * FROM market_steps").all()).toBeEmpty();
});
