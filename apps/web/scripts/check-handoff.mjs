import assert from "node:assert/strict";
import {encodeDelegations} from "@metamask/smart-accounts-kit/utils";
import {chromium} from "playwright";
import {zeroHash} from "viem";
import {createSiweMessage} from "viem/siwe";

// Serve either local or published static artifacts at the real origin boundaries.
// Intercept every browser request. API, RPC and analytics calls never go live.
export async function checkHandoff(landing, faucet) {
    const arcadeOrigin = "https://mapae.io";
    const faucetOrigin = "https://faucet.mapae.io";
    const local = new Map([[arcadeOrigin, landing], [faucetOrigin, faucet]]);
    const status = {
        siteKey: "test",
        musdc: {enabled: true, targetBase: "1000000000", windowMs: 86_400_000, missions: ["x_follow_mapae"]},
        eth: {enabled: true, amountWei: "500000000000000", windowMs: 604_800_000, missions: []},
    };
    const browser = await chromium.launch();
    try {
        // Without JS the server can show the choices but cannot switch wallets
        // or token tabs. A first click before hydration used to disappear.
        const pre = await browser.newPage({javaScriptEnabled: false, serviceWorkers: "block"});
        await pre.route("**/*", route => route.request().resourceType() === "document" ? route.continue() : route.abort());
        await pre.goto(faucet + "/");
        assert.ok(await pre.getByRole("button", {name: "Connect wallet", exact: true}).isDisabled());
        assert.ok(await pre.getByRole("tab", {name: /^ETH/}).isDisabled());
        await pre.close();
        console.log("FAUCET_SSR_CONTROLS_OK");
        for (const ko of [true, false]) {
            const context = await browser.newContext({
                serviceWorkers: "block", reducedMotion: "reduce", viewport: {width: ko ? 390 : 1440, height: 940},
            });
            const page = await context.newPage();
            page.setDefaultTimeout(30_000);
            const errors = [];
            let challenges = 0;
            let loginAttempts = 0;
            page.on("pageerror", error => errors.push(error.message));
            await context.route("**/*", async route => {
                const req = route.request();
                const url = new URL(req.url());
                const origin = local.get(url.origin);
                if (!origin) return route.abort();
                if (url.pathname === "/api/arcade/engagement") return route.fulfill({status: 202, json: {ok: true}});
                if (url.pathname === "/api/faucet/status") return route.fulfill({json: status});
                if (url.pathname === "/api/faucet/session" || url.pathname === "/api/arcade/profile/session") {
                    return route.fulfill({status: 401, json: {error: {code: "login_required"}}});
                }
                if (url.pathname === "/api/faucet/challenge") {
                    challenges++;
                    const message = createSiweMessage({
                        address: req.postDataJSON().address, chainId: 91342, domain: "faucet.mapae.io",
                        uri: faucetOrigin + "/", version: "1", nonce: "localtest" + challenges,
                    });
                    return route.fulfill({json: {message}});
                }
                if (url.pathname === "/api/faucet/login" || url.pathname === "/api/faucet/claim") loginAttempts++;
                if (req.method() !== "GET" || url.pathname.startsWith("/api/")) return route.abort();
                if (["image", "media", "font"].includes(req.resourceType())) return route.abort();
                const response = await context.request.get(origin + url.pathname + url.search, {maxRedirects: 0});
                await route.fulfill({response});
            });
            // Observe only the public address at the instant of navigation,
            // before the faucet removes the fragment from browser history.
            await page.addInitScript(() => {
                window.arrivingOwner = new URLSearchParams(location.hash.slice(1)).get("owner");
            });
            // An unsigned fixture exercises local restoration. RPC stays blocked.
            const wallet = arcadeOrigin + (ko ? "/ko" : "") + "/arcade/wallet";
            await page.goto(wallet);
            await page.locator(".arc-entry-connect:enabled").first().waitFor();
            const permissionContext = encodeDelegations([{
                delegate: "0x0000000000000000000000000000000000000b22",
                delegator: "0x0000000000000000000000000000000000000a11",
                authority: zeroHash, caveats: [], salt: zeroHash, signature: "0x",
            }]);
            const records = JSON.stringify([{name: "Mapae Arcade · QA", source: "signed", createdAt: 1_700_000_000, permissionContext}]);
            await page.evaluate(data => localStorage.setItem("mapae.grants.v1", data), records);
            const base = faucetOrigin + (ko ? "/ko" : "/");
            async function verifyArrival(tab) {
                await page.getByRole("button", {name: ko ? "아케이드에서 서명하고 로그인" : "Sign in from the Arcade"}).waitFor();
                assert.equal(page.url(), base);
                assert.equal((await page.locator('.fct-tab[data-active] strong').innerText()).toLowerCase(), tab);
            }
            let first;
            for (const tab of ["eth", "musdc"]) {
                // The SSR buttons are visible before React installs handlers.
                // A fresh status request starts in the mounted Faucet component.
                await page.goto("about:blank");
                await Promise.all([
                    page.waitForResponse(response => response.url() === faucetOrigin + "/api/faucet/status" && response.ok()),
                    page.goto(base),
                ]);
                await page.getByRole("tab", {name: tab === "eth" ? /^ETH/ : /^mUSDC/}).click();
                await page.getByRole("tab", {name: tab === "eth" ? /^ETH/ : /^mUSDC/, selected: true}).waitFor();
                await page.getByRole("button", {name: ko ? "지갑 연결" : "Connect wallet", exact: true}).click();
                await page.getByRole("button", {name: ko ? /^아케이드 브라우저 키로 받기/ : /^Use my Arcade browser key/}).click();
                await verifyArrival(tab);
                const owner = await page.evaluate(() => window.arrivingOwner);
                assert.match(owner, /^0x[a-fA-F0-9]{40}$/);
                if (first) assert.equal(owner, first, "reconnection replaced the Arcade browser key");
                first = owner;
                // Reject in the actual Arcade dialog. The retry must keep this
                // key and tab without carrying a message or signature back.
                const before = challenges;
                for (const attempt of [1, 2]) {
                    await page.getByRole("button", {name: ko ? "아케이드에서 서명하고 로그인" : "Sign in from the Arcade"}).click();
                    const reject = page.getByRole("button", {name: ko ? "거절" : "Reject", exact: true});
                    if (attempt === 1) await reject.click();
                    else {
                        await reject.waitFor();
                        await page.keyboard.press("Escape");
                    }
                    const back = page.getByRole("link", {name: ko ? "Faucet으로 돌아가기" : "Back to the faucet"});
                    const retry = new URLSearchParams(new URL(await back.getAttribute("href"), page.url()).hash.slice(1));
                    assert.deepEqual([...retry.keys()].sort(), ["arcade", "owner", "tab"]);
                    assert.equal(retry.get("arcade"), arcadeOrigin);
                    assert.equal(challenges, before + attempt);
                    await back.click();
                    await verifyArrival(tab);
                    assert.equal(await page.evaluate(() => window.arrivingOwner), owner);
                    assert.equal(loginAttempts, 0);
                }
                console.log("FAUCET_REJECTION_OK", ko ? "ko" : "en", tab);
                console.log("FAUCET_HANDOFF_OK", ko ? "ko" : "en", tab);
            }
            // The faucet remembers the most recent key origin. Exercise direct Studio
            // arrivals separately so both Arcade reconnects use the original key.
            for (const tab of ["eth", "musdc"]) {
                await page.goto("about:blank");
                const hash = new URLSearchParams({owner: first, arcade: "https://app.mapae.io", tab});
                await page.goto(base + "#" + hash);
                await verifyArrival(tab);
                assert.equal(await page.evaluate(() => window.arrivingOwner), first);
                console.log("FAUCET_STUDIO_ARRIVAL_OK", ko ? "ko" : "en", tab);
            }
            // The browser key connected on the round trip. Reopening the wallet
            // must show the existing permission even if balance reads fail.
            await page.goto(wallet);
            await page.locator(".arcade-revocation").getByText(/Mapae Arcade · QA/).waitFor();
            assert.equal(await page.evaluate(() => localStorage.getItem("mapae.grants.v1")), records);
            console.log("ARCADE_PERMISSION_RESTORED", ko ? "ko" : "en");
            await page.close();
            await context.unrouteAll({behavior: "wait"});
            assert.deepEqual(errors, []);
            await context.close();
        }
    } finally {
        // Drain intercepted requests on a failed assertion as well. Closing
        // their request context first hides the original browser failure.
        for (const context of browser.contexts()) {
            for (const page of context.pages()) await page.close();
            await context.unrouteAll({behavior: "wait"});
        }
        await browser.close();
    }
}

// Standalone mode verifies the published web builds, using only public GETs.
if (import.meta.main) await checkHandoff("https://mapae.io", "https://faucet.mapae.io");
