import {buildPushPayload, type PushSubscription} from "@block65/webcrypto-web-push";
import {object, tokenHash} from "../../lib/siwe-session";
import type {MarketDb} from "../passkey-api";
import type {Service} from "../service";
import type {Vault} from "../tasks/vault";
import type {Message, Profile} from "./store";

type Vapid = {privateKey: string; publicKey: string};
type Device = {subscription: PushSubscription; locale: "ko" | "en"};
const toUrl = (bytes: ArrayBuffer) =>
    btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
const fromUrl = (value: string) => Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

/** The application server key survives deployments. Its private half never leaves the Worker unsealed. */
export async function pushKeys(db: MarketDb, vault: Vault) {
    const read = () => db.prepare("SELECT sealed FROM market_brief_vapid WHERE id=1").first<{sealed: string}>();
    let saved = await read();
    if (!saved) {
        const pair = await crypto.subtle.generateKey({name: "ECDSA", namedCurve: "P-256"}, true, ["sign", "verify"]);
        const privateKey = (await crypto.subtle.exportKey("jwk", pair.privateKey)).d;
        if (!privateKey) throw Error("vapid_generation_failed");
        const publicKey = toUrl(await crypto.subtle.exportKey("raw", pair.publicKey));
        await db
            .prepare("INSERT INTO market_brief_vapid(id,sealed) VALUES (1,?) ON CONFLICT(id) DO NOTHING")
            .bind(await vault.seal("brief:vapid", {privateKey, publicKey}))
            .run();
        saved = await read();
    }
    if (!saved) throw Error("vapid_unavailable");
    return vault.open<Vapid>("brief:vapid", saved.sealed);
}

/** A subscription must point to a browser push service. No redirects or arbitrary callback URLs. */
export async function parseSubscription(raw: unknown): Promise<PushSubscription | null> {
    if (!object(raw) || !object(raw.keys) || typeof raw.endpoint !== "string" || raw.endpoint.length > 2048) return null;
    const {
        endpoint,
        keys: {auth, p256dh},
    } = raw;
    if (
        !/^https:\/\/(?:fcm\.googleapis\.com\/(?:fcm\/send|wp)\/|updates\.push\.services\.mozilla\.com\/wpush\/v[12]\/|web\.push\.apple\.com\/)[A-Za-z0-9_:=+-]{16,}$/.test(
            endpoint,
        ) ||
        typeof auth !== "string" ||
        !/^[A-Za-z0-9_-]{22}$/.test(auth) ||
        typeof p256dh !== "string" ||
        !/^[A-Za-z0-9_-]{87}$/.test(p256dh)
    )
        return null;
    try {
        const point = fromUrl(p256dh);
        if (point[0] !== 4 || fromUrl(auth).length !== 16) return null;
        await crypto.subtle.importKey("raw", point, {name: "ECDH", namedCurve: "P-256"}, false, []);
        return {endpoint, keys: {p256dh, auth}, expirationTime: null};
    } catch {
        return null;
    }
}

const binding = (profile: string, device: string) => "brief:push|" + profile + "|" + device;

export async function linkDevice(db: MarketDb, vault: Vault, profile: Profile, data: Device) {
    const device = await tokenHash(data.subscription.endpoint);
    const sealed = await vault.seal(binding(profile.id, device), data);
    // A browser endpoint can belong to one signed-in profile only.
    return !!(await db
        .prepare(
            `UPDATE market_brief_profiles SET device=?,subscription=?
        WHERE id=? AND rev=? AND NOT EXISTS(SELECT 1 FROM market_brief_profiles WHERE device=? AND id<>?)
        RETURNING id`,
        )
        .bind(device, sealed, profile.id, profile.rev, device, profile.id)
        .first());
}

export async function unlinkDevice(db: MarketDb, profile: string, device: string) {
    await db.batch([
        db.prepare("UPDATE market_brief_profiles SET device=NULL,subscription=NULL WHERE id=? AND device=?").bind(profile, device),
        db
            .prepare("UPDATE market_brief_messages SET push_at=NULL WHERE profile=? AND device=? AND push_at IS NOT NULL")
            .bind(profile, device),
    ]);
}

const BATCH = 6;
type Pending = {id: number; profile: string; device: string; content: string; push_at: number; attempts: number; created: number};

export async function deliverPush(db: MarketDb, vault: Vault, now: number, fetcher: Service["fetcher"]) {
    const due = await db
        .prepare(
            `SELECT id,profile,device,created,push_at,attempts,content FROM market_brief_messages
        WHERE push_at IS NOT NULL AND push_at<=? ORDER BY push_at LIMIT ${BATCH + 1}`,
        )
        .bind(now)
        .all<Pending>();
    if (!due.results.length) return false;
    const keys = await pushKeys(db, vault);
    await Promise.all(
        due.results.slice(0, BATCH).map(async (row) => {
            // A claim is also the retry date if a queue delivery gets interrupted.
            const retry = row.attempts < 2 ? now + (row.attempts + 1) * 120_000 : null;
            const claimed = await db
                .prepare(
                    `UPDATE market_brief_messages SET push_at=?, attempts=attempts+1
            WHERE id=? AND push_at=? AND attempts=? RETURNING id`,
                )
                .bind(retry, row.id, row.push_at, row.attempts)
                .first();
            if (!claimed) return;
            const stop = () => db.prepare("UPDATE market_brief_messages SET push_at=NULL WHERE id=?").bind(row.id).run();
            const profile = await db
                .prepare("SELECT subscription FROM market_brief_profiles WHERE id=? AND device=? AND seen<? AND updated<=?")
                .bind(row.profile, row.device, row.id, row.created)
                .first<{subscription: string}>();
            if (!profile || now - row.created > 60 * 60_000) {
                await stop();
                return;
            }
            try {
                const {subscription, locale} = await vault.open<Device>(binding(row.profile, row.device), profile.subscription);
                const event: Message["content"] = JSON.parse(row.content);
                const tag = (await tokenHash("brief:" + row.id)).slice(0, 24);
                const payload = await buildPushPayload(
                    {
                        data:
                            event.kind === "swing"
                                ? {kind: "swing", locale, tag, source: event.source, coin: event.coin, change: event.change, period: event.period}
                                : {kind: event.kind, locale, tag},
                        options: {ttl: 900, topic: tag, urgency: "normal"},
                    },
                    subscription,
                    {...keys, subject: "https://mapae.io/"},
                );
                const response = await fetcher(subscription.endpoint, {...payload, redirect: "manual", signal: AbortSignal.timeout(6000)});
                await response.body?.cancel();
                if (response.status === 404 || response.status === 410) await unlinkDevice(db, row.profile, row.device);
                if (response.status !== 429 && response.status < 500) await stop();
            } catch {
                /* No endpoint, subscriber key or provider error is ever logged. The in-app message remains available. */
            }
        }),
    );
    return due.results.length > BATCH;
}
