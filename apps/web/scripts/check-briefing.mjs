import assert from "node:assert/strict";
import {createECDH, createHash, randomBytes} from "node:crypto";
import {chromium} from "playwright";

/** Register the real scoped worker. Both push transport and OS notifications stay inside this temporary browser. */
export async function checkBriefing(local) {
    assert.match(local, /^http:\/\/127\.0\.0\.1:\d+$/);
    const browser = await chromium.launch();
    try {
        const context = await browser.newContext({viewport: {width: 375, height: 825}, reducedMotion: "reduce"});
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
        await context.route("**/*", async (route) => {
            const request = route.request(),
                url = new URL(request.url()),
                path = url.pathname;
            if (url.origin !== local) return route.abort();
            if (path === "/api/arcade/engagement") return route.fulfill({json: {ok: true}});
            if (path === "/api/marketplace/shops") return route.fulfill({json: {shops: [], next: null}});
            if (path === "/api/marketplace/account") return route.fulfill({json: {user: {wallet: false, owner, keys: 1}}});
            if (path === "/api/marketplace/briefing")
                return route.fulfill({json: {market: null, mood: null, en: null, ko: null, status: null, eth: null, btc: null}});
            if (path === "/api/marketplace/watch") {
                assert.equal(request.headers()["x-mapae-wallet"], owner);
                const {action, subscription: received, device, revision} = request.postDataJSON();
                if (action === "list") return route.fulfill({json: {profile, messages: [], unread: 0, more: false, seen: 0}});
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
            await push({kind: "swing", locale: "en", coin: "ETH", change: -5, period: "day"});
            await push({kind: "swing", locale: "ko", coin: "ETH", change: "bad", period: "day"});
            for (const item of notifications) await dispatch("notificationclick", {notification: {...item, close() {}}});
            return {notifications, windows};
        });
        assert.equal(result.notifications.length, 2);
        assert.match(result.notifications[0].title, /브리핑/);
        assert.match(result.notifications[1].title, /ETH -5.00%/);
        assert.deepEqual(result.windows, [local + "/ko#briefing/inbox", local + "/#briefing/inbox"]);
        await page.getByRole("button", {name: "푸시 끄기"}).click();
        await page.getByRole("button", {name: "이 기기 푸시 켜기"}).waitFor();
        assert.deepEqual(actions, ["push-key", "enable-push", "disable-push"]);
        assert.deepEqual(errors, []);
        console.log("BRIEFING_WEB_PUSH_OK");
    } finally {
        await browser.close();
    }
}
