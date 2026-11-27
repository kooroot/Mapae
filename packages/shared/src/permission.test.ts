import {expect, test} from "bun:test";
import {keccak256} from "viem";
import {permissionId} from "./permission.js";

test("permissionId is # plus the first 8 hex chars of keccak256, uppercased", () => {
    const context = `0x${"ab".repeat(64)}` as const;
    const id = permissionId(context);
    expect(id).toMatch(/^#[0-9A-F]{8}$/);
    expect(id).toBe(`#${keccak256(context).slice(2, 10).toUpperCase()}`);
    // 고정 입력에 고정 출력 — Studio와 MCP 서버가 같은 문자열을 내는지는 이 값으로 맞춘다.
    expect(permissionId("0x")).toBe("#C5D24601");
});

test("hex case of the context does not change the id", () => {
    expect(permissionId("0xABCDEF")).toBe(permissionId("0xabcdef"));
});
