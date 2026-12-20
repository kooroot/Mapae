import {expect, test} from "bun:test";
import {createDecipheriv, createECDH, hkdfSync, randomBytes, type ECDH} from "node:crypto";
import {marketTestDb} from "../market-test-db";
import {vault} from "../tasks/vault";
import {recordPrices} from "./alerts";
import {deliverPush, linkDevice, parseSubscription, pushKeys, unlinkDevice} from "./push";
import {markRead, profileFor, readInbox, saveWatch} from "./store";
import {defaults} from "./watch";

const now = Date.parse("2026-12-14T08:00:00Z"),
    taskKey = "01".repeat(32);
const url = "https://fcm.googleapis.com/fcm/send/test-123456789abcdef";
function client(endpoint = url) {
    const receiver = createECDH("prime256v1");
    const p256dh = receiver.generateKeys().toString("base64url");
    const auth = randomBytes(16).toString("base64url");
    return {receiver, subscription: {endpoint, keys: {auth, p256dh}, expirationTime: null}};
}

// Decode the RFC 8291 record independently using the simulated browser's private key.
function decode(body: Buffer, receiver: ECDH, auth: string) {
    const sender = body.subarray(21, 86);
    const shared = receiver.computeSecret(sender);
    const ikm = hkdfSync(
        "sha256",
        shared,
        Buffer.from(auth, "base64url"),
        Buffer.concat([Buffer.from("WebPush: info\0"), receiver.getPublicKey(), sender]),
        32,
    );
    const derive = (name: string, size: number) =>
        Buffer.from(hkdfSync("sha256", Buffer.from(ikm), body.subarray(0, 16), "Content-Encoding: " + name + "\0", size));
    const decrypt = createDecipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
    decrypt.setAuthTag(body.subarray(-16));
    const bytes = Buffer.concat([decrypt.update(body.subarray(86, -16)), decrypt.final()]);
    return JSON.parse(bytes.subarray(0, bytes.lastIndexOf(2)).toString("utf8"));
}

async function setup(state: ReturnType<typeof marketTestDb>) {
    const {db} = state,
        key = await vault(taskKey),
        {receiver, subscription} = client();
    await saveWatch(db, key, "one", {...defaults("UTC"), alerts: true}, null, now - 10);
    const profile = (await profileFor(db, "one"))!;
    expect(await linkDevice(db, key, profile, {subscription, locale: "ko"})).toBe(true);
    await recordPrices(db, {at: now - 1, coins: {BTC: {at: now - 1, check: {status: "unavailable"}, usd: 100, day: 4, hour: 1}}}, now);
    await recordPrices(db, {at: now, coins: {BTC: {at: now, check: {status: "unavailable"}, usd: 101, day: 5, hour: 1}}}, now);
    const page = await readInbox(db, key, "one", now, Number.MAX_SAFE_INTEGER);
    return {db, key, profile, receiver, subscription, device: page.profile!.device!, message: page.messages[0]!};
}

test("push subscriptions only accept recognized HTTPS browser endpoints and valid P-256 receiver keys", async () => {
    const {subscription} = client();
    for (const endpoint of [
        url,
        "https://updates.push.services.mozilla.com/wpush/v2/ABCDEFGHIJKLMNOP",
        "https://web.push.apple.com/abcdefghijklmnopqrst",
    ])
        expect((await parseSubscription({...subscription, endpoint}))?.endpoint).toBe(endpoint);
    for (const endpoint of [
        "http://fcm.googleapis.com/fcm/send/test-123456789abcdef",
        url + "/../other",
        url + "#else",
        url + "?x=1",
        "https://example.org/notify",
        "https://fcm.googleapis.com.example.org/fcm/send/test-123456789abcdef",
        "https://web.push.apple.com@elsewhere.invalid/abcdefghijklmnopqrst",
    ])
        expect(await parseSubscription({...subscription, endpoint})).toBeNull();
    expect(await parseSubscription({...subscription, keys: {...subscription.keys, auth: "bad"}})).toBeNull();
    expect(await parseSubscription({...subscription, keys: {...subscription.keys, p256dh: "A".repeat(87)}})).toBeNull();
});

test("VAPID identity persists across simultaneous signups, and subscriptions are encrypted and unique per device", async () => {
    using state = marketTestDb();
    const {db, key, subscription} = await setup(state);
    const [one, two] = await Promise.all([pushKeys(db, key), pushKeys(db, key)]);
    expect(one).toEqual(two);
    expect(one.publicKey).toHaveLength(87);
    expect(JSON.stringify(state.sqlite.query("SELECT * FROM market_brief_vapid").all())).not.toContain(one.privateKey);
    const saved = JSON.stringify(state.sqlite.query("SELECT * FROM market_brief_profiles").all());
    expect(saved).not.toContain(url);
    expect(saved).not.toContain(subscription.keys.auth);
    await saveWatch(db, key, "two", defaults("UTC"), null, now);
    expect(await linkDevice(db, key, (await profileFor(db, "two"))!, {subscription, locale: "en"})).toBe(false);
});

test("encrypted push contains only the alert preview, is claimed once and cannot follow redirects", async () => {
    using state = marketTestDb();
    const {db, key, receiver, subscription} = await setup(state);
    const calls: Request[] = [];
    const send = async (endpoint: string, init?: RequestInit) => {
        calls.push(new Request(endpoint, init));
        return new Response(null, {status: 201});
    };
    await Promise.all([deliverPush(db, key, now, send), deliverPush(db, key, now, send)]);
    await deliverPush(db, key, now + 600000, send);
    expect(calls).toHaveLength(1);
    const request = calls[0]!;
    expect(request.url).toBe(url);
    expect(request.redirect).toBe("manual");
    expect(request.method).toBe("POST");
    expect(request.headers.get("authorization")).toMatch(/^vapid t=.+, k=.+/);
    expect(request.headers.get("content-encoding")).toBe("aes128gcm");
    expect(request.headers.get("ttl")).toBe("900");
    const contents = decode(Buffer.from(await request.arrayBuffer()), receiver, subscription.keys.auth);
    expect(contents).toEqual({kind: "swing", locale: "ko", source: "CoinMarketCap", coin: "BTC", period: "day", change: 5, tag: request.headers.get("topic")});
    expect(contents.tag).toMatch(/^[a-f0-9]{24}$/);
});

test("expired devices are unlinked while their original inbox message remains readable", async () => {
    using state = marketTestDb();
    const {db, key, message} = await setup(state);
    await deliverPush(db, key, now, async () => new Response(null, {status: 410}));
    const page = await readInbox(db, key, "one", now, Number.MAX_SAFE_INTEGER);
    expect(page.profile!.device).toBeNull();
    expect(page.messages[0]).toEqual(message);
});

test("unlinking, replacing, reading and aging out each suppress queued delivery", async () => {
    for (const cause of ["unlink", "replace", "read", "expired"]) {
        using state = marketTestDb();
        const {db, key, profile, device, message} = await setup(state);
        if (cause === "unlink") await unlinkDevice(db, profile.id, device);
        if (cause === "replace") await linkDevice(db, key, profile, {subscription: client(url + "other").subscription, locale: "en"});
        if (cause === "read") await markRead(db, "one", message.id);
        let sent = 0;
        await deliverPush(db, key, cause === "expired" ? now + 3600001 : now, async () => {
            sent++;
            return new Response();
        });
        expect(sent).toBe(0);
        expect(state.sqlite.query("SELECT push_at FROM market_brief_messages").get()).toEqual({push_at: null});
    }
});

test("provider failures retry with backoff at most three times", async () => {
    using state = marketTestDb();
    const {db, key} = await setup(state);
    let sent = 0;
    for (const minute of [0, 1, 2, 3, 4, 5, 6, 7, 20])
        await deliverPush(db, key, now + minute * 60000, async () => {
            sent++;
            return new Response(null, {status: sent === 1 ? 429 : 503});
        });
    expect(sent).toBe(3);
    expect(state.sqlite.query("SELECT attempts,push_at FROM market_brief_messages").get()).toEqual({attempts: 3, push_at: null});
});
test("a settings change suppresses a pending alert even while the device remains linked", async () => {
    using state = marketTestDb();
    const {db, key, profile, device} = await setup(state);
    await saveWatch(db, key, "one", defaults("UTC"), profile.rev, now + 1);
    let sent = 0;
    await deliverPush(db, key, now + 2, async () => {
        sent++;
        return new Response();
    });
    expect(sent).toBe(0);
    expect((await profileFor(db, "one"))!.device).toBe(device);
});

test("daily push sends no holdings, headlines, addresses or inbox contents and drains queued batches", async () => {
    using state = marketTestDb();
    const {db, key, receiver, subscription, profile, device, message} = await setup(state);
    await markRead(db, "one", message.id);
    for (let i = 0; i < 7; i++)
        state.sqlite
            .query("INSERT INTO market_brief_messages(profile,event,created,content,device,push_at) VALUES(?,?,?,?,?,?)")
            .run(profile.id, "d:" + i, now, JSON.stringify({kind: "daily", coins: ["BTC"], stories: ["private title"]}), device, now);
    const contents: unknown[] = [];
    const send = async (_url: string, init?: RequestInit) => {
        contents.push(decode(Buffer.from(await new Response(init!.body).arrayBuffer()), receiver, subscription.keys.auth));
        return new Response(null, {status: 201});
    };
    expect(await deliverPush(db, key, now, send)).toBe(true);
    expect(await deliverPush(db, key, now, send)).toBe(false);
    expect(contents).toHaveLength(7);
    for (const item of contents) expect(item).toEqual({kind: "daily", locale: "ko", tag: expect.any(String)});
});
