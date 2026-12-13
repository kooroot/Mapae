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
        await page.getByRole("button", {name: "로그아웃"}).click();
        await page.getByRole("button", {name: "패스키로 로그인"}).waitFor();
        assert.equal((await call("account")).data.user, null);
        assert.deepEqual(errors, []);
        console.log("PASSKEY_BROWSER_OK");
    } finally {
        await browser.close();
    }
}
