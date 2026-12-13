import {isAddress} from "viem";
import type {AuthenticationResponseJSON, RegistrationResponseJSON} from "@simplewebauthn/server";
import type {D1Database} from "@cloudflare/workers-types";
import type {ProfileRepository} from "../arcade/profile/repository";
import {body, cookie, error, json, object, readCookie, siweSessionOwner, siweWalletOwner, tokenHash, type SiweSite} from "../lib/siwe-session";

export type MarketDb = Pick<D1Database, "prepare" | "batch">;
const CHALLENGE = "__Host-mapae-market-passkey";
const lifetime = 240;
const token = () => crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
const scope = (origin: string) => origin + "/passkey";
type Credential = {id: string; owner: string; public_key: string; handle: string; counter: number};

// A passkey only opens a read/control session. Its token is outside the wallet session's
// namespace, even if a caller supplies a wallet header and the right cookie.
export async function marketIdentity(request: Request, repo: ProfileRepository, site: SiweSite, now: number) {
    const signer = await siweSessionOwner(request, repo, site, now);
    if (signer) return {owner: signer, wallet: true};
    const session = readCookie(request, site.sessionCookie);
    if (!session) return null;
    const identity = await repo.identity(await tokenHash(session), scope(new URL(request.url).origin), now);
    return identity && isAddress(identity.owner) ? {owner: identity.owner.toLowerCase(), wallet: false} : null;
}

export async function accountInfo(request: Request, repo: ProfileRepository, db: MarketDb, site: SiweSite, now: number) {
    if (request.headers.get("X-Mapae-Client") !== "market") return error("origin_denied", 403);
    const user = await marketIdentity(request, repo, site, now);
    if (!user) return json({user: null});
    const row = await db
        .prepare("SELECT count(*) AS n FROM market_passkeys WHERE owner = ? AND origin = ?")
        .bind(user.owner, new URL(request.url).origin)
        .first<{n: number}>();
    return json({user: {...user, keys: row?.n ?? 0}});
}

export async function passkeyApi(request: Request, repo: ProfileRepository, db: MarketDb, site: SiweSite, now: number) {
    const input = await body(request, 28 * 1024);
    if (!object(input)) return error("invalid_request", 400);
    const {origin, hostname: rpID} = new URL(request.url);
    const {action} = input;
    const register = action === "enroll" || action === "register";
    if (!register && action !== "options" && action !== "authenticate" && action !== "remove") return error("invalid_request", 400);
    const owner = await siweWalletOwner(request, repo, site, now);
    if ((register || action === "remove") && !owner) return error("login_required", 401);
    if (action === "remove") {
        // Invalidate other passkey sessions, including the session of a lost device.
        await db.batch([
            db.prepare("DELETE FROM market_passkeys WHERE owner = ? AND origin = ?").bind(owner, origin),
            db.prepare("DELETE FROM arcade_sessions WHERE owner = ? AND origin = ?").bind(owner, scope(origin)),
        ]);
        return json({ok: true});
    }
    const auth = await import("@simplewebauthn/server");
    const namespace = scope(origin) + (register ? "/create" : "/get");
    if (action === "enroll" || action === "options") {
        const existing = register
            ? (await db.prepare("SELECT id FROM market_passkeys WHERE origin = ? AND owner = ?").bind(origin, owner).all<{id: string}>())
                  .results
            : [];
        if (existing.length >= 5) return error("key_limit", 409);
        // An opaque discoverable user handle. Never include the wallet address in it.
        const handle = register ? crypto.randomUUID() : "";
        const options =
            register && owner
                ? await auth.generateRegistrationOptions({
                      rpName: "Mapae",
                      rpID,
                      userName: `Mapae · ${owner.slice(0, 6)}…${owner.slice(-4)}`,
                      userID: new TextEncoder().encode(handle),
                      excludeCredentials: existing,
                      attestationType: "none",
                      supportedAlgorithmIDs: [-7, -257],
                      authenticatorSelection: {residentKey: "required", userVerification: "required"},
                  })
                : await auth.generateAuthenticationOptions({rpID, userVerification: "required"});
        const nonce = token();
        await repo.cleanup(now);
        await repo.challenge(await tokenHash(nonce), {
            owner: register ? owner! : "",
            origin: namespace,
            message: JSON.stringify({challenge: options.challenge, handle}),
            expires_at: now + lifetime * 1000,
        });
        return json(options, 200, cookie(CHALLENGE, nonce, lifetime));
    }
    const nonce = readCookie(request, CHALLENGE);
    if (!nonce || !object(input.credential) || typeof input.credential.id !== "string" || input.credential.id.length > 1500)
        return error("invalid_request", 400);
    const challenge = await repo.consumeChallenge(await tokenHash(nonce), namespace, now);
    if (!challenge || (register && challenge.owner !== owner)) return error("challenge_expired", 401);
    const expected = JSON.parse(challenge.message) as {challenge: string; handle: string};
    const checks = {expectedOrigin: origin, expectedRPID: rpID, expectedChallenge: expected.challenge, requireUserVerification: true};
    const refused = () => error("invalid_passkey", 401);
    if (register) {
        const result = await auth
            .verifyRegistrationResponse({...checks, response: input.credential as unknown as RegistrationResponseJSON})
            .catch(() => null);
        if (!result?.verified || !result.registrationInfo?.userVerified) return refused();
        const {id, publicKey, counter} = result.registrationInfo.credential;
        const inserted = await db
            .prepare(
                `INSERT OR IGNORE INTO market_passkeys(id, owner, origin, public_key, handle, counter, created)
            SELECT ?, ?, ?, ?, ?, ?, ? WHERE (SELECT count(*) FROM market_passkeys WHERE origin = ? AND owner = ?) < 5 RETURNING id`,
            )
            .bind(
                id,
                owner,
                origin,
                btoa(String.fromCharCode(...publicKey)),
                btoa(expected.handle).replaceAll("=", ""),
                counter,
                now,
                origin,
                owner,
            )
            .first();
        return inserted ? json({ok: true}, 200, cookie(CHALLENGE, "", 0)) : error("key_limit", 409);
    }
    const key = await db
        .prepare("SELECT id, owner, public_key, handle, counter FROM market_passkeys WHERE id = ? AND origin = ?")
        .bind(input.credential.id, origin)
        .first<Credential>();
    const response = input.credential as unknown as AuthenticationResponseJSON;
    if (!key || !response.response || response.response.userHandle !== key.handle) return refused();
    const result = await auth
        .verifyAuthenticationResponse({
            ...checks,
            response,
            credential: {id: key.id, publicKey: Uint8Array.from(atob(key.public_key), (c) => c.charCodeAt(0)), counter: key.counter},
        })
        .catch(() => null);
    if (!result?.verified || !result.authenticationInfo.userVerified) return refused();
    // A deleted credential cannot win a concurrent race with a login. The assertion's
    // one-use challenge also covers synced authenticators whose counter is always zero.
    const session = token(),
        hash = await tokenHash(session);
    const updated = await db
        .prepare(
            `UPDATE market_passkeys SET counter = ?, last_used = ?
        WHERE origin = ? AND owner = ? AND id = ? AND counter = ? RETURNING id`,
        )
        .bind(result.authenticationInfo.newCounter, now, origin, key.owner, key.id, key.counter)
        .first();
    if (!updated) return refused();
    const issued = await db
        .prepare(
            `INSERT INTO arcade_sessions(token_hash, owner, origin, expires_at)
        SELECT ?, owner, ?, ? FROM market_passkeys WHERE id = ? AND origin = ? AND owner = ? RETURNING owner`,
        )
        .bind(hash, scope(origin), now + site.sessionSeconds * 1000, key.id, origin, key.owner)
        .first();
    if (!issued) return refused();
    const previous = readCookie(request, site.sessionCookie);
    if (previous) await repo.logout(await tokenHash(previous));
    const loggedIn = json({owner: key.owner}, 200, cookie(site.sessionCookie, session, site.sessionSeconds));
    loggedIn.headers.append("Set-Cookie", cookie(CHALLENGE, "", 0));
    return loggedIn;
}
