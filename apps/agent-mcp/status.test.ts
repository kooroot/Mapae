import {afterAll, beforeAll, describe, expect, test} from "bun:test";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {InMemoryTransport} from "@modelcontextprotocol/sdk/inMemory.js";
import type {AgentPermission, DelegatedAgentRuntime, DelegationStatus} from "@mapae/delegation";
import {MOCK_USDC, permissionId} from "@mapae/shared";
import {getAddress, type Hex} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {describePermission} from "./permission-status.js";
import {createAgentServer} from "./server.js";

/**
 * Claude Desktop 사용자는 `mapae_status`의 `summary` 한 줄과 `permission`의 `id`로 지금
 * 설정된 권한이 Studio의 어느 카드인지 알아본다. 이 케이스들은 그 문장과, 체인 읽기가
 * 실패해도 정적인 칸은 남는다는 약속을 고정한다.
 */
const PRIVATE_KEY = `0x${"11".repeat(32)}` as Hex;
const AGENT = privateKeyToAccount(PRIVATE_KEY).address;
const PERMISSION_CONTEXT = `0x${"ab".repeat(64)}` as Hex;
const ID = permissionId(PERMISSION_CONTEXT);
const VENDOR = getAddress("0x2000000000000000000000000000000000000001");
const MANAGER = getAddress("0x4000000000000000000000000000000000000001");

/** 2026-11-28 00:00 UTC (= 09:00 KST), 2026-12-05 03:00 UTC (= 12:00 KST). */
const STARTS = BigInt(Date.UTC(2026, 10, 28) / 1000);
const EXPIRES = BigInt(Date.UTC(2026, 11, 5, 3) / 1000);

const terms: AgentPermission["terms"] = {
    limit: {token: MOCK_USDC.address, periodAmount: 1_000_000n, periodDuration: 86_400n, startDate: STARTS},
    validity: {notBefore: STARTS, notAfter: EXPIRES},
};

function status(patch: Partial<DelegationStatus> = {}): DelegationStatus {
    return {
        delegationHash: `0x${"00".repeat(32)}`,
        delegator: VENDOR,
        delegate: AGENT,
        remaining: 400_000n,
        revoked: false,
        expired: false,
        notYetActive: false,
        ...patch,
    };
}

/** What the live read answers; set per case. */
let readStatus: () => Promise<DelegationStatus[]> = async () => [status()];

const runtime = {
    account: privateKeyToAccount(PRIVATE_KEY),
    permission: {id: ID, terms, readStatus: () => readStatus()},
    spendPolicy: {},
    delegationManager: MANAGER,
    trustedFacilitators: [],
    sellerUrl: new URL("http://127.0.0.1:3001"),
    facilitatorUrl: new URL("http://127.0.0.1:3002"),
} as unknown as DelegatedAgentRuntime;

let client: Client;

beforeAll(async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createAgentServer(async () => runtime).connect(serverSide);
    client = new Client({name: "mapae-status", version: "0.0.0"});
    await client.connect(clientSide);
});

afterAll(async () => {
    await client?.close();
});

async function callStatus() {
    const result = await client.callTool({name: "mapae_status", arguments: {}});
    const raw = (result.content as {type: string; text: string}[])[0]!.text;
    expect(raw).not.toContain(PRIVATE_KEY.slice(2));
    expect(raw).not.toContain(PERMISSION_CONTEXT.slice(2));
    return {isError: result.isError === true, body: JSON.parse(raw) as Record<string, any>};
}

describe("mapae_status", () => {
    test("names the permission, its limit, window, recipient, live remaining and state", async () => {
        readStatus = async () => [status()];
        const {isError, body} = await callStatus();
        expect(isError).toBe(false);
        expect(body.ok).toBe(true);
        expect(body.summary).toBe(`권한 ${ID} · 하루 1 mUSDC · 남은 한도 0.4 mUSDC · 12월 5일 만료`);
        expect(body.permission).toEqual({
            id: ID,
            agent: AGENT,
            limit: "1 mUSDC / 1일",
            periodSeconds: 86_400,
            startsAt: {iso: "2026-11-28T00:00:00.000Z", kst: "2026년 11월 28일 09:00 KST"},
            expiresAt: {iso: "2026-12-05T03:00:00.000Z", kst: "2026년 12월 5일 12:00 KST"},
            recipient: "모든 수취인",
            remainingThisPeriod: "0.4 mUSDC",
            state: "active",
        });
        expect(ID).toMatch(/^#[0-9A-F]{8}$/);
    });

    test("a failed live read still reports the configured permission, with remaining null and the reason", async () => {
        readStatus = async () => {
            throw new Error("HTTP request failed. URL: https://rpc.example/secret-key-path");
        };
        const {isError, body} = await callStatus();
        expect(isError).toBe(false);
        expect(body.ok).toBe(true);
        expect(body.permission.id).toBe(ID);
        expect(body.permission.limit).toBe("1 mUSDC / 1일");
        expect(body.permission.remainingThisPeriod).toBeNull();
        expect(body.permission.state).toBeNull();
        expect(body.permission.liveReadError).toContain("HTTP request failed");
        // 이유는 redact된 채로 나간다 — 경로에 키를 든 RPC URL이 결과로 새지 않는다.
        expect(body.permission.liveReadError).not.toContain("secret-key-path");
        expect(body.summary).toBe(`권한 ${ID} · 하루 1 mUSDC · 남은 한도 확인 실패 · 12월 5일 만료`);
    });
});

describe("describePermission", () => {
    test("a lifetime total tighter than the period is what remains", () => {
        const {permission} = describePermission(AGENT, {id: ID, terms}, {
            statuses: [status({remaining: 1_000_000n, lifetimeRemaining: 0n})],
        });
        expect(permission.remainingThisPeriod).toBe("0 mUSDC");
    });

    test("revoked wins over expired, and expiry reads as past", () => {
        const revoked = describePermission(AGENT, {id: ID, terms}, {
            statuses: [status({revoked: true, expired: true})],
        });
        expect(revoked.permission.state).toBe("revoked");
        expect(revoked.summary.endsWith("철회됨")).toBe(true);
        const expired = describePermission(AGENT, {id: ID, terms}, {statuses: [status({expired: true})]});
        expect(expired.permission.state).toBe("expired");
        expect(expired.summary.endsWith("12월 5일 만료됨")).toBe(true);
        const early = describePermission(AGENT, {id: ID, terms}, {statuses: [status({notYetActive: true})]});
        expect(early.permission.state).toBe("not_started");
        expect(early.summary.endsWith("11월 28일부터 사용 가능")).toBe(true);
    });

    test("a pinned recipient and a minute period read as such", () => {
        const {permission, summary} = describePermission(AGENT, {
            id: ID,
            terms: {...terms, limit: {...terms.limit!, periodAmount: 3_000_000n, periodDuration: 60n}, recipient: VENDOR},
        }, {statuses: [status()]});
        expect(permission.recipient).toBe(VENDOR);
        expect(permission.limit).toBe("3 mUSDC / 1분");
        expect(summary).toBe(`권한 ${ID} · 1분에 3 mUSDC · 수취인 0x2000…0001 · 남은 한도 0.4 mUSDC · 12월 5일 만료`);
    });

    test("a permission without caveats says so rather than inventing a limit", () => {
        const {permission, summary} = describePermission(AGENT, {id: ID, terms: {}}, {statuses: [status({remaining: undefined})]});
        expect(permission.limit).toBeNull();
        expect(permission.periodSeconds).toBeNull();
        expect(permission.startsAt).toBeNull();
        expect(permission.expiresAt).toBeNull();
        expect(permission.remainingThisPeriod).toBeNull();
        expect(summary).toBe(`권한 ${ID} · 기간 한도 없음 · 만료 없음`);
    });
});
