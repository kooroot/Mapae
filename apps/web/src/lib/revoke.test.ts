import {describe, expect, test} from "bun:test";
import {createPublicClient, custom, getAddress, type Address} from "viem";
import {LOCALES} from "./i18n";
import {
    DEPLOY_ACCOUNT_COPY,
    awaitRevocationVisible,
    judgeStudioRevokeGate,
    readPayerAccount,
    requestSponsoredRevocation,
    revokeRefusalMessage,
    studioRevokeButtonLabel,
    studioRevokeGateNote,
    type PayerAccount,
} from "./revoke";

const address = (suffix: number): Address =>
    getAddress(`0x${suffix.toString(16).padStart(40, "0")}`);

const OWNER = address(1);
const OTHER = address(2);
const PAYER = address(3);

const ready = {
    endpoint: "https://facilitator.mapae.io",
    revoked: false,
    connected: OWNER,
    connectedChainId: 91_342,
    expectedChainId: 91_342,
    account: {deployed: true, owner: OWNER} satisfies PayerAccount,
    accountError: undefined,
};

/** What a node returns for the two reads `readPayerAccount` makes. */
interface ScriptedNode {
    eth_getCode: () => string;
    eth_call?: () => string;
}

/** `owner()`'s ABI-encoded answer: the address, left-padded to a word. */
const encodedOwner = `0x${"0".repeat(24)}${OWNER.slice(2)}`;

/** Runtime bytecode, as far as `getCode` cares: anything but `0x`. */
const SOME_CODE = "0x6080604052";

/**
 * `readPayerAccount` — the read `RevokeButton` makes — over a real viem client and a
 * `custom` transport, so the value or rejection under test is the one the production read
 * produces, not a hand-built one. Records which methods the node was asked, so a test can
 * assert `owner()` was never called on a codeless account. `retryCount: 0` because viem
 * would otherwise retry a transport failure with backoff.
 */
async function readThrough(
    node: ScriptedNode,
): Promise<{value?: PayerAccount; error?: unknown; asked: string[]}> {
    const asked: string[] = [];
    const client = createPublicClient({
        transport: custom(
            {
                request: async ({method}: {method: string}) => {
                    asked.push(method);
                    const answer = node[method as keyof ScriptedNode];
                    if (!answer) throw new Error(`unexpected ${method}`);
                    return answer();
                },
            },
            {retryCount: 0},
        ),
    });
    try {
        return {value: await readPayerAccount({publicClient: client, account: PAYER}), asked};
    } catch (error) {
        return {error, asked};
    }
}

describe("judgeStudioRevokeGate", () => {
    test("everything in place is ready", () => {
        expect(judgeStudioRevokeGate(ready)).toEqual({kind: "ready", owner: OWNER});
    });

    test("a missing endpoint outranks everything — nothing else is actionable without it", () => {
        expect(
            judgeStudioRevokeGate({...ready, endpoint: undefined, revoked: true}),
        ).toEqual({kind: "no-endpoint"});
    });

    test("already revoked outranks the wallet — there is nothing left to fix", () => {
        expect(
            judgeStudioRevokeGate({...ready, revoked: true, connected: undefined}),
        ).toEqual({kind: "already-revoked"});
    });

    test("disconnected before any wallet comparison", () => {
        expect(judgeStudioRevokeGate({...ready, connected: undefined})).toEqual({
            kind: "disconnected",
        });
    });

    test("wrong chain before wrong wallet — nothing means what it says until the chain matches", () => {
        expect(
            judgeStudioRevokeGate({...ready, connectedChainId: 1, connected: OTHER}),
        ).toEqual({kind: "wrong-chain", connected: 1, expected: 91_342});
    });

    test("a non-owner wallet is named, case-insensitively", () => {
        expect(judgeStudioRevokeGate({...ready, connected: OTHER})).toEqual({
            kind: "wrong-wallet",
            connected: OTHER,
            owner: OWNER,
        });
        expect(
            judgeStudioRevokeGate({
                ...ready,
                connected: OWNER.toLowerCase() as Address,
            }),
        ).toEqual({kind: "ready", owner: OWNER});
    });

    test("an unread account while connected stays gated rather than guessing", () => {
        expect(judgeStudioRevokeGate({...ready, account: undefined})).toEqual({
            kind: "owner-unknown",
        });
    });

    test("a codeless payer is named as not deployed, not left confirming forever", async () => {
        // The regression: `owner()` on an account nobody deployed rejects, the owner never
        // arrives, and the button read "Confirming owner…" until the tab closed. Now the
        // read answers with a verdict, and the gate names it.
        const {value} = await readThrough({eth_getCode: () => "0x"});
        expect(value).toEqual({deployed: false});
        expect(judgeStudioRevokeGate({...ready, account: value})).toEqual({
            kind: "account-missing",
        });
    });

    test("a read that failed is unreadable — never guessed to be a missing account", async () => {
        const rpcDown = await readThrough({
            eth_getCode: () => {
                throw new Error("fetch failed");
            },
        });
        expect(rpcDown.error).toBeDefined();
        expect(
            judgeStudioRevokeGate({...ready, account: undefined, accountError: rpcDown.error}),
        ).toEqual({kind: "owner-unreadable"});
        // The exact failure the old error-class predicate read as "missing": `owner()`
        // returning no data. On an account *with* code that is a read that did not happen.
        const noData = await readThrough({eth_getCode: () => SOME_CODE, eth_call: () => "0x"});
        expect(noData.error).toBeDefined();
        expect(
            judgeStudioRevokeGate({...ready, account: undefined, accountError: noData.error}),
        ).toEqual({kind: "owner-unreadable"});
    });

    test("the read failure and the missing account both rank after the chain check", () => {
        expect(
            judgeStudioRevokeGate({
                ...ready,
                account: undefined,
                accountError: new Error("fetch failed"),
                connectedChainId: 1,
            }),
        ).toEqual({kind: "wrong-chain", connected: 1, expected: 91_342});
        expect(
            judgeStudioRevokeGate({...ready, account: {deployed: false}, connectedChainId: 1}),
        ).toEqual({kind: "wrong-chain", connected: 1, expected: 91_342});
    });

    test("a known account outranks a later failed re-read — code, once there, stays", () => {
        expect(judgeStudioRevokeGate({...ready, accountError: new Error("fetch failed")})).toEqual(
            {kind: "ready", owner: OWNER},
        );
    });

    test("there is no deposit gate — the sponsor covers the shortfall", () => {
        // The console's local gate refuses on `shortfall > 0n`. Here that state is the
        // normal one: the payer holds no ETH by design and the endpoint deposits at
        // revoke time. A gate keyed on the deposit would block the exact flow this
        // feature exists to provide, so the judge does not even accept the field.
        const input = {...ready, shortfall: 1n} as Record<string, unknown>;
        expect(judgeStudioRevokeGate(input as Parameters<typeof judgeStudioRevokeGate>[0])).toEqual(
            {kind: "ready", owner: OWNER},
        );
    });
});

describe("studioRevokeButtonLabel", () => {
    test("each gate has its own sentence — English is the default", () => {
        expect(studioRevokeButtonLabel({kind: "no-endpoint"})).toBe(
            "Revocation endpoint not configured",
        );
        expect(studioRevokeButtonLabel({kind: "already-revoked"})).toBe("Already revoked");
        expect(studioRevokeButtonLabel({kind: "disconnected"})).toBe(
            "Connect the owner wallet",
        );
        expect(
            studioRevokeButtonLabel({kind: "wrong-chain", connected: 1, expected: 91_342}),
        ).toBe("Wallet on a different network");
        expect(
            studioRevokeButtonLabel({kind: "wrong-wallet", connected: OTHER, owner: OWNER}),
        ).toBe("A different wallet is connected");
        expect(studioRevokeButtonLabel({kind: "account-missing"})).toBe(
            "Payer account not deployed yet",
        );
        expect(studioRevokeButtonLabel({kind: "owner-unreadable"})).toBe(
            "Owner could not be read",
        );
        expect(studioRevokeButtonLabel({kind: "owner-unknown"})).toBe("Confirming owner…");
        expect(studioRevokeButtonLabel({kind: "ready", owner: OWNER})).toBe(
            "Sign to revoke this permission",
        );
    });

    test("the Korean toggle keeps each gate's original sentence", () => {
        expect(studioRevokeButtonLabel({kind: "no-endpoint"}, "ko")).toBe(
            "회수 엔드포인트 미설정",
        );
        expect(studioRevokeButtonLabel({kind: "already-revoked"}, "ko")).toBe("이미 회수됨");
        expect(studioRevokeButtonLabel({kind: "disconnected"}, "ko")).toBe("소유자 지갑 연결");
        expect(
            studioRevokeButtonLabel({kind: "wrong-chain", connected: 1, expected: 91_342}, "ko"),
        ).toBe("지갑 네트워크가 다름");
        expect(
            studioRevokeButtonLabel({kind: "wrong-wallet", connected: OTHER, owner: OWNER}, "ko"),
        ).toBe("다른 지갑이 연결됨");
        expect(studioRevokeButtonLabel({kind: "account-missing"}, "ko")).toBe("지불 계정 미배포");
        expect(studioRevokeButtonLabel({kind: "owner-unreadable"}, "ko")).toBe(
            "소유자를 읽지 못했습니다",
        );
        expect(studioRevokeButtonLabel({kind: "owner-unknown"}, "ko")).toBe("소유자 확인 중…");
        expect(studioRevokeButtonLabel({kind: "ready", owner: OWNER}, "ko")).toBe(
            "권한 회수 서명",
        );
    });
});

describe("studioRevokeGateNote", () => {
    const withDeploy = {deployOffered: true};
    const withoutDeploy = {deployOffered: false};
    const missing = {kind: "account-missing"} as const;

    test("a missing payer states what revocation needs and who can deploy the account", () => {
        // Not "wait until it exists": the agent holds the signed root, the public
        // `/bootstrap` deploys for any signed root, so the holder can make the grant live
        // whenever they like — and the owner has no kill switch until then.
        for (const page of [withDeploy, withoutDeploy]) {
            const en = studioRevokeGateNote(missing, "en", page);
            expect(en).toContain("Revocation needs the account to exist");
            expect(en).toContain("anyone holding this permission can have it deployed at any time");
            const ko = studioRevokeGateNote(missing, "ko", page);
            expect(ko).toContain("회수는 계정이 있어야 할 수 있고");
            expect(ko).toContain("누구든 언제라도 계정을 배포시킬 수 있습니다");
        }
    });

    test("with a sponsor, the note names the deploy button beside it", () => {
        const en = studioRevokeGateNote(missing, "en", withDeploy);
        expect(en).toContain(`press ‘${DEPLOY_ACCOUNT_COPY.en.action}’`);
        expect(en).toContain("press ‘Deploy payer account’ — the gas is sponsored — then revoke it here.");
        const ko = studioRevokeGateNote(missing, "ko", withDeploy);
        expect(ko).toContain(`‘${DEPLOY_ACCOUNT_COPY.ko.action}’를 누르세요`);
        expect(ko).toContain("‘지불 계정 배포’를 누르세요. 가스는 스폰서가 내고");
    });

    test("without a sponsor, the note promises no button the page does not show", () => {
        for (const locale of LOCALES) {
            expect(studioRevokeGateNote(missing, locale, withoutDeploy)).not.toContain(DEPLOY_ACCOUNT_COPY[locale].action);
        }
        expect(studioRevokeGateNote(missing, "en", withoutDeploy)).toContain(
            "Revoke it here as soon as the account exists.",
        );
        expect(studioRevokeGateNote(missing, "ko", withoutDeploy)).toContain(
            "계정이 생기는 대로 여기서 회수해 주세요.",
        );
    });

    test("a failed read says so and how to retry, and names no cause", () => {
        // The read fails for reasons on either end; "check the network connection" sent a
        // person with a fine connection to the wrong place.
        expect(studioRevokeGateNote({kind: "owner-unreadable"}, "en", withDeploy)).toBe(
            "The payer account's owner could not be read. Reload the page to try again.",
        );
        expect(studioRevokeGateNote({kind: "owner-unreadable"}, "ko", withDeploy)).toBe(
            "지불 계정의 소유자를 읽지 못했습니다. 페이지를 새로고침해 다시 시도해 주세요.",
        );
    });

    test("the other gates keep their notes, and the silent ones stay silent", () => {
        const chainNote = studioRevokeGateNote(
            {kind: "wrong-chain", connected: 1, expected: 91_342},
            "en",
            withDeploy,
        );
        expect(chainNote).toContain("chain 91342");
        expect(chainNote).toContain("chain 1");
        const walletNote = studioRevokeGateNote(
            {kind: "wrong-wallet", connected: OTHER, owner: OWNER},
            "ko",
            withDeploy,
        );
        expect(walletNote).toContain("0x0000…0001");
        expect(walletNote).toContain("0x0000…0002");
        expect(studioRevokeGateNote({kind: "ready", owner: OWNER}, "en", withDeploy)).toContain(
            "sponsored",
        );
        for (const gate of [
            {kind: "no-endpoint"},
            {kind: "already-revoked"},
            {kind: "disconnected"},
            {kind: "owner-unknown"},
        ] as const) {
            expect(studioRevokeGateNote(gate, "en", withDeploy)).toBeUndefined();
        }
    });
});

describe("readPayerAccount", () => {
    test("empty code is 'not deployed', and owner() is never asked", async () => {
        // The one fact "not deployed" is decided from. Asking `owner()` anyway would get
        // `0x` back and a decode error with it — an error the gate must not have to read.
        const {value, asked} = await readThrough({eth_getCode: () => "0x"});
        expect(value).toEqual({deployed: false});
        expect(asked).toEqual(["eth_getCode"]);
    });

    test("code present reads the owner, checksummed", async () => {
        const {value, asked} = await readThrough({
            eth_getCode: () => SOME_CODE,
            eth_call: () => encodedOwner,
        });
        expect(value).toEqual({deployed: true, owner: OWNER});
        expect(asked).toEqual(["eth_getCode", "eth_call"]);
    });

    test("an owner() that returns no data on a coded account rejects — it is not a missing account", async () => {
        const {value, error} = await readThrough({
            eth_getCode: () => SOME_CODE,
            eth_call: () => "0x",
        });
        expect(value).toBeUndefined();
        expect(error).toBeInstanceOf(Error);
    });

    test("a transport failure on either read rejects", async () => {
        const down = () => {
            throw new Error("fetch failed");
        };
        expect((await readThrough({eth_getCode: down})).error).toBeInstanceOf(Error);
        expect(
            (await readThrough({eth_getCode: () => SOME_CODE, eth_call: down})).error,
        ).toBeInstanceOf(Error);
    });
});

describe("revokeRefusalMessage", () => {
    test("maps every server refusal to a sentence nobody has to debug", () => {
        expect(revokeRefusalMessage("already_revoked")).toContain("already revoked");
        expect(revokeRefusalMessage("rate_limited")).toContain("Try again");
        expect(revokeRefusalMessage("invalid_account_signature")).toContain("owner");
        expect(revokeRefusalMessage("stale_nonce")).toContain("fresh");
        expect(revokeRefusalMessage("budget_exhausted")).toContain("Try again");
        expect(revokeRefusalMessage("sponsor_unfunded")).toContain("Try again");
        expect(revokeRefusalMessage("sender_busy")).toContain("in progress");
        expect(revokeRefusalMessage("fee_below_basefee")).toContain("fees");
        expect(revokeRefusalMessage("base_fee_unreadable")).toContain("Try again");
        expect(revokeRefusalMessage("invalid_submission")).toContain("permission");
        // Neither says to try again shortly: the first names its hour, and no retry helps the second.
        // Nor that the permission is active: the service checks that it is not revoked, and an
        // expired one is not revoked either.
        expect(revokeRefusalMessage("sender_cooldown")).toContain("up to one hour");
        expect(revokeRefusalMessage("sender_cooldown")).toContain("has not been revoked");
        expect(revokeRefusalMessage("unsupported_account")).toContain("has not been revoked");
    });

    test("an unknown or missing reason maps to the generic sentence, never to raw server text", () => {
        // The body is a closed enum by design; mapping (rather than rendering) it means a
        // new server-side reason can never become UI text nobody wrote.
        expect(revokeRefusalMessage("brand_new_reason")).toBe(
            "The revocation could not be completed.",
        );
        expect(revokeRefusalMessage(undefined)).toBe("The revocation could not be completed.");
    });

    test("the Korean toggle maps the same refusals", () => {
        expect(revokeRefusalMessage("already_revoked", "ko")).toContain("이미 회수");
        expect(revokeRefusalMessage("rate_limited", "ko")).toContain("잠시 후");
        expect(revokeRefusalMessage("invalid_account_signature", "ko")).toContain("소유자");
        expect(revokeRefusalMessage("stale_nonce", "ko")).toContain("새로 서명");
        expect(revokeRefusalMessage("budget_exhausted", "ko")).toContain("잠시 후");
        expect(revokeRefusalMessage("sponsor_unfunded", "ko")).toContain("잠시 후");
        expect(revokeRefusalMessage("sender_busy", "ko")).toContain("처리 중");
        expect(revokeRefusalMessage("fee_below_basefee", "ko")).toContain("수수료");
        expect(revokeRefusalMessage("base_fee_unreadable", "ko")).toContain("잠시 후");
        expect(revokeRefusalMessage("invalid_submission", "ko")).toContain("권한");
        expect(revokeRefusalMessage("sender_cooldown", "ko")).toContain("최대 1시간");
        expect(revokeRefusalMessage("sender_cooldown", "ko")).toContain("아직 회수되지 않았습니다");
        expect(revokeRefusalMessage("unsupported_account", "ko")).toContain("아직 회수되지 않았습니다");
        expect(revokeRefusalMessage("brand_new_reason", "ko")).toBe("회수를 완료하지 못했습니다.");
        expect(revokeRefusalMessage(undefined, "ko")).toBe("회수를 완료하지 못했습니다.");
    });
});

describe("awaitRevocationVisible", () => {
    test("a successful submission survives replica lag and a read-only retry without another POST", async () => {
        const original = globalThis.fetch;
        const transaction = `0x${"ab".repeat(32)}`;
        let posts = 0;
        globalThis.fetch = Object.assign(async () => {
            posts++;
            return Response.json({success: true, transaction});
        }, {preconnect: original.preconnect});
        try {
            const receipt = await requestSponsoredRevocation({
                endpoint: "https://sponsor.test", permissionContext: "0x00",
                packed: {sender: PAYER, nonce: 0n, initCode: "0x", callData: "0x", accountGasLimits: "0x",
                    preVerificationGas: 0n, gasFees: "0x", paymasterAndData: "0x", signature: "0x"},
            });
            let reads = 0;
            const read = async () => ++reads >= 3;
            expect(await awaitRevocationVisible({read, attempts: 2, intervalMs: 0})).toBe(false);
            expect(receipt.transaction).toBe(transaction);
            expect(await awaitRevocationVisible({read, attempts: 1})).toBe(true);
            expect(posts).toBe(1);
        } finally {
            globalThis.fetch = original;
        }
    });

    test("a flip on the first read returns immediately, without sleeping", async () => {
        const sleeps: number[] = [];
        const result = await awaitRevocationVisible({
            read: async () => true,
            sleep: async (ms) => void sleeps.push(ms),
        });
        expect(result).toBe(true);
        expect(sleeps).toEqual([]);
    });

    test("polls until the chain shows the flip, sleeping the interval between reads", async () => {
        const sleeps: number[] = [];
        let reads = 0;
        const result = await awaitRevocationVisible({
            read: async () => ++reads >= 3,
            intervalMs: 250,
            sleep: async (ms) => void sleeps.push(ms),
        });
        expect(result).toBe(true);
        expect(reads).toBe(3);
        expect(sleeps).toEqual([250, 250]);
    });

    test("gives up after the attempt budget and says so", async () => {
        let reads = 0;
        const result = await awaitRevocationVisible({
            read: async () => (reads++, false),
            attempts: 4,
            sleep: async () => {},
        });
        expect(result).toBe(false);
        expect(reads).toBe(4);
    });

    test("a read that throws counts as not-yet-visible instead of ending the wait", async () => {
        // The whole point is to outlast a lagging or flaky replica — a transient RPC
        // error is exactly the situation the poll exists for.
        let reads = 0;
        const result = await awaitRevocationVisible({
            read: async () => {
                reads += 1;
                if (reads < 3) throw new Error("replica not caught up");
                return true;
            },
            sleep: async () => {},
        });
        expect(result).toBe(true);
        expect(reads).toBe(3);
    });
});

