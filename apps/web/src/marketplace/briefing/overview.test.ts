import {expect, test} from "bun:test";
import {ownerPayerAccount} from "@mapae/delegation/account-bootstrap";
import {RELEASE_CHECK_PREFIX} from "@mapae/shared/marketplace";
import {toHex, getAddress} from "viem";
import {deployment} from "../../lib/chain-client";
import {marketTestDb} from "../market-test-db";
import {vault} from "../tasks/vault";
import {createPlan, defaults} from "../tools/templates";
import {claim, controlAgent, finish, readRun, saveAgent} from "../tools/store";
import {inboxOverview} from "./overview";
import {networkMix} from "./giwa-series";

const now = Date.parse("2026-12-21T01:10:00Z"),
    day = 86400000;
const owner = toHex(755, {size: 20}),
    other = toHex(51, {size: 20});
const tx = (n: number) => toHex(n, {size: 32});
test("dashboard sums confirmed direct and scheduled amounts only once, scopes both paths by identity and applies the same 30-day boundary", async () => {
    using s = marketTestDb();
    const store = {db: s.db, key: await vault("12".repeat(32))};
    const {address: payer} = await ownerPayerAccount(deployment.environment, getAddress(owner));
    const ledger = s.sqlite.prepare(`INSERT INTO market_sales(leaf,slug,item,price,pay_to,payer,created,delivered,tx,confirmed)
        VALUES(?,?,'item',?,?,?, ?,1,?,?)`);
    const sale = (
        n: number,
        price: number,
        created = now,
        confirmed: number | null = now,
        account = payer,
        slug = "shop",
        hash: string | null = tx(n),
    ) => ledger.run("sale-" + n, slug, price, other, account, created, hash, confirmed);
    sale(1, 1234567);
    sale(2, 456789, now - 30 * day);
    sale(3, 1000000, now - 30 * day - 1);
    sale(4, 1000000, now, null);
    sale(5, 1000000, now, now + 1);
    sale(6, 1000000, now, now, other);
    sale(7, 1000000, now, now, payer, RELEASE_CHECK_PREFIX + "test");
    sale(8, 1000000, now, now, payer, "shop", null);
    sale(9, 1000000, now, now - 1);
    sale(10, 222222, now, now, payer, "shop", tx(10).replace(/a$/, "A"));
    // If a second book captures the same checkout by leaf, the paid step wins.
    ledger.run("step-11", "shop", 1234, other, payer, now, tx(22), now);
    for (const user of [owner, other]) {
        s.sqlite
            .prepare(
                "INSERT INTO market_tasks(id,owner,payer,plan,created,expires,budget,state) VALUES(?,?,?,'{}',?,?,99999999,'done')",
            )
            .run(user, user, payer, now - 30 * day, now);
    }
    const step = s.sqlite.prepare(`INSERT INTO market_steps(task,pos,agent,leaf,pay_to,price,due,expires,state,started,tx)
        VALUES(?,?,?,?,?,?,?, ?,?,?,?)`);
    step.run(owner, 0, other, "step-10", other, 222222, now, now, "paid", now, tx(10));
    step.run(owner, 1, other, "step-11", other, 1234, now, now, "paid", now, tx(11));
    step.run(owner, 2, other, "step-12", other, 500000, now, now, "failed", now, tx(12));
    step.run(other, 3, other, "step-13", other, 440000, now, now, "paid", now, tx(13));
    step.run(owner, 4, other, "step-14", other, 340000, now, now, "paid", now - 30 * day - 1, tx(14));
    step.run(owner, 5, other, "step-15", other, 30000, now, now, "sent", now, tx(15));
    step.run(owner, 6, other, "step-16", other, 500000, now, now, "paid", now, null);
    let plans = 0;
    const db = {
        ...s.db,
        prepare(sql: string) {
            if (sql.includes("market_sales")) {
                plans++;
                const plan = JSON.stringify(s.sqlite.query("EXPLAIN QUERY PLAN " + sql).all(owner, 1, now, payer, 1, now, now, "check-*"));
                expect(plan).toContain("market_sales_payer");
                expect(plan).toContain("market_tasks_wallet");
                expect(plan).toContain("market_steps_paid");
                expect(plan).not.toMatch(/CORRELATED|market_steps_due|market_sales_expiry/);
            }
            return s.db.prepare(sql);
        },
    };
    const {spend} = await inboxOverview({...store, db}, owner, now);
    expect(plans).toBe(1);
    expect(spend).toEqual({direct: {count: 2, amount: "1.691356"}, scheduled: {count: 2, amount: "0.223456"}, total: "1.914812"});
    expect((await inboxOverview(store, other, now)).spend).toEqual({
        direct: {count: 0, amount: "0.0"},
        scheduled: {count: 1, amount: "0.44"},
        total: "0.44",
    });
});

test("dashboard exposes only the verified owner's saved name, status and latest run id, never a plan, inputs or a report", async () => {
    using s = marketTestDb();
    const store = {db: s.db, key: await vault("a5".repeat(32))};
    const plan = {...createPlan("releases", "en"), inputs: ["private-owner/unpublished"], focus: "https://docs.example.org/for-me"};
    const schedule = {...defaults(), zone: "UTC", cadence: "hourly" as const, notify: "always" as const};
    const ref = await saveAgent(store, owner, {plan, schedule}, now - day);
    await saveAgent(store, other, {plan: {...plan, name: "Another account"}, schedule}, now - day);
    const task = (await claim(store, ref.id, now))!;
    await finish(
        store,
        task,
        {
            result: {at: now, ai: false, change: "changed", outputs: [{title: "sensitive report", text: "private finding"}]},
            snapshots: [],
        },
        false,
        now,
    );
    const page = await inboxOverview(store, owner, now);
    expect(page.agents).toHaveLength(1);
    const [agent] = page.agents;
    expect(agent).toMatchObject({id: ref.id, revision: ref.revision, unread: 1, last: now, paused: false, name: plan.name});
    expect(agent?.latest).toBeNumber();
    for (const value of [
        "private-owner",
        plan.focus,
        "Another account",
        owner,
        other,
        "sensitive report",
        "private finding",
        "inputs",
        "instruction",
        "config",
    ])
        expect(JSON.stringify(page)).not.toContain(value);
    await expect(readRun(store, other, agent!.latest!, now)).rejects.toThrow("stale");
    await expect(controlAgent(store, other, ref.id, ref.revision, "pause", now)).rejects.toThrow("stale");
    await expect(controlAgent(store, owner, ref.id, crypto.randomUUID(), "pause", now)).rejects.toThrow("stale");
    expect((await readRun(store, owner, agent!.latest!, now)).result?.outputs[0]?.text).toBe("private finding");
    await controlAgent(store, owner, ref.id, ref.revision, "pause", now);
    expect((await inboxOverview(store, owner, now)).agents[0]).toMatchObject({unread: 0, paused: true, next: null});
    expect((await inboxOverview(store, owner, now + 31 * day)).agents[0]?.latest).toBeNull();
});

test("GIWA network composition is a ratio of sums over completed windows and excludes absent or inconsistent source counts", () => {
    const days = Array.from({length: 14}, (_, i) => ({
        day: new Date(now - (14 - i) * day).toISOString().slice(0, 10),
        count: i === 13 ? 700 : 100,
        system: i === 13 ? 100 : 50,
        active: 10,
        payments: null,
    }));
    const mix = networkMix(days);
    expect(mix).toMatchObject({system: 400, total: 1300, current: 900, previous: 350, from: days[7]!.day, through: days[13]!.day});
    expect(mix?.share).toBeCloseTo(900 / 1300);
    expect(mix?.delta).toBeCloseTo(900 / 1300 - 0.5);
    expect(networkMix(days.slice(1))).toBeNull();
    expect(networkMix(days.map((d) => ({...d, system: null})))).toBeNull();
    expect(networkMix(days.map((d) => ({...d, system: d.count + 1})))).toBeNull();
    expect(networkMix(days.map((d) => ({...d, count: 0, system: 0})))).toMatchObject({share: null, delta: null});
});
