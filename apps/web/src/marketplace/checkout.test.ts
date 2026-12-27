import {describe, expect, test} from "bun:test";
import {decodeDelegations, encodeDelegations} from "@metamask/smart-accounts-kit/utils";
import {encodeAbiParameters, encodeEventTopics, erc20Abi, getAddress, parseSignature, serializeSignature, toHex, zeroAddress, type Hex, type Log} from "viem";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";
import {buildErc7710PaymentRequirements, buildErc7710SupportedPayload, decodePaymentHeader, encodePaymentHeader, encodePaymentRequiredHeader,
    GIWA_SEPOLIA_CAIP2, MOCK_USDC, PAYMENT_REQUIRED_HEADER, PAYMENT_RESPONSE_HEADER, PAYMENT_SIGNATURE_HEADER} from "@mapae/shared";
import {MARKETPLACE_FACILITATOR_URL as FACILITATOR} from "@mapae/shared/marketplace";
import {assembleRootPermission, prepareRootPermissionSigningRequest} from "@mapae/delegation/signing";
import {REDEEMED_DELEGATION_EVENT, ROOT_AUTHORITY} from "@mapae/delegation/delegation-abi";
import {createMapaeDelegationProvider, validateDelegatedPayment} from "@mapae/delegation/x402";
import {deployment} from "../lib/chain-client";
import {transferReview} from "../lib/transfer-review";
import {marketplaceCheckout} from "./checkout-api";
import {GRANT_SECONDS, parseListing, parseQuote, ticketCode, RESOURCE_BYTES, SELLER_ORIGIN, type Quote} from "./checkout";
import {purchasePolicy} from "./payment";
import {requestProduct} from "./charge";
import {orderFields, type Order} from "./purchase-store";
import {confirmsOrder} from "./settlement";
import type {Service} from "./service";
import {marketTestDb} from "./market-test-db";
import {typed} from "./tasks/authority";
import {archivePayload, label} from "./orders/archive";
import {vault} from "./tasks/vault";

const owner = privateKeyToAccount(generatePrivateKey());
const agent = privateKeyToAccount(generatePrivateKey());
const payer = getAddress("0x00000000000000000000000000000000000000c2");
const payTo = getAddress("0x00000000000000000000000000000000000000d3");
const signer = getAddress("0x00000000000000000000000000000000000000e4");
const manager = deployment.environment.DelegationManager;
const ref = {slug: "tea-house", key: "tea"};
const item = {key: ref.key, name: "Tea", description: "A cup", price: "0.75"};
const shop = {slug: ref.slug, name: "Tea House", kind: "hosted" as const, official: false, items: 1};
const path = SELLER_ORIGIN + "/s/" + shop.slug;
const listing = {...item, slug: shop.slug, shop: shop.name, external: false, url: path + "/" + item.key, payTo};
const quote: Quote = {listing, facilitators: [signer]};
const shelf = {version: 1, slug: shop.slug, name: shop.name, payTo, network: GIWA_SEPOLIA_CAIP2,
    asset: MOCK_USDC.address, facilitator: FACILITATOR, items: [{...item, url: listing.url}]};
const offer = buildErc7710PaymentRequirements({payTo, amount: 750000n, facilitatorAddresses: [signer], delegationManager: manager});
const terms = {x402Version: 2 as const, accepts: [offer], resource: {url: listing.url}};
const required = () => Response.json(terms, {status: 402, headers: {[PAYMENT_REQUIRED_HEADER]: encodePaymentRequiredHeader(terms)}});
const post = (data: unknown) => new Request("https://marketplace.mapae.io/", {
    method: "POST", headers: {"Content-Type": "application/json", Cookie: "secret", Authorization: "private"}, body: JSON.stringify(data),
});
function service(manifest: unknown = shelf, resource = required, target = listing.url) {
    const calls: {url: string; init?: RequestInit}[] = [];
    const fetcher: Service["fetcher"] = async (url, init) => {
        calls.push({url, init});
        if (url === path) return Response.json(manifest);
        if (url === FACILITATOR + "/supported") return Response.json(buildErc7710SupportedPayload({facilitatorAddresses: [signer]}));
        if (url === target) return resource();
        throw new Error("unexpected upstream");
    };
    return {base: SELLER_ORIGIN, fetcher, calls};
}
const startDate = Math.floor(Date.now() / 1000);
const signing = prepareRootPermissionSigningRequest({
    environment: deployment.environment, accountOwnerSmartAccount: payer, delegate: agent.address,
    policy: purchasePolicy(quote, 750000n), startDate,
});
async function root() {
    const signature = await owner.signTypedData(signing.typedData);
    return assembleRootPermission({role: signing.role, unsignedDelegation: signing.unsignedDelegation, signature, createdAt: startDate});
}

describe("live marketplace quote", () => {
    test("a fresh shelf and the trusted signers agree with the card", async () => {
        const upstream = service();
        const response = await marketplaceCheckout(post(ref), "quote", upstream);
        expect(parseQuote(await response.json(), {shop, item})).toEqual(quote);
        expect(upstream.calls.map(c => c.url)).toEqual([path, FACILITATOR + "/supported"]);
        for (const {init} of upstream.calls) {
            expect(init).toMatchObject({credentials: "omit", redirect: "manual", method: "GET", cache: "no-store"});
            expect(init?.headers).toEqual({Accept: "application/json"});
        }
        for (const change of [{price: "0.50"}, {description: "moved"}, {shop: "other"}, {payTo: zeroAddress}, {name: "coffee"}]) {
            expect(() => parseQuote({...quote, listing: {...listing, ...change}}, {shop, item})).toThrow("listing_changed");
        }
        for (const facilitators of [[], [zeroAddress], [signer, "invalid"], Array(17).fill(signer)]) {
            expect(() => parseQuote({listing, facilitators}, {shop, item})).toThrow("listing_changed");
        }
    });
    test("unlisted identifiers, extra parameters and caller-selected destinations are refused before fetching", async () => {
        const upstream = service();
        for (const data of [{...ref, slug: "mapae-arcade"}, {...ref, key: "../other"}, {...ref, url: listing.url}]) {
            expect((await marketplaceCheckout(post(data), "quote", upstream)).status).toBe(400);
        }
        for (const data of [{listing: {...listing, url: "https://api.example.com/other"}, signature: null}, {listing, signature: "bad"}, {listing, signature: null, to: listing.url}]) {
            expect((await marketplaceCheckout(post(data), "purchase", upstream)).status).toBe(400);
        }
        expect(upstream.calls).toHaveLength(0);
    });
    test("network, asset, recipient, facilitator, price and catalog changes block a purchase", async () => {
        for (const changes of [
            {network: "eip155:1"}, {asset: payer}, {payTo: signer}, {facilitator: SELLER_ORIGIN}, {slug: "renamed"},
            {items: []}, {items: [...shelf.items, ...shelf.items]}, {items: [{...item, url: listing.url, price: "0.50"}]},
            {items: [{...item, url: listing.url, price: "1.25"}]}, {items: [{...item, url: path + "/coffee"}]},
        ]) {
            const upstream = service({...shelf, ...changes});
            expect((await marketplaceCheckout(post({listing, signature: null}), "purchase", upstream)).status).toBe(409);
            expect(upstream.calls.map(c => c.url)).toEqual([path]);
        }
    });
    test("an external service must match its registry origin, does not receive cookies and cannot redirect", async () => {
        const origin = "https://api.example.com", url = origin + "/report";
        const external = {...listing, external: true, url};
        const registry = {...shelf, origin, kind: "external", payTo: signer, items: [{...item, url, payTo}]};
        const upstream = service(registry, () => Response.redirect(SELLER_ORIGIN), url);
        expect((await marketplaceCheckout(post(ref), "quote", upstream)).status).toBe(200);
        const response = await marketplaceCheckout(post({listing: external, signature: null}), "purchase", upstream);
        expect(response.status).toBe(502);
        expect(response.headers.get("location")).toBeNull();
        expect(upstream.calls.at(-1)).toMatchObject({url, init: {headers: {}, credentials: "omit", redirect: "manual"}});
        expect((await marketplaceCheckout(post({listing: {...external, url: origin + "/other"}, signature: null}), "purchase", upstream)).status).toBe(409);
        for (const bad of ["http://127.0.0.1/", "https://localhost/", url + "?x=1", "file:///tmp/foo"]) {
            expect(parseListing({...external, url: bad})).toBeNull();
        }
        const mismatch = service({...registry, origin: "https://other.example.com"});
        await expect(marketplaceCheckout(post(ref), "quote", mismatch)).rejects.toThrow("url");
        expect(mismatch.calls.some(c => c.url === url)).toBe(false);
    });
    test("only a bounded challenge can reach a wallet", async () => {
        for (const status of [200, 302, 400, 500]) {
            const upstream = service(shelf, () => new Response("secret", {status, headers: {"Set-Cookie": "bad"}}));
            const reply = await marketplaceCheckout(post({listing, signature: null}), "purchase", upstream);
            expect(reply.ok).toBe(false);
            expect(reply.headers.get("set-cookie")).toBeNull();
            expect(await reply.text()).toBe("");
        }
        const large = service(shelf, () => new Response("x".repeat(65537), {status: 402}));
        expect((await marketplaceCheckout(post({listing, signature: null}), "purchase", large)).status).toBe(502);
    });
});

describe("single-purchase permission", () => {
    test("the wallet review is derived from the signed digest and the lifetime cap is the exact item price", () => {
        expect(() => purchasePolicy(quote, 749999n)).toThrow("budget");
        expect(purchasePolicy(quote, 5000000n)).toMatchObject({
            token: MOCK_USDC.address, recipient: payTo, periodAmount: 750000n, lifetimeTotalAmount: 750000n,
            periodDurationSeconds: 60, expiresAfterSeconds: 300,
        });
        const typed = signing.typedData;
        expect(transferReview(typed)).toEqual({recipient: payTo, total: "0.75", expires: startDate + GRANT_SECONDS});
        expect(transferReview({...typed, domain: {...typed.domain, chainId: 1}})).toBeUndefined();
        expect(transferReview({...typed, domain: {...typed.domain, verifyingContract: owner.address}})).toBeUndefined();
        expect(transferReview({...typed, message: {...typed.message, caveats: []}})).toBeUndefined();
    });
    test("the sponsor receives only one signed root and no browser metadata", async () => {
        const upstream = service(shelf, () => Response.json({secret: true}), FACILITATOR + "/bootstrap");
        const {permissionContext} = await root();
        for (const body of [{permissionContext, payer}, {permissionContext: "0x01"}, {permissionContext: "0x" + "ab".repeat(320)}, {payer}]) {
            expect((await marketplaceCheckout(post(body), "bootstrap", upstream)).status).toBe(400);
        }
        expect(upstream.calls).toHaveLength(0);
        expect(await (await marketplaceCheckout(post({permissionContext}), "bootstrap", upstream)).json()).toEqual({ok: true});
        expect(upstream.calls[0]?.init).toMatchObject({method: "POST", redirect: "manual", credentials: "omit", headers: {"Content-Type":"application/json"}, body: JSON.stringify({permissionContext})});
    });
    test("any different quote or untrusted facilitator stops before the wallet", async () => {
        let prompts = 0;
        for (const change of [{amount: "749999"}, {amount: "750001"}, {payTo: payer}, {asset: payer}, {network: "eip155:1"}]) {
            const transport = (async (_url, _init) => Response.json({...terms, accepts: [{...offer, ...change}]}, {status: 402})) as typeof fetch;
            expect((await requestProduct(quote, async () => {prompts++; throw new Error();}, transport)).ok).toBe(false);
        }
        expect((await requestProduct({...quote, facilitators: [payer]}, async () => {prompts++; throw new Error();}, (async (_url, _init) => required()) as typeof fetch)).ok).toBe(false);
        expect(prompts).toBe(0);
    });
    test("a real local x402 leaf crosses the relay exactly once with no active content or credentials", async () => {
        const {permissionContext} = await root();
        const provider = createMapaeDelegationProvider({
            account: agent, parentPermissionContext: permissionContext, environment: deployment.environment, facilitatorAddresses: [signer],
        });
        const upstream = service(shelf, () => new Response("<b>Tea</b>", {headers: {"Content-Type": "text/html", "Set-Cookie": "bad", "Location": "https://other.example.com"}}));
        const requests: (string | null)[] = [];
        const transport = (async (_url, init) => {
            const signature = new Headers(init?.headers).get(PAYMENT_SIGNATURE_HEADER);
            requests.push(signature);
            return marketplaceCheckout(post({listing, signature}), "purchase", signature ? upstream : service());
        }) as typeof fetch;
        const result = await requestProduct(quote, provider, transport);
        expect(requests).toHaveLength(2);
        expect(requests[0]).toBeNull();
        const signature = requests[1]!;
        expect(signature.length).toBeGreaterThan(100);
        expect(result.ok && result.resource).toBe("<b>Tea</b>");
        expect(upstream.calls.map(c => c.url)).toEqual([path, listing.url]);
        expect(upstream.calls[1]!.init?.headers).toEqual({[PAYMENT_SIGNATURE_HEADER]: signature});
        const payload = decodePaymentHeader(signature);
        const checked = validateDelegatedPayment({x402Version: 2, paymentPayload: payload, paymentRequirements: offer}, {
            delegationManager: manager, facilitator: signer, maxAmount: 750000n,
        });
        expect(checked.payer).toBe(payer);
        expect(checked.amount).toBe(750000n);
        expect(decodeDelegations(checked.paymentPayload.payload.permissionContext)).toHaveLength(2);
        expect((await marketplaceCheckout(post({permissionContext: checked.paymentPayload.payload.permissionContext}), "bootstrap", upstream)).status).toBe(400);
        for (const change of [{price: "0.01"}, {payTo: signer}]) {
            expect((await marketplaceCheckout(post({listing: {...listing, ...change}, signature}), "purchase", upstream)).status).toBe(400);
        }
        const changed = service({...shelf, payTo: signer});
        expect((await marketplaceCheckout(post({listing, signature}), "purchase", changed)).status).toBe(409);
        expect(changed.calls.map(c => c.url)).toEqual([path]);
        const large = service(shelf, () => new Response("x".repeat(RESOURCE_BYTES * 2), {headers: {
            "Content-Type": "text/html", "Set-Cookie": "private", "Location": "https://other.example.com", [PAYMENT_RESPONSE_HEADER]: "receipt",
        }}));
        const response = await marketplaceCheckout(post({listing, signature}), "purchase", large);
        expect(response.headers.get("set-cookie")).toBeNull();
        expect(response.headers.get("location")).toBeNull();
        expect(response.headers.get("content-type")).toContain("text/plain");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get(PAYMENT_RESPONSE_HEADER)).toBe("receipt");
        expect((await response.arrayBuffer()).byteLength).toBe(RESOURCE_BYTES + 1);
    });
    test("the worker retains one sealed response even if the browser never reads its reply", async () => {
        using local = marketTestDb();
        const {permissionContext} = await root();
        const provider = createMapaeDelegationProvider({
            account: agent, parentPermissionContext: permissionContext, environment: deployment.environment, facilitatorAddresses: [signer],
        });
        let header = "";
        await requestProduct(quote,provider,(async (_url,init)=>{
            const signed = new Headers(init?.headers).get(PAYMENT_SIGNATURE_HEADER);
            if (!signed) return required();
            header=signed;
            return new Response("ok");
        }) as typeof fetch);
        const jobs: Promise<void>[] = [];
        const result = JSON.stringify({message:"주문 보관".repeat(2000)});
        const taskKey="0f".repeat(32);
        const source = service(shelf,()=>new Response(result,{headers:{"Content-Type":"application/json"}}));
        const rt={...source,db:local.db,taskKey,defer:(work:Promise<void>)=>jobs.push(work)};
        const request=post({listing,signature:header});
        const response=await marketplaceCheckout(request,"purchase",rt);
        expect(response.bodyUsed).toBeFalse();
        await response.body?.cancel();
        expect(jobs).toHaveLength(2);
        await Promise.all(jobs);
        const row=local.sqlite.query("SELECT leaf,original,http_status FROM market_deliveries").get() as {leaf:Hex;original:string;http_status:number};
        expect(row.http_status).toBe(200);
        expect(row.original).not.toContain("주문 보관");
        const seal=await vault(taskKey);
        expect(await seal.open(label(payer,row.leaf,"original"),row.original)).toEqual({text:result,truncated:false});
        await expect(seal.open(label(payer,row.leaf,"reply"),row.original)).rejects.toThrow();
        await expect(seal.open(label(signer,row.leaf,"original"),row.original)).rejects.toThrow();
        const restarted={...rt,db:local.db};
        expect((await marketplaceCheckout(post({listing,signature:header}),"purchase",restarted)).status).toBe(409);
        expect(source.calls.filter(c=>c.url===listing.url)).toHaveLength(1);
    });
    test("a sale is counted before the seller is asked, once, and only for a leaf the root's delegate really signed", async () => {
        using state = marketTestDb();
        const sales = () => state.sqlite.query("SELECT payer, delivered FROM market_sales").all();
        const {permissionContext} = await root();
        const provider = createMapaeDelegationProvider({
            account: agent, parentPermissionContext: permissionContext, environment: deployment.environment, facilitatorAddresses: [signer],
        });
        const seen: unknown[][] = [], deferred: Promise<void>[] = [];
        const upstream = service(shelf, () => {seen.push(sales()); return new Response("Tea");});
        const shopping = {...upstream, db: state.db, defer: (job: Promise<void>) => {deferred.push(job);}};
        const pay = async (signature: string) => {
            const {status} = await marketplaceCheckout(post({listing, signature}), "purchase", shopping);
            await Promise.all(deferred.splice(0));
            return status;
        };
        let header = "";
        await requestProduct(quote, provider, (async (_url, init) => {
            const signature = new Headers(init?.headers).get(PAYMENT_SIGNATURE_HEADER);
            if (!signature) return required();
            header = signature;
            return new Response("Tea");
        }) as typeof fetch);
        const payment = decodePaymentHeader(header);
        if (!("permissionContext" in payment.payload)) throw new Error("no delegation");
        const {payload} = payment;
        const [leaf, parent] = decodeDelegations(payload.permissionContext) as [ReturnType<typeof decodeDelegations>[0], ReturnType<typeof decodeDelegations>[0]];
        const utf8 = new TextEncoder();
        const capture = (text:string) => archivePayload(utf8.encode(text),true,header);
        for (const value of [header,payload.permissionContext,leaf.signature,parent.signature,leaf.signature.toUpperCase().slice(2)])
            expect(capture(JSON.stringify({report:{value}}))).toEqual({invalid:true});
        expect(capture(JSON.stringify({r:leaf.signature}).replace("0x","\\u0030x"))).toEqual({invalid:true});
        const original = '{"total":9007199254740993,"part":"한글"}';
        expect(capture(original)).toEqual({text:original,truncated:false});
        expect(capture('{"report":')).toEqual({invalid:true});
        expect(capture("한".repeat(22000))).toEqual({truncated:true});
        const forge = (signature: Hex, delegate = parent.delegate) => encodePaymentHeader({...payment,
            payload: {...payload, permissionContext: encodeDelegations([{...leaf, signature}, {...parent, delegate}])}} as typeof payment);
        const {r, s, yParity} = parseSignature(leaf.signature);
        const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
        // The seller and the facilitator are the ones to refuse a payment. The relay only declines to count it.
        for (const forged of [
            forge(await owner.signTypedData(typed(leaf))),
            forge(("0x" + "ab".repeat(65)) as Hex),
            forge(leaf.signature, owner.address),
            forge(serializeSignature({r, s: toHex(order - BigInt(s), {size: 32}), yParity: 1 - yParity})),
        ]) expect(await pay(forged)).toBe(200);
        expect(seen).toEqual([[], [], [], []]);
        const concurrent = await Promise.all([pay(header),pay(header)]);
        expect(concurrent.sort()).toEqual([200,409]);
        expect(await pay(header)).toBe(409);
        expect(seen.slice(4)).toEqual([[{payer, delivered: 0}]]);
        expect(sales()).toEqual([{payer, delivered: 1}]);
    });
});

describe("settlement and recovery", () => {
    const tx: Hex = toHex(900n, {size: 32});
    const order: Order = {...ref, owner: owner.address, payer, payTo, agent: agent.address, price: "0.75", startBlock: "100", expires: startDate + 300, state: "pending"};
    test("the persisted reference is wallet scoped, public only and cannot carry a response, prompt or signing material", () => {
        const unsafe = {...order, privateKey: "secret", permissionContext: "secret", query: "personal", text: "content",
            delivery: {text: "seller"}, signature: "secret", token: "token", payerKey: "key", url: "https://other.example"};
        expect(orderFields(unsafe, owner.address)).toEqual(order);
        const settled: Order = {...order, state: "settled", transaction: tx};
        expect(orderFields(settled, owner.address)).toEqual(settled);
        expect(() => orderFields(order, agent.address)).toThrow("invalid_order");
        for (const invalid of [
            {payer: "0x"}, {agent: zeroAddress}, {state: "settled"}, {price: "-1"}, {state: "other"}, {expires: 1.5},
            {transaction: "not a hash"}, {startBlock: "0x42"}, {key: "x/y"}, {slug: "mapae-arcade"},
        ]) expect(() => orderFields({...order, ...invalid}, owner.address)).toThrow("invalid_order");
    });

    test("confirmation needs the exact transfer and this order’s one-use root from the deployed manager", () => {
        const transfer = {
            address: MOCK_USDC.address, data: toHex(750000n, {size: 32}),
            topics: encodeEventTopics({abi: erc20Abi, eventName: "Transfer", args: {from: payer, to: payTo}}),
        } as Log<bigint, number, false>;
        const redeemed = {
            address: manager,
            data: encodeAbiParameters([REDEEMED_DELEGATION_EVENT.inputs[2]], [{
                authority: ROOT_AUTHORITY, delegate: agent.address, delegator: payer, caveats: [], signature: "0x", salt: 1n,
            }]),
            topics: encodeEventTopics({abi: [REDEEMED_DELEGATION_EVENT], eventName: "RedeemedDelegation", args: {rootDelegator: payer, redeemer: signer}}),
        } as Log<bigint, number, false>;
        const receipt = {status: "success" as const, blockNumber: 101n, logs: [redeemed, transfer]};
        expect(confirmsOrder(order, receipt)).toBe(true);
        expect(confirmsOrder({...order, agent: signer}, receipt)).toBe(false);
        expect(confirmsOrder({...order, payTo: signer}, receipt)).toBe(false);
        expect(confirmsOrder({...order, price: "0.76"}, receipt)).toBe(false);
        expect(confirmsOrder(order, {...receipt, status: "reverted"})).toBe(false);
        expect(confirmsOrder(order, {...receipt, blockNumber: 99n})).toBe(false);
        for (const logs of [[redeemed], [transfer], [redeemed, transfer, transfer], [{...redeemed, address: signer}, transfer], [redeemed, {...transfer, address: signer}]]) {
            expect(confirmsOrder(order, {...receipt, logs})).toBe(false);
        }
    });
});

describe("unsigned diagnostics", () => {
    test("only reads a current product and sends no wallet, session or payment information", async () => {
        const backend = service();
        const response = await marketplaceCheckout(post({listing, values:{}}), "diagnose", backend);
        expect(await response.json()).toMatchObject({ok:true, status:402, amount:"750000", payTo, signers:1});
        expect(backend.calls.map(c => c.url)).toEqual([path, FACILITATOR + "/supported", listing.url]);
        for (const {init} of backend.calls) {
            expect(init?.method).toBe("GET");
            expect(init?.credentials).toBe("omit");
            for (const key of ["Cookie", "Authorization", PAYMENT_SIGNATURE_HEADER]) expect(new Headers(init?.headers).has(key)).toBe(false);
        }
    });
    test("rejects modified inputs, changed listings and a mismatched lower offer", async () => {
        const backend = service();
        for (const data of [{listing,values:{q:"extra"}}, {listing,values:{}, signature:"anything"}]) {
            expect((await marketplaceCheckout(post(data),"diagnose",backend)).status).toBe(400);
        }
        expect(backend.calls).toHaveLength(0);
        const changed = await marketplaceCheckout(post({listing:{...listing, price:"0.8"},values:{}}),"diagnose",backend);
        expect(await changed.json()).toMatchObject({ok:false, stage:"listing"});
        const lower = service(shelf, () => Response.json({...terms,accepts:[{...offer,amount:"10"}]}, {status:402}));
        expect(await (await marketplaceCheckout(post({listing,values:{}}),"diagnose",lower)).json()).toMatchObject({ok:false, code:"OFFER_MISMATCH"});
    });
});

test("hosted task tickets are displayed only for the exact product and verified transaction", () => {
    const ref = {slug:"tea-house",key:"matcha"};
    const transaction = toHex(23,{size:32});
    const code = "m4tcha0123456789";
    const text = JSON.stringify({ticket:{code,transaction,shop:{slug:ref.slug},item:{key:ref.key}}});
    expect(ticketCode(text,ref,transaction)).toBe(code);
    expect(ticketCode(text,{...ref,key:"latte"},transaction)).toBeNull();
    expect(ticketCode(text,ref,toHex(24,{size:32}))).toBeNull();
    expect(ticketCode(text,ref,null)).toBeNull();
    expect(ticketCode(text.replace(code,"<script>"),ref,transaction)).toBeNull();
});
