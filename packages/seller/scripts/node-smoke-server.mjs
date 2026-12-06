// Runs under node, copied by node-smoke.mjs into a temp project where `@mapae/seller` is
// the packed tarball and hono/viem come from the registry. No test runner: plain
// assertions, one line each, non-zero exit on the first count of failures.
import {createServer} from "node:http";
import {Hono} from "hono";
import {MAPAE_MANIFEST_PATH, createMapae} from "@mapae/seller";

const FACILITATOR_SIGNER = "0x3000000000000000000000000000000000000001";
const DELEGATION_MANAGER = "0x4000000000000000000000000000000000000001";
const CAFE = "0x2000000000000000000000000000000000000001";
const STUDIO = "0x2000000000000000000000000000000000000002";
const BASE_URL = "https://shop.example";
// Lower-case on purpose: the manifest must publish it checksummed.
const OWNER = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
const OWNER_CHECKSUMMED = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

/** What a facilitator's GET /supported advertises for GIWA Sepolia ERC-7710. */
const SUPPORTED = {
    kinds: [
        {
            x402Version: 2,
            scheme: "exact",
            network: "eip155:91342",
            extra: {
                assetTransferMethod: "erc7710",
                facilitatorAddresses: [FACILITATOR_SIGNER],
                delegationManager: DELEGATION_MANAGER,
            },
        },
    ],
};

const PAYER = "0x5000000000000000000000000000000000000001";
const TX = `0x${"ab".repeat(32)}`;
let settlements = 0;

// /verify and /settle accept whatever they are sent: what is under test is the paywall
// running under node — its ladder and its own bindings — not the facilitator's judgement.
const stub = createServer((request, response) => {
    const answer = (body) => {
        response.writeHead(200, {"content-type": "application/json"});
        response.end(JSON.stringify(body));
    };
    if (request.method === "GET" && request.url === "/supported") return answer(SUPPORTED);
    if (request.method === "POST" && request.url === "/verify") return answer({isValid: true, payer: PAYER});
    if (request.method === "POST" && request.url === "/settle") {
        settlements += 1;
        return answer({
            success: true,
            network: "eip155:91342",
            payer: PAYER,
            transaction: TX,
            ...(settlements > 1 ? {replayed: true} : {}),
        });
    }
    response.writeHead(404);
    response.end();
});
await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
const facilitator = `http://127.0.0.1:${stub.address().port}`;

let failures = 0;
function check(ok, message) {
    console.log(`${ok ? "ok  " : "FAIL"} ${message}`);
    if (!ok) failures += 1;
}

try {
    const mapae = createMapae({facilitator, baseUrl: BASE_URL});
    const app = new Hono();
    app.get(
        "/s/demo-cafe/americano",
        mapae.paywall({payTo: CAFE, price: "1.00", description: "Americano"}),
        (c) => c.json({ticket: 1}),
    );
    app.get(
        "/s/demo-studio/logo",
        mapae.paywall({payTo: STUDIO, price: "2.50", description: "Logo draft"}),
        (c) => c.json({ticket: 2}),
    );
    app.get(MAPAE_MANIFEST_PATH, mapae.manifest({name: "node smoke", app, owner: OWNER}));

    const unpaid = await app.request("http://127.0.0.1:3000/s/demo-cafe/americano?table=4");
    check(unpaid.status === 402, `unpaid request answers 402 (got ${unpaid.status})`);
    const offer = await unpaid.json();
    const accepted = offer.accepts?.[0];
    check(accepted?.extra?.assetTransferMethod === "erc7710", "the offer is the ERC-7710 kind");
    check(accepted?.payTo === CAFE, `the offer pays the cafe (${accepted?.payTo})`);
    check(
        offer.resource?.url === `${BASE_URL}/s/demo-cafe/americano`,
        `resource.url honours baseUrl (${offer.resource?.url})`,
    );
    check(typeof unpaid.headers.get("Payment-Required") === "string", "Payment-Required header is set");

    // A paid request, with the binding the paywall keeps by itself. The header is the
    // shape the paywall reads; the stub above stands in for the signature check.
    const header = (extensions) =>
        Buffer.from(
            JSON.stringify({
                x402Version: 2,
                accepted,
                payload: {delegationManager: DELEGATION_MANAGER, delegator: PAYER, permissionContext: "0x1234"},
                ...(extensions ? {extensions} : {}),
            }),
        ).toString("base64");
    const pay = (value) =>
        app.request("http://127.0.0.1:3000/s/demo-cafe/americano", {headers: {"Payment-Signature": value}});
    const named = header({"payment-identifier": {info: {id: "pay_node_smoke_identifier_0001"}}});
    const paid = await pay(named);
    check(paid.status === 200, `a paid request is served (got ${paid.status})`);
    check(typeof paid.headers.get("Payment-Response") === "string", "Payment-Response header is set");
    const again = await pay(named);
    check(again.status === 200 && settlements === 1, `the same payment again is served without settling twice (${again.status}, ${settlements} settlement)`);
    const copied = await pay(header());
    check(copied.status === 409, `the same payment without its identifier is refused (got ${copied.status})`);

    const manifest = await app.request(`http://127.0.0.1:3000${MAPAE_MANIFEST_PATH}`);
    check(manifest.status === 200, `manifest answers 200 (got ${manifest.status})`);
    const document = await manifest.json();
    check(
        document.version === 1 && document.chain === "eip155:91342" && document.facilitator === facilitator,
        "manifest names version 1, GIWA Sepolia and the facilitator",
    );
    check(document.owner === OWNER_CHECKSUMMED, `manifest publishes the owner checksummed (${document.owner})`);
    let refusal = "";
    try {
        mapae.manifest({name: "node smoke", app, owner: TX});
    } catch (error) {
        refusal = error.message;
    }
    check(/^owner must /.test(refusal) && !refusal.includes(TX), "a private-key-shaped owner is refused without being echoed");
    const endpoints = (document.endpoints ?? []).map((e) => [e.method, e.path, e.price, e.payTo]);
    const expected = [
        ["GET", "/s/demo-cafe/americano", "1.00", CAFE],
        ["GET", "/s/demo-studio/logo", "2.50", STUDIO],
    ];
    check(
        JSON.stringify(endpoints) === JSON.stringify(expected),
        `manifest lists both paywalls with their own payTo (${JSON.stringify(endpoints)})`,
    );
} finally {
    stub.close();
}

console.log(`node ${process.version} — ${failures === 0 ? "every assertion held" : `${failures} assertion(s) failed`}`);
process.exit(failures === 0 ? 0 : 1);
