import {expect, test} from "bun:test";
import {BaseError, UserRejectedRequestError} from "viem";
import {formatTimestamp, grantState, requestMessage} from "./display";

test("the same grant instant rolls over at midnight in Seoul, with its time zone shown", () => {
    const time = BigInt(Date.UTC(2026, 11, 31, 15, 5) / 1000);
    expect(formatTimestamp(time, "ko")).toMatch(/2027.*1월 1일.*00:05 KST/);
    expect(formatTimestamp(time, "en")).toMatch(/2026.*15:05 UTC/);
    expect(formatTimestamp(0n, "ko")).toBe("—");
    expect(formatTimestamp(8_640_000_000_001n, "en")).toBe("—");
});

test("a declined action and an already pending request explain the next step without provider text", () => {
    const rejected = new BaseError("wrapped", {cause: new UserRejectedRequestError(new Error("unknown"))});
    expect(requestMessage(rejected, "ko", "실패")).toContain("취소");
    expect(requestMessage({code: 4001}, "en", "failed")).toContain("cancelled");
    expect(requestMessage({code: -32002}, "ko", "실패")).toContain("대기 중");
    expect(requestMessage(new BaseError("https://example.org/token"), "ko", "실패")).toBe("실패");
    expect(requestMessage(new Error("Invalid transport https://example.org/token"), "en", "failed")).not.toContain("token");
});

test("a revoked grant stays revoked even after expiry and a future period is never shown as active", () => {
    const status = {revoked: false, expired: false, notYetActive: false, currentPeriod: 1n};
    expect(grantState(status, "ko")).toBe("활성");
    expect(grantState({...status, currentPeriod: 0n}, "ko")).toBe("예정");
    expect(grantState({...status, notYetActive: true}, "en")).toBe("Upcoming");
    expect(grantState({...status, expired: true}, "ko")).toBe("만료");
    expect(grantState({...status, expired: true, revoked: true}, "en")).toBe("Revoked");
});
