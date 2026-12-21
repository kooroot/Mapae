import type {MarketplaceApiDependencies} from "../api";
import type {MarketDb} from "../passkey-api";
import {vault, type Vault} from "../tasks/vault";
import {mapaeIndex} from "./mapae-index";
import {usesMapae} from "./metrics";
import {recordPrices} from "./alerts";
import {briefing, type Briefing} from "./api";
import {BRIEFING_URL} from "./topics";
import {dailyReport, localDay, nextDaily} from "./daily";
import {preferences, RETENTION, type Profile} from "./store";
import {MAPAE_INTERVAL, MAPAE_SOURCE} from "./watch";
import {readVenues} from "./venues";

const MINUTE = 60_000;
const BATCH = 10;
const DUE = "next_daily IS NOT NULL AND next_daily<=?";

/** Existing minute trigger. Market-wide sampling never reads a profile or requires a wallet. */
export async function scheduleBriefings(deps: MarketplaceApiDependencies, at: number) {
    const {db, jobs} = deps;
    if (!db) return;
    const native = usesMapae(deps);
    const fetcher = deps.fetcher ?? ((url: string, init?: RequestInit) => fetch(url, init));
    const now = deps.now ?? Date.now();
    // The same D1 lease gates page loads, signal agents and this refresh. A slow
    // subscription must not delay the index, price alerts or daily deliveries.
    if (native && deps.comparison?.sources.includes("hyperliquid")) {
        deps.defer?.(readVenues(db, fetcher, now, {sources: ["hyperliquid"]}, false).then(() => {}));
    }
    const index = native ? await mapaeIndex(deps, fetcher, now, "alerts").catch(() => null) : null;
    if (!jobs || !deps.taskKey) return;
    if (new Date(at).getUTCMinutes() === 27) {
        await db
            .prepare(
                `DELETE FROM market_brief_messages WHERE id IN
            (SELECT id FROM market_brief_messages WHERE created<? ORDER BY created LIMIT 500)`,
            )
            .bind(at - RETENTION)
            .run();
    }
    // A block can arrive after the first minute of its window. Dispatch as soon as
    // that observation is available, until the queue has advanced its baseline.
    const check = !native && Math.floor(at / MINUTE) % 5 === 0;
    const due = await db
        .prepare(
            `SELECT EXISTS(SELECT 1 FROM market_brief_profiles WHERE ${DUE}) AS daily,
        EXISTS(SELECT 1 FROM market_brief_rules) AND
        (? OR ? > coalesce((SELECT json_extract(quotes,'$.${MAPAE_SOURCE}.at') FROM market_brief_baseline WHERE id=1),0)) AS alerts,
        EXISTS(SELECT 1 FROM market_brief_messages WHERE push_at IS NOT NULL AND push_at<=?) AS delivery`,
        )
        .bind(at, Number(check), index?.at ?? 0, at)
        .first<{daily: number; alerts: number; delivery: number}>();
    if (due?.delivery) await jobs.send("brief:push:" + at);
    // Give the current window a chance to finish, but never hold other news past its last minute.
    const dailyReady = due?.daily && (!native || index || at % MAPAE_INTERVAL >= MAPAE_INTERVAL - MINUTE);
    if (dailyReady || due?.alerts) await jobs.send("brief:publish:" + at);
}

async function publishDaily(db: MarketDb, key: Vault, profiles: Profile[], data: Briefing, now: number) {
    const statements = [];
    for (const row of profiles) {
        if (row.next_daily === null) continue;
        const watch = await preferences(key, row);
        const date = localDay(now, watch.zone);
        const missed = date !== localDay(row.next_daily, watch.zone);
        // Catch up at most today's report. An old message must never present today's prices as yesterday's.
        const ready =
            !missed ||
            new Intl.DateTimeFormat("en-GB", {
                hour: "2-digit",
                minute: "2-digit",
                hourCycle: "h23",
                timeZone: watch.zone,
            }).format(now) >= watch.time;
        const send = ready && row.last_day !== date;
        const lastDay = send ? date : row.last_day;
        const next = nextDaily(watch, now, lastDay);
        if (send) {
            const content = dailyReport(watch, data, now);
            statements.push(
                db
                    .prepare(
                        `INSERT INTO market_brief_messages(profile,event,created,content,device,push_at)
                SELECT id,?,?,?,device,CASE WHEN device IS NOT NULL THEN ? END FROM market_brief_profiles
                WHERE id=? AND rev=? AND next_daily=? AND last_day IS NOT ?
                ON CONFLICT(profile,event) DO NOTHING`,
                    )
                    .bind("d:" + date, now, JSON.stringify(content), now, row.id, row.rev, row.next_daily, date),
            );
        }
        statements.push(
            db
                .prepare(
                    `UPDATE market_brief_profiles SET next_daily=?,last_day=?
            WHERE id=? AND rev=? AND next_daily=?`,
                )
                .bind(next, lastDay, row.id, row.rev, row.next_daily),
        );
    }
    if (statements.length) await db.batch(statements);
}

export async function runBriefing(deps: MarketplaceApiDependencies, message: string) {
    const match = /^brief:(publish|daily|push):([0-9]{13})$/.exec(message);
    const {db, taskKey} = deps;
    const at = Number(match?.[2]),
        now = deps.now ?? Date.now();
    if (!match || !db || !taskKey || at > now) throw Error("invalid_briefing_message");
    if (now - at > 15 * MINUTE) return;
    const fetcher = deps.fetcher ?? ((url: string, init?: RequestInit) => fetch(url, init));
    const key = await vault(taskKey);
    if (match[1] === "push") {
        const {deliverPush} = await import("./push");
        if (await deliverPush(db, key, now, fetcher)) await deps.jobs?.send(message);
        return;
    }
    const due = (
        await db
            .prepare(
                `SELECT id,rev,preferences,next_daily,last_day FROM market_brief_profiles WHERE ${DUE} ORDER BY next_daily LIMIT ${BATCH + 1}`,
            )
            .bind(now)
            .all<Profile>()
    ).results;
    const alerts =
        match[1] === "publish" &&
        (usesMapae(deps) || Math.floor(at / MINUTE) % 5 === 0) &&
        (await db.prepare("SELECT 1 FROM market_brief_rules LIMIT 1").first());
    if (!alerts && !due.length) return;
    const data = await briefing(
        new URL(BRIEFING_URL),
        fetcher,
        now,
        deps,
        await deps.cache?.catch(() => undefined),
        due.length ? "report" : "alerts",
    );
    if (alerts) await recordPrices(db, data.market?.value, now, data.upbit?.value, data.mapae);
    // Old notices and headlines can remain online through a full data outage.
    // Keep the delivery due until at least one network or price source is back.
    if (due.length && (data.giwaWeek || data.status || data.mapae || data.market || data.upbit)) {
        await publishDaily(db, key, due.slice(0, BATCH), data, now);
        // Immediately drain a busy morning in bounded batches without sampling prices again.
        if (due.length > BATCH) await deps.jobs?.send("brief:daily:" + at);
    }
}
