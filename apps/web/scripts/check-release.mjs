// Exercise the actual Worker artifacts. Wrangler and all browser traffic stay local.
import assert from "node:assert/strict";
import {execFileSync, spawn} from "node:child_process";
import {cpSync, existsSync, mkdtempSync, readFileSync, rmSync} from "node:fs";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {stripVTControlCharacters} from "node:util";
import {checkArcadeLayout} from "./check-arcade-layout.mjs";
import {checkHandoff} from "./check-handoff.mjs";
import {checkBriefing} from "./check-briefing.mjs";
import {checkPasskeys} from "./check-passkeys.mjs";
import {checkMarketplace} from "./check-marketplace.mjs";
import {checkTools} from "./check-tools.mjs";

const web = resolve(import.meta.dirname, "..");
const docs = resolve(web, "../docs");
const temp = mkdtempSync(join(tmpdir(), "mapae-release-"));
const wrangler = join(web, "node_modules/.bin/wrangler");
const env = {
    ...process.env, CI: "true", NO_COLOR: "1", WRANGLER_SEND_METRICS: "false",
    VITE_BOOTSTRAP_URL: "https://facilitator.mapae.io",
    VITE_REVOCATION_SUBMITTER_PUBLIC_URL: "https://facilitator.mapae.io",
    VITE_DOCS_URL: "https://docs.mapae.io",
};
const run = (command, args, cwd = web) => execFileSync(command, args, {cwd, env, stdio: "inherit"});
const workers = new Set();
// Exercise the production RPC transport in workerd. The mock answers read-only requests on loopback.
const rpc = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const {method, id} = JSON.parse(body);
    assert.ok(["eth_chainId", "eth_getBlockByNumber"].includes(method));
    const result = method === "eth_chainId" ? "0x" + (91342).toString(16)
        : {number: "0x2a", timestamp: "0x6553f100", gasLimit: "0x64", gasUsed: "0x19", transactions: []};
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({jsonrpc: "2.0", id, result}));
});
function stopWorkers() {
    for (const child of workers) {
        try {process.kill(-child.pid, "SIGTERM");} catch (e) {if (e.code !== "ESRCH") throw e;}
    }
    workers.clear();
}
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => {stopWorkers(); process.exit(1);});

async function preview(config, state, site) {
    const args = ["dev", "--config", config, "--local", "--ip", "127.0.0.1", "--port", "0", "--inspector-port", "0", "--persist-to", state];
    if (site) args.push("--var", "GIWA_SEPOLIA_RPC_URL:http://127.0.0.1:" + rpc.address().port);
    if (site === "marketplace") args.push("--host", "marketplace.mapae.io", "--upstream-protocol", "https",
        "--var", "MARKET_TASK_KEY:" + "01".repeat(32),
        "--var", "CMC_PRO_API_KEY:local-briefing-fixture");
    const child = spawn(wrangler, args, {cwd: temp, env, detached: true, stdio: ["ignore", "pipe", "pipe"]});
    workers.add(child);
    let log = "";
    return new Promise((resolve, reject) => {
        const fail = reason => {clearTimeout(timeout); reject(new Error(`${reason}\n${log}`));};
        const timeout = setTimeout(() => fail("Worker startup timed out"), 60_000);
        child.once("error", fail);
        child.once("exit", code => {workers.delete(child); fail(`Wrangler exited with ${code}`);});
        for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => {
            log = (log + stripVTControlCharacters(chunk.toString())).slice(-8192);
            const ready = log.match(/Ready on (http:\/\/127\.0\.0\.1:\d+)/);
            if (ready) {clearTimeout(timeout); resolve(ready[1]);}
        });
    });
}

try {
    await new Promise(resolve => rpc.listen(0, "127.0.0.1", resolve));
    run(process.execPath, ["scripts/check-sdk.mjs"]);
    let landing, marketplace;
    for (const site of ["landing", "app", "marketplace", "faucet"]) {
        const output = join(web, "dist");
        rmSync(output, {recursive: true, force: true});
        run("bun", ["run", `build:${site}`]);
        const bundle = join(output, "client/mapae.mcpb");
        assert.equal(existsSync(bundle), site === "app");
        assert.equal(existsSync(join(web, "public/mapae.mcpb")), false);
        if (site === "app") assert.ok(readFileSync(bundle).equals(readFileSync(join(web, "../agent-mcp/mcpb/dist/mapae.mcpb"))));
        run(wrangler, ["deploy", "--env", site, "--dry-run"]);
        const dir = join(temp, site);
        cpSync(output, dir, {recursive: true});
        const config = join(dir, "server/wrangler.json"), state = join(temp, "web-state");
        if (site === "landing" || site === "marketplace") {
            for (const file of site === "landing" ? ["schema/arcade.sql", "src/arcade/engagement/schema.sql"] : ["schema/market.sql"]) {
                run(wrangler, ["d1", "execute", "ARCADE_DB", "--config", config, "--local", "--persist-to", state, "--file", join(web, file)], temp);
            }
        }
        const origin = await preview(config, state, site);
        const rpcOrigin = site === "marketplace" ? "https://marketplace.mapae.io" : origin;
        const post = (method, from = rpcOrigin) => fetch(origin + "/api/giwa", {
            method: "POST", headers: {"Content-Type": "application/json", Origin: from},
            body: JSON.stringify({jsonrpc: "2.0", id: 42, method, params: []}), redirect: "error",
        });
        const chain = await post("eth_chainId");
        assert.equal(chain.status, 200, site + " GIWA gateway");
        assert.deepEqual(await chain.json(), {jsonrpc: "2.0", id: 42, result: "0x164ce"});
        assert.equal((await post("personal_sign")).status, 400);
        assert.equal((await post("eth_chainId", "https://other.example")).status, 403);
        console.log("LOCAL_GIWA_GATEWAY_OK", site);
        run(process.execPath, ["scripts/check-loading.mjs", origin, site]);
        if (site === "landing") {
            landing = origin;
            await checkArcadeLayout(origin);
            const health = origin + "/api/arcade/engagement/health";
            assert.equal((await fetch(health)).status, 503);
        }
        if (site === "marketplace") {
            marketplace = origin;
            for (const file of ["mapae.mjs","mapae.py"]) {
                const response = await fetch(origin + "/sdk/" + file, {redirect:"error"});
                assert.equal(response.status, 200);
                assert.match(response.headers.get("content-disposition"), /attachment/);
                assert.equal(await response.text(), readFileSync(join(web, "public/sdk", file), "utf8"));
            }
            const health = landing + "/api/arcade/engagement/health";
            const scheduler = marketplace + "/api/marketplace/health";
            const runAt = async (minute) => {
                const time = new Date();
                time.setUTCHours(15,minute,0,0);
                if (time.getTime() > Date.now()) time.setUTCDate(time.getUTCDate()-1);
                assert.equal((await fetch(origin + "/cdn-cgi/local/scheduled?cron=*+*+*+*+*&time=" + time.getTime())).status, 200);
            };
            assert.equal((await fetch(scheduler)).status, 503);
            await runAt(16);
            assert.equal((await fetch(health)).status, 503);
            await runAt(17);
            assert.equal((await fetch(health)).status, 200);
            assert.equal((await fetch(origin + "/cdn-cgi/local/scheduled?cron=*+*+*+*+*")).status, 200);
            // The queue must actually deliver its probe before the scheduler is healthy.
            const until = Date.now() + 15_000;
            while ((await fetch(scheduler)).status !== 200) {
                if (Date.now() > until) throw new Error("Marketplace queue did not acknowledge the cron probe");
                await new Promise(resolve => setTimeout(resolve, 150));
            }
            console.log("LOCAL_SHARED_CRON_QUEUE_OK");
            const network = await fetch(origin + "/api/marketplace/data", {
                method: "POST", headers: {"Content-Type": "application/json", Origin: "https://marketplace.mapae.io"},
                body: JSON.stringify({tool: "network"}),
            });
            assert.equal(network.status, 200, "Marketplace GIWA read failed in workerd");
            assert.deepEqual(await network.json(), {
                block: "42", timestamp: 1700000000000, chainId: 91342, tool: "network", transactions: 0, gas: 25,
            });
            console.log("LOCAL_MARKET_RPC_OK");
            await checkPasskeys(origin);
            await checkBriefing(origin);
            await checkTools(origin);
        }
        if (site === "faucet") {
            await checkHandoff(landing, origin);
            await checkMarketplace(marketplace, origin);
        }
    }
    run("bun", ["run", "build"], docs);
    run(wrangler, ["deploy", "--dry-run"], docs);
    const book = await preview(join(docs, "wrangler.jsonc"), join(temp, "docs-state"));
    run(process.execPath, ["check-site.mjs", book], docs);
} finally {
    stopWorkers();
    rpc.close();
    rpc.closeAllConnections();
    rmSync(temp, {recursive: true, force: true});
}
