import {rememberedKeyArcade, rememberKeyArcade} from "./faucet-origin-store";
import {afterEach, describe, expect, test} from "bun:test";
import {Database} from "bun:sqlite";
import {readFileSync} from "node:fs";
import {getAddress, type Address} from "viem";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";
import {faucetHintUrl} from "../arcade/faucet-hint";
import {profileRepository, type ProfileRepository} from "../arcade/profile/repository";
import {d1} from "../arcade/profile/test-db";
import {FAUCET_ORIGIN, faucetApi, type FaucetApiDependencies} from "../faucet/api";
import {BROWSER_KEY_STORAGE_KEY, createBrowserKeyProvider, type BrowserKeyRequest, type KeyStore} from "./browser-key-connector";
import {
    arcadeConnectUrl, arcadeOrigins, arcadeSignUrl, faucetConnectedUrl, FAUCET_HANDOFF_COPY, marketKeyOrigin, parseArcadeFaucetRequest, parseFaucetArrival, signFaucetLogin,
} from "./faucet-handoff";
import {derivePayerAccount} from "./grant";
import {createConfig, createStorage, http} from "wagmi";
import {connect, reconnect} from "wagmi/actions";
import {browserKey} from "./browser-key-connector";
import {chain} from "./config";
import {browserKeyOwner, runArcadeHandoff} from "./faucet-handoff";

const ARCADES = ["https://mapae.io", "https://app.mapae.io"];
const FAUCET = "https://faucet.mapae.io";
const now = 1_790_870_000_000;

/** One origin's localStorage: a plain map, so the test can see exactly what each origin holds. */
function originStore(): KeyStore & {values: Map<string, string>} {
    const values = new Map<string, string>();
    return {values, getItem: (k) => values.get(k) ?? null, setItem: (k, v) => {values.set(k, v);}};
}

const dbs: Database[] = [];
afterEach(() => {for (const db of dbs.splice(0)) db.close();});
function repo(): ProfileRepository {
    const db = new Database(":memory:");
    dbs.push(db);
    db.exec(readFileSync(new URL("../../schema/arcade.sql", import.meta.url), "utf8"));
    return profileRepository(d1(db));
}

/**
 * The faucet service behind the Worker, reduced to the one rule this ticket is about: where a claim lands.
 * It is the service's own rule (apps/faucet/claims.ts: `kind === "musdc" ? chain.payer(owner) : owner`, with
 * `payer` = `ownerPayerAccount(deployment.environment, owner)` as in apps/faucet/index.ts), and it records
 * every body the Worker forwards so the test can see no key went anywhere.
 */
function service() {
    const bodies: string[] = [];
    const fetcher = async (url: string, init?: RequestInit) => {
        const body = typeof init?.body === "string" ? init.body : "";
        bodies.push(body);
        if (url.startsWith("https://challenges.cloudflare.com/")) {
            const {response} = JSON.parse(body) as {response: string};
            const [kind, owner] = response.split(":");
            return Response.json({success: true, hostname: "faucet.mapae.io", action: `claim-${kind}`, cdata: owner});
        }
        const path = url.slice("https://facilitator.mapae.io/faucet".length);
        if (path === "/claims") {
            const claim = JSON.parse(body) as {kind: "eth" | "musdc"; owner: Address};
            const recipient = claim.kind === "musdc" ? await derivePayerAccount(getAddress(claim.owner)) : getAddress(claim.owner);
            return Response.json({kind: claim.kind, state: "confirmed", amount: "1000", recipient, transaction: `0x${"ab".repeat(32)}`, nextAt: now + 1});
        }
        return Response.json({reason: "unavailable"}, {status: 503});
    };
    return {fetcher, bodies};
}

const deps = (repository: ProfileRepository, fetcher: FaucetApiDependencies["fetcher"]): FaucetApiDependencies =>
    ({repo: repository, serviceToken: "s".repeat(40), ipSalt: "n".repeat(40), turnstileSecret: "secret", siteKey: "site", fetcher, now});
const call = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    new Request(`${FAUCET_ORIGIN}/api/faucet${path}`, {method: "POST", headers: {Origin: FAUCET_ORIGIN, "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.7", ...headers}, body: JSON.stringify(body)});
const cookie = (r: Response, name: string) => r.headers.getSetCookie().find((v) => v.startsWith(name + "="))?.split(";")[0] ?? "";

describe("a walletless Arcade visitor at the faucet", () => {
    test("ETH lands on the Arcade browser key's address and mUSDC on its payer, and the key never leaves the Arcade origin", async () => {
        // The Arcade origin made the key when the visitor pressed 「설치 없이 바로 놀기」; the faucet origin holds nothing.
        const arcadeStore = originStore(), faucetStore = originStore();
        const confirms: BrowserKeyRequest[] = [];
        const arcadeKey = createBrowserKeyProvider({store: arcadeStore, confirm: async (r) => {confirms.push(r); return true;}, fetchFn: () => {throw new Error("no RPC in this test");}});
        const [owner] = await arcadeKey.request({method: "eth_requestAccounts"}) as Address[];
        const key = arcadeStore.values.get(BROWSER_KEY_STORAGE_KEY)!;
        expect(privateKeyToAccount(key as `0x${string}`).address).toBe(owner!);
        const faucetKey = createBrowserKeyProvider({store: faucetStore, confirm: async () => true});
        expect(await faucetKey.request({method: "eth_accounts"})).toEqual([]);

        // 1. The Arcade's own faucet hint, for a browser-key player, names the address and this origin.
        const hint = faucetHintUrl("ko", "eth", {owner: owner!, arcade: "https://mapae.io"});
        const arrival = parseFaucetArrival(new URL(hint).hash, ARCADES);
        expect(arrival).toMatchObject({kind: "arcade-key", tab: "eth", owner, arcade: "https://mapae.io"});
        if (arrival.kind !== "arcade-key") throw new Error("unreachable");

        // 2. The faucet asks its own Worker for a challenge for that address and sends the message to the Arcade.
        const repository = repo(), {fetcher, bodies} = service();
        const challenge = await faucetApi(call("/challenge", {address: arrival.owner}), deps(repository, fetcher));
        expect(challenge.status).toBe(200);
        const {message} = await challenge.json() as {message: string};
        const signUrl = arcadeSignUrl(arrival.arcade, "ko", arrival.tab, message);
        expect(new URL(signUrl).origin).toBe("https://mapae.io");
        const asked = parseArcadeFaucetRequest(new URL(signUrl).hash);
        expect(asked).toEqual({kind: "sign", tab: "eth", message});
        if (asked?.kind !== "sign") throw new Error("unreachable");

        // 3. The Arcade signs with its key after the in-page confirm and returns only the signature, to the faucet.
        const back = await signFaucetLogin(arcadeKey, {message: asked.message, tab: asked.tab, locale: "ko", arcade: "https://mapae.io"}, FAUCET);
        expect(confirms).toHaveLength(1);
        expect(confirms[0]).toMatchObject({kind: "message", domain: "faucet.mapae.io"});
        expect(new URL(back).origin).toBe(FAUCET);
        const signed = parseFaucetArrival(new URL(back).hash, ARCADES);
        if (signed.kind !== "signed") throw new Error(`expected a signature, got ${signed.kind}`);
        expect(signed.owner).toBe(owner!);

        // 4. The faucet logs in with it as with any wallet, then claims: session, Turnstile and limits all apply.
        const login = await faucetApi(call("/login", {signature: signed.signature}, {Cookie: cookie(challenge, "__Host-mapae-faucet-challenge")}), deps(repository, fetcher));
        expect(login.status).toBe(200);
        expect(await login.json() as unknown).toEqual({owner: owner!.toLowerCase()});
        const session = {Cookie: cookie(login, "__Host-mapae-faucet-session"), "X-Mapae-Wallet": owner!};
        const claims: Record<string, {recipient: string}> = {};
        for (const kind of ["eth", "musdc"] as const) {
            const response = await faucetApi(call("/claim", {kind, turnstile: `${kind}:${owner!.toLowerCase()}`, missions: []}, {Cookie: session.Cookie, "X-Mapae-Wallet": session["X-Mapae-Wallet"]}), deps(repository, fetcher));
            expect(response.status).toBe(200);
            claims[kind] = await response.json() as {recipient: string};
        }
        expect(getAddress(claims["eth"]!.recipient)).toBe(owner!);
        expect(getAddress(claims["musdc"]!.recipient)).toBe(await derivePayerAccount(owner!));

        // The key is in the Arcade store only: not in any URL, fragment, request body, or the faucet store.
        const lower = key.toLowerCase().slice(2);
        for (const text of [hint, signUrl, back, ...bodies]) expect(text.toLowerCase()).not.toContain(lower);
        expect(faucetStore.values.size).toBe(0);
    });

    test("a claim without the faucet session is still refused: the address in the link is not a login", async () => {
        const owner = privateKeyToAccount(generatePrivateKey()).address, {fetcher} = service();
        const response = await faucetApi(call("/claim", {kind: "eth", turnstile: `eth:${owner.toLowerCase()}`, missions: []}, {"X-Mapae-Wallet": owner}), deps(repo(), fetcher));
        expect(response.status).toBe(401);
    });

    test("the Arcade refuses to sign anything but this faucet's sign-in for its own key", async () => {
        const store = originStore(), confirms: unknown[] = [];
        const key = createBrowserKeyProvider({store, confirm: async (r) => {confirms.push(r); return true;}});
        const [owner] = await key.request({method: "eth_requestAccounts"}) as Address[];
        const other = privateKeyToAccount(generatePrivateKey()).address;
        const siwe = (domain: string, address: string) => `${domain} wants you to sign in with your Ethereum account:\n${address}\n\nSign in.\n\nURI: https://${domain}/\nVersion: 1\nChain ID: 91342\nNonce: abcdefgh12345678\nIssued At: 2026-12-11T00:00:00.000Z`;
        await expect(signFaucetLogin(key, {message: siwe("evil.test", owner!), tab: "eth", locale: "en", arcade: "https://mapae.io"}, FAUCET)).rejects.toThrow("not_a_faucet_login");
        await expect(signFaucetLogin(key, {message: siwe("faucet.mapae.io", other), tab: "eth", locale: "en", arcade: "https://mapae.io"}, FAUCET)).rejects.toThrow("not_a_faucet_login");
        expect(confirms).toHaveLength(0);
        const empty = createBrowserKeyProvider({store: originStore(), confirm: async () => true});
        await expect(signFaucetLogin(empty, {message: siwe("faucet.mapae.io", owner!), tab: "eth", locale: "en", arcade: "https://mapae.io"}, FAUCET)).rejects.toThrow("no_browser_key");
    });

    test("only Arcade origins are trusted as the key's home, and the older #eth link still opens the ETH tab", () => {
        const owner = privateKeyToAccount(generatePrivateKey()).address;
        expect(parseFaucetArrival("#eth", ARCADES)).toEqual({kind: "plain", tab: "eth"});
        expect(parseFaucetArrival("", ARCADES)).toEqual({kind: "plain", tab: undefined});
        expect(parseFaucetArrival(`#tab=eth&owner=${owner}&arcade=https%3A%2F%2Fevil.test`, ARCADES)).toEqual({kind: "plain", tab: "eth"});
        expect(parseFaucetArrival(`#tab=musdc&owner=${owner}&arcade=https%3A%2F%2Fapp.mapae.io`, ARCADES)).toMatchObject({kind: "arcade-key", arcade: "https://app.mapae.io"});
        expect(parseFaucetArrival(`#owner=${owner}&signature=0x12`, ARCADES)).toEqual({kind: "plain", tab: "musdc"});
        expect(faucetConnectedUrl(owner, "musdc", "en", "https://app.mapae.io", FAUCET)).toBe(`${FAUCET}/#tab=musdc&owner=${owner}&arcade=https%3A%2F%2Fapp.mapae.io`);
        expect(parseArcadeFaucetRequest(new URL(arcadeConnectUrl("ko", "eth", "https://mapae.io")).hash)).toEqual({kind: "connect", tab: "eth"});
        expect(new URL(arcadeConnectUrl("ko", "eth", "https://mapae.io")).pathname).toBe("/ko/arcade");
    });

    test("a disconnect or reload still leads back to the Arcade origin that holds the key, and to nowhere else", () => {
        const kept = new Map<string, string>(), before = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
        Object.defineProperty(globalThis, "sessionStorage", {configurable: true, value: {getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => {kept.set(k, v);}}});
        try {
            expect(rememberedKeyArcade()).toBeUndefined();
            rememberKeyArcade("https://app.mapae.io");
            rememberKeyArcade(undefined);
            expect(rememberedKeyArcade()).toBe("https://app.mapae.io");
            for (const invalid of ["https://evil.example", "https://marketplace.mapae.io", "https://app.mapae.io/#signature=fixture"]) {
                rememberKeyArcade(invalid);
                expect([...kept.values()]).toEqual(["app"]);
            }
            rememberKeyArcade("https://mapae.io");
            expect([...kept.values()]).toEqual(["landing"]);
            expect(rememberedKeyArcade()).toBe("https://mapae.io");
            kept.set("mapae-faucet-key-arcade", "https://evil.example");
            expect(rememberedKeyArcade()).toBeUndefined();
        } finally {if (before) Object.defineProperty(globalThis, "sessionStorage", before); else Reflect.deleteProperty(globalThis, "sessionStorage");}
        // Storage can be blocked outright; the chooser then leads to the main Arcade.
        expect(rememberedKeyArcade()).toBeUndefined();
    });

    test("every new sentence exists in Korean and English", () => {
        const ko = FAUCET_HANDOFF_COPY.ko, en = FAUCET_HANDOFF_COPY.en;
        expect(Object.keys(ko).sort()).toEqual(Object.keys(en).sort());
        const sentences = (copy: typeof ko) => Object.entries({...copy, ...copy.arcadeKeyEntry, arcadeKeyEntry: undefined})
            .flatMap(([key, value]) => value === undefined ? [] : [[key, typeof value === "function" ? value("0x12…34") : value] as const]);
        const english = new Map(sentences(en));
        for (const [key, text] of sentences(ko)) {
            expect(text.length).toBeGreaterThan(0); expect(english.get(key)?.length).toBeGreaterThan(0); expect(english.get(key)).not.toBe(text);
        }
    });
});

/**
 * The product step the Arcade's handoff page runs (FaucetHandoff → runArcadeHandoff), on a real wagmi config
 * with the real browser-key connector, in each state Web3Providers' reconnect-on-load can leave it in.
 * Regression: `connect` on an already-reconnected browser key threw ConnectorAlreadyConnectedError and the
 * page showed "refused" without signing.
 */
describe("the Arcade handoff page with a stored browser key", () => {
    function arcadeConfig() {
        const store = originStore(), memory = new Map<string, string>(), confirms: BrowserKeyRequest[] = [];
        const config = createConfig({
            chains: [chain], ssr: false, transports: {[chain.id]: http("https://rpc.invalid")},
            storage: createStorage({storage: {getItem: k => memory.get(k) ?? null, setItem: (k, v) => {memory.set(k, v);}, removeItem: k => {memory.delete(k);}}}),
            connectors: [browserKey({store: () => store, confirm: async r => {confirms.push(r); return true;}, fetchFn: () => {throw new Error("no RPC in this test");}})],
        });
        const connector = config.connectors.find(c => c.id === "browser-key")!;
        return {config, connector, store, confirms};
    }
    async function seededKey() {
        // The visitor pressed 「설치 없이 바로 놀기」 on an earlier visit: the key is stored and wagmi remembers the connector.
        const arcade = arcadeConfig();
        const [owner] = (await connect(arcade.config, {connector: arcade.connector})).accounts as readonly Address[];
        return {...arcade, owner: owner!};
    }
    async function signRequest(owner: Address) {
        const challenge = await faucetApi(call("/challenge", {address: owner}), deps(repo(), service().fetcher));
        const {message} = await challenge.json() as {message: string};
        return {kind: "sign" as const, tab: "musdc" as const, message};
    }

    for (const state of ["disconnected", "reconnected", "reconnecting"] as const) {
        test(`signs the faucet sign-in once with the stored key when wagmi is ${state}`, async () => {
            const seeded = await seededKey();
            // A fresh page load on the same origin: same store, new wagmi config (same persisted wagmi storage is not needed: the connector authorizes a stored key).
            const page = arcadeConfig();
            const key = seeded.store.values.get(BROWSER_KEY_STORAGE_KEY)!;
            page.store.setItem(BROWSER_KEY_STORAGE_KEY, key);
            let pending: Promise<unknown> | undefined;
            if (state === "reconnected") await reconnect(page.config);
            if (state === "reconnecting") {pending = reconnect(page.config); expect(page.config.state.status).not.toBe("connected");}
            if (state !== "disconnected") expect(page.config.state.status === "connected" || page.config.state.status === "reconnecting" || page.config.state.status === "connecting").toBe(true);

            const request = await signRequest(seeded.owner);
            const next = await runArcadeHandoff(page.config, page.connector, request, {locale: "en", arcade: "https://mapae.io"}, FAUCET);
            await pending;
            expect(page.confirms).toHaveLength(1);
            expect(page.confirms[0]).toMatchObject({kind: "message", domain: "faucet.mapae.io"});
            const signed = parseFaucetArrival(new URL(next).hash, ARCADES);
            if (signed.kind !== "signed") throw new Error(`expected a signature, got ${signed.kind}`);
            expect(signed.owner).toBe(seeded.owner);
            expect(next.toLowerCase()).not.toContain(key.toLowerCase().slice(2));
            expect(page.config.state.connections.get(page.connector.uid)?.accounts[0]).toBe(seeded.owner);
        });
    }

    test("the connect request returns the reconnected key's address without a second connect", async () => {
        const seeded = await seededKey();
        await reconnect(seeded.config);
        expect(seeded.config.state.current).toBe(seeded.connector.uid);
        expect(await browserKeyOwner(seeded.config, seeded.connector)).toBe(seeded.owner);
        const next = await runArcadeHandoff(seeded.config, seeded.connector, {kind: "connect", tab: "eth"}, {locale: "en", arcade: "https://app.mapae.io"}, FAUCET);
        expect(next).toBe(faucetConnectedUrl(seeded.owner, "eth", "en", "https://app.mapae.io", FAUCET));
        expect(seeded.confirms).toHaveLength(0);
    });

    test("the handoff component runs exactly this step", () => {
        const source = readFileSync(new URL("../arcade/FaucetHandoff.tsx", import.meta.url), "utf8");
        expect(source).toContain("runArcadeHandoff(config, browserKey, request");
        expect(source).not.toContain("connectAsync");
    });
});

describe("Marketplace faucet handoff", () => {
    test("a Marketplace browser wallet returns to its own localized root for signatures", () => {
        const market = "https://marketplace.mapae.io";
        const owner = privateKeyToAccount(generatePrivateKey()).address;
        expect(marketKeyOrigin(market)).toBe(true);
        expect(arcadeOrigins()).toContain(market);
        for (const locale of ["ko","en"] as const) {
            const hint = faucetHintUrl(locale, "musdc", {owner, arcade: market});
            const arrival = parseFaucetArrival(new URL(hint).hash);
            expect(arrival).toEqual({kind: "arcade-key", tab: "musdc", owner, arcade: market});
            const url = new URL(arcadeSignUrl(market, locale, "musdc", "faucet request"));
            expect(url.origin).toBe(market);
            expect(url.pathname).toBe(locale === "ko" ? "/ko" : "/");
            expect(url.search).toBe("");
            expect(parseArcadeFaucetRequest(url.hash)).toEqual({kind: "sign", tab: "musdc", message: "faucet request"});
        }
        for (const arcade of [market + ".example.org", "https://seller.mapae.io", "https://marketplace.mapae.io:443/other"]) {
            expect(marketKeyOrigin(arcade)).toBe(false);
            const hint = faucetHintUrl("en", "musdc", {owner, arcade});
            expect(parseFaucetArrival(new URL(hint).hash)).toEqual({kind: "plain", tab: "musdc"});
        }
    });
});
