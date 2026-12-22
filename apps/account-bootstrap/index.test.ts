/**
 * The real process, started from its environment, against a node on loopback: what a visitor
 * is told and what the sponsor's day is charged when the network loses part of a send.
 *
 * Side by side, because a loopback node is paced like the public one, at 400 ms a request.
 */
import {afterAll, expect, test} from "bun:test";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {
    FRAMEWORK_COMPOSITION_ID,
    REDEEMED_DELEGATION_EVENT,
    buildD3Policies,
    buildRootDelegationTypedData,
    buildSponsoredBootstrapApproval,
    ownerPayerAccount,
    parseActiveDeploymentArtifactJson,
    preparePeriodDelegation,
} from "@mapae/delegation";
import {giwaSepolia} from "@mapae/shared";
import {encodeAbiParameters, keccak256, numberToHex, type Address, type Hex} from "viem";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";

const DEPLOYMENT_PATH = new URL("../../deployments/giwa-sepolia.framework.json", import.meta.url).pathname;
const {environment} = parseActiveDeploymentArtifactJson(await Bun.file(DEPLOYMENT_PATH).text());

const DEPLOY_GAS = 189_374n;
const GAS_PRICE = 1_000_266n;
const COST = DEPLOY_GAS * GAS_PRICE;
/** The gas at the service's own fee cap, held while nobody knows what the send cost. */
const RESERVATION = DEPLOY_GAS * 50_000_000n;

const cleanups: (() => unknown)[] = [];
afterAll(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** What happens to the n-th post, counted from 1: the gateway loses it, or only its answer, or the node says no. */
type Fate = "lost" | "answer lost" | "refused" | "taken";

function serveNode(fateOf: (post: number) => Fate) {
    const posted: Hex[] = [];
    let mined: Hex | undefined;
    const answers: Record<string, (params: unknown[]) => unknown> = {
        eth_chainId: () => numberToHex(giwaSepolia.id),
        eth_blockNumber: () => "0x1",
        eth_getBlockByNumber: () => ({number: "0x1", baseFeePerGas: numberToHex(267n), transactions: [], timestamp: "0x1"}),
        eth_getBalance: () => numberToHex(10n ** 18n),
        eth_getCode: () => "0x",
        eth_maxPriorityFeePerGas: () => numberToHex(1_000_000n),
        eth_estimateGas: () => numberToHex(DEPLOY_GAS),
        eth_getTransactionCount: () => numberToHex(mined ? 1 : 0),
        eth_getTransactionByHash: () => null,
        eth_getTransactionReceipt: ([hash]) =>
            hash === mined
                ? {transactionHash: hash, transactionIndex: "0x0", blockHash: hash, blockNumber: "0x1", status: "0x1",
                      gasUsed: numberToHex(DEPLOY_GAS), effectiveGasPrice: numberToHex(GAS_PRICE), logs: []}
                : null,
    };
    const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        async fetch(request) {
            const {id, method, params} = (await request.json()) as {id: number; method: string; params: unknown[]};
            const error = (message: string, code = -32_000) => Response.json({jsonrpc: "2.0", id, error: {code, message}});
            if (method !== "eth_sendRawTransaction") {
                const answer = answers[method];
                if (!answer) return error(`method ${method} not found`, -32_601);
                return Response.json({jsonrpc: "2.0", id, result: answer(params)});
            }
            const raw = params[0] as Hex;
            posted.push(raw);
            const fate = fateOf(posted.length);
            if (fate === "lost") return new Response("bad gateway", {status: 502});
            if (fate === "refused") return error("insufficient funds for gas * price + value");
            if (mined) return error("nonce too low: next nonce 1, tx nonce 0");
            mined = keccak256(raw);
            if (fate === "answer lost") return new Response("bad gateway", {status: 502});
            return Response.json({jsonrpc: "2.0", id, result: mined});
        },
    });
    cleanups.push(() => server.stop(true));
    return {url: `http://127.0.0.1:${server.port}`, posted};
}

function freePort(): number {
    const probe = Bun.serve({port: 0, hostname: "127.0.0.1", fetch: () => new Response()});
    const {port} = probe;
    probe.stop(true);
    return port!;
}

/** A new visitor's request: a permission signed for an account that does not exist yet. */
async function visitor(): Promise<{account: Address; body: string}> {
    const owner = privateKeyToAccount(generatePrivateKey());
    const {address: account} = await ownerPayerAccount(environment, owner.address);
    const unsigned = preparePeriodDelegation({
        environment,
        delegator: account,
        delegate: `0x${"a9".repeat(20)}`,
        policy: buildD3Policies(`0x${"70".repeat(20)}`)["open-agent"],
        startDate: 2_000_000_000,
    });
    const signature = await owner.signTypedData(buildRootDelegationTypedData(environment.DelegationManager, unsigned));
    const permissionContext = encodeAbiParameters(
        [{...REDEEMED_DELEGATION_EVENT.inputs[2], type: "tuple[]"}],
        [[{...unsigned, signature, salt: BigInt(unsigned.salt)}]],
    );
    return {account, body: JSON.stringify({permissionContext})};
}

/** One visitor through a service of its own. */
async function onboard(fateOf: (post: number) => Fate, env: Record<string, string> = {}) {
    const node = serveNode(fateOf);
    const sponsorKey = generatePrivateKey();
    const cwd = mkdtempSync(join(tmpdir(), "mapae-bootstrap-"));
    cleanups.push(() => rmSync(cwd, {recursive: true, force: true}));
    const port = freePort();
    // An empty working directory and an explicit environment: no operator file can reach it.
    const child = Bun.spawn([process.execPath, "--env-file=/dev/null", join(import.meta.dir, "index.ts")], {
        cwd,
        env: {
            PORT: String(port),
            GIWA_SEPOLIA_RPC_URL: node.url,
            DELEGATION_DEPLOYMENT_PATH: DEPLOYMENT_PATH,
            BOOTSTRAP_ENABLED: "true",
            BOOTSTRAP_APPROVAL: buildSponsoredBootstrapApproval(FRAMEWORK_COMPOSITION_ID),
            BOOTSTRAP_PRIVATE_KEY: sponsorKey,
            BOOTSTRAP_ADDRESS: privateKeyToAccount(sponsorKey).address,
            ...env,
        },
        stdout: "ignore",
        stderr: "ignore",
    });
    cleanups.push(async () => {
        child.kill();
        await child.exited;
    });
    const url = `http://127.0.0.1:${port}`;
    while (child.exitCode === null && !(await fetch(`${url}/health`).catch(() => undefined))) await Bun.sleep(50);

    const {account, body} = await visitor();
    const response = await fetch(`${url}/bootstrap`, {method: "POST", headers: {"content-type": "application/json"}, body});
    const {spentTodayWei} = (await (await fetch(`${url}/health`)).json()) as {spentTodayWei: string};
    return {account, status: response.status, answer: await response.json(), spent: BigInt(spentTodayWei), posted: node.posted};
}

test.concurrent.each(["lost", "answer lost"] as const)("a visitor whose first post was %s still gets the account, and it is charged once", async (fate) => {
    const {account, status, answer, spent, posted} = await onboard((post) => (post === 1 ? fate : "taken"));

    expect(answer).toEqual({status: "deployed", account, transaction: keccak256(posted[0]!), network: "eip155:91342"});
    expect(status).toBe(200);
    expect(spent).toBe(COST);
    expect(posted).toEqual([posted[0]!, posted[0]!]);
}, 30_000);

test.concurrent("a send nobody answered is charged in full: it may still be mined", async () => {
    const {status, answer, spent} = await onboard(() => "lost", {BOOTSTRAP_RECEIPT_TIMEOUT_MS: "100"});

    expect(answer).toEqual({network: "eip155:91342", reason: "bootstrap_unavailable"});
    expect(status).toBe(502);
    expect(spent).toBe(RESERVATION);
}, 30_000);

test.concurrent("a send the node refused is charged nothing", async () => {
    const {status, spent, posted} = await onboard(() => "refused");

    expect(status).toBe(502);
    expect(spent).toBe(0n);
    expect(posted).toHaveLength(1);
}, 30_000);
