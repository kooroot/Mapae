import {afterEach, describe, expect, setSystemTime, test} from "bun:test";
import {isBroadcastRefusal, postSigned} from "./broadcast.js";

describe("isBroadcastRefusal", () => {
    test("only a final answer about these bytes counts", () => {
        expect(isBroadcastRefusal(new Error("request failed", {cause: new Error("insufficient funds for gas * price + value")}))).toBe(true);
        expect(isBroadcastRefusal(Object.assign(new Error("RPC Request failed."), {details: "max fee per gas less than block base fee"}))).toBe(true);
        // `nonce too low` is a refusal of this send; whether it may be acted on is the caller's
        // question — only for bytes never sent before.
        expect(isBroadcastRefusal(new Error("nonce too low: next nonce 8, tx nonce 7"))).toBe(true);
        // The nonce is taken by a transaction that is not this one: the node knows its own.
        expect(isBroadcastRefusal(new Error("replacement transaction underpriced"))).toBe(true);
        // The node never looked at it.
        expect(isBroadcastRefusal(new Error("HTTP request failed.", {cause: new Error("over rate limit")}))).toBe(true);
        for (const text of ["already known", "The request took too long to respond.", "HTTP request failed. Status: 503"]) {
            expect(isBroadcastRefusal(new Error(text))).toBe(false);
        }
        expect(isBroadcastRefusal("insufficient funds")).toBe(false);
    });
});

describe("postSigned", () => {
    afterEach(() => {
        setSystemTime();
    });

    /** Answers each post in turn: an error to fail it, anything else to acknowledge it. */
    function node(...answers: (Error | "taken")[]) {
        const state = {posts: 0};
        const post = async () => {
            const answer = answers[state.posts++];
            if (answer instanceof Error) throw answer;
        };
        return {state, post};
    }
    const lost = new Error("HTTP request failed. Status: 502");

    test("posts once when the node acknowledges it", async () => {
        const {state, post} = node("taken");
        expect(await postSigned(post)).toBe(true);
        expect(state.posts).toBe(1);
    });

    test("outlasts a gateway that is down for most of a second", async () => {
        const back = performance.now() + 700;
        let taken = 0;
        const acknowledged = await postSigned(async () => {
            if (performance.now() < back) throw lost;
            taken += 1;
        });
        expect(acknowledged).toBe(true);
        expect(taken).toBe(1);
    });

    test("gives up after three more posts, and leaves it to the receipt", async () => {
        const {state, post} = node(lost, lost, lost, lost, "taken");
        expect(await postSigned(post)).toBe(false);
        expect(state.posts).toBe(4);
    });

    test("posts a transaction whose first post hung once more, and no further when that hangs too", async () => {
        let posts = 0;
        const acknowledged = await postSigned(async () => {
            posts += 1;
            setSystemTime(Date.now() + 10_000);
            throw new Error("The request took too long to respond.");
        });
        expect(acknowledged).toBe(false);
        expect(posts).toBe(2);
    });

    test.each([
        ["first", [new Error("already known")], 1],
        ["second", [lost, new Error("already known")], 2],
    ] as const)("takes `already known` on the %s post for the node's word that it has them", async (_, answers, posts) => {
        const {state, post} = node(...answers);
        expect(await postSigned(post)).toBe(true);
        expect(state.posts).toBe(posts);
    });

    test.each(["nonce too low", "insufficient funds", "replacement transaction underpriced", "over rate limit"])(
        "takes %p on the second post for no verdict: the first may have been taken",
        async (message) => {
            const {state, post} = node(lost, new Error(message));
            expect(await postSigned(post)).toBe(false);
            expect(state.posts).toBe(2);
        },
    );

    test.each(["insufficient funds for gas * price + value", "replacement transaction underpriced", "over rate limit"])(
        "throws %p on the first post, and posts nothing more",
        async (message) => {
            const {state, post} = node(new Error(message));
            await expect(postSigned(post)).rejects.toThrow(message);
            expect(state.posts).toBe(1);
        },
    );
});
