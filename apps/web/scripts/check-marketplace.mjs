import assert from "node:assert/strict";
import {chromium} from "playwright";
import {createSiweMessage} from "viem/siwe";
import {checkOrderRecovery, checkSellerRedelivery} from "./check-order-recovery.mjs";

const market = "https://marketplace.mapae.io", tap = "https://faucet.mapae.io";
const shop = {slug: "tea-house", name: "Tea House", kind: "hosted", items: 2, official: false};
const item = {key: "tea", name: "Oolong", description: "A cup of tea", price: "0.75"};
const receiptAddress = "0x0000000000000000000000000000000000000001";
const listing = {...item, slug: shop.slug, shop: shop.name, payTo: receiptAddress, external: false, url: "https://seller.mapae.io/s/tea-house/tea"};

async function checkSalesReport(context, ko) {
    const page = await context.newPage();
    const user = {owner: receiptAddress, wallet: false, keys: 1};
    const owned = {...shop, status: "listed", payTo: user.owner, createdAt: Date.now(), items: [{...item, state: "listed"}]};
    await page.route("**/api/marketplace/account", r => r.fulfill({json: {user}}));
    await page.route("**/api/marketplace/mine", r => r.fulfill({json: {
        shops: [owned], settings: {registration: "open", review: "off"}, limits: {shops: 3, items: 30},
    }}));
    await page.route("**/api/marketplace/report", r => r.fulfill({json: {
        calls: 1, delivered: 1, orders: 1, buyers: 1, repeat: 0, amount: 750000, recent: [], items: [], inputs: [], requests: [],
        daily: [{day: Math.floor(Date.now() / 86400000) - 1, orders: 1, amount: 750000}],
    }}));
    await page.goto(market + (ko ? "/ko" : "/") + "#sell");
    const slider = page.getByRole("slider", {name: ko ? "날짜별 정산 금액" : "Daily settlements"});
    for (const days of [30, 7, 90]) {
        await page.getByRole("button", {name: days + (ko ? "일" : "d"), exact: true}).click();
        await page.locator('.mk-daily-bars[data-days="' + days + '"] input').waitFor();
        await slider.press("ArrowLeft");
        assert.match(await slider.getAttribute("aria-valuetext"), /0\.75 mUSDC/);
        await page.getByRole("button", {name: ko ? "다음 날" : "Next day"}).click();
        assert.equal(await slider.inputValue(), String(days - 1));
    }
    assert.equal(await page.locator(".mkt-register").count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.close();
}

async function checkTaskPicker(context, ko) {
    const page = await context.newPage();
    const items = ["Mint", "Matcha", "Earl Grey", "Jasmine", "Darjeeling", "Assam"].map((name, i) => ({
        ...item, key: "tea-" + i, name,
    }));
    await page.route("**/api/marketplace/shops", r => r.fulfill({json: {shops: [{...shop, items: items.length}], next: null}}));
    await page.route("**/api/marketplace/shops/tea-house", r => r.fulfill({json: {...shop, items}}));
    await page.route("**/api/marketplace/quote", r => {
        const {key} = r.request().postDataJSON();
        const offer = {...listing, ...items.find(it => it.key === key), url: "https://seller.mapae.io/s/tea-house/" + key};
        return r.fulfill({json: {listing: offer, facilitators: [receiptAddress]}});
    });
    await page.goto(market + (ko ? "/ko" : "/") + "#tasks");
    const search = page.getByRole("searchbox");
    const choices = page.locator(".mk-pick");
    const selected = page.locator(".mk-task-item");
    await search.waitFor();
    assert.equal(await choices.count(), 4);
    await page.getByRole("button", {name: ko ? "상품 더 보기" : "Show more products"}).click();
    assert.equal(await choices.count(), 6);
    await search.fill("sencha");
    assert.equal(await choices.count(), 0);
    await search.fill("Assam");
    await choices.click();
    await page.waitForFunction(() => document.activeElement?.matches(".mk-task-item"));
    assert.equal(await choices.filter({hasText: "Assam"}).count(), 0);
    for (let i = 0; i < 3; i++) await choices.first().click();
    assert.equal(await selected.count(), 4);
    assert.equal(await choices.count(), 0);
    await page.locator(".mk-total").fill("3");
    const review = page.locator('button[form="mk-task-form"]');
    await page.locator('button[form="mk-task-form"]:enabled').waitFor();
    await page.getByRole("button", {name: /^(제거|Remove) Assam$/}).click();
    await page.waitForFunction(() => document.activeElement?.matches(".mk-task-item"));
    assert.equal(await selected.count(), 3);
    await choices.filter({hasText: "Assam"}).click();
    await review.click();
    await page.locator(".mk-task-line").first().waitFor();
    assert.equal(await page.locator(".mk-task-line").count(), 4);
    assert.match(await page.locator(".mk-task-line").last().innerText(), /Assam/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.close();
}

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
    await page.getByRole("button", {name: /Market price.*Price feed.*0\.12/}).click();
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

async function checkOfficial(context, ko) {
    const page = await context.newPage();
    const at = Date.now();
    const days = Array.from({length: 14}, (_, i) => ({
        day: new Date(at - (14 - i) * 86400000).toISOString().slice(0, 10),
        count: 100 + i, system: 9, active: 20, payments: 1,
    }));
    await page.route("**/api/marketplace/briefing", r => r.fulfill({json: {
        giwaWeek: {checked: at, value: {days}}, ko: null, en: null, status: null, btc: null, eth: null,
        nodeRelease: {checked: at, value: {tag: "v1.2.3", published: new Date(at).toISOString(), url: "https://github.com/giwa-io/node/releases/tag/v1.2.3"}},
    }}));
    await page.route("**/api/marketplace/activity", r => r.fulfill({status: 503, json: {}}));
    const path = market + (ko ? "/ko" : "/");
    await page.goto(path + "#market");
    await page.locator('.mk-product[data-art="explorer"]').click();
    const editor = page.locator(".kit-editor .kit-paper").first();
    const explorer = page.locator(".giwa-explorer");
    for (const [i, name] of ["wallet", "whales"].entries()) {
        await explorer.locator(".explorer-mix").waitFor();
        assert.match(await explorer.locator(".explorer-node").innerText(), /v1\.2\.3/);
        await explorer.locator(".mk-chain-form input").fill(receiptAddress);
        await explorer.locator(".explorer-actions button").nth(i).click();
        await editor.waitFor();
        assert.equal(page.url(), path + "#tools/" + name);
        assert.equal(await editor.locator("input").first().inputValue(), receiptAddress);
        await page.goBack();
    }
    await explorer.locator('a[href="#tools/releases/giwa"]').click();
    await editor.waitFor();
    assert.equal(await editor.locator("input").first().inputValue(), "giwa-io/node");
    assert.match(await editor.locator("input").nth(1).inputValue(), /^https:\/\/docs\.giwa\.io\/notices/);
    await page.goto(path + "#tools/evidence");
    await editor.locator(".kit-link").first().click();
    assert.equal((await editor.locator("textarea").first().inputValue()).split("\n").length, 2);
    assert.equal(await editor.locator("input").first().inputValue(), "Sepolia");
    await page.close();
    console.log("OFFICIAL_AGENT_HANDOFF_OK", ko ? "ko" : "en");
}

async function checkMapaeIndex(page, ko) {
    const at = Date.now();
    const symbols = ["BTC","ETH","SOL","XRP","DOGE","BNB","ADA","TRX","LINK","AVAX","SUI","DOT","LTC","BCH","AAVE","UNI","XLM","NEAR","SHIB","USDT"];
    const coins = Object.fromEntries(symbols.map((coin,i) => [coin, {at, usd: i === 0 ? 95000 : 1500, hour:i === 0 ? -5 : 1, day:i === 19 ? 40 : 9-i}]));
    const periods = {BTC:{d7:2.5,d30:-8,d90:16,line:[100,103,101,99,94,97,98,102.5]}};
    const fx = {date:new Date(at).toISOString().slice(0,10), usd:1.2,krw:1560};
    const index = {at,block:123456789,coins,periods,breadth:{up:9,down:9,flat:1,score:50},fx};
    const refresh = async (mapae, comparison) => {
        await page.route("**/api/marketplace/briefing", route => route.fulfill({json:{mapae,comparison,mood:null,ko:null,en:null,btc:null,eth:null,status:null}}), {times:1});
        await page.locator(".brief-refresh").click();
    };
    await refresh(index);
    const prices=page.locator(".brief-mapae");
    await prices.waitFor();
    const viewport=page.viewportSize();
    await page.setViewportSize({width:320,height:viewport.height});
    const krw=prices.getByRole("radio",{name:/KRW/}), usd=prices.getByRole("radio",{name:/USD/});
    assert.equal(await prices.locator(".brief-market-card strong").first().innerText(),ko ? "원화" : "Won");
    await krw.check();
    assert.equal(await prices.locator(".brief-coin b").first().innerText(),"₩123,500,000");
    assert.ok(await prices.locator(".brief-coin b > span").evaluateAll(([btc, eth]) => {
        const size = getComputedStyle(btc).fontSize;
        return getComputedStyle(eth).fontSize === size && [btc, eth].every(el =>
            el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1 &&
            parseFloat(getComputedStyle(el, "::first-letter").fontSize) < parseFloat(size));
    }), "Mobile quotes should use equal-sized figures, a smaller currency sign and one line");
    assert.equal(await prices.locator(".brief-score b").innerText(),"50");
    assert.ok((await prices.innerText()).includes(ko ? "MAPAE 상승지수" : "MAPAE Breadth"));
    assert.doesNotMatch(await prices.innerText(),/CoinMarketCap|Upbit|업비트|USDT|공포/);
    assert.equal(await prices.locator(".brief-trend-head").getAttribute("aria-expanded"),"true");
    assert.match(await prices.locator(".brief-rankings a").first().innerText(),/BTC/);
    assert.equal(await prices.locator(".brief-rankings .brief-follow").first().getAttribute("href"),"#briefing/watch/BTC");
    assert.match(await prices.locator('.brief-rankings a[target="_blank"]').first().getAttribute("href"),/^https:\/\/optimistic\.etherscan\.io\/address\/0x/);
    const layout=await prices.evaluate(el=>[...el.querySelectorAll(".brief-coin b span,.brief-price-line,.brief-rankings td")].every(node=>node.scrollWidth<=node.clientWidth+1));
    assert.ok(layout);
    await usd.check();
    assert.equal(await prices.locator(".brief-coin b").first().innerText(),"$95,000.00");
    await prices.locator(".brief-method summary").click();
    assert.match(await prices.locator(".brief-method").innerText(),/USDT/);
    await prices.locator(".radar-entry").click();
    const radar = page.locator(".market-radar");
    await radar.waitFor();
    const rows = radar.locator("tbody tr");
    assert.equal(await rows.count(), 20);
    assert.equal(await rows.locator("time:visible").count(), 20);
    for (const width of [390, 320]) {
        await page.setViewportSize({width, height: viewport.height});
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const title = await page.locator("#brief-title").evaluate(el => {
            const bar = el.parentElement;
            return {
                height: el.clientHeight, line: parseFloat(getComputedStyle(el).lineHeight),
                overflow: bar.scrollWidth - bar.clientWidth,
                controls: [...bar.querySelectorAll("a,button")].map(btn => btn.getBoundingClientRect().width),
            };
        });
        assert.ok(title.height <= title.line + 1 && title.overflow <= 1, JSON.stringify({ko, width, title}));
        assert.ok(title.controls.length === 3 && title.controls.every(size => size >= 44));
    }
    assert.equal(await rows.first().locator("th a").innerText(), "USDT");
    await radar.locator(".radar-pick button").first().click();
    await radar.locator(".radar-directions button").last().click();
    await radar.locator(".radar-threshold button").nth(1).click();
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.first().locator("th a").innerText(), "BTC");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await rows.first().getByRole("button").click();
    const alert = page.getByRole("dialog");
    assert.equal(await alert.getByRole("spinbutton").inputValue(), "3");
    await alert.getByRole("spinbutton").fill("0.03");
    assert.ok(await alert.locator(".mapae-action-primary").isDisabled());
    await alert.getByRole("spinbutton").fill("1.5");
    await alert.locator(".mapae-action-primary").click();
    await alert.locator(".mk-account").waitFor();
    assert.match(await alert.locator(".radar-recap").innerText(), /BTC.*1\.5%/);
    await alert.locator(".radar-recap button").click();
    assert.equal(await alert.getByRole("spinbutton").inputValue(), "1.5");
    await page.keyboard.press("Escape");
    await alert.waitFor({state: "hidden"});
    assert.equal(await rows.count(), 1);
    await radar.locator(".radar-clear").click();
    await radar.getByRole("searchbox").fill(ko ? "이더리움" : "ethereum");
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.first().locator("th a").innerText(), "ETH");
    await refresh({...index, delayed:true, fx:null, breadth:null, coins:{ETH:{...coins.ETH, hour:null}}});
    await radar.locator(".brief-delay").waitFor();
    assert.ok(await radar.getByRole("radio", {name:/KRW/}).isDisabled());
    assert.ok(await radar.getByRole("radio", {name:/USD/}).isChecked());
    assert.match(await rows.first().innerText(), /—/);
    await rows.first().getByRole("button").click();
    await alert.locator(".radar-pick button").last().click();
    assert.match(await alert.locator(".radar-status").innerText(), /15분|15 minutes/);
    await page.keyboard.press("Escape");
    await alert.waitFor({state:"hidden"});
    const emptySpot = {prices:[], median:null, day:null, range:null};
    const perpetualOnly = {
        checked:at, sources:["hyperliquid"], unavailable:[], changes:[], matrix:[], agreement:null,
        btc:emptySpot, eth:emptySpot,
        perps:[{coin:"BTC", at, mark:95000, funding:-0.00125, interest:1234567890, basis:-0.01, pair:null}],
    };
    await refresh(null, perpetualOnly);
    await page.locator('.brief-page[data-section="radar"] .brief-unavailable').waitFor();
    assert.equal(await radar.count(), 0);
    const fundingOnly = page.locator(".radar-signals");
    assert.match(await fundingOnly.innerText(), /-0\.00125%/);
    assert.equal(await fundingOnly.locator(".signals-values").count(), 1);
    assert.match(await fundingOnly.locator(".signals-grid [role=status]").innerText(), /선물 시세|Waiting/);
    assert.match(await fundingOnly.locator(".signals-quotes").first().innerText(), /—/);
    await fundingOnly.locator("summary").click();
    assert.equal(await fundingOnly.locator(".signals-source").count(), 1);
    assert.match(await fundingOnly.locator(".signals-source").innerText(), /Hyperliquid/);
    assert.equal(await fundingOnly.locator(".signals-returns").count(), 0);
    await refresh(index, {...perpetualOnly, checked:null, sources:[], perps:[], unavailable:[{venue:"hyperliquid", limited:true}]});
    await fundingOnly.getByRole("status").filter({hasText:/Hyperliquid/}).waitFor();
    assert.match(await fundingOnly.locator("p[role=status]").innerText(), ko ? /Hyperliquid 요청 한도/ : /Hyperliquid request limit reached/);
    assert.equal(await fundingOnly.locator(".signals-values").count(), 0);
    assert.equal(await fundingOnly.locator('a[href="#tools/signals"]').count(), 0);
    await radar.getByRole("searchbox").fill("");
    assert.equal(await rows.count(), 20);
    await refresh(index);
    await fundingOnly.waitFor({state:"detached"});
    await radar.waitFor();
    await page.locator(".brief-back").click();
    await prices.waitFor();
    console.log("MARKET_RADAR_FILTER_AND_ALERT_REVIEW_OK", ko ? "ko" : "en");
    const sources=["coinmarketcap","coingecko","bitstamp","binance","kraken","hyperliquid"];
    const evidence=sources.slice(0,3).map((venue,i)=>({venue,day:5+i}));
    const board={up:1,flat:0,down:18,differences:[{symbol:"SOL",mapae:7,spot:-0.11}],gainers:[{symbol:"LTC",value:6,evidence}],losers:[{symbol:"ETH",value:-2,evidence:evidence.map(({venue})=>({venue,day:-2}))}]};
    const range={low:"kraken",high:"bitstamp",gap:0.08,count:4};
    const spot = (usd, day) => ({
        day, range, median: usd, prices: sources.slice(0, 3).map(venue => ({venue, usd, at})),
    });
    const returns = symbols.slice(0, 19).map(symbol => ({
        symbol, usdt: -2, value: symbol === "LTC" ? 6 : -2,
        evidence: symbol === "LTC" ? evidence : board.losers[0].evidence,
    }));
    await refresh(index,{
        checked:at,sources,unavailable:[],matrix:returns,agreement:{count:3,total:19,mixed:[],board},
        changes:sources.slice(0,4).map(venue=>({venue,up:1,count:19,BTC:-1,ETH:-2})),
        btc: spot(95000, -1), eth: spot(1500, -2),
        perps: [{coin:"BTC", at, mark:95950, pair:{price:95000, at, premium:1}, funding:-0.00125, interest:1234567890, basis:-0.01}],
    });
    const comparison=prices.locator(".brief-comparison");
    await comparison.waitFor();
    assert.match(await comparison.innerText(),/Hyperliquid/);
    assert.match(await comparison.locator(".brief-basis-gap").innerText(),/SOL[\s\S]*\+7\.00%[\s\S]*-0\.11%/);
    assert.match(await comparison.innerText(),/-0.00125%/);
    assert.match(await prices.locator(".brief-breadth").innerText(),/18/);
    assert.equal(await prices.locator(".brief-score b").innerText(),"50");
    const rank=prices.locator(".brief-rankings button").first();
    assert.match(await rank.innerText(),/LTC/);
    await rank.click();
    assert.equal(await rank.getAttribute("aria-expanded"),"true");
    assert.equal(await prices.locator('.brief-rank-details a[target="_blank"]').count(),3);
    assert.equal(await prices.locator(".brief-rank-details .brief-follow").getAttribute("href"),"#briefing/watch/LTC");
    await comparison.locator("summary").click();
    assert.equal(await comparison.locator(".brief-venue-table tbody tr").count(),4);
    assert.match(await comparison.innerText(),/Binance/);
    assert.match(await comparison.innerText(),/Kraken/);
    assert.ok(await prices.evaluate(el=>[...el.querySelectorAll(".brief-comparison,.brief-venue-grid section,.brief-rank-details td,.brief-venue-table td")].every(node=>node.scrollWidth<=node.clientWidth+1)));
    await krw.check();
    assert.match(await comparison.innerText(),/-0.00125%/);
    await usd.check();
    await rank.press("Enter");
    assert.equal(await prices.locator(".brief-rank-details").count(),0);
    await prices.locator(".radar-entry").click();
    const signal = page.locator(".radar-signals");
    await signal.locator(".signals-values").first().waitFor();
    assert.match(await signal.innerText(), /\+1%/);
    assert.match(await signal.innerText(), /-0\.00125%/);
    assert.equal(await signal.locator("a").first().getAttribute("href"), "#tools/signals");
    await signal.locator("summary").click();
    assert.equal(await signal.locator(".signals-returns tbody tr").count(), 19);
    assert.match(await signal.locator(".signals-returns").innerText(), /CoinGecko/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator(".brief-back").click();
    await prices.waitFor();
    console.log("MARKET_SOURCES_AND_FUNDING_OK", ko ? "ko" : "en");
    await refresh(index, perpetualOnly);
    await comparison.locator("summary").getByText(ko ? "출처 및 산출 기준" : "Source and method").waitFor();
    assert.equal(await comparison.locator(".brief-venue-table,.brief-venue-missing").count(),0);
    assert.equal(await prices.locator(".brief-rankings button").count(),0);
    assert.match(await comparison.innerText(),/Hyperliquid/);
    await refresh({...index,fx:null,breadth:null});
    await prices.locator(".brief-index [role=status]").waitFor();
    assert.equal(await prices.locator(".brief-rankings").count(),0);
    assert.equal(await prices.locator(".brief-periods").count(),1);
    assert.ok(await krw.isDisabled());
    assert.ok(await usd.isChecked());
    await refresh(null);
    await page.locator(".brief-page .brief-unavailable").waitFor();
    assert.equal(await page.locator(".brief-score").count(),0);
    await page.setViewportSize(viewport);
}

async function checkBriefingRecovery(page) {
    const endpoint = "**/api/marketplace/briefing";
    const overview = page.locator(".brief-page");
    const refresh = overview.locator(".brief-refresh");
    const at = Date.now(), snapshot = value => ({checked:at, value});
    const status = snapshot({level:"none",network:"partial_outage",alerts:[],maintenance:0});
    const missing = {market:null,mood:null,ko:null,en:null,btc:null,eth:null,status};
    await page.route(endpoint, route => route.fulfill({json:missing}), {times:1});
    await refresh.click();
    await overview.locator(".brief-unavailable").waitFor();
    await overview.locator('.brief-status[data-ok="false"]').waitFor();
    assert.equal(await overview.locator(".brief-coin").count(),0);
    assert.equal(await overview.locator(".brief-missing-feed a").count(),2);

    const partial = snapshot({at,coins:{BTC:{at,usd:41000,day:1,hour:0,check:{status:"diverged",at,gap:2.5,block:111}}}});
    const mood = snapshot({at,score:50,label:"Neutral",through:at-86400000,week:[42,44,48,51,49,46,50]});
    await page.route(endpoint, route => route.fulfill({json:{...missing,market:partial,mood}}), {times:1});
    await refresh.click();
    await overview.locator(".brief-week svg").waitFor();
    const viewport = page.viewportSize();
    await page.setViewportSize({width:320,height:viewport.height});
    const week = await overview.locator(".brief-week svg").boundingBox();
    const sentiment = await overview.locator(".brief-mood > span").boundingBox();
    assert.ok(week && sentiment && week.width > 0 && week.x >= sentiment.x + sentiment.width);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    await page.setViewportSize(viewport);
    await overview.locator(".brief-dispute").filter({hasText:/BTC/}).waitFor();
    assert.match(await overview.locator(".brief-coin b").innerText(),/41,000/);
    assert.equal(await overview.locator('.brief-coin [role="status"]').count(),1);

    // A failed refresh retains the last snapshot and labels it until the next successful read.
    await page.route(endpoint, route => route.fulfill({status:503,json:{error:{code:"unavailable"}}}), {times:1});
    await refresh.click();
    const stale = page.locator('.brief-page > [role="status"]');
    await stale.waitFor();
    assert.match(await overview.locator(".brief-coin b").innerText(),/41,000/);
    await refresh.click();
    await overview.locator('.brief-status[data-ok="true"]').waitFor();
    await stale.waitFor({state:"hidden"});
    assert.equal(await overview.locator(".brief-coin b").count(),2);
    assert.equal(await overview.locator(".brief-news li").count(),2);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}

// Exercise the compiled UI across origins. No request for AI, a wallet, a seller or a faucet leaves this browser.
export async function checkMarketplace(marketplace, faucet) {
    const staticHosts = new Map([[market, marketplace], [tap, faucet]]);
    const browser = await chromium.launch();
    try {
        // The built-in cards render on the server, before controls can handle input.
        const initialContext = await browser.newContext({javaScriptEnabled: false, serviceWorkers: "block"});
        const initial = await initialContext.newPage();
        await initial.route("**/*", route => route.request().resourceType() === "document" ? route.continue() : route.abort());
        await initial.goto(marketplace + "/");
        assert.equal(await initial.locator(".mk-product").count(), 18);
        assert.equal(await initial.locator(".mkt-workspace :is(input, textarea, select, button):enabled").count(), 0);
        await initialContext.close();
        console.log("MARKETPLACE_SSR_CONTROLS_OK");
        for (const ko of [true, false]) {
            const errors = [], requests = [];
            let balance = 0;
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
                    return route.abort();
                }
                if (req.method() === "POST" && path === "/api/giwa") {
                    const {id, method} = req.postDataJSON();
                    if (method === "eth_call") return route.fulfill({
                        json: {id, jsonrpc: "2.0", result: "0x" + balance.toString(16).padStart(64, "0")},
                    });
                    if (method === "eth_getBalance") return route.fulfill({json: {id, jsonrpc: "2.0", result: "0x0"}});
                    errors.push(method);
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
                        upbit:snapshot({at,coins:{
                            BTC:{at,krw:123456789,close:1.25}, ETH:{at,krw:3456000,close:-2.25}, SOL:{at,krw:81000,close:0.31},
                        },trends:{
                            up:2,flat:0,down:1,
                            turnover:[{symbol:"ETH",value:1000000000},{symbol:"BTC",value:900000000},{symbol:"SOL",value:400000000}],
                            gainers:[{symbol:"BTC",value:1.25},{symbol:"SOL",value:0.31}],
                            losers:[{symbol:"ETH",value:-2.25}],
                        },periods:{
                            BTC:{line:[120000000,119000000,118000000,119000000,122000000,121000000,121932631,123456789],d7:2.8806575,d30:1.1,d90:-3.3},
                        }}),
                        market:snapshot({at,coins:{BTC:{at,usd:40000,day:2,hour:1,check:{status:"matched",gap:.05,at,block:100}},
                            ETH:{at,usd:1500,day:-1,hour:-.5,check:{status:"delayed",at:at-1800000,block:100}},
                            SOL:{at,usd:101,day:3,hour:1,check:{status:"unavailable"}}}}), mood:null,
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
            await checkSalesReport(context, ko);
            await checkOrderRecovery(context, market, receiptAddress, ko);
            await checkOfficial(context, ko);
            const page = await context.newPage();
            await page.goto(market + (ko ? "/ko" : "/"));
            const cards = page.locator(".mk-product");
            await cards.filter({hasText: item.name}).waitFor();
            // A page can fit while the wordmark still intrudes on the inbox touch target.
            const catalogViewport = page.viewportSize();
            for (const width of [320, 375]) {
                await page.setViewportSize({width, height: catalogViewport.height});
                assert.ok(await page.locator(".mkt-home").evaluate(link => {
                    const mark = link.querySelector("img:last-child").getBoundingClientRect();
                    return mark.width > 0 && mark.right <= link.getBoundingClientRect().right + 1;
                }), "Marketplace wordmark exceeds its link at " + width);
            }
            await page.setViewportSize(catalogViewport);
            const more = page.getByRole("button", {name: ko ? "더보기" : "More", exact: true});
            const openSection = async name => {
                if (name === "tasks") await more.press("Enter");
                else await more.click();
                const menu = page.getByRole("menu");
                await menu.waitFor();
                assert.equal(await menu.getByRole("menuitem").count(), 5);
                const link = menu.locator('a[href="#' + name + '"]');
                if (name === "tasks") await link.press("Enter");
                else await link.click();
                await menu.waitFor({state: "hidden"});
                await page.waitForURL(url => url.hash === "#" + name);
                await page.waitForFunction(() => document.activeElement === document.querySelector("main"));
            };
            assert.equal(await page.locator(".mk-tabs>a").count(), 3);
            await more.click();
            await page.getByRole("menu").waitFor();
            await page.keyboard.press("Escape");
            await page.getByRole("menu").waitFor({state: "hidden"});
            assert.ok(await more.evaluate(button => button === document.activeElement));
            assert.ok(await more.evaluate(button => button.offsetHeight <= 48));
            assert.equal(await cards.count(), 20);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            await page.locator(".mk-filter button").nth(1).click();
            assert.equal(await cards.count(), 7);
            assert.deepEqual(await cards.evaluateAll(nodes=>nodes.map(node=>node.dataset.art)),["daily","whales","radar","explorer","wallet","releases","evidence"]);
            await page.locator(".mk-search input").fill("Whale Watch");
            assert.equal(await cards.count(), 1);
            await page.locator(".mk-search button").click();
            await page.locator(".mk-filter button").nth(2).click();
            assert.equal(await cards.count(), 11);
            await page.locator(".mk-filter button").first().click();
            await page.locator(".mk-search input").fill("oolong");
            assert.equal(await cards.count(), 1);
            await page.locator(".mk-search button").click();
            await page.locator(".mk-sort select").selectOption("2");
            assert.match(await cards.first().innerText(), /Bread/);

            const input = page.locator(".mk-composer textarea"), submit = page.locator(".mk-send");
            await input.fill(ko ? "마켓 레이더 열어줘" : "Open Market Radar");
            await submit.click();
            await page.locator('.mkt-workspace a[href="#briefing/radar"]').waitFor();
            await input.fill(ko ? "매일 한국 시간 오후 8시 30분에 SOL 브리핑" : "Daily SOL briefing at 8:30 pm KST");
            await submit.click();
            await page.waitForURL(url => url.hash === "#briefing/daily");
            const delivery = page.locator(".today-delivery");
            await delivery.waitFor();
            assert.equal(await delivery.locator('input[type="time"]').inputValue(), "20:30");
            assert.equal(await delivery.locator("select").inputValue(), "Asia/Seoul");
            assert.match(await delivery.locator("summary").innerText(), /SOL/);
            await delivery.locator("summary").click();
            const toggleDailyCoin = (coin) => delivery.getByRole("button", {name: coin, exact: true}).click();
            await toggleDailyCoin("SOL");
            assert.equal(await delivery.locator(".mapae-action-primary").isDisabled(), true);
            await toggleDailyCoin("ETH");
            await toggleDailyCoin("SOL");
            assert.match(await delivery.locator("summary").innerText(), /ETH · SOL/);
            await delivery.locator("summary").click();
            assert.equal(await delivery.locator(".mk-account").count(), 0);
            assert.equal(requests.length, 0);
            await delivery.getByRole("button", {name:ko ? "수신 설정 확인" : "Review delivery"}).click();
            await delivery.locator(".mk-account").waitFor();
            assert.deepEqual(requests, []);
            await page.goBack();
            await input.waitFor();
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
            await page.getByRole("button", {name: ko ? "예산 수정" : "Edit budget"}).click();
            assert.ok(await page.locator(".mk-totals input").evaluate(input => input === document.activeElement));
            await page.locator(".mk-totals input").fill("1");
            await page.locator(".mk-confirm button").click();
            await page.locator(".arc-browser-key .arc-wallet-list button").click();
            const fund = page.locator(".mk-confirm a");
            await fund.waitFor();
            const approve = page.locator(".mk-confirm").getByRole("button", {name: ko ? "0.75 mUSDC 결제 승인" : "Approve 0.75 mUSDC", exact: true});
            assert.equal(await approve.count(), 0);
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

            balance = 750_000;
            await page.getByRole("button", {name: ko ? "잔액 다시 확인" : "Check balance again"}).click();
            await approve.waitFor();
            assert.equal(await approve.isEnabled(), true);
            assert.equal(await fund.count(), 0);
            await page.locator(".mk-close").click();
            await checkSellerRedelivery(page,openSection,retry.get("owner"),ko);
            await openSection("browse");
            await page.locator(".mkt-shop > summary").click();
            const agentDetails = page.locator(".mkt-agent-path").first();
            assert.equal(await agentDetails.locator(".mkt-path").isVisible(), false);
            await agentDetails.locator("summary").click();
            assert.match(await agentDetails.locator(".mkt-prompt").innerText(), /\/s\/tea-house\/tea/);
            await page.locator(".mk-buy").first().click();
            await page.locator(".mk-totals").waitFor();
            await page.locator(".mk-close").click();
            await openSection("sell");
            await page.locator(".mk-account").waitFor();
            assert.match(await page.locator(".lang-switch").getAttribute("href"), /#sell$/);
            assert.equal(await page.locator(".mkt-workspace").isVisible(), false);
            await openSection("tasks");
            await page.locator(".mk-empty-total").waitFor();
            assert.equal(await page.locator(".mk-facts").count(), 0);
            const startTime = page.locator('#mk-task-form input[type="datetime-local"]');
            assert.equal(await startTime.count(), 0);
            await page.getByRole("radio", {name: ko ? "시간 지정" : "Set a time"}).check();
            await startTime.waitFor();
            await page.getByRole("button", {name: /Oolong.*Tea House.*0\.75/}).click();
            const taskName = page.locator('#mk-task-form input[type="text"]');
            await taskName.fill("Morning tea");
            await page.locator('.mkt-header a[href="#tools"]').click();
            await page.locator("#mk-task-form").waitFor({state: "detached"});
            await openSection("tasks");
            await taskName.waitFor();
            assert.equal(await taskName.inputValue(), "Morning tea");
            await page.getByRole("button", {name: ko ? "실행 내역" : "Activity", exact: true}).click();
            await page.locator(".mk-task-history .mk-account").waitFor();
            await page.getByRole("button", {name: ko ? "새 작업" : "New task", exact: true}).click();
            assert.equal(await taskName.inputValue(), "Morning tea");
            assert.match(await page.locator(".mk-task-item").innerText(), /Oolong/);
            assert.equal(await startTime.isVisible(), true);
            const review = page.locator('button[form="mk-task-form"]');
            assert.equal(await review.isDisabled(), true);
            await page.getByRole("radio", {name: ko ? "승인 직후" : "After approval"}).check();
            await page.locator(".mk-total").fill("0.74");
            await page.locator(".mk-summary [role=alert]").waitFor();
            assert.match(await page.locator(".mk-summary [role=alert]").innerText(), /0\.01 mUSDC/);
            assert.equal(await review.isDisabled(), true);
            await page.locator(".mk-total").fill("0.75");
            await review.click();
            await page.locator(".mk-task-line").waitFor();
            await page.locator(".mk-account").waitFor();
            await openSection("developers");
            await page.locator(".mk-lab-endpoint").waitFor();
            await page.locator(".mk-lab .mapae-action-primary").click();
            await page.locator(".mk-lab-results strong").filter({hasText:"HTTP 402"}).waitFor();
            await page.locator(".mk-lab textarea").fill('{"version":2}');
            await page.locator(".mk-lab>section button").click();
            await page.getByText(/unsupported_version/).waitFor();
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            await page.goto(market + (ko ? "/ko" : "/") + "#buy/tea-house/tea");
            const checkout = page.getByRole("dialog", {name: ko ? "결제 확인" : "Review payment"});
            await checkout.locator(".mk-totals input").waitFor();
            assert.match(await checkout.locator(".mk-merchant").innerText(), /Oolong/);
            assert.equal((await checkout.locator(".mk-order-title h3").innerText()).trim(), "0.75 mUSDC");
            assert.equal(await checkout.locator(".mk-details").isVisible(), false);
            await checkout.locator(".mk-payment-detail summary").click();
            assert.match(await checkout.locator(".mk-details").innerText(), new RegExp(receiptAddress));
            assert.ok((await checkout.locator(".mk-details").innerText()).includes(listing.url));
            await checkout.locator(".mk-close").click();
            await page.waitForURL(/#market$/);
            await page.locator('.mk-product[data-art="network"]').click();
            await page.locator(".mk-stats").getByText("#12345").waitFor();
            assert.equal(requests.length, 2);
            await page.locator('.mk-product[data-art="briefing"]').click();
            await page.locator(".brief-giwa").getByText(ko ? "기와 테스트넷 변경" : "GIWA testnet update").waitFor();
            const sources = page.getByRole("radiogroup", {name: ko ? "시세 기준" : "Price source"});
            const krw = sources.getByRole("radio", {name: ko ? "업비트 KRW" : "Upbit KRW"});
            const usd = sources.getByRole("radio", {name: ko ? "글로벌 USD" : "Global USD"});
            assert.equal(await krw.isChecked(), true);
            assert.equal(await usd.isVisible(), true);
            assert.equal(await page.locator(".brief-basis select").count(), 0);
            assert.match(await page.locator(".brief-coins").innerText(), /₩123,456,789/);
            assert.match(await page.locator(".brief-coins").innerText(), /\+1\.25%/);
            assert.equal(await page.locator(".brief-coin a").last().getAttribute("href"),"https://upbit.com/exchange?code=CRIX.UPBIT.KRW-ETH");
            assert.equal(await page.locator(".brief-proof").count(),0);
            const trends = page.locator(".brief-page .brief-trends");
            const toggle = trends.getByRole("button", {name:ko?/원화마켓 동향/:/KRW market trends/});
            assert.equal(await toggle.getAttribute("aria-expanded"),"true");
            assert.equal(await trends.getByRole("table").count(),2);
            assert.equal(await page.locator(".brief-krw-source a").first().getAttribute("href"),"https://www.upbit.com/trends");
            assert.equal(await page.locator(".brief-price-line").count(),1);
            assert.match(await page.locator(".brief-price-line").innerText(),/\+2\.88%/);
            const initialViewport = page.viewportSize();
            await page.setViewportSize({width:320,height:initialViewport.height});
            assert.ok(await page.locator(".brief-coin b > span").first().evaluate(el =>
                el.scrollWidth <= el.clientWidth + 1 && el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1));
            assert.ok(await trends.locator(".brief-rankings a").evaluateAll(links =>
                links.length===6 && links.every(link => link.clientHeight>=44 && link.scrollWidth<=link.clientWidth+1)));
            assert.ok(await trends.evaluate(el => el.scrollWidth<=el.clientWidth+1));
            await page.setViewportSize(initialViewport);
            assert.match(await page.locator(".brief-leader").innerText(),/ETH/);
            assert.deepEqual(await trends.locator(".brief-breadth strong").allTextContents(),["2","0","1"]);
            assert.equal(await trends.locator(".brief-periods tbody tr").count(),1);
            assert.match(await trends.locator(".brief-periods tbody").innerText(),/-3\.30%/);
            assert.equal(await trends.locator(".brief-rankings tbody tr").count(),3);
            assert.equal(await trends.locator(".brief-rankings a").first().getAttribute("href"),"https://upbit.com/exchange?code=CRIX.UPBIT.KRW-ETH");
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            await toggle.press("Enter");
            await trends.locator(".brief-periods").waitFor({state:"hidden"});
            assert.equal(await toggle.getAttribute("aria-expanded"),"false");
            const reloaded=page.waitForResponse(response=>response.url().endsWith("/api/marketplace/briefing"));
            await page.locator(".brief-refresh").click();
            await reloaded;
            await page.locator(".brief-refresh:enabled").waitFor();
            assert.equal(await toggle.getAttribute("aria-expanded"),"false");
            await toggle.press("Space");
            await trends.locator(".brief-rankings").waitFor();
            assert.equal(await toggle.getAttribute("aria-expanded"),"true");
            await usd.click({position: {x: 20, y: 38}});
            assert.equal(await usd.isChecked(), true);
            assert.equal(await page.locator(".brief-price-line,.brief-trends,.brief-leader").count(),0);
            assert.equal(await krw.isChecked(), false);
            await usd.press("ArrowLeft");
            assert.equal(await krw.isChecked(), true);
            await krw.press("ArrowRight");
            assert.equal(await usd.isChecked(), true);
            assert.match(await page.locator(".brief-coins").innerText(), /40,000/);
            assert.match(await page.locator(".brief-mood").innerText(), /불러오지 못|unavailable/);
            assert.equal(await page.locator(".brief-news li").count(),2);
            await page.locator(".brief-proof").click();
            await page.locator('.brief-proof-entry[data-state="matched"]').filter({hasText:"BTC"}).waitFor();
            await page.locator('.brief-proof-entry[data-state="delayed"]').filter({hasText:"ETH"}).waitFor();
            assert.equal(await page.locator('.brief-proof-entry a').first().getAttribute("href"),"https://optimistic.etherscan.io/block/100");
            assert.equal(await page.locator('.brief-credits a').getAttribute("href"),"https://coinmarketcap.com/");
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            await page.locator(".brief-proof").click();
            await page.locator(".brief-news .brief-filter select").selectOption("security");
            assert.equal(await page.locator(".brief-news li").count(),1);
            assert.equal(await page.locator(".brief-story a").getAttribute("href"),"https://blog.ethereum.org/en/2026/01/02/notice");
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
            assert.equal(requests.length, 2);
            if (ko) {
                await page.locator(".brief-translate button").click();
                await page.locator(".brief-translation").getByText(/이더리움 보안 공지/).waitFor();
            }
            await page.locator(".brief-watch-link").click();
            await page.locator(".brief-watch").waitFor();
            assert.equal(await usd.isChecked(), true);
            await page.locator(".brief-back").click();
            await page.locator(".brief-coins").waitFor();
            assert.equal(await usd.isChecked(), true);
            assert.match(await page.locator(".brief-coins").innerText(), /40,000/);
            await page.locator(".brief-watch-link").click();
            await page.locator(".brief-watch").waitFor();
            await krw.click();
            const watchRows = page.locator(".brief-coin-list button");
            const lastCoin = watchRows.last();
            await lastCoin.focus();
            const lastSymbol = await lastCoin.locator("strong").innerText();
            const listOffset = () => page.locator(".brief-coin-list").evaluate(el => el.scrollTop);
            const offset = await listOffset();
            assert.ok(offset > 0);
            await lastCoin.press("Enter");
            assert.equal(await lastCoin.locator("strong").innerText(),lastSymbol);
            assert.equal(await lastCoin.getAttribute("aria-pressed"),"true");
            assert.equal(await listOffset(),offset);
            await lastCoin.press("Space");
            assert.equal(await lastCoin.getAttribute("aria-pressed"),"false");
            await page.goBack();
            await page.locator(".brief-coins").waitFor();
            assert.equal(await krw.isChecked(), true);
            await page.locator('.mk-tabs a[href="#market"]').click();
            await input.fill(ko ? "솔라나 시세 알려줘" : "SOL price");
            await submit.click();
            await page.locator(".brief-reply .brief-list-row").getByText("SOL",{exact:true}).waitFor();
            assert.equal(await page.locator(".brief-reply .brief-list-row").count(),1);
            assert.match(await page.locator(".brief-reply .brief-list-row").innerText(),/₩81,000/);
            await page.locator(".brief-reply").getByRole("radio", {name: /USD/}).click();
            assert.match(await page.locator(".brief-reply .brief-list-row").innerText(),/101\.00/);
            assert.equal(requests.length, ko ? 3 : 2);
            await page.locator(".brief-more").click();
            await page.locator(".brief-page").waitFor();
            assert.equal(await page.locator(".brief-page .brief-basis input:checked").inputValue(), "USD");
            await checkBriefingRecovery(page);
            await page.locator('.mk-tabs a[href="#market"]').click();
            await input.fill(ko ? "업비트 코인동향" : "Upbit trends");
            await submit.click();
            const reply = page.locator(".brief-reply").last();
            await reply.locator(".brief-rankings").waitFor();
            assert.equal(await reply.locator(".brief-periods tbody tr").count(),1);
            assert.equal(await reply.locator(".brief-news").count(),0);
            assert.equal(requests.length, ko ? 3 : 2);
            await reply.locator(".brief-more").click();
            await trends.waitFor();
            assert.equal(await krw.isChecked(),true);
            await checkMapaeIndex(page,ko);
            await page.close();
            await checkTaskPicker(context, ko);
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
