import assert from "node:assert/strict";
import {createECDH, createHash, randomBytes} from "node:crypto";
import {chromium} from "playwright";

/** Register the real scoped worker. Both push transport and OS notifications stay inside this temporary browser. */
export async function checkBriefing(local) {
    assert.match(local, /^http:\/\/127\.0\.0\.1:\d+$/);
    const browser = await chromium.launch();
    try {
        const context = await browser.newContext({
            viewport: {width: 375, height: 825},
            reducedMotion: "reduce",
            timezoneId: "Australia/Brisbane",
        });
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        const errors = [],
            actions = [];
        page.on("pageerror", (e) => errors.push(e.message));
        const subscription = {
            endpoint: "https://fcm.googleapis.com/fcm/send/test-browser-123456789",
            keys: {p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url")},
        };
        const publicKey = createECDH("prime256v1").generateKeys().toString("base64url");
        const owner = "0x" + "12".repeat(20);
        const profile = {
            revision: crypto.randomUUID(),
            device: null,
            next: null,
            watch: {
                coins: ["BTC"],
                alerts: true,
                period: "day",
                threshold: 5,
                daily: false,
                time: "08:00",
                zone: "Asia/Seoul",
                news: "off",
            },
        };
        await page.addInitScript((subscription) => {
            let current;
            Object.defineProperty(Notification, "permission", {get: () => "granted"});
            Notification.requestPermission = async () => "granted";
            PushManager.prototype.getSubscription = async () => current ?? null;
            PushManager.prototype.subscribe = async (options) => {
                if (!options.userVisibleOnly || options.applicationServerKey.byteLength !== 65) throw Error("invalid application key");
                current = {
                    endpoint: subscription.endpoint,
                    toJSON: () => subscription,
                    unsubscribe: async () => {
                        current = null;
                        return true;
                    },
                };
                return current;
            };
        }, subscription);
        // The browser is already on the next calendar day. The report retains the zone it was created for.
        const created = Date.parse("2026-12-13T22:59:00Z");
        const messages = [
            {
                id: 2,
                created,
                content: {
                    kind: "daily",
                    source: "Upbit",
                    sentimentSource: "CoinMarketCap",
                    zone: "UTC",
                    date: "2026-12-13",
                    at: created,
                    news: "off",
                    coins: [{coin: "BTC", quote: {at: created, krw: 64000000, close: 0.4}}],
                    stories: [],
                    mood: null,
                    status: null,
                    ko: null,
                    en: null,
                },
            },
            {
                id: 1,
                created: created - 60000,
                content: {kind: "swing", source: "CoinMarketCap", check: {status: "unavailable"}, at: created - 60000, coin: "ETH", period: "day", usd: 100, threshold: 5, change: -5},
            },
        ];
        let seen = 0;
        let usdEnabled = false;
        await context.route("**/*", async (route) => {
            const request = route.request(),
                url = new URL(request.url()),
                path = url.pathname;
            if (url.origin !== local) return route.abort();
            if (path === "/api/arcade/engagement") return route.fulfill({json: {ok: true}});
            if (path === "/api/marketplace/shops") return route.fulfill({json: {shops: [], next: null}});
            if (path === "/api/marketplace/account") return route.fulfill({json: {user: {wallet: false, owner, keys: 1}}});
            if (path === "/api/marketplace/briefing")
                return route.fulfill({json: {...(usdEnabled && {market: null}), upbit: null, mood: null, en: null, ko: null, status: null, eth: null, btc: null}});
            if (path === "/api/marketplace/watch") {
                assert.equal(request.headers()["x-mapae-wallet"], owner);
                const {action, subscription: received, device, revision} = request.postDataJSON();
                if (action === "list") return route.fulfill({json: {profile, messages, unread: seen ? 0 : 2, more: false, seen}});
                if (action === "read") {
                    seen = request.postDataJSON().through;
                    return route.fulfill({json: {ok: true}});
                }
                actions.push(action);
                assert.equal(revision, profile.revision);
                if (action === "push-key") return route.fulfill({json: {publicKey}});
                if (action === "enable-push") {
                    assert.deepEqual(received, subscription);
                    profile.device = createHash("sha256").update(subscription.endpoint).digest("hex");
                } else {
                    assert.equal(action, "disable-push");
                    assert.equal(device, profile.device);
                    profile.device = null;
                }
                return route.fulfill({json: {ok: true}});
            }
            if (path.startsWith("/api/")) return route.abort();
            return route.continue();
        });
        await page.goto(local + "/ko#briefing/watch");
        await page.getByRole("button", {name: "이 기기 푸시 켜기"}).waitFor();
        const alerts = page.getByRole("switch", {name: "급등락 알림"});
        const save = page.getByRole("button", {name: "관심 코인과 알림 저장"});
        const usd = page.getByRole("radio", {name: "글로벌 USD"});
        assert.equal(await usd.isChecked(), true);
        assert.equal(await usd.isDisabled(), true);
        assert.equal(await alerts.isChecked(), true);
        assert.equal(await save.isDisabled(), true);
        await page.getByText(/달러 시세 알림을 사용할 수 없습니다/).waitFor();
        await alerts.uncheck();
        assert.equal(await alerts.isDisabled(), true);
        assert.equal(await save.isEnabled(), true);
        usdEnabled = true;
        await page.locator(".brief-refresh").click();
        await page.getByText(/CoinMarketCap 달러 변동률/).waitFor();
        assert.equal(await usd.isEnabled(), true);
        await alerts.check();
        assert.equal(await save.isEnabled(), true);
        assert.deepEqual(actions, []);
        const installed = context.waitForEvent("serviceworker", {timeout: 12000});
        await page.getByRole("button", {name: "이 기기 푸시 켜기"}).click();
        const worker = await installed;
        assert.equal(worker.url(), local + "/briefing/push.js");
        await page.getByRole("button", {name: "푸시 끄기"}).waitFor();
        assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null);
        const result = await worker.evaluate(async () => {
            const notifications = [],
                windows = [];
            self.registration.showNotification = async (title, options) => notifications.push({title, ...options});
            self.clients.openWindow = async (url) => windows.push(url);
            const dispatch = async (type, fields) => {
                let finished;
                self.dispatchEvent(
                    Object.assign(new Event(type), fields, {
                        waitUntil: (promise) => {
                            finished = promise;
                        },
                    }),
                );
                await finished;
            };
            const push = (value) =>
                dispatch("push", {data: {json: () => ({...value, tag: "a".repeat(24), url: "https://elsewhere.invalid"})}});
            await push({kind: "daily", locale: "ko"});
            await push({kind: "swing", source: "CoinMarketCap", locale: "en", coin: "ETH", change: -5, period: "day"});
            await push({kind: "swing", source: "Upbit", locale: "ko", coin: "BTC", change: 1.3, period: "close"});
            await push({kind: "swing", source: "Upbit", locale: "ko", coin: "BTC", change: 1.3, period: "day"});
            await push({kind: "swing", source: "MAPAE", locale: "ko", coin: "BTC", change: 2, period: "hour"});
            await push({kind: "swing", source: "MAPAE", locale: "ko", coin: "BTC", change: 2, period: "close"});
            await push({kind: "swing", locale: "ko", coin: "ETH", change: "bad", period: "day"});
            for (const item of notifications) await dispatch("notificationclick", {notification: {...item, close() {}}});
            return {notifications, windows};
        });
        assert.equal(result.notifications.length, 4);
        assert.match(result.notifications[0].title, /브리핑/);
        assert.match(result.notifications[1].title, /ETH -5.00%/);
        assert.match(result.notifications[1].body, /CoinMarketCap/);
        assert.match(result.notifications[2].body, /업비트 원화 전일 대비/);
        assert.match(result.notifications[3].body, /1시간.*MAPAE/);
        assert.deepEqual(result.windows, [local + "/ko#briefing/inbox", local + "/#briefing/inbox", local + "/ko#briefing/inbox", local + "/ko#briefing/inbox"]);
        await page.getByRole("button", {name: "푸시 끄기"}).click();
        await page.getByRole("button", {name: "이 기기 푸시 켜기"}).waitFor();
        assert.deepEqual(actions, ["push-key", "enable-push", "disable-push"]);
        await page.locator('.mkt-header a[href="#briefing/inbox"]').click();
        const daily = page.locator(".brief-letter").first();
        await daily
            .locator("h3")
            .getByText(/2026-12-13/)
            .waitFor();
        await daily.locator(".brief-delivered > summary").click();
        assert.match(await daily.innerText(), /₩64,000,000/);
        assert.match(await daily.innerText(), /업비트 전일 대비/);
        assert.equal(await daily.locator("header time").innerText(), "22:59 · UTC");
        assert.match(await page.locator(".brief-letter").last().innerText(), /ETH.*-5\.00%/);
        assert.equal(await page.locator('.brief-letter[data-unread="true"]').count(), 2);
        await page.getByRole("button", {name: "모두 읽음으로 표시"}).click();
        await page.locator('.brief-letter[data-unread="false"]').first().waitFor();
        assert.equal(seen, 2);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.deepEqual(errors, []);
        console.log("BRIEFING_INBOX_TIMEZONE_OK");
        console.log("BRIEFING_WEB_PUSH_OK");
    } finally {
        await browser.close();
    }
}
