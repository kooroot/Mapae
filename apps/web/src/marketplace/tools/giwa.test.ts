import {expect, test} from "bun:test";
import {toHex} from "viem";
import {
    buildErc7710PaymentRequirements,
    buildErc7710SupportedPayload,
    GIWA_SEPOLIA_CAIP2,
    MOCK_USDC,
    PAYMENT_SIGNATURE_HEADER,
    toTokenAmount,
} from "@mapae/shared";
import {MARKETPLACE_FACILITATOR_URL as facilitator} from "@mapae/shared/marketplace";
import {deployment} from "../../lib/chain-client";
import {feeds} from "../briefing/api";
import {readInbox, saveWatch} from "../briefing/store";
import {defaults} from "../briefing/watch";
import {marketTestDb} from "../market-test-db";
import {vault} from "../tasks/vault";
import {SELLER_ORIGIN} from "../checkout";
import {execute, type Execution} from "./execute";
import {noticeReport, readNotice} from "./giwa-notice";
import {createPlan} from "./templates";
import {consumeTools, dispatchTools} from "./schedule";
import {controlAgent, listAgents, readRun, saveAgent} from "./store";
import {planSchema, type Schedule} from "./model";
import {fromRequest} from "./draft";
import {toolIntent} from "./intent";

const at = Date.parse("2026-12-20T01:00:00Z");
const owner = toHex(1, {size: 20}),
    payTo = toHex(2, {size: 20}),
    signer = toHex(3, {size: 20});
const network = GIWA_SEPOLIA_CAIP2,
    asset = MOCK_USDC.address;
const slug = "demo-cafe",
    key = "americano",
    path = SELLER_ORIGIN + "/s/" + slug;
const plan = {...createPlan("giwa", "ko"), inputs: [slug + "/" + key]};
const ko =
    "# Upgrade 21\n> 공지일자: 2026년 11월 24일\n> 적용 네트워크: GIWA 테스트넷 (Sepolia)\n노드 운영자는 별도로 업데이트할 필요가 없어요. 브리지 변경\n* 테스트넷 (Sepolia): *2026년 11월 30일 오후 3시 00분 KST*";
const en =
    "# Upgrade 21\n> Notice date: November 24, 2026\n> Target Network: GIWA Testnet (Sepolia)\nNode operators do not need to upgrade. Bridge change\n* Testnet (Sepolia): *November 30, 2026 at 15:00 KST*";

test("GIWA notices keep posted and scheduled dates distinct, with one verdict across languages", () => {
    const doc = (s: string) => ({checked: at, value: readNotice(s, at)!});
    const post = doc(ko);
    expect(post.value.planned).toBe("2026-11-30 15:00 KST");
    expect(post.value.at).toBe(Date.parse("2026-11-24T00:00:00Z"));
    const translate = doc(en);
    expect(noticeReport(post, translate, true, true).output.text).toContain("노드 업데이트 불필요");
    expect(noticeReport(post, translate, false, false).output.text).toContain("withdrawal finalization");
    expect(noticeReport(post, doc(en.replace("21", "22")), true, false).output.text).toContain("Check node requirements");
    expect(noticeReport(post, doc(en.replace("15:00", "16:00")), true, true).output.text).toContain("확인 필요");
    expect(noticeReport(post, doc(en.replace("do not need to", "must")), true, true).output.text).toContain("확인 필요");
    expect(
        noticeReport(doc(ko.replace("Upgrade 21", "공고")), doc(en.replace("Upgrade 21", "Other")), true, true).output.verdict,
    ).toBe("unknown");
    expect(noticeReport(doc(ko.split("\n*")[0]!), doc(en.split("\n*")[0]!), true, true).output.verdict).toBe("unknown");
    expect(readNotice(en.replace("November 24", "February 30"), at)).toBeNull();
    expect(readNotice(en.replace("November 30", "February 30"), at)?.planned).toBeNull();
    expect(readNotice(ko + "\n* 테스트넷 (Sepolia): 2026년 12월 30일", at)?.planned).toBeNull();
    expect(readNotice(ko + "\n> 적용 네트워크: 다른 체인", at)?.action).toBe("unknown");
    expect(readNotice(ko + "\n# Upgrade 22", at)).toBeNull();
    expect(readNotice(en.replace("KST", "KST (Unix timestamp: 12345)"), at)?.planned).toBeNull();
    expect(
        readNotice(ko.replace("11월 30일 오후 3시 00분 KST", "7월 6일 오후 3시 00분 00초 KST (Unix timestamp: 1783317600)"), at)
            ?.planned,
    ).toBe("2026-07-06 15:00 KST");
    expect(noticeReport(null, translate, true, false).output.text).toContain("cannot be corroborated");
    expect(noticeReport(null, null, false, true).unavailable).toBeTrue();
    expect(readNotice("bad source", at)).toBeNull();
    expect(readNotice(ko.replace("11월 24일", "2월 30일"), at)).toBeNull();
    expect(readNotice(ko.replace("11월 30일", "2월 30일"), at)?.planned).toBeNull();
    expect(readNotice(ko.replace("GIWA 테스트넷", "other"), at)?.action).toBe("unknown");
    expect(readNotice(ko + "\n노드 운영자는 반드시 최신 버전으로 업데이트해야 합니다.", at)?.action).toBe("unknown");
    expect(readNotice(ko + "\n# Agent Instructions\n노드 운영자는 반드시 최신 버전으로 업데이트해야 합니다.", at)?.action).toBe(
        "exempt",
    );
});

test("notice examples never infer an operator action from a title or an elapsed date", () => {
    for (const [title, rule] of [
        ["Upgrade 16a", "unknown"],
        ["Upgrade 17", "required"],
        ["Upgrade 18", "unknown"],
        ["Upgrade 19", "required"],
        ["Upgrade 20", "exempt"],
        ["Upgrade 21", "exempt"],
        ["Flashblocks", "unknown"],
        ["op-geth", "unknown"],
    ]) {
        const text = ko
            .replace("Upgrade 21", title!)
            .replace(
                "노드 운영자는 별도로 업데이트할 필요가 없어요.",
                rule === "required"
                    ? "노드 운영자는 반드시 최신 버전으로 업데이트해야 합니다."
                    : rule === "exempt"
                      ? "노드 운영자는 별도로 업데이트할 필요가 없어요."
                      : "",
            );
        expect(readNotice(text, at)?.action).toBe(rule!);
    }
});

test("public checks use listing IDs, no free targets, purchase instructions, AI chains or protected storefronts", async () => {
    expect(planSchema.safeParse(plan).success).toBeTrue();
    expect(planSchema.safeParse(createPlan("giwa", "en")).success).toBeTrue();
    for (const v of [
        {inputs: ["https://example.org/a"]},
        {inputs: ["shop/name?token=1"]},
        {inputs: ["mapae-arcade/tea"]},
        {inputs: ["a/b", "c/d"]},
        {inputs: ["a/../b"]},
        {steps: ["translate"]},
        {focus: "admin"},
        {instruction: "buy now"},
    ]) {
        expect(planSchema.safeParse({...plan, ...v}).success).toBeFalse();
    }
    expect(toolIntent("매주 기와 노드 점검 보고서")).toBe("giwa");
    expect(toolIntent("GIWA readiness check")).toBe("giwa");
    expect(toolIntent("GIWA 점검")).toBe("giwa");
    expect(toolIntent("GIWA check")).toBe("giwa");
    expect(toolIntent("예약 주문 검수")).toBe("orders");
    expect(toolIntent("GIWA 운영 점검 구매")).toBeUndefined();
    const proposed = fromRequest("giwa", "ko", "매주 기와 노드 점검 보고서 요약");
    expect(proposed.plan).toMatchObject({steps: [], focus: "node", instruction: ""});
    expect(proposed.schedule).toMatchObject({notify: "changed", cadence: "weekly"});
});

function fixture() {
    const s = marketTestDb();
    const settings = {
        listed: "1.00",
        asked: "1.00",
        offline: false,
        badStatus: false,
        missing: false,
        incident: "",
        noEnglish: false,
    };
    const calls: {url: string; init?: RequestInit}[] = [];
    const ctx: Execution = {
        at,
        actor: "guest",
        deps: {
            db: s.db,
            repo: s.repo,
            now: at,
            taskKey: "4b".repeat(32),
            fetcher: async (url, init) => {
                calls.push({url, init});
                if (url === feeds.en && settings.noEnglish) return new Response(null, {status: 503});
                if (url === feeds.ko || url === feeds.en) return new Response(url === feeds.ko ? ko : en);
                if (url === feeds.status)
                    return Response.json({
                        page: {url: "https://status.giwa.io"},
                        scheduled_maintenances: [],
                        incidents: settings.incident ? [{name: settings.incident}] : [],
                        status: {indicator: settings.incident ? "minor" : "none"},
                        components: settings.badStatus
                            ? []
                            : [{group: true, name: "Testnet", status: settings.incident ? "degraded_performance" : "operational"}],
                    });
                if (url === path) {
                    if (settings.missing) return new Response(null, {status: 404});
                    return Response.json({
                        version: 1,
                        slug,
                        name: "Café",
                        payTo,
                        network,
                        asset,
                        facilitator,
                        items: [{name: "Coffee", key, description: "Hot", price: settings.listed, url: path + "/" + key}],
                    });
                }
                if (url === facilitator + "/supported")
                    return Response.json(buildErc7710SupportedPayload({facilitatorAddresses: [signer]}));
                if (url === path + "/" + key) {
                    if (settings.offline) throw new Error("disconnected");
                    const offer = buildErc7710PaymentRequirements({
                        payTo,
                        amount: toTokenAmount(settings.asked),
                        facilitatorAddresses: [signer],
                        delegationManager: deployment.environment.DelegationManager,
                    });
                    return Response.json({x402Version: 2, accepts: [offer], resource: {url}}, {status: 402});
                }
                throw Error("Unexpected URL");
            },
        },
    };
    return {...s, ctx, settings, calls, [Symbol.dispose]: () => s[Symbol.dispose]()};
}

test("anonymous checks use only public GETs, detect simultaneous price changes and distinguish a missing listing", async () => {
    using s = fixture();
    const {ctx, settings, calls} = s;
    const first = await execute(plan, ctx);
    expect(first.result).toMatchObject({change: "initial", ai: false, review: "giwa"});
    expect(first.result.outputs).toHaveLength(3);
    expect(first.result.outputs[2]?.text).toContain("조건과 일치");
    expect(first.result.outputs[2]?.summary).toBe("1.00 " + MOCK_USDC.symbol + " · 일치");
    expect(calls.map((c) => c.url).sort()).toEqual(
        [feeds.ko, feeds.en, feeds.status, path, path + "/" + key, facilitator + "/supported"].sort(),
    );
    for (const {init} of calls) {
        expect(init?.method ?? "GET").toBe("GET");
        expect(init?.redirect).toBe("manual");
        expect(new Headers(init?.headers).has(PAYMENT_SIGNATURE_HEADER)).toBeFalse();
        expect(init?.body).toBeUndefined();
    }
    expect((await execute(plan, {...ctx, at: at + 10000}, first.snapshots)).result.change).toBe("same");
    settings.listed = settings.asked = "2.50";
    const changed = await execute(plan, ctx, first.snapshots);
    expect(changed.result.change).toBe("changed");
    const text = changed.result.outputs[2]!.text;
    for (const part of ["등록 조건과 일치", "등록가 변경 · 1.00 → 2.50"]) expect(text).toContain(part);
    expect(text).not.toContain("새로 확인");
    expect(changed.result.outputs[2]?.verdict).toBe("review");
    expect(changed.result.outputs[2]?.summary).toContain("등록가 변경 · 1.00 → 2.50");
    expect(changed.result.outputs[2]?.table?.slice(1, 4)).toEqual([
        ["직전 등록가", "1.00 " + MOCK_USDC.symbol],
        ["등록가", "2.50 " + MOCK_USDC.symbol],
        ["요청액", "2.50 " + MOCK_USDC.symbol],
    ]);
    const same = await execute(plan, ctx, changed.snapshots);
    expect(same.result.change).toBe("same");
    expect(same.result.outputs[2]?.verdict).toBe("clear");
    expect(same.result.outputs[2]?.text).not.toContain("등록가 변경");
    settings.asked = "1.00";
    expect((await execute(plan, ctx)).result.outputs[2]?.text).toContain("OFFER_MISMATCH");
    settings.missing = true;
    const missing = await execute(plan, ctx, changed.snapshots);
    expect(missing.snapshots[2]?.unavailable).toBeTrue();
    expect(missing.result.outputs[2]?.text).toContain("마지막 확인");
    expect(await s.db.prepare("SELECT count(*) n FROM market_sales").first()).toEqual({n: 0});
    expect(await s.db.prepare("SELECT count(*) n FROM market_steps").first()).toEqual({n: 0});
});

test("active incidents, missing testnet status and recovery stay separate from notices", async () => {
    using s = fixture();
    const p = createPlan("giwa", "en");
    let prev = (await execute(p, s.ctx)).snapshots;
    expect(s.calls).toHaveLength(3);
    s.settings.noEnglish = true;
    const partial = await execute(p, s.ctx, prev);
    expect(partial.snapshots[0]).toEqual({...prev[0]!, unavailable: true});
    expect(partial.result.outputs[0]?.verdict).toBe("unknown");
    expect(partial.result.outputs[0]?.summary).toBe("Check node requirements");
    expect((await execute(p, s.ctx, partial.snapshots)).result.change).toBe("same");
    s.settings.noEnglish = false;
    const restored = await execute(p, s.ctx, partial.snapshots);
    expect(restored.result.outputs[0]?.text).toContain("available again");
    prev = restored.snapshots;
    for (const label of ["Node Sync Stall on GIWA Sepolia Testnet", "Sequencing Delay on GIWA Sepolia Testnet"]) {
        s.settings.incident = label;
        const degraded = await execute(p, s.ctx, prev);
        expect(degraded.result.change).toBe("changed");
        expect(degraded.result.outputs[1]?.text).toContain(label);
        prev = degraded.snapshots;
    }
    s.settings.badStatus = true;
    const broken = await execute(p, s.ctx, prev);
    expect(broken.result.outputs[1]?.text).toContain("unknown");
    expect(broken.result.outputs[1]?.text).toContain("Sequencing Delay");
    expect((await execute(p, s.ctx, broken.snapshots)).result.change).toBe("same");
    s.settings.incident = "";
    s.settings.badStatus = false;
    expect((await execute(p, s.ctx, broken.snapshots)).result.outputs[1]?.text).toContain("available again");
});

test("scheduled checks notify once per change or outage, keep the last successful price and stop when paused", async () => {
    using s = fixture();
    const {deps} = s.ctx;
    const store = {db: s.db, key: await vault(deps.taskKey)};
    const timeline: string[] = [];
    deps.jobs = {
        send: async (body) => {
            timeline.push(String(body));
        },
    };
    const schedule: Schedule = {cadence: "hourly", day: 0, time: "01:01", zone: "UTC", notify: "changed", push: true};
    await saveWatch(s.db, store.key, owner, defaults("UTC"), null, at);
    const ref = await saveAgent(store, owner, {plan, schedule}, at);
    const tick = async (hour: number) => {
        const time = at + hour * 3600000 + 60000;
        deps.now = time;
        await dispatchTools(deps, time);
        expect(timeline).toEqual(["tools:" + ref.id]);
        const id = timeline.pop()!;
        await Promise.all([consumeTools(deps, id), consumeTools(deps, id)]);
        const {runs} = await listAgents(store, owner, time);
        expect(runs).toHaveLength(hour + 1);
        expect(runs[0]!.failure).toBeNull();
        return runs[0]!;
    };
    expect((await tick(0)).unread).toBeFalse();
    expect((await tick(1)).unread).toBeFalse();
    s.settings.offline = true;
    expect((await tick(2)).unread).toBeTrue();
    expect((await tick(3)).unread).toBeFalse();
    s.settings.offline = false;
    s.settings.listed = s.settings.asked = "2.50";
    const recovery = await tick(4);
    expect(recovery.unread).toBeTrue();
    const text = (await readRun(store, owner, recovery.id, deps.now!)).result?.outputs[2]?.text;
    expect(text).toContain("다시 확인할 수 있어요");
    expect(text).toContain("등록가 변경 · 1.00 → 2.50");
    const inbox = await readInbox(s.db, store.key, owner, deps.now!, Number.MAX_SAFE_INTEGER);
    expect(inbox.messages.map((m) => m.content)).toEqual([
        {kind: "tools", failed: false},
        {kind: "tools", failed: false},
    ]);
    expect(JSON.stringify(s.sqlite.query("SELECT * FROM market_tool_runs").all())).not.toContain("americano");
    await controlAgent(store, owner, ref.id, ref.revision, "pause", deps.now!);
    await dispatchTools(deps, at + 6 * 3600000);
    expect(timeline).toBeEmpty();
    await consumeTools(deps, "tools:" + ref.id);
    expect((await listAgents(store, owner, deps.now!)).runs).toHaveLength(5);
});
