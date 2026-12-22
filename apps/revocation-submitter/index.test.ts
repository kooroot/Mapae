/**
 * The wiring proof: the real process, started from its environment, against a node on
 * loopback. What each guard decides is `submission.test.ts`; this is that `index.ts` hands
 * the guards the right numbers and answers HTTP with what they said.
 *
 * Side by side, each with its own process, node and keys: a loopback node is paced like the
 * public one, at 400 ms a request, so every one of these tests is mostly waiting.
 */
import {afterAll, describe, expect, test} from "bun:test";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {FRAMEWORK_COMPOSITION_ID, buildSponsoredRevocationApproval} from "@mapae/delegation";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";
import {ALICE, DEPLOYMENT_PATH, FakeNode, revocation, revocationBody} from "./test-support.js";

const cleanups: (() => unknown)[] = [];

afterAll(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** `losesFirstSendAnswer`: the node takes the transaction and the gateway in front of it fails. */
function serveNode(node: FakeNode, losesFirstSendAnswer = false): string {
    let sends = 0;
    const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        async fetch(request) {
            const {id, method, params} = (await request.json()) as {id: number; method: string; params?: unknown};
            try {
                const result = await node.request({method, params});
                if (method === "eth_sendRawTransaction" && losesFirstSendAnswer && ++sends === 1) {
                    return new Response("bad gateway", {status: 502});
                }
                return Response.json({jsonrpc: "2.0", id, result});
            } catch (error) {
                const {code, message} = error as {code: number; message: string};
                return Response.json({jsonrpc: "2.0", id, error: {code, message}});
            }
        },
    });
    cleanups.push(() => server.stop(true));
    return `http://127.0.0.1:${server.port}`;
}

function freePort(): number {
    const probe = Bun.serve({port: 0, hostname: "127.0.0.1", fetch: () => new Response()});
    const {port} = probe;
    probe.stop(true);
    return port!;
}

/** The service in sponsored mode with fresh keys, once it answers `/health`. */
async function startSponsored(options: {losesFirstSendAnswer?: boolean; env?: Record<string, string>} = {}) {
    const relayerKey = generatePrivateKey();
    const sponsorKey = generatePrivateKey();
    const relayer = privateKeyToAccount(relayerKey).address;
    const sponsor = privateKeyToAccount(sponsorKey).address;
    const node = new FakeNode(relayer, sponsor);
    node.fund(ALICE);
    const cwd = mkdtempSync(join(tmpdir(), "mapae-revocation-"));
    cleanups.push(() => rmSync(cwd, {recursive: true, force: true}));
    const port = freePort();

    // An empty working directory and an explicit environment: no operator file can reach it.
    const child = Bun.spawn(
        [process.execPath, "--env-file=/dev/null", join(import.meta.dir, "index.ts")],
        {
            cwd,
            env: {
                PORT: String(port),
                GIWA_SEPOLIA_RPC_URL: serveNode(node, options.losesFirstSendAnswer),
                DELEGATION_DEPLOYMENT_PATH: DEPLOYMENT_PATH,
                REVOCATION_RELAYER_PRIVATE_KEY: relayerKey,
                REVOCATION_RELAYER_ADDRESS: relayer,
                REVOCATION_SPONSOR_ENABLED: "true",
                REVOCATION_SPONSOR_APPROVAL: buildSponsoredRevocationApproval(FRAMEWORK_COMPOSITION_ID),
                REVOCATION_SPONSOR_PRIVATE_KEY: sponsorKey,
                REVOCATION_SPONSOR_ADDRESS: sponsor,
                ...options.env,
            },
            stdout: "ignore",
            stderr: "ignore",
        },
    );
    cleanups.push(async () => {
        child.kill();
        await child.exited;
    });
    const url = `http://127.0.0.1:${port}`;
    while (child.exitCode === null && !(await fetch(`${url}/health`).catch(() => undefined))) await Bun.sleep(50);

    return {
        node,
        health: async () => (await fetch(`${url}/health`)).json(),
        revoke: () =>
            fetch(`${url}/revoke`, {
                method: "POST",
                headers: {"content-type": "application/json"},
                body: JSON.stringify(revocationBody()),
            }),
    };
}

test.concurrent("a relayer budget with no room refuses a funded account over HTTP, and only /health says why", async () => {
    const {node, health, revoke} = await startSponsored({env: {REVOCATION_RELAYER_DAILY_WEI: "1"}});

    expect(await health()).toMatchObject({
        ok: true,
        mode: "sponsored",
        budgetRemainingWei: "700000000000000",
        spentTodayWei: "0",
        relayerBudgetLimitWei: "1",
        relayerBudgetRemainingWei: "1",
        relayerSpentTodayWei: "0",
    });

    const response = await revoke();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
        success: false,
        network: "eip155:91342",
        reason: "budget_exhausted",
        detail: {},
    });
    expect(node.broadcasts).toEqual([]);
}, 30_000);

test.concurrent("a transaction whose answer was lost is answered with its receipt, and charged what that says", async () => {
    const {node, health, revoke} = await startSponsored({losesFirstSendAnswer: true});

    const response = await revoke();

    // The second post is told `nonce too low`: the transaction it repeats is mined.
    expect(node.broadcasts).toHaveLength(2);
    expect(response.status).toBe(200);
    expect(await health()).toMatchObject({relayerSpentTodayWei: "0"});
}, 30_000);

describe("an owner whose transaction is slow", () => {
    async function slow() {
        const service = await startSponsored({env: {REVOCATION_RECEIPT_TIMEOUT_MS: "100"}});
        service.node.unmined = "handleOps";
        const ask = async () => ((await (await service.revoke()).json()) as {reason?: string}).reason;
        expect(await ask()).toBe("submission_failed");
        return {...service, ask};
    }

    test.concurrent("is told to try again shortly without that using up their tries", async () => {
        const {node, ask} = await slow();

        for (let retry = 0; retry < 5; retry += 1) expect(await ask()).toBe("sender_busy");

        node.mineWaiting();
        node.revoked.add(revocation().delegationHash);
        expect(await ask()).toBe("already_revoked");
    }, 30_000);

    test.concurrent("is told so twenty times an hour, and after that it counts", async () => {
        const {ask} = await slow();

        for (let retry = 0; retry < 21; retry += 1) expect(await ask()).toBe("sender_busy");

        expect(await ask()).toBe("rate_limited");
    }, 30_000);
});
