import {describe, expect, test} from "bun:test";
import {
    bootstrapReplyField,
    judgeBootstrapOutcome,
    judgeSpendable,
    postBootstrap,
    signedSessionGrant,
    validateGrantDraft,
    type GrantDraft,
} from "./grant";

/**
 * `DelegationManager.ANY_DELEGATE` — the framework sentinel that makes a delegation
 * redeemable by anyone. Legitimate in a *leaf*, where a single `RedeemerEnforcer` binds
 * it; catastrophic in a *root*, where it would hand the whole period cap to any caller.
 */
const ANY_DELEGATE = "0x0000000000000000000000000000000000000a11";

const ADDRESS = "0x0229346e91a07EA24A54704F094D293E43E9d302";
const base: GrantDraft = {
    agentName: "Invoice agent",
    delegate: ADDRESS,
    amount: "25.5",
    total: "",
    periodSeconds: "86400",
    expirySeconds: "2592000",
    recipientMode: "any",
    recipient: "",
};

describe("grant draft", () => {
    test("turns human limits into a period policy input", () => {
        const result = validateGrantDraft(base);
        expect(result.kind).toBe("ok");
        if (result.kind !== "ok") return;
        expect(result.value.periodAmount).toBe(25_500_000n);
        expect(result.value.delegate).toBe(ADDRESS);
        expect(result.value.recipient).toBeUndefined();
    });

    test("accepts a binding lifetime cap and rejects one that contradicts or duplicates the period limit", () => {
        expect(validateGrantDraft({...base, total: "100"})).toMatchObject({value: {lifetimeTotalAmount: 100_000_000n}});
        for (const total of ["0", "-1", "0.0000001", "25", "765", "800", "1e3"]) {
            expect(validateGrantDraft({...base, total})).toMatchObject({kind: "invalid", field: "total"});
        }
        expect(validateGrantDraft({...base, total: "25.5", expirySeconds: "86400"})).toMatchObject({kind: "invalid", field: "total"});
    });

    test("requires a fixed recipient when that boundary is selected", () => {
        const result = validateGrantDraft({...base, recipientMode: "fixed"});
        expect(result).toEqual({
            kind: "invalid",
            field: "recipient",
            reason: "Check the allowed recipient's 0x address.",
        });
    });

    test("rejects a permission that expires before its first period completes", () => {
        const result = validateGrantDraft({
            ...base,
            periodSeconds: "604800",
            expirySeconds: "86400",
        });
        expect(result.kind).toBe("invalid");
        if (result.kind === "invalid") expect(result.field).toBe("expirySeconds");
    });

    test("rejects zero and excess token precision", () => {
        expect(validateGrantDraft({...base, amount: "0"}).kind).toBe("invalid");
        expect(validateGrantDraft({...base, amount: "1.0000001"}).kind).toBe("invalid");
    });

    test("rejects zero addresses at both authority boundaries", () => {
        const zero = "0x0000000000000000000000000000000000000000";
        expect(validateGrantDraft({...base, delegate: zero}).kind).toBe("invalid");
        expect(
            validateGrantDraft({
                ...base,
                recipientMode: "fixed",
                recipient: zero,
            }).kind,
        ).toBe("invalid");
    });
});

describe("locale toggle", () => {
    // English is the base: no locale argument means English sentences (pinned above).
    // These three pin the Korean side of the same reasons.
    test("ko: missing agent name", () => {
        const result = validateGrantDraft({...base, agentName: "  "}, "ko");
        expect(result).toEqual({
            kind: "invalid",
            field: "agentName",
            reason: "에이전트 이름을 입력해 주세요.",
        });
    });

    test("ko: missing fixed recipient", () => {
        const result = validateGrantDraft({...base, recipientMode: "fixed"}, "ko");
        expect(result).toEqual({
            kind: "invalid",
            field: "recipient",
            reason: "허용할 수취인의 0x 주소를 확인해 주세요.",
        });
    });

    test("ko: zero amount", () => {
        const result = validateGrantDraft({...base, amount: "0"}, "ko");
        expect(result).toEqual({
            kind: "invalid",
            field: "amount",
            reason: "금액은 0보다 커야 합니다.",
        });
    });

    test("an explicit en argument matches the default", () => {
        expect(validateGrantDraft({...base, amount: "0"}, "en")).toEqual(
            validateGrantDraft({...base, amount: "0"}),
        );
    });
});

describe("ANY_DELEGATE in the root form", () => {
    test("is refused as a delegate", () => {
        const result = validateGrantDraft({...base, delegate: ANY_DELEGATE});
        expect(result.kind).toBe("invalid");
        if (result.kind !== "invalid") return;
        expect(result.field).toBe("delegate");
    });

    test("is refused in mixed case too — the check is not a string compare", () => {
        const result = validateGrantDraft({
            ...base,
            delegate: "0x0000000000000000000000000000000000000A11",
        });
        expect(result.kind).toBe("invalid");
    });

    test("is refused as a recipient", () => {
        const result = validateGrantDraft({
            ...base,
            recipientMode: "fixed",
            recipient: ANY_DELEGATE,
        });
        expect(result.kind).toBe("invalid");
        if (result.kind !== "invalid") return;
        expect(result.field).toBe("recipient");
    });
});

describe("judgeSpendable", () => {
    test("the cap is the limit when the account holds more than it", () => {
        const result = judgeSpendable({available: 3_000_000n, balance: 10_000_000n, halted: false});
        expect(result).toEqual({spendable: 3_000_000n, limitedBy: "cap"});
    });

    test("the balance is the limit when it sits below the cap", () => {
        const result = judgeSpendable({available: 3_000_000n, balance: 1_000_000n, halted: false});
        expect(result).toEqual({spendable: 1_000_000n, limitedBy: "balance"});
    });

    test("an empty account can spend nothing, whatever the cap says", () => {
        // The bug this exists to stop: a freshly bootstrapped account shows the full
        // period cap as "available" while holding zero tokens, so the first payment
        // fails in the token transfer rather than at the enforcer, and the user is told
        // "settlement failed" instead of "you have no balance".
        const result = judgeSpendable({available: 3_000_000n, balance: 0n, halted: false});
        expect(result).toEqual({spendable: 0n, limitedBy: "balance"});
    });

    test("equal cap and balance is reported as cap-limited", () => {
        const result = judgeSpendable({available: 5n, balance: 5n, halted: false});
        expect(result.limitedBy).toBe("cap");
    });

    test("an unread balance is not treated as zero", () => {
        // A read we could not make is a question we cannot answer, not an answer of zero.
        const result = judgeSpendable({available: 3_000_000n, balance: undefined, halted: false});
        expect(result).toEqual({spendable: 3_000_000n, limitedBy: "unknown"});
    });

    test("a halted permission can spend nothing, whatever the cap and balance say", () => {
        // The bug this exists to stop: revoking a grant flipped the status pill and dimmed
        // the card, but the headline still read the full period cap, because the number was
        // computed from the caveat alone. The enforcer is not the only thing that can say
        // no — a disabled root fails in `DelegationManager` before any caveat is consulted.
        const result = judgeSpendable({available: 3_000_000n, balance: 10_000_000n, halted: true});
        expect(result).toEqual({spendable: 0n, limitedBy: "halted"});
    });

    test("halted outranks an unread balance", () => {
        // Ordering matters: `undefined` balance means "we could not ask the token contract",
        // but a revoked delegation needs no balance read to be answered.
        const result = judgeSpendable({available: 3_000_000n, balance: undefined, halted: true});
        expect(result).toEqual({spendable: 0n, limitedBy: "halted"});
    });
});

describe("signedSessionGrant", () => {
    const artifact = {
        frameworkVersion: "1.3.0",
        chainId: 91342,
        role: "open-agent",
        delegator: "0x15286FE9A48d52504607bEaaa021B29194353301",
        delegate: "0xA350522aE469DFA53a117aFD268a60C0e322a321",
        permissionContext: ("0x" + "cd".repeat(80)) as `0x${string}`,
        createdAt: 1_700_000_000,
    } as Parameters<typeof signedSessionGrant>[0];
    const value = {
        agentName: "invoice agent",
        delegate: "0xA350522aE469DFA53a117aFD268a60C0e322a321",
        periodAmount: 3_000_000n,
        periodDurationSeconds: 86_400,
        expiresAfterSeconds: 2_592_000,
    } as Parameters<typeof signedSessionGrant>[1];

    test("carries a browser-generated agent key through to the session grant", () => {
        const agentKey = {
            address: "0xA350522aE469DFA53a117aFD268a60C0e322a321",
            privateKey: ("0x" + "11".repeat(32)) as `0x${string}`,
        } as const;
        const grant = signedSessionGrant(artifact, value, agentKey);
        expect(grant.agentKey).toEqual(agentKey);
    });

    test("a grant for a user-supplied address has no agent key", () => {
        const grant = signedSessionGrant(artifact, value);
        expect(grant.agentKey).toBeUndefined();
    });
});

/**
 * The regression these cover: onboarding used to tolerate exactly one refusal reason, so
 * an already-deployed account refused for budget or sponsor reasons failed an onboarding
 * that had already succeeded.
 */
describe("bootstrap outcome", () => {
    const REFUSALS = [
        "rate_limited",
        "budget_exhausted",
        "sponsor_unfunded",
        "bootstrap_unavailable",
        "bootstrap_disabled",
        "fee_too_high",
        "gas_estimate_rejected",
        undefined,
    ];

    test("deployed code ends the call however the sponsor answered", () => {
        for (const reason of REFUSALS) {
            expect(judgeBootstrapOutcome({ok: false, reason, deployed: true})).toBeUndefined();
        }
        expect(judgeBootstrapOutcome({ok: true, deployed: true})).toBeUndefined();
    });

    test("a refusal with no code on chain fails with that refusal's message", () => {
        const budget = judgeBootstrapOutcome({ok: false, reason: "budget_exhausted", deployed: false});
        const fee = judgeBootstrapOutcome({ok: false, reason: "fee_too_high", deployed: false});
        expect(budget).toBeTruthy();
        expect(fee).toBeTruthy();
        expect(budget).not.toBe(fee);
    });

    test("a success the chain does not confirm is reported as unconfirmed, not as a refusal", () => {
        const unconfirmed = judgeBootstrapOutcome({ok: true, deployed: false});
        const refused = judgeBootstrapOutcome({ok: false, reason: "budget_exhausted", deployed: false});
        expect(unconfirmed).toBeTruthy();
        expect(unconfirmed).not.toBe(refused);
    });

    test("an unknown refusal reason still yields a message", () => {
        expect(judgeBootstrapOutcome({ok: false, reason: "who_knows", deployed: false})).toBeTruthy();
    });

    test("the failure message follows the locale", () => {
        const en = judgeBootstrapOutcome({ok: true, deployed: false}, "en");
        const ko = judgeBootstrapOutcome({ok: true, deployed: false}, "ko");
        expect(en).toBeTruthy();
        expect(ko).not.toBe(en);
    });

    test("the sponsor's hourly per-network cap has its own sentence, in both languages", () => {
        // `BOOTSTRAP_RATE_PER_HOUR` answers `{reason: "rate_limited"}`. Before this it fell
        // through to "could not be set up", which reads as a fault, not as a wait.
        const refused = {ok: false, reason: "rate_limited", deployed: false};
        expect(judgeBootstrapOutcome(refused, "en")).toBe(
            "Too many account requests from this network in the last hour. Try again in a little while.",
        );
        expect(judgeBootstrapOutcome(refused, "ko")).toBe(
            "이 네트워크에서 최근 한 시간 안에 계정 준비 요청이 너무 많았습니다. 잠시 후 다시 시도해 주세요.",
        );
        expect(judgeBootstrapOutcome(refused)).not.toBe(
            judgeBootstrapOutcome({...refused, reason: "budget_exhausted"}),
        );
    });
});

/**
 * The sponsor's reply is JSON the client did not write. Every field it acts on is read
 * through `bootstrapReplyField`, so a body of the wrong shape is "no such field", never a
 * cast that lets a number or an object reach a `switch` on strings.
 */
describe("bootstrap reply reading", () => {
    test("a string field is read, anything else is absent", () => {
        expect(bootstrapReplyField({reason: "rate_limited"}, "reason")).toBe("rate_limited");
        expect(bootstrapReplyField({reason: 429}, "reason")).toBeUndefined();
        expect(bootstrapReplyField({reason: {code: "rate_limited"}}, "reason")).toBeUndefined();
        expect(bootstrapReplyField({}, "reason")).toBeUndefined();
    });

    test("a body that is not an object has no fields", () => {
        for (const body of [undefined, null, "rate_limited", 42, true, ["rate_limited"]]) {
            expect(bootstrapReplyField(body, "reason")).toBeUndefined();
        }
    });

    test("a malformed refusal lands on the generic sentence, never on server text", () => {
        for (const body of ["<html>", {reason: 429}, ["rate_limited"], undefined]) {
            expect(
                judgeBootstrapOutcome(
                    {ok: false, reason: bootstrapReplyField(body, "reason"), deployed: false},
                    "en",
                ),
            ).toBe("The payer account could not be set up.");
        }
    });

    test("postBootstrap carries an unparseable body as nothing, and a parsed one as is", async () => {
        const answers = [
            new Response("<html>not json</html>", {status: 502}),
            new Response(JSON.stringify({reason: "rate_limited"}), {status: 429}),
            new Response(JSON.stringify("rate_limited"), {status: 429}),
        ];
        const original = globalThis.fetch;
        // Bun's `fetch` carries `preconnect`; the scripted double keeps the real one so
        // the assignment needs no cast.
        globalThis.fetch = Object.assign(
            async () => answers.shift() ?? new Response("", {status: 500}),
            {preconnect: original.preconnect},
        );
        try {
            const unparseable = await postBootstrap("https://sponsor.test", "0x00");
            expect(unparseable).toEqual({ok: false, body: undefined});

            const refused = await postBootstrap("https://sponsor.test", "0x00");
            expect(refused.ok).toBe(false);
            expect(bootstrapReplyField(refused.body, "reason")).toBe("rate_limited");

            const bare = await postBootstrap("https://sponsor.test", "0x00");
            expect(bare).toEqual({ok: false, body: "rate_limited"});
            expect(bootstrapReplyField(bare.body, "reason")).toBeUndefined();
        } finally {
            globalThis.fetch = original;
        }
    });
});
