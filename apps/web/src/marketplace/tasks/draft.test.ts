import {expect, test} from "bun:test";
import type {Product} from "../agent";
import {draftFromSearch} from "./draft";

const product: Product = {
    shop: {slug: "market-news", name: "News", kind: "external", items: 2, official: false},
    item: {key: "local", name: "Local news", description: "Reports", price: "1", url: "https://news.example.com/v1"},
};
const second = {...product, item: {...product.item, key: "latest", price: "0.75"}};
const now = new Date(2026, 11, 13, 10, 45);
test("a task draft honours explicit daily times and budgets across the entire schedule", () => {
    const draft = draftFromSearch("매일 오전 9시 15분 뉴스 3회 요약", [product, second], 3_000_000n, now);
    expect(draft).toEqual({every: 1440, runs: 3, products: [product], when: "2026-12-14T09:15", action: "summarize", budget: "3"});
    const afternoon = draftFromSearch("daily at 2:30 pm for 3 times, extract the figures", [product, second], 6_000_000n, now);
    expect(afternoon.products).toHaveLength(2);
    expect(afternoon.when).toBe("2026-12-13T14:30");
    expect(afternoon.action).toBe("extract");
});
test("a draft does not raise the buyer's cap or silently accept excess payments", () => {
    const oversized = draftFromSearch("매일 30회", [product], 2_000_000n, now);
    expect(oversized.runs).toBe(30);
    expect(oversized.budget).toBe("2");
    expect(draftFromSearch("weekly at 1 mUSDC", [product], 1_000_000n, now).when).toBeUndefined();
    expect(draftFromSearch("매시간 1회", [product], 1_000_000n, now).every).toBe(0);
    expect(draftFromSearch("매일 " + "9".repeat(400) + "회", [product], 1_000_000n, now).runs).toBeGreaterThan(24);
});

test("the first weekly slot follows the requested weekday in local time", () => {
    const draft = (text: string) => draftFromSearch(text, [product], 4_000_000n, now);
    expect(draft("매주 월요일 오전 9시에 조사").when).toBe("2026-12-14T09:00");
    expect(draft("every Friday at 2 pm")).toMatchObject({every: 10080, when: "2026-12-18T14:00"});
    expect(draft("every Sunday at 8:30 am").when).toBe("2026-12-20T08:30");
    expect(draft("매주 일요일 오후 3시").when).toBe("2026-12-13T15:00");
});
