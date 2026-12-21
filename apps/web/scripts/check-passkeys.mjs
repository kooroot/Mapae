import assert from "node:assert/strict";
import {chromium} from "playwright";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";

/** Real WebAuthn assertions on a virtual device. Only a loopback Worker sees the disposable signature. */
export async function checkPasskeys(local) {
    assert.match(local, /^http:\/\/127\.0\.0\.1:\d+$/);
    const origin = "https://marketplace.mapae.io";
    const wallet = privateKeyToAccount(generatePrivateKey());
    const browser = await chromium.launch();
    try {
        const ctx = await browser.newContext({reducedMotion: "reduce", serviceWorkers: "block"});
        const page = await ctx.newPage();
        page.setDefaultTimeout(15_000);
        const cdp = await ctx.newCDPSession(page);
        await cdp.send("WebAuthn.enable");
        await cdp.send("WebAuthn.addVirtualAuthenticator", {
            options: {
                protocol: "ctap2",
                ctap2Version: "ctap2_1",
                transport: "internal",
                hasResidentKey: true,
                hasUserVerification: true,
                isUserVerified: true,
                automaticPresenceSimulation: true,
            },
        });
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await ctx.route("**/*", async (route) => {
            const req = route.request(),
                url = new URL(req.url());
            if (url.origin !== origin) return route.abort();
            const path = url.pathname;
            if (path === "/api/marketplace/shops" && req.method() === "GET") return route.fulfill({json: {shops: [], next: null}});
            if (path === "/api/marketplace/briefing")
                return route.fulfill({
                    json: {
                        upbit: {checked: Date.now(), value: {at: Date.now(), coins: {SOL: {at: Date.now(), krw: 81000, close: 0.3}}}},
                        market: {checked: Date.now(), value: {at: Date.now(), coins: {SOL: {at: Date.now(), usd: 100, hour: 1, day: 2, check: {status: "unavailable"}}}}},
                        giwaWeek: {checked: Date.now(), value: {
                            days: Array.from({length:14}, (_, i) => ({
                                day:new Date(Date.now() - (14 - i) * 86_400_000).toISOString().slice(0,10), count:i < 7 ? 100 : 110,
                                system: 9, active: i < 7 ? 7 : 13, payments: 0,
                            })),
                        }},
                        mood: null,
                        status: null,
                        ko: null,
                        en: null,
                        btc: null,
                        eth: null,
                    },
                });
            if (path === "/api/arcade/engagement") return route.fulfill({json: {ok: true}});
            const headers = await req.allHeaders();
            delete headers.host;
            const response = await ctx.request.fetch(local + path + url.search, {
                method: req.method(),
                headers,
                data: req.postData() ?? undefined,
                maxRedirects: 0,
            });
            await route.fulfill({response});
        });
        const call = (route, data) =>
            page.evaluate(
                async ({route, data, owner}) => {
                    const response = await fetch("/api/marketplace/" + route, {
                        method: data ? "POST" : "GET",
                        body: data && JSON.stringify(data),
                        headers: {"Content-Type": "application/json", "X-Mapae-Wallet": owner, "X-Mapae-Client": "market"},
                    });
                    return {status: response.status, data: await response.json()};
                },
                {route, data, owner: wallet.address},
            );
        await page.goto(origin + "/ko#tasks");
        await page.getByRole("button", {name: "실행 내역", exact: true}).click();
        await page.locator(".mk-account").waitFor();
        const challenge = await call("challenge", {address: wallet.address});
        assert.equal(challenge.status, 200);
        const signature = await wallet.signMessage({message: challenge.data.message});
        assert.equal((await call("login", {signature})).status, 200);
        assert.equal((await call("account")).data.user.wallet, true);
        const registration = await call("passkey", {action: "enroll"});
        assert.equal(registration.status, 200);
        const credential = await page.evaluate(async (options) => {
            const key = await navigator.credentials.create({publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options)});
            return key.toJSON();
        }, registration.data);
        const answer = {action: "register", credential};
        assert.equal((await call("passkey", answer)).status, 200);
        assert.notEqual((await call("passkey", answer)).status, 200);
        assert.equal((await call("account")).data.user.keys, 1);
        assert.equal((await call("logout", {})).status, 200);
        await page.reload();
        await page.getByRole("button", {name: "실행 내역", exact: true}).click();
        await page.getByRole("button", {name: "패스키로 로그인"}).click();
        await page.locator(".mk-account").getByText("패스키로 로그인했어요.", {exact: false}).waitFor();
        const user = (await call("account")).data.user;
        assert.equal(user.owner, wallet.address.toLowerCase());
        assert.equal(user.wallet, false);
        assert.deepEqual((await call("tasks", {action: "list", page: 0})).data, {tasks: [], more: false});
        assert.equal((await call("tasks", {action: "create"})).status, 401);
        assert.equal((await call("tasks", {action: "resume"})).status, 401);
        assert.equal((await call("tasks", {action: "revoke"})).status, 401);
        assert.equal((await call("passkey", {action: "remove"})).status, 401);
        assert.equal((await call("shops", {slug: "alpha", name: "Alpha", payTo: wallet.address})).status, 401);
        // Personal subscriptions can be changed with a passkey without granting a spending capability.
        await page.goto(origin + "/ko#briefing/watch");
        await page.locator(".brief-watch").waitFor();
        const krw = page.getByRole("radio", {name: "업비트 KRW"});
        const usd = page.getByRole("radio", {name: "글로벌 USD"});
        assert.equal(await krw.isChecked(), true);
        await usd.click();
        await page.getByRole("button", {name: /^LTC\b/}).click();
        assert.equal(await krw.isDisabled(), true);
        await page.getByRole("button", {name: "LTC 선택 해제"}).click();
        assert.equal(await krw.isEnabled(), true);
        await page.getByRole("button", {name: /^SOL\b/}).click();
        await page.getByRole("switch", {name: "급등락 알림"}).check();
        await page.getByRole("switch", {name: "매일 브리핑"}).check();
        await page.getByRole("spinbutton").fill("2.5");
        await page.locator(".brief-fields select").nth(0).selectOption("hour");
        await krw.click();
        assert.match(await page.locator(".brief-coin-list").getByRole("button", {name: /^SOL\b/}).innerText(), /₩81,000/);
        await usd.click();
        assert.equal(await page.locator(".brief-fields select").nth(0).inputValue(), "hour");
        await page.locator(".brief-fields select").nth(1).selectOption("Asia/Seoul");
        await page.locator('.brief-fields input[type="time"]').fill("07:35");
        await page.locator(".brief-preview > summary").click();
        await page.locator(".brief-preview .brief-report").waitFor();
        await page.getByRole("button", {name: "관심 코인과 알림 저장"}).click();
        await page.getByText("관심 코인과 알림을 저장했습니다.").waitFor();
        const inbox = (await call("watch", {action: "list"})).data;
        assert.deepEqual(inbox.profile.watch, {
            coins: ["BTC", "ETH", "SOL"],
            threshold: 2.5,
            period: "hour",
            alerts: true,
            daily: true,
            time: "07:35",
            zone: "Asia/Seoul",
            news: "all",
        });
        assert.equal(inbox.profile.device, null);
        assert.match((await call("watch", {action: "push-key", revision: inbox.profile.revision})).data.publicKey, /^[A-Za-z0-9_-]{87}$/);
        await page.reload();
        await page.getByRole("button", {name: "SOL 선택 해제"}).waitFor();
        assert.equal(await page.getByRole("spinbutton").inputValue(), "2.5");
        await page.locator(".brief-back").click();
        await page.locator(".brief-coins").waitFor();
        assert.equal(await krw.isChecked(), true);
        await page.locator(".brief-watch-link").click();
        await page.getByRole("button", {name: "SOL 선택 해제"}).waitFor();
        assert.equal(await usd.isChecked(), true);
        assert.equal(await page.locator(".brief-fields select").first().inputValue(), "hour");
        assert.equal((await call("watch", {action: "list"})).data.profile.revision, inbox.profile.revision);
        await page.locator('.mkt-header a[href="#briefing/inbox"]').click();
        await page.locator(".brief-empty").getByText("아직 도착한 알림이 없습니다.").waitFor();
        await page.locator(".inbox-overview").getByText("BTC · ETH · SOL").waitFor();
        await page.goto(origin + "/ko#briefing/daily");
        const delivery = page.locator(".today-delivery");
        await delivery.waitFor();
        assert.equal(await page.locator(".giwa-week-plot rect").count(), 14);
        await page.locator(".giwa-week-stats").getByText("일일 트랜잭션").waitFor();
        assert.match(await page.locator(".giwa-week-note").innerText(), /시스템 트랜잭션/);
        await page.locator(".giwa-week-footer summary").click();
        assert.match(await page.locator(".giwa-week-definition").innerText(), /블록 제안 자체는 세지 않습니다/);
        assert.equal(await page.locator(".giwa-week-footer tbody tr").count(), 14);
        const metrics = page.locator(".giwa-week-stats button");
        assert.equal(await metrics.count(), 4);
        for (const [index, day, week] of [[1, "9", "63건"], [2, "13", "13개"], [3, "0", "0건"], [0, "110", "770건"]]) {
            await metrics.nth(index).click();
            assert.equal(await metrics.nth(index).getAttribute("aria-pressed"), "true");
            assert.equal(await page.locator(".giwa-week-footer tbody td").first().innerText(), day);
            assert.equal(await page.locator(".giwa-week-summary b").first().innerText(), week);
            assert.equal(await page.locator(".giwa-week-plot rect").count(), index === 3 ? 0 : 14);
        }
        await page.locator(".giwa-week-footer summary").click();
        await delivery.locator('input[type="time"]').fill("06:20");
        await delivery.locator("select").selectOption("Asia/Seoul");
        await delivery.getByRole("button", {name: "수신 설정 확인"}).click();
        await delivery.getByText(/기존 수신 시간.*07:35/).waitFor();
        assert.equal((await call("watch", {action:"list"})).data.profile.revision, inbox.profile.revision);
        await delivery.getByRole("button", {name: /매일 06:20에 받기/}).click();
        await delivery.getByText(/다음 발행/).waitFor();
        assert.deepEqual((await call("watch", {action:"list"})).data.profile.watch, {...inbox.profile.watch, time:"06:20"});
        await delivery.getByRole("link", {name:/알림함 열기/}).click();
        await page.locator(".inbox-overview").getByText("BTC · ETH · SOL").waitFor();
        await page.locator('.brief-top a[href="#briefing/watch"]').click();
        console.log("GIWA_DAILY_PRESERVES_ALERTS_AND_COINS_OK");
        await page.getByRole("button", {name: "관심 코인과 알림 내역 삭제"}).click();
        await page.getByRole("button", {name: "모두 삭제", exact: true}).click();
        await page.getByText("관심 코인과 알림 내역을 삭제했습니다.").waitFor();
        assert.equal((await call("watch", {action: "list"})).data.profile, null);
        console.log("BRIEFING_PASSKEY_OK");
        const plan = {
            tool: "signals", name: "BTC and ETH watch", locale: "ko", target: "en",
            inputs: ["0.5", "0.01"], focus: "", steps: [], instruction: "",
        };
        const schedule = {cadence: "hourly", time: "08:00", day: 1, zone: "Asia/Seoul", notify: "changed", push: false};
        const saved = await call("agents", {action: "save", plan, schedule});
        assert.ok(saved.data.id);
        await page.goto(origin + "/ko#tasks");
        const draftName = page.locator('#mk-task-form input[type="text"]');
        await draftName.fill("Private draft");
        await page.goto(origin + "/ko#briefing/inbox");
        const dashboard = page.locator(".my-dashboard");
        await dashboard.locator(".inbox-overview").waitFor();
        const row = dashboard.locator(".dashboard-agents li").filter({hasText: plan.name});
        for (const paused of [true, false]) {
            await row.getByRole("button", {name: paused ? /일시정지$/ : /재개$/}).click();
            await row.getByRole("button", {name: paused ? /재개$/ : /일시정지$/}).waitFor();
            const {overview} = (await call("watch", {action: "list", overview: true})).data;
            assert.equal(overview.agents.find(agent => agent.id === saved.data.id).paused, paused);
            assert.equal(overview.spend.total, "0.0");
            assert.ok(!JSON.stringify(overview).includes("inputs"));
        }
        console.log("DASHBOARD_SCHEDULE_AND_SPEND_OK");
        await page.getByRole("button", {name: "로그아웃"}).click();
        await page.getByRole("button", {name: "패스키로 로그인"}).waitFor();
        assert.equal((await call("account")).data.user, null);
        assert.equal(await dashboard.count(), 0);
        assert.doesNotMatch(await page.locator("main").innerText(), /BTC and ETH watch/);
        await page.goto(origin + "/ko#tasks");
        await draftName.waitFor();
        assert.equal(await draftName.inputValue(), "");
        console.log("MARKET_LOGOUT_CLEARS_DRAFT_OK");
        assert.deepEqual(errors, []);
        console.log("PASSKEY_BROWSER_OK");
    } finally {
        await browser.close();
    }
}
