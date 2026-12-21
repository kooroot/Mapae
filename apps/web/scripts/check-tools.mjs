import assert from "node:assert/strict";
import {chromium} from "playwright";

const origin = "https://marketplace.mapae.io";

// Exercise the release assets, real local SQL and a disposable browser key.
// Only a local Worker sees the sign-in. The deterministic table tool costs no AI calls.
export async function checkTools(local) {
    assert.match(local, /^http:\/\/127\.0\.0\.1:\d+$/);
    const browser = await chromium.launch();
    try {
        const context = await browser.newContext({
            timezoneId: "Australia/Brisbane",
            viewport: {width: 375, height: 845},
            reducedMotion: "reduce",
            serviceWorkers: "block",
            permissions: ["clipboard-read", "clipboard-write"],
        });
        const page = await context.newPage();
        const errors = [],
            actions = [];
        page.setDefaultTimeout(15000);
        page.on("pageerror", (e) => errors.push(e.message));
        await context.route("**/*", async (route) => {
            const req = route.request(),
                url = new URL(req.url()),
                path = url.pathname;
            if (url.origin !== origin) {
                errors.push("unexpected origin: " + url.hostname);
                return route.abort();
            }
            if (path === "/api/arcade/engagement") return route.fulfill({json: {ok: true}});
            if (path === "/api/marketplace/shops") return route.fulfill({json: {shops: [], next: null}});
            if (path.startsWith("/api/marketplace/") && !/^\/api\/marketplace\/(challenge|login|logout|account|tools|agents)$/.test(path)) {
                errors.push("unexpected endpoint: " + path);
                return route.abort();
            }
            if (/\/(tools|agents)$/.test(path)) actions.push(req.postDataJSON().action);
            const headers = await req.allHeaders();
            delete headers.host;
            const response = await context.request.fetch(local + path + url.search, {
                method: req.method(),
                headers,
                data: req.postData() ?? undefined,
                maxRedirects: 0,
            });
            await route.fulfill({response});
        });
        const click = (name) => page.getByRole("button", {name, exact: true}).click();
        const go = async (hash) => {
            await page.goto(origin + "/ko#tools" + hash, {waitUntil: "domcontentloaded"});
        };
        const fits = async () =>
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "tools page overflows");
        const fixture = await context.newPage();
        await fixture.setContent(
            '<div style="padding:60px;font:50px Arial;color:black;background:white">MAPAE SHOP<br>ORDER 123<br>TOTAL 17.00</div>',
        );
        const pdf = await fixture.pdf({format: "A4"});
        const image = await fixture.locator("div").screenshot();
        await fixture.close();
        await page.goto(origin + "/ko#market");
        const chat = page.locator(".mk-composer textarea");
        await chat.fill("매일 오전 9시에 https://shop.example.org/prices 웹페이지 변경 내용을 요약 후 영어로 번역해 줘.");
        await page.locator(".mk-send").click();
        await page.getByRole("button", {name: /웹페이지 변경 감지.*작업 검토/}).click();
        await page.locator(".kit-step").first().waitFor();
        assert.equal(await page.locator(".kit-field textarea").first().inputValue(), "https://shop.example.org/prices");
        assert.equal(await page.getByLabel("실행 주기").inputValue(), "daily");
        assert.equal(await page.getByLabel("실행 시각").inputValue(), "09:00");
        assert.deepEqual(await page.locator(".kit-step select").evaluateAll((rows) => rows.map((r) => r.value)), [
            "summarize",
            "translate",
        ]);
        assert.ok(!page.url().includes("shop.example.org"));
        assert.deepEqual(actions, []);
        console.log("TOOLS_CHAT_DRAFT_NO_EXECUTION_OK");
        await go("/api");
        await click("예시 입력");
        // Keep the sample independent of the Worker that runs the probe.
        const sample = new URL(await page.locator(".kit-editor .kit-field input[type=text]").first().inputValue());
        assert.equal(sample.protocol, "https:");
        assert.notEqual(sample.origin, origin);
        assert.deepEqual(actions, []);
        console.log("TOOLS_PUBLIC_API_EXAMPLE_OK");
        await go("/giwa/demo-cafe/americano");
        const review = page.getByRole("dialog", {name: "GIWA 점검"});
        await review.waitFor();
        await click("노드 운영자");
        assert.equal(await review.locator(".review-product select").inputValue(), "demo-cafe/americano");
        assert.equal(await review.getByRole("button", {name:"노드 운영자"}).getAttribute("aria-pressed"), "true");
        assert.equal(await review.locator(".kit-report").count(), 0);
        assert.equal(await review.locator(".mk-account").count(), 0);
        await page.keyboard.press("Escape");
        await page.waitForURL(origin + "/ko#tools/api");
        assert.equal(await page.locator(".kit-editor .kit-field input[type=text]").first().inputValue(), sample.href);
        await go("");
        await page.getByRole("searchbox").fill("GIWA");
        const entry = page.locator('.kit-items a[href="#tools/giwa"]');
        await entry.focus();
        await page.keyboard.press("Enter");
        await review.waitFor();
        assert.equal(await page.getByLabel("단계 추가").count(), 0);
        assert.equal(await page.locator(".kit-share").count(), 0);
        await fits();
        await review.getByRole("button", {name:"닫기"}).click();
        await page.waitForURL(origin + "/ko#tools");
        assert.equal(await page.getByRole("searchbox").inputValue(), "GIWA");
        assert.ok(await entry.evaluate((a) => document.activeElement === a));
        await go("/orders");
        await page.getByRole("dialog", {name: "예약 주문 검수"}).getByText(/최근 7일간 내 예약 주문/).waitFor();
        assert.equal(await page.getByRole("button", {name:"주문 확인"}).count(), 0);
        await fits();
        assert.deepEqual(actions, []);
        console.log("TOOLS_REVIEW_NO_GUEST_ORDERS_OR_AUTO_RUN_OK");
        await go("");
        await page.locator(".kit-items").waitFor();
        await page.getByRole("searchbox").clear();
        assert.equal(await page.locator(".kit-items a").count(), 32);
        await page.getByRole("searchbox").fill("영수증");
        assert.equal(await page.locator(".kit-items a").count(), 1);
        await page.locator('.kit-items a[href="#tools/receipt"]').click();
        await page.locator(".kit-back").click();
        assert.equal(await page.getByRole("searchbox").inputValue(), "영수증");
        assert.equal(await page.locator(".kit-items a").count(), 1);
        await page.locator('.kit-items a[href="#tools/receipt"]').click();
        await page.locator(".kit-ocr select").selectOption("eng");
        const file = page.locator("input[type=file]");
        await file.setInputFiles({name: "receipt.png", mimeType: "image/png", buffer: image});
        await page.locator(".kit-file [role=status]").filter({hasText: "완료"}).waitFor({timeout: 40000});
        assert.match(await page.locator(".kit-field textarea").first().inputValue(), /17\.00/);
        await go("/pdf");
        await file.setInputFiles({name: "invoice.pdf", mimeType: "application/pdf", buffer: pdf});
        await page.locator(".kit-file [role=status]").filter({hasText: "완료"}).waitFor();
        assert.match(await page.locator(".kit-field textarea").first().inputValue(), /ORDER 123/);
        await fits();
        assert.deepEqual(actions, []);
        console.log("TOOLS_FILES_STAY_LOCAL_OK");
        await go("/compare");
        await click("예시 입력");
        await page.locator(".kit-diff p[data-added=true]").first().waitFor();
        assert.match(await page.locator(".kit-diff").innerText(), /학생 할인 가능/);
        assert.match(await page.locator(".kit-diff p[data-added=false]").first().innerText(), /3월 10일/);
        assert.deepEqual(actions, []);
        console.log("TOOLS_LOCAL_DOCUMENT_DIFF_OK");
        await go("/table");
        await click("예시 입력");
        await click("지금 실행");
        await page.locator(".kit-table").waitFor();
        assert.equal(await page.locator(".kit-table tr").count(), 3);
        assert.equal(await page.locator(".kit-table td").last().innerText(), "800");
        const download = page.waitForEvent("download");
        await click("CSV 저장");
        const stream = await (await download).createReadStream();
        let text = "";
        for await (const bytes of stream) text += bytes.toString();
        assert.ok(text.includes("연필,5,800"));
        await fits();
        await page.locator(".kit-save summary").click();
        await page.locator(".mk-account").getByRole("button", {name: "지갑 연결", exact: true}).click();
        await page.locator(".arc-browser-key .arc-wallet-list button").click();
        const challenge = page.waitForResponse((r) => r.url() === origin + "/api/marketplace/challenge");
        await click("지갑으로 로그인");
        const {message} = await (await challenge).json();
        assert.ok(message.startsWith("marketplace.mapae.io wants you to sign in with your Ethereum account:"));
        assert.ok(message.includes("\nURI: " + origin + "/\n"));
        assert.ok(message.includes("This does not authorize payments or spending."));
        const summary = page.locator(".arc-browser-key-summary");
        await summary.waitFor();
        assert.match(await summary.innerText(), /로그인 메시지/);
        await page.locator(".mapae-confirm").getByRole("button", {name: "서명", exact: true}).click();
        await page.getByRole("button", {name: "에이전트 저장", exact: true}).waitFor();
        await page.getByLabel("에이전트 이름").fill("Private name");
        await page.getByLabel("실행 주기").selectOption("daily");
        await page.getByLabel("실행 시각").fill("08:16");
        await click("에이전트 저장");
        await page.locator(".kit-success").click();
        await page.locator(".kit-agent-list article").waitFor();
        assert.equal(await page.locator(".kit-agent-list article").count(), 1);
        await click("예약 정지");
        await click("예약 재개");
        await click("실행하고 기록");
        await page.locator(".kit-detail .kit-table").waitFor();
        await page.locator(".kit-record button").click();
        await page.locator(".kit-record .kit-table").waitFor();
        await fits();
        await page.locator(".kit-agent-list .kit-share summary").click();
        await click("링크 복사");
        const shared = await page.evaluate(() => navigator.clipboard.readText());
        assert.ok(shared.startsWith(origin + "/ko#tools/shared/"));
        const data = JSON.parse(Buffer.from(shared.split("/").at(-1), "base64url").toString());
        assert.equal(data.tool, "table");
        assert.equal(data.name, "표 데이터 추출");
        assert.deepEqual(Object.keys(data).sort(), ["instruction", "locale", "name", "steps", "target", "tool"]);
        const reader = await context.newPage();
        const count = actions.length;
        await reader.goto(shared);
        await reader.locator(".kit-file").waitFor();
        assert.equal(await reader.locator(".kit-field textarea").first().inputValue(), "");
        assert.equal(await reader.getByLabel("실행 주기").inputValue(), "manual");
        assert.equal(actions.length, count);
        await reader.close();
        console.log("TOOLS_PRIVATE_AGENT_SCHEDULE_AND_SAFE_SHARING_OK");
        await page.locator('.kit-agent-list a[href^="#tools/edit/"]').last().click();
        await page.getByLabel("에이전트 이름").fill("Updated name");
        await click("수정 저장");
        await page.locator(".kit-success").click();
        await page.getByText("Updated name", {exact: true}).first().waitFor();
        await click("삭제");
        await click("모두 삭제");
        await page.locator(".kit-empty").waitFor();
        assert.equal(await page.locator(".kit-record").count(), 0);
        await go("/orders");
        await click("주문 확인");
        await page.locator(".kit-report[data-review=orders]").waitFor();
        assert.match(await page.locator(".kit-report").innerText(), /예약 결제 단계가 없어요/);
        assert.equal(await page.getByLabel("단계 추가").count(), 0);
        await click("저장 및 예약");
        await page.getByLabel("실행 주기").selectOption("weekly");
        await page.getByText(/변경이나 조회 실패·복구/).waitFor();
        assert.equal(await page.getByLabel("알림 조건").count(), 0);
        await fits();
        await page.locator(".review-schedule input[type=text]").fill("Weekly order check");
        await click("예약 저장");
        await page.getByRole("link", {name:"내 에이전트 보기", exact:true}).click();
        await page.locator(".kit-agent-list article").filter({hasText:"Weekly order check"}).waitFor();
        await page.locator('.kit-agent-list a[href^="#tools/edit/"]').last().click();
        await click("설정 수정");
        assert.equal(await page.getByLabel("실행 주기").inputValue(), "weekly");
        await page.locator(".review-schedule input[type=text]").fill("Updated order check");
        await click("예약 저장");
        await page.getByRole("link", {name:"내 에이전트 보기", exact:true}).click();
        await page.locator(".kit-agent-list article").filter({hasText:"Updated order check"}).waitFor();
        await click("삭제");
        await click("모두 삭제");
        await page.locator(".kit-empty").waitFor();
        console.log("TOOLS_LOCAL_PRIVATE_REVIEW_OK");
        await go("/templates/0");
        await page.getByLabel("단계 추가").selectOption("translate");
        await page.getByLabel("단계 추가").selectOption("social");
        await page.getByRole("button", {name: "위로", exact: true}).last().click();
        assert.deepEqual(await page.locator(".kit-step select").evaluateAll((rows) => rows.map((r) => r.value)), [
            "summarize",
            "social",
            "translate",
        ]);
        await page.setViewportSize({width: 320, height: 800});
        await fits();
        await page.goto(origin + "/#tools/templates");
        await page.locator(".kit-examples").waitFor();
        assert.equal(await page.locator(".kit-examples a").count(), 6);
        await fits();
        assert.deepEqual(errors, []);
        for (const action of ["save", "start", "pause", "resume", "read", "delete"]) assert.ok(actions.includes(action));
        console.log("TOOLS_AGENT_EDIT_DELETE_AND_COMPOSITION_OK");
    } finally {
        await browser.close();
    }
}
