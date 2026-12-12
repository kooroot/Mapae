#!/usr/bin/env node
// Node-runtime smoke for @mapae/seller: the tarball `npm publish` would ship is installed
// with npm into a fresh project outside the repository and exercised under `node`.
//
// NEEDS THE NPM REGISTRY (network): the tarball's peers, hono and viem, are installed
// from it. Nothing here is shipped — `files` stays ["dist", "README.md", "LICENSE"].
//
//   bun run smoke:node          (from packages/seller)
//
// Steps: `bun run build` → `npm pack` into a temp dir → `{"type":"module"}` project →
// `npm install <tgz> <locked hono and viem>` → `node server.mjs` (node-smoke-server.mjs, copied in): a
// node:http stub facilitator answering /supported with the GIWA ERC-7710 kind, a Hono app
// with two paywalls (two different payTo) and the derived manifest, driven through
// `app.request()`. Asserted there: an unpaid request answers 402 with the erc7710 offer
// and a `resource.url` built from `baseUrl`; `GET /.well-known/mapae.json` lists both
// paywalls, each with its own payTo, under the checksummed `owner` it was given; a paid request is served once, served again from the
// paywall's own binding without a second settlement, and refused without its identifier.
// Before that, the consumer's side of the types: the tarball carries a LICENSE, its
// declarations import nothing but hono and viem, and a strict `tsc` with `skipLibCheck`
// off compiles a file that uses them. The Node version is printed. Exit 0 only when every
// assertion held.
//
// The children run with NODE_OPTIONS cleared: a preload or flag inherited from the caller's
// shell must not shape what "runs under node" means here.
import {spawnSync} from "node:child_process";
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const SCRIPTS_DIR = fileURLToPath(new URL(".", import.meta.url));
const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));
const env = {...process.env, NODE_OPTIONS: ""};

function fail(message) {
    console.error(`[node-smoke] FAIL — ${message}`);
    process.exit(1);
}

function run(label, command, args, cwd) {
    console.log(`[node-smoke] ${label}`);
    const result = spawnSync(command, args, {cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]});
    if (result.error) fail(`${label}: ${result.error.message}`);
    if (result.status !== 0) fail(`${label}: exit ${result.status}\n${result.stdout}\n${result.stderr}`);
    return result.stdout;
}

const version = (dir, name) => JSON.parse(readFileSync(join(dir, "node_modules", name, "package.json"), "utf8")).version;

const work = mkdtempSync(join(tmpdir(), "mapae-seller-smoke-"));
try {
    run("bun run build", "bun", ["run", "build"], PACKAGE_DIR);
    const packed = JSON.parse(
        run("npm pack", "npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", work], PACKAGE_DIR),
    );
    const tarball = join(work, packed[0].filename);
    console.log(`[node-smoke] tarball ${packed[0].filename} (${packed[0].entryCount} files)`);

    const project = join(work, "project");
    mkdirSync(project);
    writeFileSync(
        join(project, "package.json"),
        JSON.stringify({name: "mapae-seller-smoke", private: true, type: "module"}, null, 2),
    );
    // Exercise the exact peer versions tested by this checkout. Floating
    // npm tags can cross the SDK's supported Hono major.
    const peers = ["hono", "viem"].map(name => `${name}@${version(PACKAGE_DIR, name)}`);
    run(
        `npm install ${packed[0].filename} ${peers.join(" ")}`,
        "npm",
        ["install", "--ignore-scripts", "--strict-peer-deps", "--no-audit", "--no-fund", "--loglevel=error", tarball, ...peers, "typescript@5"],
        project,
    );
    console.log(
        `[node-smoke] installed @mapae/seller ${version(project, "@mapae/seller")}, ` +
            `hono ${version(project, "hono")}, viem ${version(project, "viem")}`,
    );

    // The declarations are what a TypeScript seller compiles against, and the workspace
    // packages they are written from are not published: one stray import there breaks
    // every consumer's build while the JavaScript keeps working.
    const installed = join(project, "node_modules", "@mapae", "seller");
    readFileSync(join(installed, "LICENSE"), "utf8");
    const declarations = readFileSync(join(installed, "dist", "index.d.ts"), "utf8");
    const foreign = [...declarations.matchAll(/from\s+["']([^"']+)["']/g)]
        .map((match) => match[1])
        .filter((specifier) => !/^(hono|viem)(\/|$)/.test(specifier));
    if (foreign.length > 0) fail(`dist/index.d.ts imports ${foreign.join(", ")}`);
    writeFileSync(
        join(project, "consumer.ts"),
        [
            'import {Hono} from "hono";',
            'import {mapaeManifest, mapaePaywall, memoryPaymentIdentifiers, type MapaeEnv, type MapaeManifest, type PaymentExtension} from "@mapae/seller";',
            'const extension: PaymentExtension = {info: {seller: "smoke"}};',
            "const app = new Hono<MapaeEnv>();",
            'app.get("/paid", mapaePaywall({',
            '    payTo: "0x2000000000000000000000000000000000000001", price: "0.01", description: "smoke",',
            "    extensions: {smoke: extension}, paymentIdentifiers: memoryPaymentIdentifiers(),",
            '}), (c) => c.json({intent: c.get("mapaeReceipt").intent}));',
            'app.get("/.well-known/mapae.json", mapaeManifest({name: "smoke", app, owner: "0x2000000000000000000000000000000000000001"}));',
            'export const owner: MapaeManifest["owner"] = undefined;',
            "// @ts-expect-error — an extension is an envelope, not a bare value",
            'mapaePaywall({payTo: "0x2000000000000000000000000000000000000001", price: "0.01", description: "smoke", extensions: {smoke: 42}});',
            "",
        ].join("\n"),
    );
    run(
        "tsc --strict --skipLibCheck false consumer.ts",
        "npx",
        ["tsc", "--noEmit", "--strict", "--skipLibCheck", "false", "--module", "nodenext", "--moduleResolution", "nodenext", "--target", "es2022", "consumer.ts"],
        project,
    );

    copyFileSync(join(SCRIPTS_DIR, "node-smoke-server.mjs"), join(project, "server.mjs"));
    console.log("[node-smoke] node server.mjs");
    const server = spawnSync("node", ["server.mjs"], {cwd: project, env, stdio: "inherit"});
    if (server.error) fail(`node: ${server.error.message}`);
    if (server.status !== 0) fail(`server.mjs exited ${server.status}`);
    console.log("[node-smoke] ok — the packed tarball runs under node");
} finally {
    rmSync(work, {recursive: true, force: true});
}
