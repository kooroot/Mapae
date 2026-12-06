/**
 * Test-only `node --import`, loaded after `../fixtures/fake-chain-preload.mjs`: answers
 * every request to the manifest's own SELLER_URL origin with one ERC-7710 402 offer of
 * FAKE_SELLER_AMOUNT base units, in-process, so no listener is opened and the manifest's
 * SELLER_URL stays as shipped. A signed retry (Payment-Signature present) is answered 500
 * and counted in FAKE_SELLER_LOG, so a test can prove the spend gate refused before signing.
 *
 * With FAKE_EXTERNAL_URL set it also plays a third-party seller: the SELLER_URL origin
 * answers `/marketplace/listing` for exactly that URL (payTo FAKE_LISTED_PAY_TO, price
 * 1.00) and 404 for any other, and every request to that URL's origin gets the same 402
 * and is logged — so a request that should never have left shows up in the log instead of
 * on the network.
 */
import {appendFileSync} from "node:fs";

const origin = new URL(process.env.SELLER_URL).origin;
const amount = process.env.FAKE_SELLER_AMOUNT;
const log = process.env.FAKE_SELLER_LOG;
const external = process.env.FAKE_EXTERNAL_URL;
const externalOrigin = external ? new URL(external).origin : undefined;
const inner = globalThis.fetch;

globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (external && url.origin === origin && url.pathname === "/marketplace/listing") {
        return url.searchParams.get("url") === external
            ? Response.json({shop: {slug: "acme", name: "Acme"}, item: {key: "k", name: "Item"}, price: "1.00", payTo: process.env.FAKE_LISTED_PAY_TO, url: external})
            : Response.json({error: {code: "not_found"}}, {status: 404});
    }
    if (url.origin !== origin && url.origin !== externalOrigin) return inner(input, init);
    const signed = request.headers.has("payment-signature");
    if (log) appendFileSync(log, `${JSON.stringify({url: request.url, signed})}\n`);
    if (signed) return new Response("unexpected signed retry", {status: 500});
    return Response.json(
        {
            x402Version: 2,
            accepts: [
                {
                    scheme: "exact",
                    network: "eip155:91342",
                    asset: "0xcfeb694719A09caeb80798e2011298F29CDa4e92",
                    amount,
                    payTo: "0x4000000000000000000000000000000000000004",
                    maxTimeoutSeconds: 60,
                    extra: {
                        assetTransferMethod: "erc7710",
                        facilitatorAddresses: [process.env.FAKE_FACILITATOR_SIGNER],
                    },
                },
            ],
        },
        {status: 402},
    );
};
