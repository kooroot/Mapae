import {body, error, json, limited, object} from "../../lib/siwe-session";
import type {MarketplaceApiDependencies} from "../api";
import {vault} from "../tasks/vault";
import {inboxOverview} from "./overview";
import {usdEnabled, usesMapae} from "./metrics";
import {deleteWatch, markRead, profileFor, readInbox, saveWatch} from "./store";
import {isMapaePeriod, parseWatch} from "./watch";

export async function watchApi(request: Request, deps: MarketplaceApiDependencies, owner: string, now: number) {
    if (!deps.db || !deps.taskKey) return error("unavailable", 503);
    const db = deps.db,
        minute = Math.floor(now / 60_000),
        until = (minute + 1) * 60_000;
    if (!(await deps.repo.rateLimit("market-brief:" + owner + ":" + minute, until, 40))) return limited(until, now);
    const value = await body(request, 4096);
    if (!object(value)) return error("invalid_request", 400);
    const {action, revision} = value;
    const invalid = () => error("invalid_request", 400);
    const stale = () => error("watch_changed", 409);
    const key = await vault(deps.taskKey);
    if (action === "list") {
        const before = value.before === undefined ? Number.MAX_SAFE_INTEGER : value.before;
        if (typeof before !== "number" || !Number.isSafeInteger(before) || before <= 0) return invalid();
        const page = await readInbox(db, key, owner, now, before);
        if (value.overview === true && value.before === undefined)
            return json({...page, overview: await inboxOverview({db, key}, owner, now).catch(() => null)});
        return json(page);
    }
    if (action === "read") {
        if (typeof value.through !== "number" || !Number.isSafeInteger(value.through) || value.through <= 0) return invalid();
        await markRead(db, owner, value.through);
        return json({ok: true});
    }
    if (revision !== null && (typeof revision !== "string" || revision.length !== 36)) return invalid();
    if (!(await deps.repo.rateLimit("market-brief-write:" + owner + ":" + minute, until, 12))) return limited(until, now);
    if (action === "save") {
        const watch = parseWatch(value.watch);
        if (!watch || (watch.period === "close" && !deps.upbitDisplay)) return invalid();
        if (isMapaePeriod(watch.period) && !usesMapae(deps)) return invalid();
        if (watch.alerts && (watch.period === "hour" || watch.period === "day") && !usdEnabled(deps))
            return error("usd_alerts_unavailable", 503);
        if (!(await saveWatch(db, key, owner, watch, revision, now))) return stale();
        return json(await readInbox(db, key, owner, now, Number.MAX_SAFE_INTEGER));
    }
    if (!revision) return invalid();
    if (action === "delete") return (await deleteWatch(db, owner, revision)) ? json({ok: true}) : stale();
    const profile = await profileFor(db, owner);
    if (!profile || profile.rev !== revision) return stale();
    const {pushKeys, linkDevice, unlinkDevice, parseSubscription} = await import("./push");
    if (action === "push-key") return json({publicKey: (await pushKeys(db, key)).publicKey});
    if (action === "enable-push" && (value.locale === "ko" || value.locale === "en")) {
        const subscription = await parseSubscription(value.subscription);
        if (!subscription || (await pushKeys(db, key)).publicKey !== value.publicKey) return invalid();
        if (!(await linkDevice(db, key, profile, {subscription, locale: value.locale}))) return stale();
        return json({ok: true});
    }
    if (action === "disable-push" && typeof value.device === "string" && value.device === profile.device) {
        await unlinkDevice(db, profile.id, value.device);
        return json({ok: true});
    }
    return invalid();
}
