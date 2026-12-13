import assert from "node:assert/strict";
import {chromium} from "playwright";
import {createSiweMessage} from "viem/siwe";

const market = "https://marketplace.mapae.io", tap = "https://faucet.mapae.io";
const shop = {slug: "tea-house", name: "Tea House", kind: "hosted", items: 2, official: false};
const item = {key: "tea", name: "Oolong", description: "A cup of tea", price: "0.75"};
const receiptAddress = "0x0000000000000000000000000000000000000001";
const listing = {...item, slug: shop.slug, shop: shop.name, payTo: receiptAddress, external: false, url: "https://seller.mapae.io/s/tea-house/tea"};

async function checkConditionalOrder(context,ko) {
    const page = await context.newPage();
    const vendor = {slug:"price-feed",name:"Price feed",kind:"external",items:1,official:false};
    const origin = "https://prices.example.com";
    const quote = {...item,name:"Market price",key:"market",description:"Regional quotes",price:"0.12",url:origin + "/market"};
    await page.route("**/api/marketplace/shops", r => r.fulfill({json:{shops:[vendor],next:null}}));
    await page.route("**/api/marketplace/shops/price-feed", r => r.fulfill({json:{...vendor,origin,items:[quote]}}));
    await page.route("**/api/marketplace/quote", r => r.fulfill({json:{
        listing:{...quote,slug:vendor.slug,shop:vendor.name,payTo:receiptAddress,fields:["city"],external:true},
        facilitators:[receiptAddress],
    }}));
    await page.goto(market + (ko ? "/ko" : "/") + "#tasks");
    await page.locator(".mk-add-item select").selectOption("price-feed/market");
    const cities = page.locator(".mk-inputs input");
    const review = page.locator('button[form="mk-task-form"]');
    await cities.first().fill("서울");
    await page.getByRole("button",{name:ko ? "다른 입력으로 추가" : "Add with different inputs"}).click();
    await cities.last().fill("서울");
    await page.locator(".mk-summary [role=alert]").waitFor();
    assert.equal(await review.isDisabled(),true);
    await cities.last().fill("부산");
    await page.getByRole("button",{name:ko ? "앞으로 이동" : "Move up"}).click();
    assert.equal(await cities.first().inputValue(),"부산");
    await page.getByRole("button",{name:ko ? "매일" : "Daily",exact:true}).click();
    await page.locator('select:has(option[value="summarize"])').selectOption("summarize");
    await page.locator('select:has(option[value="changed"])').selectOption("changed");
    await page.getByPlaceholder("data.price").fill("data.price");
    await page.getByPlaceholder("12.50").fill("-1");
    assert.equal(await review.isDisabled(),true);
    await page.getByPlaceholder("12.50").fill("12.50");
    await review.click();
    await page.locator(".mk-task-line").first().waitFor();
    assert.equal(await page.locator(".mk-task-line").count(),2);
    assert.match(await page.locator(".mk-task-line").first().innerText(),new RegExp(encodeURIComponent("부산")));
    assert.match(await page.locator(".mk-warning").filter({hasText:"data.price"}).innerText(),/12\.5/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    await page.close();
}

// Exercise the compiled UI across origins. No request for AI, a wallet, a seller or a faucet leaves this browser.
export async function checkMarketplace(marketplace, faucet) {
    const staticHosts = new Map([[market, marketplace], [tap, faucet]]);
    const browser = await chromium.launch();
    try {
        // The eleven built-in cards render on the server, before controls can handle input.
        const initialContext = await browser.newContext({javaScriptEnabled: false, serviceWorkers: "block"});
        const initial = await initialContext.newPage();
        await initial.route("**/*", route => route.request().resourceType() === "document" ? route.continue() : route.abort());
        await initial.goto(marketplace + "/");
        assert.equal(await initial.locator(".mk-product").count(), 11);
        assert.equal(await initial.locator(".mkt-workspace :is(input, textarea, select, button):enabled").count(), 0);
        await initialContext.close();
        console.log("MARKETPLACE_SSR_CONTROLS_OK");
        for (const ko of [true, false]) {
            const errors = [], requests = [];
            const context = await browser.newContext({
                serviceWorkers: "block", reducedMotion: "reduce", viewport: {width: ko ? 375 : 1440, height: 915},
            });
            context.setDefaultTimeout(15_000);
            context.on("weberror", error => errors.push(error.error().message));
            await context.route("**/*", async route => {
                const req = route.request(), url = new URL(req.url());
                const base = staticHosts.get(url.origin), path = url.pathname;
                if (!base) {
                    if (req.method() === "OPTIONS") return route.fulfill({status: 204, headers: {
                        "Access-Control-Allow-Origin": market, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type",
                    }});
                    if (req.method() === "POST" && url.origin === "https://sepolia-rpc.giwa.io") {
                        const {id, method} = req.postDataJSON();
                        if (method === "eth_call") return route.fulfill({
                            json: {id, jsonrpc: "2.0", result: "0x" + "0".repeat(64)}, headers: {"Access-Control-Allow-Origin": market},
                        });
                        errors.push(method);
                    }
                    return route.abort();
                }
                if (path === "/api/arcade/engagement") {
                    if (/Hello|Oolong|faucet-sign|signature|permissionContext|0x[0-9a-f]{40}/i.test(req.postData() || "")) errors.push("private analytics");
                    return route.fulfill({status: 202, json: {ok: true}});
                }
                if (path === "/api/marketplace/shops") return route.fulfill({json: {shops: [shop], next: null}});
                if (path === "/api/marketplace/shops/tea-house") return route.fulfill({json: {
                    ...shop, items: [item, {...item, key: "bread", name: "Bread", price: "1.50"}],
                }});
                if (path === "/api/marketplace/briefing") {
                    assert.equal(req.method(), "GET");
                    assert.equal(url.search, "");
                    const at = Date.now(), snapshot = value => ({checked:at, value});
                    return route.fulfill({json:{
                        status:snapshot({level:"none",alerts:[],maintenance:0}),
                        ko:snapshot({title:"기와 테스트넷 변경",at}), en:snapshot({title:"GIWA testnet update",at}),
                        market:snapshot({at,coins:{BTC:{usd:40000,day:2,hour:1},ETH:{usd:1500,day:-1,hour:-.5},SOL:{usd:101,day:3,hour:1}}}), mood:null,
                        btc:snapshot([{title:"Bitcoin Core release",kind:"release",path:"/en/2026/01/01/release-1.0/",at}]),
                        eth:snapshot([{title:"Ethereum security notice",kind:"security",path:"/en/2026/01/02/notice",at}]),
                    }});
                }
                if (path === "/api/marketplace/agent") {
                    const input = req.postDataJSON();
                    requests.push(input);
                    if (input.tool === "translate" && input.prompt === "Ethereum security notice") {
                        assert.deepEqual(input.candidates, []);
                        assert.equal(input.previous, "");
                        return route.fulfill({json:{action:"translate",answer:"이더리움 보안 공지"}});
                    }
                    const result = input.tool === "ask" ? {action: "search", matches: [0, 1]} : {action: input.tool, answer: "<b>Safe text</b>"};
                    return route.fulfill({json: result});
                }
                if (path === "/api/marketplace/account") return route.fulfill({json:{user:null}});
                if (path === "/api/marketplace/diagnose") {
                    assert.deepEqual(req.postDataJSON(), {listing,values:{}});
                    return route.fulfill({json:{ok:true,stage:"offer",status:402}});
                }
                if (path === "/api/marketplace/data") {
                    assert.equal(req.postDataJSON().tool, "network");
                    return route.fulfill({json:{tool:"network",block:"12345",timestamp:1700000000000,transactions:3,gas:14}});
                }
                if (path === "/api/marketplace/quote") return route.fulfill({json: {listing, facilitators: [receiptAddress]}});
                if (path === "/api/faucet/status") return route.fulfill({json: {
                    siteKey: "test", musdc: {enabled: true, targetBase: "1000000000", windowMs: 86_400_000, missions: []},
                    eth: {enabled: true, amountWei: "500000000000000", windowMs: 604_800_000, missions: []},
                }});
                if (path === "/api/faucet/challenge") return route.fulfill({json: {message: createSiweMessage({
                    address: req.postDataJSON().address, chainId: 91342, domain: "faucet.mapae.io",
                    uri: tap + "/", version: "1", nonce: "markettest01",
                })}});
                if (path.endsWith("/session")) return route.fulfill({status: 401, json: {error: {code: "login_required"}}});
                if (req.method() !== "GET" || path.startsWith("/api/")) {
                    errors.push(req.method() + " " + path);
                    return route.abort();
                }
                if (["font", "media"].includes(req.resourceType())) return route.abort();
                return route.fulfill({response: await context.request.get(base + path + url.search, {maxRedirects: 0})});
            });
            const page = await context.newPage();
            await page.goto(market + (ko ? "/ko" : "/"));
            const cards = page.locator(".mk-product");
            await cards.filter({hasText: item.name}).waitFor();
            assert.equal(await cards.count(), 13);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            await page.locator(".mk-filter button").nth(1).click();
            assert.equal(await cards.count(), 11);
            await page.locator(".mk-filter button").first().click();
            await page.locator(".mk-search input").fill("oolong");
            assert.equal(await cards.count(), 1);
            await page.locator(".mk-search button").click();
            await page.locator(".mk-sort select").selectOption("2");
            assert.match(await cards.first().innerText(), /Bread/);

            const input = page.locator(".mk-composer textarea"), submit = page.locator(".mk-send");
            await page.locator('.mk-product[data-art="translate"]').click();
            await input.fill("Hello");
            await submit.click();
            await page.locator(".mk-prose").waitFor();
            assert.equal(await page.locator(".mk-prose").innerText(), "<b>Safe text</b>");
            assert.deepEqual(requests[0].candidates, []);
            await input.fill(ko ? "0.75 mUSDC 이하" : "up to 0.75 mUSDC");
            await submit.click();
            const result = page.locator(".mk-match");
            await result.waitFor();
            assert.equal(await result.count(), 1);
            assert.match(await result.innerText(), /Oolong/);
            assert.equal(await page.locator(".mk-budget input").inputValue(), "0.75");
            assert.deepEqual(Object.keys(requests[1].candidates[0]).sort(), ["description", "name", "price", "shop"]);
            assert.equal(requests[1].previous, "");
            await result.click();
            await page.locator(".mk-totals input").fill("0.74");
            await page.locator(".mk-checkout [role=alert]").waitFor();
            await page.locator(".mk-totals input").fill("1");
            await page.locator(".mk-confirm button").click();
            await page.locator(".arc-browser-key .arc-wallet-list button").click();
            const fund = page.locator(".mk-warning a");
            await fund.waitFor();
            assert.equal(await page.locator(".mk-confirm button").isDisabled(), true);
            const url = new URL(await fund.getAttribute("href"));
            assert.equal(url.origin, tap);
            assert.equal(new URLSearchParams(url.hash.slice(1)).get("arcade"), market);
            const popup = context.waitForEvent("page");
            await fund.click();
            const handoff = await popup;
            await handoff.getByRole("button", {name: ko ? "마켓에서 서명하고 로그인" : "Sign in from Marketplace"}).click();
            await handoff.getByRole("button", {name: ko ? "거절" : "Reject", exact: true}).click();
            assert.equal(new URL(handoff.url()).origin, market);
            const back = await handoff.getByRole("link", {name: ko ? "Faucet으로 돌아가기" : "Back to the faucet"}).getAttribute("href");
            const retry = new URLSearchParams(new URL(back).hash.slice(1));
            assert.equal(retry.get("arcade"), market);
            assert.equal(retry.get("owner"), new URLSearchParams(url.hash.slice(1)).get("owner"));
            assert.deepEqual([...retry.keys()].sort(), ["arcade", "owner", "tab"]);
            await handoff.close();

            await page.locator(".mk-close").click();
            await page.locator('.mk-tabs a[href="#browse"]').click();
            await page.locator(".mkt-shop summary").click();
            await page.locator(".mk-buy").first().click();
            await page.locator(".mk-totals").waitFor();
            await page.locator(".mk-close").click();
            await page.locator('.mk-tabs a[href="#sell"]').click();
            await page.locator(".mk-account").waitFor();
            assert.match(await page.locator(".lang-switch").getAttribute("href"), /#sell$/);
            assert.equal(await page.locator(".mkt-workspace").isVisible(), false);
            await page.locator('.mk-tabs a[href="#tasks"]').click();
            await page.locator(".mk-add-item select").selectOption("tea-house/tea");
            await page.locator(".mk-total").fill("0.74");
            const review = page.locator('button[form="mk-task-form"]');
            await page.locator(".mk-summary [role=alert]").waitFor();
            assert.equal(await review.isDisabled(), true);
            await page.locator(".mk-total").fill("0.75");
            await review.click();
            await page.locator(".mk-task-line").waitFor();
            await page.locator(".mk-account").waitFor();
            await page.locator('.mk-tabs a[href="#developers"]').click();
            await page.locator(".mk-lab-endpoint").waitFor();
            await page.locator(".mk-lab .mkt-action-primary").click();
            await page.locator(".mk-lab-results strong").filter({hasText:"HTTP 402"}).waitFor();
            await page.locator(".mk-lab textarea").fill('{"version":2}');
            await page.locator(".mk-lab>section button").click();
            await page.getByText(/unsupported_version/).waitFor();
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            await page.goto(market + (ko ? "/ko" : "/") + "#buy/tea-house/tea");
            await page.locator(".mk-link-offer .mkt-action").click();
            await page.locator(".mk-checkout").waitFor();
            await page.locator(".mk-close").click();
            await page.locator('.mk-product[data-art="network"]').click();
            await page.locator(".mk-stats").getByText("#12345").waitFor();
            assert.equal(requests.length, 2);
            await page.locator('.mk-product[data-art="briefing"]').click();
            await page.locator(".brief-giwa").getByText(ko ? "기와 테스트넷 변경" : "GIWA testnet update").waitFor();
            assert.match(await page.locator(".brief-coins").innerText(), /40,000/);
            assert.match(await page.locator(".brief-mood").innerText(), /불러오지 못|unavailable/);
            assert.equal(await page.locator(".brief-news li").count(),2);
            await page.locator(".brief-news .mk-filter button").last().click();
            assert.equal(await page.locator(".brief-news li").count(),1);
            assert.equal(await page.locator(".brief-story a").getAttribute("href"),"https://blog.ethereum.org/en/2026/01/02/notice");
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
            assert.equal(requests.length, 2);
            if (ko) {
                await page.locator(".brief-translate button").click();
                await page.locator(".brief-translation").getByText(/이더리움 보안 공지/).waitFor();
            }
            await page.locator('.mk-tabs a[href="#market"]').click();
            await input.fill(ko ? "솔라나 시세 알려줘" : "SOL price");
            await submit.click();
            await page.locator(".brief-reply .brief-list-row").getByText("SOL",{exact:true}).waitFor();
            assert.equal(await page.locator(".brief-reply .brief-list-row").count(),1);
            assert.match(await page.locator(".brief-reply .brief-list-row").innerText(),/101\.00/);
            assert.equal(requests.length, ko ? 3 : 2);
            await page.locator(".brief-more").click();
            await page.locator(".brief-page").waitFor();
            await page.close();
            await checkConditionalOrder(context,ko);
            await context.unrouteAll({behavior: "wait"});
            assert.deepEqual(errors, []);
            await context.close();
            console.log("MARKETPLACE_AND_FAUCET_OK", ko ? "ko" : "en");
        }
    } finally {
        for (const context of browser.contexts()) {
            for (const page of context.pages()) await page.close();
            await context.unrouteAll({behavior: "wait"});
        }
        await browser.close();
    }
}

if (import.meta.main) await checkMarketplace(market, tap);
