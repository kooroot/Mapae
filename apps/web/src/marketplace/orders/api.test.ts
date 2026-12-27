import {expect, test} from "bun:test";
import {ownerPayerAccount} from "@mapae/delegation/account-bootstrap";
import {REDEEMED_DELEGATION_EVENT} from "@mapae/delegation/delegation-abi";
import {giwaSepolia, GIWA_SEPOLIA_CAIP2, encodePaymentResponseHeader, MOCK_USDC} from "@mapae/shared";
import {encodeAbiParameters, encodeEventTopics, erc20Abi, keccak256, toHex, type TransactionReceipt} from "viem";
import {deployment} from "../../lib/chain-client";
import {marketTestDb} from "../market-test-db";
import type {Mine} from "../contract";
import {sellerReport} from "../report-api";
import {parseReport} from "../report";
import {noteResponse} from "../sales";
import {vault} from "../tasks/vault";
import {expireTasks, tag} from "../tasks/store";
import {HORIZON} from "../tasks/plan";
import type {ChainReader} from "./evidence";
import {buyerOrders, inspectSale, replyOrder, type Orders} from "./api";
import {keepCheckout} from "./archive";
import {ARCHIVE_BYTES} from "@mapae/shared/delivery";
import {observation, parseChecked, parsePage} from "./model";

const now = 1_800_000_000_000,
    taskKey = "13".repeat(32);
const owner = toHex(111, {size: 20}),
    stranger = toHex(222, {size: 20}),
    payTo = toHex(333, {size: 20});
const {address: payer} = await ownerPayerAccount(deployment.environment, owner);
const tx = toHex(10, {size: 32}),
    blockHash = toHex(11, {size: 32}),
    signature = toHex(12, {size: 65});
const leaf = keccak256(signature);
const base = {transactionHash: tx, blockHash, blockNumber: 41n, transactionIndex: 0, removed: false};
const transfer = {
    ...base,
    address: MOCK_USDC.address,
    data: toHex(750000, {size: 32}),
    topics: encodeEventTopics({abi: erc20Abi, eventName: "Transfer", args: {from: payer, to: payTo}}),
};
const redemption = {
    ...base,
    address: deployment.environment.DelegationManager,
    topics: encodeEventTopics({
        abi: [REDEEMED_DELEGATION_EVENT],
        eventName: "RedeemedDelegation",
        args: {rootDelegator: payer, redeemer: owner},
    }),
    data: encodeAbiParameters(
        [REDEEMED_DELEGATION_EVENT.inputs[2]],
        [
            {
                authority: tx,
                delegate: owner,
                delegator: owner,
                salt: 1n,
                signature,
                caveats: [],
            },
        ],
    ),
};
const receipt = {...base, status: "success", logs: [transfer, redemption]};
const slug = "daily",
    item = "report",
    url = "https://example.org/daily";
const shop = {
    name: "Daily",
    slug,
    kind: "external" as const,
    origin: "https://example.org",
    status: "listed" as const,
    createdAt: now,
    items: [{name: "Report", description: "Weather", key: item, url, payTo, price: "0.75", state: "listed" as const}],
};
const mine: Mine = {shops: [shop], settings: {registration: "open", review: "off"}, limits: {shops: 1, items: 1}};
const req = (data: unknown) =>
    new Request("https://marketplace.mapae.io/api/marketplace/orders", {
        method: "POST",
        body: JSON.stringify(data),
        headers: {"Content-Type": "application/json"},
    });
const reply = JSON.stringify({report: {city: "Seoul", days: 0}});
const ticket = {ticket: {code: "m4tcha0123456789", shop: {slug}, item: {key: item}, transaction: tx, amount: "0.75 " + MOCK_USDC.symbol}};

function setup(hosted = false, scheduled = false) {
    const local = marketTestDb();
    const {sqlite, db} = local;
    sqlite.run(
        "INSERT INTO market_sales(leaf,slug,item,price,pay_to,payer,created,tx,confirmed,delivered) VALUES(?,?,?,750000,?,?,?,?,?,1)",
        [leaf, slug, item, payTo, payer, now, tx, now],
    );
    sqlite.run("INSERT INTO market_deliveries(leaf,source,endpoint,terms) VALUES(?,?,?,?)", [
        leaf,
        scheduled ? "task" : "checkout",
        hosted ? null : url,
        JSON.stringify({required: hosted ? [] : ["report.city", "report.days"]}),
    ]);
    const network: string[] = [];
    const chain = {
        getChainId: async () => giwaSepolia.id,
        getBlock: async () => ({number: 41n, hash: blockHash, timestamp: BigInt(now / 1000)}),
        getTransactionReceipt: async () => receipt as unknown as TransactionReceipt,
    } as unknown as ChainReader;
    const rt: Orders = {
        db,
        taskKey,
        chain,
        now,
        token: "x".repeat(32),
        service: {
            base: "http://shop.test",
            fetcher: async (target, init) => {
                network.push(target);
                expect(target).toBe("http://shop.test/marketplace/ticket");
                expect(init?.body).toBe(JSON.stringify({tx}));
                expect(new Headers(init?.headers).get("X-Mapae-Owner")).toBe(owner);
                return Response.json(ticket);
            },
        },
    };
    const act = (action: string, revision?: number, identity = owner) => buyerOrders(req({action, tx, revision}), rt, identity);
    const read = async () => parseChecked(await (await act("read")).json(), tx);
    const send = (revision: number, text = reply, seller = mine) => replyOrder(req({tx, revision, text}), rt, seller);
    return {...local, rt, act, read, send, network, [Symbol.dispose]: () => local[Symbol.dispose]()};
}

test("a checkout survives a closed tab, only its owner can read and acknowledge the original result", async () => {
    using s = setup();
    await keepCheckout(s.db, taskKey, {payer, leaf}, 200, {text: reply});
    await keepCheckout(s.db, taskKey, {payer, leaf}, 200, {text: "second dispatch"});
    expect(JSON.stringify(s.sqlite.query("SELECT * FROM market_deliveries").get())).not.toContain("Seoul");
    const page = parsePage(await (await buyerOrders(req({action: "list", page: 0}), s.rt, owner)).json());
    expect(page.orders).toEqual([
        {slug, key: item, created: now, source: "checkout", price: 750000, tx, shop: null, name: null, progress: "open"},
    ]);
    expect((await s.act("read", undefined, stranger)).status).toBe(404);
    expect((await buyerOrders(req({action: "read", tx, payer}), s.rt, stranger)).status).toBe(400);
    expect((await s.act("restore", 1)).status).toBe(409);
    const view = await s.read();
    expect(view).toMatchObject({proof: "matched", check: "complete", result: {text: reply}, received: null, revision: 1});
    expect((await s.act("receive", 1)).status).toBe(200);
    expect((await s.act("request", 2)).status).toBe(409);
    expect((await s.read()).received).toBe(now);
    expect(s.network).toEqual([]);
});

test("finding an order needs the original account, exact leaf and canonical hash. A public transfer cannot become an order", async () => {
    using s = setup();
    await keepCheckout(s.db, taskKey, {payer, leaf}, 200, {text: reply});
    s.sqlite.run("UPDATE market_sales SET tx=NULL,confirmed=NULL");
    expect((await s.act("locate", undefined, stranger)).status).toBe(404);
    expect((await s.act("read")).status).toBe(404);
    expect(await (await s.act("locate")).json()).toEqual({tx});
    expect((await s.read()).result?.text).toBe(reply);
    s.sqlite.run("DELETE FROM market_sales");
    expect((await s.act("locate")).status).toBe(404);
    expect(s.sqlite.query("SELECT * FROM market_sales").get()).toBeNull();
    expect(s.network).toEqual([]);
});

test("requests require the real shop, endpoint and verified settlement. A stale reply cannot replace the buyer's result", async () => {
    using s = setup();
    await keepCheckout(s.db, taskKey, {payer, leaf}, 200, {text: '{"error":"busy"}'});
    expect(await s.read()).toMatchObject({check: "error", responded: true});
    expect((await s.act("receive", 1)).status).toBe(409);
    expect((await s.send(1)).status).toBe(404);
    expect((await s.act("request", 1)).status).toBe(200);
    expect((await s.act("request", 1)).status).toBe(409);
    const list = async () => parseReport(await (await sellerReport(req({days: 7}), s.db, mine, now)).json());
    const report = await list();
    expect(report.requests).toHaveLength(1);
    expect(JSON.stringify(report)).not.toContain(payer);
    expect(report.requests[0]).toMatchObject({required: ["report.city", "report.days"], requested: now, revision: 2, reason: "error"});
    for (const update of [{payTo: stranger}, {url: url + "/changed"}, {state: "suspended" as const}]) {
        const other = {...mine, shops: [{...shop, items: [{...shop.items[0]!, ...update}]}]};
        expect((await s.send(2, reply, other)).status).toBe(404);
    }
    for (const text of ["{}", '{"report":{"city":"Seoul"}}', "x".repeat(ARCHIVE_BYTES + 1), "secret " + tx])
        expect((await s.send(2, text)).status).toBe(400);
    const race = await Promise.all([s.send(2), s.send(2)]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await s.act("receive", 2)).status).toBe(409);
    expect(await s.read()).toMatchObject({check: "complete", result: {text: reply}, replied: now, requested: null, revision: 3});
    expect((await list()).requests).toHaveLength(0);
    expect((await s.act("receive", 3)).ok).toBe(true);
    expect((await s.read()).history.map((e) => [e.action, e.reason, e.revision])).toEqual([
        ["receive", "complete", 4],
        ["reply", "complete", 3],
        ["request", "error", 2],
    ]);
    expect((await list()).recent[0]?.received).toBe(now);
    expect(JSON.stringify(s.sqlite.query("SELECT * FROM market_deliveries").get())).not.toMatch(/Seoul|busy/);
    expect(s.network).toEqual([]);
});

test("hosted lookup is a read of the same issued code, rejects wrong item and never contacts a paid URL", async () => {
    using s = setup(true);
    const fetcher = s.rt.service.fetcher;
    s.rt.service.fetcher = async () => Response.json({error: {code: "not_found"}}, {status: 404});
    expect(await (await s.act("restore", 0)).json()).toEqual({error: {code: "ticket_unavailable"}});
    expect(await s.read()).toMatchObject({revision: 0});
    s.rt.service.fetcher = async () => Response.json({ticket: {...ticket.ticket, item: {key: "another"}}});
    expect((await s.act("restore", 0)).status).toBe(404);
    expect((await s.act("request", 0)).status).toBe(409);
    s.rt.service.fetcher = fetcher;
    expect((await s.act("restore", 0)).ok).toBe(true);
    expect(await s.read()).toMatchObject({check: "ticket", result: {text: JSON.stringify(ticket)}});
    expect((await s.act("restore", 1)).status).toBe(409);
    expect(s.network).toHaveLength(1);
});

test("RPC failures, ambiguous transfers, wrong leaves and reorgs never reveal stored content or enable writes", async () => {
    using s = setup();
    await keepCheckout(s.db, taskKey, {payer, leaf}, 200, {text: reply});
    const valid = s.rt.chain;
    for (const [diff, proof] of [
        [{getChainId: async () => 1}, "unavailable"],
        [{getTransactionReceipt: async () => ({...receipt, blockHash: tx})}, "unconfirmed"],
        [{getTransactionReceipt: async () => ({...receipt, logs: [transfer, transfer, redemption]})}, "ambiguous"],
        [{getTransactionReceipt: async () => ({...receipt, logs: [transfer]})}, "mismatch"],
        [{getTransactionReceipt: async () => ({...receipt, logs: [transfer, redemption, redemption]})}, "mismatch"],
    ] as const) {
        s.rt.chain = {...valid, ...diff} as unknown as ChainReader;
        const view = await s.read();
        expect(view.proof).toBe(proof);
        expect(view.result).toBeUndefined();
        expect((await s.act("receive", 1)).status).toBe(409);
        expect((await s.act("request", 1)).status).toBe(409);
    }
    s.rt.chain = valid;
    s.sqlite.run("UPDATE market_deliveries SET original='broken'");
    expect((await s.read()).check).toBe("unreadable");
    expect(s.network).toEqual([]);
});

test("a recovered scheduled result belongs to its task owner, never changes the original execution or grants", async () => {
    using s = setup(false, true);
    const key = await vault(taskKey),
        id = crypto.randomUUID();
    const raw = await key.seal(tag(owner, id) + "|result|0", {text: reply});
    s.sqlite.run("INSERT INTO market_tasks(id,owner,payer,plan,created,expires,budget,state) VALUES(?,?,?,'sealed',?,?,750000,'done')", [
        id,
        owner,
        payer,
        now,
        now,
    ]);
    s.sqlite.run(
        "INSERT INTO market_steps(task,pos,agent,leaf,pay_to,price,due,expires,state,started,block_start,tx,result) VALUES(?,0,?,?,?,750000,?,?,'paid',?,'40',?,?)",
        [id, stranger, leaf, payTo, now, now, now, tx, raw],
    );
    expect(await s.read()).toMatchObject({source: "task", check: "complete", result: {text: reply}});
    const before = s.sqlite.query("SELECT * FROM market_steps").get();
    expect((await s.act("request", 0)).status).toBe(200);
    expect((await s.send(1, reply.replace("Seoul", "Busan"))).ok).toBe(true);
    expect((await s.read()).result?.text).toContain("Busan");
    expect(s.sqlite.query("SELECT * FROM market_steps").get()).toEqual(before);
    s.sqlite.run("UPDATE market_tasks SET owner=?", [stranger]);
    expect((await s.act("read")).status).toBe(404);
});

async function addStep(s: ReturnType<typeof setup>) {
    const key = await vault(taskKey);
    const id = crypto.randomUUID();
    const listing = {
        slug,
        key: item,
        shop: "Daily",
        name: "Report",
        description: "Weather",
        price: "0.75",
        url,
        payTo,
        external: true,
        required: ["report.city", "report.days"],
    };
    const plan = await key.seal(tag(owner, id), {id, name: "News", runs: 1, items: [{listing}]});
    const raw = await key.seal(tag(owner, id) + "|result|0", {text: reply});
    s.sqlite.run("INSERT INTO market_tasks(id,owner,payer,plan,created,expires,budget,state) VALUES(?,?,?,?,?,?,750000,'done')", [
        id,
        owner,
        payer,
        plan,
        now,
        now + HORIZON,
    ]);
    s.sqlite.run(
        "INSERT INTO market_steps(task,pos,agent,leaf,pay_to,price,due,expires,state,started,block_start,tx,result) VALUES(?,0,?,?,?,750000,?,?,'paid',?,'40',?,?)",
        [id, stranger, leaf, payTo, now, now, now, tx, raw],
    );
}

for (const lost of ["confirmation", "sale"] as const)
    test("recover a paid step after an interrupted " + lost + " write without retrying it", async () => {
        using s = setup(false, true);
        await addStep(s);
        s.sqlite.run(lost === "confirmation" ? "UPDATE market_sales SET tx=NULL, confirmed=NULL" : "DELETE FROM market_sales");
        const original = s.sqlite.query("SELECT * FROM market_steps").get();
        const page = async (who = owner) => parsePage(await (await buyerOrders(req({action: "list", page: 0}), s.rt, who)).json());
        expect((await page(stranger)).orders).toHaveLength(0);
        expect((await page()).orders).toEqual([
            {slug, key: item, created: now, source: "task", price: 750000, tx, shop: null, name: null, progress: "open"},
        ]);
        expect((await s.act("read", undefined, stranger)).status).toBe(404);
        expect(await s.read()).toMatchObject({check: "complete", kind: "external", source: "task", result: {text: reply}});
        expect(s.sqlite.query("SELECT * FROM market_sales WHERE tx IS NOT NULL").get()).toBeNull();
        const chain = s.rt.chain;
        s.rt.chain = {...chain, getChainId: async () => 1};
        expect((await s.act("request", 0)).status).toBe(409);
        expect(s.sqlite.query("SELECT * FROM market_sales WHERE tx IS NOT NULL").get()).toBeNull();
        s.rt.chain = chain;
        expect((await s.act("request", 0)).status).toBe(200);
        expect((await page()).orders).toHaveLength(1);
        expect((await s.send(1)).status).toBe(200);
        expect((await s.act("receive", 2)).status).toBe(200);
        expect(s.sqlite.query("SELECT * FROM market_steps").get()).toEqual(original);
        expect(s.network).toEqual([]);
    });

test("retention follows the last task expiry and removes all sealed replies alongside the order", async () => {
    using s = setup(false, true);
    await addStep(s);
    expect((await s.act("request", 0)).ok).toBe(true);
    expect((await s.send(1)).ok).toBe(true);
    await expireTasks(s.db, now + HORIZON + 1);
    expect((await s.read()).result?.text).toBe(reply);
    await expireTasks(s.db, now + HORIZON * 2 + 1);
    for (const table of ["market_steps", "market_tasks", "market_sales", "market_deliveries", "market_delivery_events"])
        expect(s.sqlite.query("SELECT count(*) AS n FROM " + table).get()).toEqual({n: 0});
    expect((await s.act("read")).status).toBe(404);
});

test("the seller may return the verified confirmation but cannot include credentials or alter a public claim", async () => {
    using s = setup();
    await s.act("request", 0);
    const data = {
        ...JSON.parse(reply),
        network: giwaSepolia.id,
        tx,
        block: "41",
        status: "success",
        token: MOCK_USDC.address,
        transfers: 1,
        amountBaseUnits: "750000",
    };
    for (const change of [{block: "43"}, {secret: toHex(1123, {size: 32})}, {permissionContext: "hidden"}])
        expect((await s.send(1, JSON.stringify({...data, ...change}))).status).toBe(400);
    expect((await s.send(1, JSON.stringify(data))).status).toBe(200);
    expect((await s.read()).result?.text).toBe(JSON.stringify(data));
});

test("seller verifies the five facts of its own sale without buyer identity, response, analysis or other endpoint data", async () => {
    using s = setup();
    const inspect = (shops: Mine = mine) => inspectSale(s.db, shops, taskKey, s.rt.chain, tx);
    await keepCheckout(s.db, taskKey, {payer, leaf}, 200, {text: reply}, now + 1100);
    const summary = await (await inspect()).json();
    expect(observation(summary, tx)).toBeTrue();
    expect(summary).toEqual({
        tx,
        proof: "matched",
        settledAt: now,
        http: 200,
        responded: true,
        respondedAt: now + 1100,
        storage: "full",
        check: "complete",
        requested: null,
        replied: null,
        received: null,
    });
    expect(JSON.stringify(summary)).not.toContain(payer);
    expect(JSON.stringify(summary)).not.toContain("Seoul");
    expect((await inspect({...mine, shops: []})).status).toBe(404);
    for (const changed of [{payTo: stranger}, {url: url + "/new"}, {key: "new"}]) {
        const seller = {...mine, shops: [{...shop, items: [{...shop.items[0]!, ...changed}]}]};
        expect((await inspect(seller)).status).toBe(404);
    }
    const buyer = await s.read();
    for (const changed of [
        {proof: "unavailable"},
        {check: "missing"},
        {check: "fields"},
        {storage: "partial"},
        {result: {text: "{}"}},
        {result: {text: reply, truncated: true}},
        {result: {text: reply, analysisUnavailable: 1}},
    ])
        expect(() => parseChecked({...buyer, ...changed}, tx)).toThrow();
    expect(s.network).toEqual([]);
});

test("reply and original must match the purchased report period even days later", async () => {
    using s = setup();
    const terms = {required: ["report.city", "report.time"], timing: {field: "report.time", minutes: 10}};
    s.sqlite.run("UPDATE market_deliveries SET terms=?", [JSON.stringify(terms)]);
    const payload = (at: number) => JSON.stringify({report: {city: "Seoul", time: new Date(at).toISOString()}});
    await keepCheckout(s.db, taskKey, {payer, leaf}, 200, {text: payload(now - 610_000)}, now + 500);
    expect(await s.read()).toMatchObject({check: "time", storage: "full", settledAt: now});
    expect((await s.act("receive", 1)).status).toBe(409);
    expect((await s.act("request", 1)).ok).toBeTrue();
    s.rt.now += 7 * 86_400_000;
    expect((await s.send(2, payload(s.rt.now))).status).toBe(400);
    expect((await s.send(2, payload(now))).ok).toBeTrue();
    const view = await s.read();
    expect(view).toMatchObject({check: "complete", result: {text: payload(now)}, replied: s.rt.now, settledAt: now});
    expect((await s.act("receive", view.revision)).ok).toBeTrue();
    expect(s.network).toEqual([]);
});

test("hosted receipt must agree with ticket amount, network, payer, payee, asset and transaction", async () => {
    const original = {
        method: "erc7710",
        network: "eip155:" + giwaSepolia.id,
        asset: MOCK_USDC.address,
        transaction: tx,
        amount: "0.75",
        payTo,
        payer,
    };
    for (const change of [
        {},
        {method: "other"},
        {transaction: blockHash},
        {network: "eip155:1"},
        {asset: payTo},
        {payTo: payer},
        {payer: payTo},
        {amount: "0.74"},
    ]) {
        using s = setup(true);
        const payload = {text: JSON.stringify({...ticket, receipt: {...original, ...change}})};
        await keepCheckout(s.db, taskKey, {payer, leaf}, 200, payload);
        const view = await s.read();
        if (!Object.keys(change).length) {
            expect(view.check).toBe("ticket");
            expect(view.result).toEqual(payload);
        } else {
            expect(view.check).toBe("mismatch");
            expect(view.result).toBeUndefined();
            expect((await s.act("receive", view.revision)).status).toBe(409);
        }
    }
});

test("a signed checkout with a delayed receipt can be located on a fresh device without trusting the seller's hash", async () => {
    using s = setup();
    s.sqlite.run("UPDATE market_sales SET tx=NULL, confirmed=NULL, delivered=0");
    const header = {success: true, network: GIWA_SEPOLIA_CAIP2, payer, transaction: tx} as const;
    const page = async (user = owner) => parsePage(await (await buyerOrders(req({action: "list", page: 0}), s.rt, user)).json());
    const sync = (user = owner) => buyerOrders(req({action: "reconcile"}), s.rt, user);
    for (const value of [
        "bad",
        encodePaymentResponseHeader({...header, payer: stranger}),
        encodePaymentResponseHeader({...header, network: "eip155:1"}),
    ]) {
        await noteResponse(s.db, {leaf, payer}, 200, now, value);
        expect((await page()).pending).toBeFalse();
    }
    await keepCheckout(s.db, taskKey, {leaf, payer}, 200, {text: reply}, now);
    await noteResponse(s.db, {leaf, payer}, 200, now, encodePaymentResponseHeader(header));
    expect(await page()).toEqual({pending: true, orders: [], more: false});
    expect((await page(stranger)).pending).toBeFalse();
    expect(await (await sync(stranger)).json()).toEqual({found: 0});
    expect((await s.act("read")).status).toBe(404);
    const valid = s.rt.chain;
    for (const diff of [
        {
            getTransactionReceipt: async () => {
                throw new Error("receipt pending");
            },
        },
        {getTransactionReceipt: async () => ({...receipt, logs: [transfer]})},
        {getTransactionReceipt: async () => ({...receipt, status: "reverted"})},
        {getBlock: async () => ({number: 40n, hash: blockHash})},
    ]) {
        s.rt.chain = {...valid, ...diff} as unknown as ChainReader;
        expect(await (await sync()).json()).toEqual({found: 0});
        expect((await page()).pending).toBeTrue();
    }
    s.rt.chain = valid;
    expect(await (await sync()).json()).toEqual({found: 1});
    expect((await page()).pending).toBeFalse();
    expect((await s.read()).result?.text).toBe(reply);
    expect(await (await sync()).json()).toEqual({found: 0});
    expect(s.network).toEqual([]);
});
