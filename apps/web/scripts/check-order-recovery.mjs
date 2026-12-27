import assert from "node:assert/strict";

// The compiled page should use authenticated order actions only, even after a reload.
// Use a passkey session and intercept every market request before it can reach a seller.
export async function checkOrderRecovery(context, base, owner, ko) {
    const page = await context.newPage();
    const tx = "0x" + "1".repeat(64),
        at = Date.now();
    const info = {tx, slug: "tea-house", key: "tea", created: at, price: 750000, source: "checkout"};
    const check = {
        ...info,
        kind: "external",
        required: ["report.city"],
        http: 200,
        responded: true,
        respondedAt: at,
        settledAt: at,
        storage: "none",
        received: null,
        requested: null,
        replied: null,
        revision: 1,
        proof: "unconfirmed",
        check: "missing",
        history: [],
    };
    const calls = [];
    const answer = JSON.stringify({report: {city: "Seoul", text: "<i>buyer only</i>"}});
    let signedIn = true,
        pending = true;
    await page.route("**/api/marketplace/account", (route) =>
        route.fulfill({json: {user: signedIn ? {owner, keys: 1, wallet: false} : null}}),
    );
    await page.route("**/api/marketplace/logout", (route) => {
        signedIn = false;
        return route.fulfill({json: {ok: true}});
    });
    await page.route("**/api/marketplace/orders", async (route) => {
        const req = route.request(),
            data = req.postDataJSON();
        assert.equal(req.method(), "POST");
        assert.equal(req.headers()["x-mapae-wallet"], owner);
        calls.push(data.action);
        if (data.action === "reconcile") {
            assert.deepEqual(data, {action: "reconcile"});
            pending = false;
            return route.fulfill({json: {found: 1}});
        }
        if (data.action === "list")
            return route.fulfill({
                json: {
                    pending,
                    orders: pending
                        ? []
                        : [
                              {
                                  ...info,
                                  shop: "Tea",
                                  name: "Oolong",
                                  progress: check.received
                                      ? "received"
                                      : check.requested
                                        ? "requested"
                                        : check.replied
                                          ? "replied"
                                          : "open",
                              },
                          ],
                    more: false,
                },
            });
        assert.equal(data.tx, tx);
        if (data.action === "locate") return route.fulfill({json: {tx}});
        if (data.action === "read") return route.fulfill({json: check});
        assert.equal(data.revision, check.revision);
        if (data.action === "request") check.requested = at;
        else if (data.action === "receive") check.received = at;
        else throw new Error("unexpected order action");
        check.revision++;
        check.history.unshift({action: data.action, reason: check.check, at, revision: check.revision});
        return route.fulfill({json: {ok: true}});
    });
    const entry = page.locator(".mk-orders-list>li");
    const panel = entry.locator(".mk-order-panel");
    const open = () => entry.locator(".mk-delivery>summary").click();
    await page.goto(base + (ko ? "/ko" : "/") + "#orders");
    await page.locator(".mk-pending-orders button").click();
    await open();
    assert.equal(calls.filter((a) => a === "reconcile").length, 1);
    await panel.locator(".mk-warning").waitFor();
    assert.equal(await panel.locator(".mk-order-actions").count(), 0);
    check.proof = "matched";
    check.check = "fields";
    await panel.locator(".mk-refresh").click();
    await panel.getByRole("button", {name: ko ? "판매자에게 재전달 요청" : "Request redelivery"}).click();
    await panel.getByText(ko ? /판매자에게 재전달을 요청했습니다/ : /Redelivery requested\./).waitFor();
    assert.equal(await panel.locator("pre").count(), 0);
    assert.equal(await panel.locator(".mk-order-actions button").count(), 0);
    Object.assign(check, {check: "complete", storage: "full", requested: null, replied: at, result: {text: answer}, revision: 3});
    check.history.unshift({action: "reply", reason: check.check, at, revision: 3});
    await page.reload();
    await open();
    assert.equal(await panel.locator("pre").textContent(), answer);
    assert.equal(await panel.locator("pre i").count(), 0);
    const viewport = page.viewportSize();
    await page.setViewportSize({width: 320, height: viewport.height});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.setViewportSize(viewport);
    const download = page.waitForEvent("download");
    await panel.getByRole("button", {name: ko ? "파일 저장" : "Save file"}).click();
    const file = await download;
    assert.match(file.suggestedFilename(), /^mapae-\w+\.txt$/);
    await file.delete();
    await panel.getByRole("button", {name: ko ? "결과를 받았어요" : "Confirm receipt"}).click();
    await panel.locator(".mk-received").waitFor();
    await panel.locator(".mk-order-history summary").click();
    assert.equal(await panel.locator(".mk-order-history li").count(), 3);
    assert.equal(await panel.locator(".mk-order-actions").count(), 0);
    await open();
    const lookup = page.locator(".mk-order-search");
    await lookup.locator("summary").click();
    const submit = lookup.locator("form button");
    await lookup.locator("input").fill("0x11");
    assert.ok(await submit.isDisabled());
    await lookup.locator("input").fill(tx);
    await submit.click();
    await lookup.locator(".mk-received").waitFor();
    assert.equal(await lookup.locator("pre").textContent(), answer);
    assert.equal(calls.filter((a) => a === "locate").length, 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes("buyer only")), false);
    assert.equal(calls.filter((a) => a === "request").length, 1);
    assert.equal(calls.filter((a) => a === "receive").length, 1);
    await page.getByRole("button", {name: ko ? "로그아웃" : "Sign out", exact: true}).click();
    await lookup.waitFor({state: "detached"});
    assert.equal(await page.locator(".mk-order-panel").count(), 0);
    assert.equal((await page.locator("body").innerText()).includes("buyer only"), false);
    await page.close();
}

export async function checkSellerRedelivery(page, openSection, owner, ko) {
    const tx = "0x" + "2".repeat(64);
    const at = Date.now(),
        slug = "reports",
        key = "news",
        origin = "https://data.example.com",
        url = origin + "/v1/weather";
    const item = {name: "Weather", description: "City forecast", key, url, payTo: owner, price: "0.75", state: "listed"};
    const shop = {name: "Reports", slug, kind: "external", origin, status: "listed", createdAt: at, items: [item]};
    const required = ["report.city"];
    const request = {tx, created: at, price: 750000, slug, key, source: "checkout", requested: at, revision: 2, required, reason: "fields"};
    const response = JSON.stringify({report: {city: "Busan"}});
    let sent = 0,
        checks = 0,
        edits = 0;
    const router = async (route) => {
        const req = route.request(),
            path = new URL(req.url()).pathname.split("/").at(-1);
        if (path === "account") return route.fulfill({json: {user: {owner, wallet: true, keys: 0}}});
        assert.equal(req.headers()["x-mapae-wallet"].toLowerCase(), owner.toLowerCase());
        if (path === "mine")
            return route.fulfill({json: {shops: [shop], limits: {shops: 3, items: 30}, settings: {registration: "open", review: "on"}}});
        if (path === "redeliver") {
            assert.deepEqual(req.postDataJSON(), {tx, revision: 2, text: response});
            sent++;
            return route.fulfill({json: {ok: true}});
        }
        assert.equal(path, "report");
        if (req.method() === "PUT") {
            assert.deepEqual(req.postDataJSON(), {
                slug,
                key,
                url,
                fields: [],
                required: ["report.city", "report.time"],
                timing: {field: "report.time", minutes: 15},
            });
            edits++;
            return route.fulfill({json: {ok: true}});
        }
        const summary = {
            tx,
            http: 200,
            responded: true,
            settledAt: at,
            respondedAt: at,
            requested: sent ? null : at,
            replied: sent ? at : null,
            received: null,
        };
        if (req.postDataJSON().action === "inspect") {
            assert.deepEqual(req.postDataJSON(), {action: "inspect", tx});
            checks++;
            return route.fulfill({json: {...summary, proof: "matched", storage: "full", check: sent ? "complete" : "fields"}});
        }
        return route.fulfill({
            json: {
                calls: 1,
                delivered: 1,
                orders: 1,
                buyers: 1,
                repeat: 0,
                amount: 750000,
                recent: [{...summary, slug, item: key, price: 750000, created: at, delivered: 1}],
                items: [],
                daily: [],
                inputs: [{slug, item: key, url, fields: [], required}],
                requests: sent ? [] : [request],
            },
        });
    };
    const routes = /\/api\/marketplace\/(account|mine|report|redeliver)$/;
    await page.route(routes, router);
    await openSection("sell");
    const block = page.locator(".mk-redeliver");
    await block.locator("summary").click();
    const submit = block.locator('button[type="submit"]');
    for (const body of ["{}", '{"report":{"city":""}}', '{"report":{"city":"authorization: Bearer abcdef1234567"}}']) {
        await block.locator("textarea").fill(body);
        assert.equal(await submit.isDisabled(), true);
    }
    await block.locator("textarea").fill(response);
    assert.equal(await submit.isEnabled(), true);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await submit.click();
    await block.waitFor({state: "detached"});
    await page
        .locator(".mk-report")
        .getByText(ko ? /주문 결과를 보냈습니다/ : /Result sent/)
        .waitFor();
    assert.equal(sent, 1);
    await page
        .locator(".mk-report summary")
        .filter({hasText: ko ? /최근 주문/ : /Latest orders/})
        .click();
    await page.locator(".mk-sale-check summary").click();
    const evidence = page.locator(".mk-sale-check .mk-order-evidence");
    await evidence.waitFor();
    assert.equal(await evidence.locator("dd").count(), 5);
    assert.equal((await evidence.innerText()).includes("Busan"), false);
    assert.equal(checks, 1);
    await page.locator(".mk-input-editor summary").click();
    assert.equal(await page.locator(".mk-outputs input").inputValue(), required[0]);
    await page.locator(".mk-outputs input").fill("report.city, report.time");
    await page.locator(".mk-time-option input").check();
    await page.locator(".mk-time-rule").getByRole("button", {name: "report.time"}).click();
    await page.locator(".mk-time-rule input").fill("15");
    await page
        .locator(".mk-input-editor")
        .getByRole("button", {name: ko ? "설정 저장" : "Save settings"})
        .click();
    await page.locator(".mk-input-editor [role='status']").waitFor();
    assert.equal(edits, 1);
    const selected = page.locator(".mk-time-rule [aria-pressed=true]");
    assert.equal(await selected.textContent(), "report.time");
    assert.ok(
        await selected.evaluate((el) => {
            const style = getComputedStyle(el);
            return style.color !== style.backgroundColor;
        }),
    );
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.unroute(routes, router);
    console.log("ORDER_RECOVERY_BUYER_AND_SELLER_OK", ko ? "ko" : "en");
}
