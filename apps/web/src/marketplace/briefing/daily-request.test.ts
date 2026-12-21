import {expect, test} from "bun:test";
import {dailyRequest} from "./daily-request";
import {addCoins, briefingView, defaults, symbols, watchCoin} from "./watch";

test("the daily shortcut returns just symbols and a local clock, including noon, midnight and explicit time zones", () => {
    expect(dailyRequest("매일 오전 8시에 BTC, ETH 브리핑")).toEqual({coins: ["BTC", "ETH"], time: "08:00"});
    expect(dailyRequest("매일 한국 시간 오후 8시 30분에 SOL 브리핑")).toEqual({coins: ["SOL"], time: "20:30", zone: "Asia/Seoul"});
    expect(dailyRequest("매일 밤 12시 반 이더리움 보고서")).toEqual({coins: ["ETH"], time: "00:30"});
    expect(dailyRequest("Daily SOL briefing at 8:30 pm KST")).toEqual({coins: ["SOL"], time: "20:30", zone: "Asia/Seoul"});
    expect(dailyRequest("every day BTC digest at 12pm UTC")).toEqual({coins: ["BTC"], time: "12:00", zone: "UTC"});
    expect(dailyRequest("오늘의 GIWA 브리핑")).toEqual({coins: []});
    expect(dailyRequest("매일 08:30 BTC/ETH 브리핑")).toEqual({coins: ["BTC", "ETH"], time: "08:30"});
    expect(dailyRequest("Morning crypto digest")).toEqual({coins: []});
    expect(dailyRequest("매일 BTC, PEPE 브리핑")).toEqual({coins: ["BTC"], checkCoins: true});
});

test("durations, multiple clocks, invalid dates and unsupported zones need explicit input", () => {
    for (const clock of [
        "25:10",
        "11:60",
        "오후 13시",
        "매 1시간",
        "12분",
        "8:25 또는 9:00",
        "오전 0시",
        "오전 9시 88분",
        "9:00 pm UTC +03",
        "7am EST",
        "18:00 KST UTC",
        "오후 9:00 am",
        "20:350",
        "8am Australia/Sydney",
    ]) {
        const request = dailyRequest("매일 ETH 브리핑 " + clock);
        expect([clock, request?.checkTime, request?.time]).toEqual([clock, true, undefined]);
    }
});

test("purchases, negatives, private tasks and unrelated requests bypass the daily shortcut", () => {
    for (const input of [
        "매일 오전 9시에 BTC 결제 브리핑",
        "매일 브리핑 끄기",
        "매일 브리핑 취소해",
        "매일 브리핑 보내지 말고 번역",
        "ETH 실시간 가격",
        "내 GIWA 지갑 매일 보고서",
        "buy a daily report",
        "don't send the daily briefing",
        "stop the morning briefing",
        "daily stock report",
        "sell SOL daily briefing",
        "daily briefing 0xabcdef0123456789",
    ])
        expect(dailyRequest(input)).toBeUndefined();
});

test("adding a ticker is explicit, supports removal when full and never rewrites price preferences", () => {
    const watch = {...defaults("Asia/Seoul"), period: "close" as const, alerts: true, threshold: 2.5};
    expect(addCoins(watch, ["BTC", "SOL"])).toEqual({...watch, coins: ["BTC", "ETH", "SOL"]});
    expect(addCoins(watch, ["LTC"])).toBeNull();
    expect(addCoins(watch, symbols.slice(0, 9))).toBeNull();
    expect(watch.coins).toEqual(["BTC", "ETH"]);
    expect(briefingView("#briefing/daily")).toBe("daily");
    expect(briefingView("#briefing/watch/SOL")).toBe("watch");
    expect(watchCoin("#briefing/watch/SOL")).toBe("SOL");
    for (const hash of ["#briefing/watch/sol", "#briefing/watch/SOL/ETH", "#briefing/watch/SOL?foo", "#briefing/watch/NOPE"]) {
        expect(briefingView(hash)).toBeUndefined();
        expect(watchCoin(hash)).toBeUndefined();
    }
});
