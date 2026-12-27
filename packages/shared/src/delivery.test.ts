import {expect, test} from "bun:test";
import {inspectPayload, parseOutputPaths, outputTerms, encodeTerms, decodeTerms} from "./delivery";

test("seller output contracts are bounded, unique, own JSON paths", () => {
    expect(parseOutputPaths(["weather.city.name", "hourly.rain-mm"])).toEqual(["weather.city.name", "hourly.rain-mm"]);
    for (const bad of [
        null,
        4,
        ["foo", "foo"],
        ["constructor"],
        ["report.__proto__"],
        ["a.b.c.d.e"],
        ["x..y"],
        ["item[0]"],
        ["a".repeat(81)],
        ["a", "b", "c", "d", "e", "f", "g"],
    ])
        expect(parseOutputPaths(bad)).toBeNull();
    expect(inspectPayload({text: '{"data":{"ok":true}}'}, ["data.toString"])).toBe("fields");
});

test("presence accepts zero and false but not blanks, empty nested values, errors or cut bodies", () => {
    const inspect = (data: unknown) => inspectPayload({text: JSON.stringify(data)}, ["r.value"]);
    for (const value of [false, 0, "0", {x: false}, [0]]) expect(inspect({r: {value}})).toBe("complete");
    for (const value of [null, " \n", " \u200b", [], {}, [{}], {v: [" ", null]}]) expect(inspect({r: {value}, extra: 1})).toBe("fields");
    for (const v of [{success: false}, {error: {message: "no data"}}, {errors: ["no"]}, {status: "FAILED"}, {status: 504}])
        expect(inspect({...v, r: {value: 1}})).toBe("error");
    expect(inspectPayload({text: "some text"})).toBe("review");
    expect(inspectPayload({text: "some text"}, ["required"])).toBe("invalid");
    expect(inspectPayload({text: "valid prefix", truncated: true})).toBe("partial");
    expect(inspectPayload({text: '{"error":null,"ok":true,"r":false}'}, ["r"])).toBe("complete");
});

test("report time is pinned to the settlement block, including timezone offsets and both inclusive boundaries", () => {
    const terms = {required: ["r.time"], timing: {field: "r.time", minutes: 15}};
    const text = encodeTerms({...terms});
    expect(decodeTerms(text)).toEqual(terms);
    expect(() => decodeTerms("{}")).toThrow();
    for (const timing of [
        null,
        {},
        {field: "r.city", minutes: 15},
        ...[0, -1, 1.1, 129601, "1"].map((minutes) => ({field: "r.time", minutes})),
    ])
        expect(outputTerms({...terms, timing})).toBeNull();
    const inspect = (time: unknown, at: number | null = Date.parse("2026-12-25T00:00:00Z")) =>
        inspectPayload({text: JSON.stringify({r: {time}})}, terms.required, terms.timing, at);
    for (const time of ["2026-12-25T09:00:00+09:00", "2026-12-25T00:15:00.000Z", "2026-12-24T23:45:00Z"])
        expect(inspect(time)).toBe("complete");
    for (const time of [
        "2026-12-25T00:00:00",
        "2026-12-25",
        "2026-12-25T00:15:00.001Z",
        "2026-12-24T23:44:59Z",
        "2026-02-29T10:00:00Z",
        "2026-12-24T24:00:00Z",
        "2026-99-21T00:00:00Z",
        1,
    ])
        expect(inspect(time)).toBe("time");
    expect(inspect("2026-12-25T00:00:00Z", null)).toBe("untimed");
});
