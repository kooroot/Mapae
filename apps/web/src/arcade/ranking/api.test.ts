import {afterEach, describe, expect, test} from "bun:test";
import {pad, toHex, type Hex} from "viem";
import {ARCADE_RULESET_VERSION} from "@mapae/arcade";
import {GUARDIAN_ZODIACS, guardianZodiac, type GuardianZodiac} from "@mapae/arcade/guardians";
import {kstWeek, type RankingBoard, type RankingPage, type RankingStanding, type RankingStandings, type SeasonStanding} from "@mapae/arcade/ranking";
import type {SeasonStatus} from "@mapae/arcade/season";
import type {TeamBoard, TeamRow} from "@mapae/arcade/team";
import {raffleDraw, type SealedHall, type SeasonHall} from "@mapae/arcade/hall";
import {siteBudget} from "../../lib/test-rate-limits";
import {parseRankingBoard, parseRankingPage, parseRankingStandings, parseSeasonHall, parseSeasonStatus, parseTeamBoard, rankingApi, type RankingDependencies} from "./api";

const receiptToken = "ranking-receipt-token".repeat(3), now = Date.parse("2026-10-14T03:00:00Z");
const origin = "https://app.mapae.io/api/arcade/ranking";
const seedOf = (tokenId: string) => `0x${tokenId.padStart(64, "0")}` as Hex;
const rowOf = (rank: number, tokenId = String(rank), score = 100 - rank) => ({rank, tokenId, seed: seedOf(tokenId), score});
const board = (rows: RankingBoard["rows"] = [{...rowOf(1), prev: 2}, {...rowOf(2), prev: null}], moves = true): RankingBoard =>
    ({board: "race", period: "today", from: "2026-10-14", to: "2026-10-14", closesAt: now + 1000, entrants: rows.length, moves, rows});
const status = (phase: SeasonStatus["phase"] = "open"): SeasonStatus => phase === "pending" ? {id: 1, start: null, end: null, today: "2026-10-14", phase}
    : {id: 1, start: phase === "announced" ? "2026-10-19" : "2026-10-05", end: phase === "closed" ? "2026-10-13" : "2026-11-01", today: "2026-10-14", phase};
/** The season board nine days in: shared places, each row's days and run. */
const seasonRow = (rank: number, tokenId: string, score: number, days: number, streak = days, prev: number | null = null) => ({...rowOf(rank, tokenId, score), prev, days, streak});
const seasonBoard = (rows = [seasonRow(1, "12", 187, 9, 9, 2), seasonRow(2, "88", 120, 9, 4, 1), seasonRow(2, "5", 120, 8, 8, 3), seasonRow(4, "7", 3, 1, 1)], moves = true): RankingBoard =>
    ({board: "season", period: "s1", from: "2026-10-05", to: "2026-10-14", closesAt: Date.parse("2026-11-01T15:00:00Z"), entrants: rows.length, moves, rows});
/** Page `offset` of a 137-entrant race board, token n at #n and one place lower yesterday. */
const page = (offset = 10, focus: string | null = null): RankingPage => ({board: "race", period: "today", from: "2026-10-14", to: "2026-10-14", entrants: 137, moves: true,
    offset, focus, rows: Array.from({length: Math.max(0, Math.min(50, 137 - offset))}, (_, i) => ({...rowOf(offset + i + 1, String(offset + i + 1), 1000 - offset - i), prev: offset + i + 2}))});
const still = (...rows: ReturnType<typeof rowOf>[]) => rows.map(r => ({...r, prev: null}));
/** The lowest numbered seed from `from` born into `zodiac`. */
const seedFor = (zodiac: GuardianZodiac, from = 0) => {for (let i = from; ; i++) {const seed = pad(toHex(i), {size: 32}); if (guardianZodiac(seed) === zodiac) return seed;}};
/** This week's team board: tiger leads, rat and ox share second, pig has one entrant, the other eight teams are empty. */
const teamRow = (rank: number, zodiac: GuardianZodiac, points: number, members: number, top: [string, number] | null): TeamRow =>
    ({rank, zodiac, points, members, top: top && {tokenId: top[0], seed: seedFor(zodiac), points: top[1]}});
const teamRows = (): TeamRow[] => [teamRow(1, "tiger", 307, 2, ["12", 187]), teamRow(2, "rat", 44, 1, ["88", 44]), teamRow(2, "ox", 44, 3, ["5", 20]), teamRow(4, "pig", 3, 1, ["7", 3]),
    ...GUARDIAN_ZODIACS.filter(z => !["tiger", "rat", "ox", "pig"].includes(z)).map(z => teamRow(5, z, 0, 0, null))];
const teamBoard = (rows = teamRows()): TeamBoard => ({period: "week", from: "2026-10-12", to: "2026-10-18", closesAt: Date.parse("2026-10-18T15:00:00Z"), entrants: rows.reduce((n, r) => n + r.members, 0), rows});
const seasonTeams = (rows = teamRows()): TeamBoard => ({...teamBoard(rows), period: "s1", from: "2026-10-05", to: "2026-10-14", closesAt: Date.parse("2026-11-01T15:00:00Z")});
const empty = {attemptsUsed: 0, today: null, week: null};
const BLOCK_HASH = `0x${"ab".repeat(32)}` as Hex;
/** Season 1 sealed: 12 (tiger) first, 5 (ox) and 88 (rat) sharing second, 7 (pig) off the podium; two full runs in the raffle pool. */
function hall(): SealedHall {
    const seed = {12: seedFor("tiger"), 5: seedFor("ox"), 88: seedFor("rat"), 7: seedFor("pig")};
    const streakPool = [{tokenId: "5", seed: seed[5], runs: 1}, {tokenId: "12", seed: seed[12], runs: 2}];
    return {season: 1, sealed: true, sealedAt: Date.parse("2026-11-02T15:00:00Z"), start: "2026-10-05", end: "2026-11-01", entrants: 4,
        podium: [{rank: 1, tokenId: "12", seed: seed[12], points: 187, days: 9}, {rank: 2, tokenId: "5", seed: seed[5], points: 120, days: 8}, {rank: 2, tokenId: "88", seed: seed[88], points: 120, days: 9}],
        teams: [teamRow(1, "tiger", 307, 2, ["12", 187])],
        champions: [{week: "2026-10-05", game: "race", tokenId: "12", seed: seed[12], score: 500}, {week: "2026-10-05", game: "shop", tokenId: "88", seed: seed[88], score: 40},
            {week: "2026-10-12", game: "stamp", tokenId: "7", seed: seed[7], score: 60}],
        streakPool, closeBlock: {number: "31700000", hash: BLOCK_HASH}, raffle: raffleDraw(BLOCK_HASH, ["5", "12"]), participants: ["5", "7", "12", "88"]};
}
const unsealed: SeasonHall = {season: 1, sealed: false, sealsAt: Date.parse("2026-11-02T15:00:00Z")};
/** Nine days in: a full run's bonus and three wins today. */
const mySeason = (): SeasonStanding => ({moves: true, prev: 4, points: 187, rank: 2, entrants: 212, days: 9, streak: 9, bonus: 10, today: 30});
function standings(): RankingStandings {
    return {day: "2026-10-14", week: "2026-10-12", closesAt: {day: now + 1000, week: now + 5000}, leaders: {stamp: null, race: 99, shop: null}, guardians: [{
        tokenId: "2", streak: {current: 2, best: 4, freezes: 0, playedToday: true}, devotion: {rank: 1, days: 6}, season: mySeason(), weekPoints: 45, titles: [{game: "race", place: 3}],
        games: {stamp: empty, race: {attemptsUsed: 2, today: {rank: 2, score: 98, moves: true, prev: 5, entrants: 2, leader: 99, above: rowOf(1), nearby: [rowOf(1), rowOf(2)]}, week: null}, shop: empty},
    }]};
}
/** The edge cache as the zone serves it: an entry comes back with the Browser Cache TTL in place of the life it was stored with. */
function memoryCache() {
    const entries = new Map<string, Response>();
    const cache = {
        async match(key: Request) {
            const hit = entries.get(key.url)?.clone();
            if (!hit) return undefined;
            const headers = new Headers(hit.headers); headers.set("Cache-Control", "public, max-age=14400");
            return new Response(hit.body, {status: hit.status, headers});
        },
        async put(key: Request, value: Response) {entries.set(key.url, value);},
    } as unknown as Cache;
    return {entries, cache};
}
function setup(answer: () => Response | Promise<Response> = () => Response.json(board()), overrides: Partial<RankingDependencies> = {}) {
    const calls: {url: string; init?: RequestInit}[] = [], misses = siteBudget("RANKING"), {entries, cache} = memoryCache();
    const deps: RankingDependencies = {receiptToken, now, cache: Promise.resolve(cache),
        fetcher: async (url, init) => {calls.push({url, init}); return answer();},
        misses, ...overrides};
    return {calls, misses, entries, call: (path: string, init: RequestInit = {}) => rankingApi(new Request(origin + path, init), deps)};
}

describe("public ranking proxy", () => {
    test("impossible upstream dates fail closed without throwing or caching the answer", async () => {
        for (const date of ["2026-99-99", "2026-10-32", "2026-02-30"]) {
            for (const field of ["from", "to"] as const) {
                const {call, entries} = setup(() => Response.json({...board(), [field]: date}));
                const response = await call("/board/race/today");
                expect(response.status).toBe(503);
                expect(await response.json<unknown>()).toEqual({error: {code: "ranking_unavailable"}});
                expect(response.headers.get("Cache-Control")).toBe("no-store");
                expect(entries.size).toBe(0);
            }
            for (const field of ["day", "week"] as const) {
                const {call, entries} = setup(() => Response.json({...standings(), [field]: date}));
                const response = await call("/guardians/2");
                expect(response.status).toBe(503);
                expect(await response.json<unknown>()).toEqual({error: {code: "ranking_unavailable"}});
                expect(entries.size).toBe(0);
            }
        }
    });
    test("exact paths, GET only, no query, and only sorted unique ids reach the seller", async () => {
        const {calls, call} = setup();
        expect((await call("/board/race/today", {method: "POST"})).status).toBe(405);
        for (const path of ["/board/race/today?x=1", "/board/xp/today", "/board/devotion/today", "/board/race/28d", "/guardians/2,1", "/guardians/1,1", "/guardians/1,2,3,4", "/guardians/0", "/guardians/10001",
            "/board/race/today/from/0", "/board/race/today/from/11", "/board/race/today/from/010", "/board/race/today/from/10010", "/board/race/today/around/2,1",
            "/board/race/today/around/1,2,3,4", "/board/race/today/from/10?x=1", "/board/race/28d/from/10", "/board/devotion/today/around/1", "/season?x=1", "/board/season/s2",
            "/board/season/today", "/board/race/s1", "/board/season/s1/from/9", "/board/team/s2", "/board/team/today", "/board/team/week/from/10", "/board/team/week/around/1", "/board/team/week?x=1"])
            expect((await call(path)).status).toBe(400);
        for (const path of ["/board/race", "/guardians", "/board/race/today/extra", "/board/race/today/at/10", "/board/race/today/from", "/board/race/today/from/10/x", "/../profile/session",
            "/season/", "/season/1", "/seasons"]) expect((await call(path)).status).toBe(404);
        expect(calls).toHaveLength(0);
        const ok = await call("/board/race/today", {headers: {Cookie: "__Host-mapae-arcade-session=" + "a".repeat(64), Origin: "https://evil.test"}});
        expect(ok.status).toBe(200); expect(ok.headers.get("Access-Control-Allow-Origin")).toBeNull();
        expect(calls[0]!.url).toBe("https://seller.mapae.io/arcade/ranking/board/race/today");
        expect(calls[0]!.init?.redirect).toBe("manual");
        expect(new Headers(calls[0]!.init?.headers).get("Authorization")).toBe(`Bearer ${receiptToken}`);
        expect(new Headers(calls[0]!.init?.headers).has("Cookie")).toBe(false); expect(new Headers(calls[0]!.init?.headers).has("X-Mapae-Owner")).toBe(false);
    });
    test("a miss is kept at the edge an hour past its max-age; a hit within that max-age skips both the seller and the rate limit and keeps it", async () => {
        const {calls, misses, entries, call} = setup(() => Response.json(board()));
        const first = await call("/board/race/today", {headers: {"CF-Connecting-IP": "203.0.113.9"}});
        expect(first.headers.get("Cache-Control")).toBe("public, max-age=30"); expect(first.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
        const stored = entries.get("https://app.mapae.io/api/arcade/ranking/board/race/today")!;
        expect(stored.headers.get("Cache-Control")).toBe("public, max-age=3630"); expect(stored.headers.get("X-Mapae-Fresh-Until")).toBe(String(now + 30_000));
        const hit = await call("/board/race/today", {headers: {"CF-Connecting-IP": "203.0.113.9"}});
        expect(hit.headers.get("Cache-Control")).toBe("public, max-age=30"); expect(hit.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
        expect(hit.headers.has("X-Mapae-Fresh-Until")).toBe(false); expect(await hit.json<unknown>()).toEqual(board());
        expect(calls).toHaveLength(1); expect([...misses.network.counts]).toEqual([["203.0.113.9", 1]]); expect([...misses.all.counts]).toEqual([["all", 1]]);
        const standing = setup(() => Response.json(standings()));
        expect((await standing.call("/guardians/2")).headers.get("Cache-Control")).toBe("public, max-age=10");
    });
    test("the season status is cached a minute; its board and pages travel like any other; a status for another season or a wrong phase is 503", async () => {
        const {calls, entries, call} = setup(() => Response.json(status()));
        const ok = await call("/season");
        expect(ok.status).toBe(200); expect(ok.headers.get("Cache-Control")).toBe("public, max-age=60");
        expect(await ok.json<unknown>()).toEqual(status()); expect(calls[0]!.url).toBe("https://seller.mapae.io/arcade/ranking/season");
        await call("/season"); expect(calls).toHaveLength(1); expect([...entries.keys()]).toEqual(["https://app.mapae.io/api/arcade/ranking/season"]);
        for (const phase of ["pending", "announced", "closed"] as const) expect(await (await setup(() => Response.json(status(phase))).call("/season")).json<unknown>()).toEqual(status(phase));
        for (const bad of [{...status(), id: 2}, {...status(), phase: "closed"}, {...status("pending"), phase: "announced"}, {...status(), start: null}, {...status(), end: "2026-10-04"},
            {...status(), today: "2026-10-32"}, {...status(), phase: "live"}, {...status("announced"), phase: "open"}, {...status("closed"), phase: "open"}]) {
            const {entries, call} = setup(() => Response.json(bad));
            expect((await call("/season")).status).toBe(503); expect(entries.size).toBe(0);
        }
        // The injected season decides which id answers.
        expect((await setup(() => Response.json(status()), {season: {id: 2, start: null, end: null}}).call("/season")).status).toBe(503);
        expect((await setup(() => Response.json(status()), {season: {id: 2, start: null, end: null}}).call("/board/season/s1")).status).toBe(400);
        expect((await setup(() => Response.json(seasonBoard())).call("/board/season/s1")).headers.get("Cache-Control")).toBe("public, max-age=30");
        expect(await (await setup(() => Response.json(seasonBoard())).call("/board/season/s1")).json<unknown>()).toEqual(seasonBoard());
    });
    test("the hall of fame: its own path by season id, a minute in browsers, an hour at the edge once sealed, and a bad copy is 503", async () => {
        const {calls, entries, call} = setup(() => Response.json(unsealed));
        const pending = await call("/hall/s1");
        expect(pending.status).toBe(200); expect(pending.headers.get("Cache-Control")).toBe("public, max-age=60"); expect(await pending.json<unknown>()).toEqual(unsealed);
        expect(calls[0]!.url).toBe("https://seller.mapae.io/arcade/ranking/hall/s1"); expect([...entries.keys()]).toEqual(["https://app.mapae.io/api/arcade/ranking/hall/s1"]);
        const sealed = setup(() => Response.json(hall()));
        const ok = await sealed.call("/hall/s1");
        expect(ok.status).toBe(200); expect(ok.headers.get("Cache-Control")).toBe("public, max-age=60"); expect(await ok.json<unknown>()).toEqual(hall());
        expect(sealed.entries.get("https://app.mapae.io/api/arcade/ranking/hall/s1")?.headers.get("X-Mapae-Fresh-Until")).toBe(String(now + 3_600_000));
        expect(entries.get("https://app.mapae.io/api/arcade/ranking/hall/s1")?.headers.get("X-Mapae-Fresh-Until")).toBe(String(now + 60_000));
        expect((await sealed.call("/hall/s1")).headers.get("Cache-Control")).toBe("public, max-age=60"); expect(sealed.calls).toHaveLength(1);
        // Any season id ever held reads, whatever the current season is; the shape is strict.
        expect((await setup(() => Response.json({...hall(), season: 12}), {season: {id: 2, start: null, end: null}}).call("/hall/s12")).status).toBe(200);
        for (const path of ["/hall/s0", "/hall/S1", "/hall/s01", "/hall/1", "/hall/s12345", "/hall/s1/x", "/hall", "/hall/"]) expect((await sealed.call(path)).status).toBe(404);
        expect((await sealed.call("/hall/s1?x=1")).status).toBe(400);
        const other = setup(() => Response.json(hall()));
        expect((await other.call("/hall/s2")).status).toBe(503); expect(other.entries.size).toBe(0);
    });
    test("team boards travel like boards: their own path, a half-minute cache, and a bad copy is 503", async () => {
        const {calls, entries, call} = setup(() => Response.json(teamBoard()));
        const ok = await call("/board/team/week");
        expect(ok.status).toBe(200); expect(ok.headers.get("Cache-Control")).toBe("public, max-age=30"); expect(await ok.json<unknown>()).toEqual(teamBoard());
        await call("/board/team/week"); expect(calls).toHaveLength(1); expect(calls[0]!.url).toBe("https://seller.mapae.io/arcade/ranking/board/team/week");
        expect([...entries.keys()]).toEqual(["https://app.mapae.io/api/arcade/ranking/board/team/week"]);
        const season = setup(() => Response.json(seasonTeams()));
        expect(await (await season.call("/board/team/s1")).json<unknown>()).toEqual(seasonTeams());
        expect((await setup(() => Response.json(seasonTeams()), {season: {id: 2, start: null, end: null}}).call("/board/team/s1")).status).toBe(400);
        const swapped = setup(() => Response.json(seasonTeams()));
        expect((await swapped.call("/board/team/week")).status).toBe(503); expect(swapped.entries.size).toBe(0);
    });
    test("pages reach the seller on their own paths, are cached by the whole path, and spend the same per-IP budget", async () => {
        const {calls, misses, entries, call} = setup(() => Response.json(page(60, "74")));
        const ip = {headers: {"CF-Connecting-IP": "203.0.113.9"}};
        const around = await call("/board/race/today/around/5,74", ip);
        expect(around.status).toBe(200); expect(around.headers.get("Cache-Control")).toBe("public, max-age=30");
        expect(await around.json<unknown>()).toEqual(page(60, "74"));
        expect(calls[0]!.url).toBe("https://seller.mapae.io/arcade/ranking/board/race/today/around/5,74");
        await call("/board/race/today/around/5,74", ip);
        expect(calls).toHaveLength(1); expect(misses.all.counts.get("all")).toBe(1);
        expect([...entries.keys()]).toEqual(["https://app.mapae.io/api/arcade/ranking/board/race/today/around/5,74"]);
        // The same page asked by offset is a different question: the answer must have no focus, so this one is refused.
        expect((await call("/board/race/today/from/60", ip)).status).toBe(503); expect(misses.all.counts.get("all")).toBe(2);
    });
    test("past 120 misses a minute from one address, callers wait", async () => {
        const {calls, call} = setup(() => Response.json(board()), {cache: undefined});
        for (let i = 0; i < 120; i++) await call("/board/race/today", {headers: {"CF-Connecting-IP": "198.51.100.4"}});
        const limited = await call("/board/race/today", {headers: {"CF-Connecting-IP": "198.51.100.4"}});
        expect(limited.status).toBe(429); expect(limited.headers.get("Retry-After")).toBe("60"); expect(calls).toHaveLength(120);
    });
    test("one IPv6 network is one caller: fresh addresses in its /64 share the minute, the next network has its own", async () => {
        const {calls, call} = setup(() => Response.json(board()), {cache: undefined});
        const from = (address: string) => call("/board/race/today", {headers: {"CF-Connecting-IP": address}});
        for (let i = 1; i <= 120; i++) expect((await from(`2001:db8:1:2::${i.toString(16)}`)).status).toBe(200);
        expect((await from("2001:db8:1:2:ffff::1")).status).toBe(429); expect(calls).toHaveLength(120);
        expect((await from("2001:db8:1:3::1")).status).toBe(200);
    });
    test("all callers together make at most 600 misses a minute; past that the last copy answers, or a 503 that says when to come back", async () => {
        const at = now + 31_000, stored = setup(() => Response.json(board()));
        await stored.call("/board/race/today");
        const cache = {match: async (key: Request) => stored.entries.get(key.url)?.clone(), put: async () => undefined} as unknown as Cache;
        const {calls, misses, call} = setup(() => Response.json(page()), {now: at, cache: Promise.resolve(cache)});
        const from = (address: string, path = "/board/race/today/from/10") => call(path, {headers: {"CF-Connecting-IP": address}});
        // A caller already past its own minute adds nothing to the shared one.
        for (let i = 0; i < 130; i++) await from("198.51.100.1");
        expect(misses.all.counts.get("all")).toBe(120);
        for (let i = 0; i < 480; i++) expect((await from(`203.0.113.${i % 240}`)).status).toBe(200);
        const full = await from("192.0.2.1");
        expect(full.status).toBe(503); expect(full.headers.get("Retry-After")).toBe("60"); expect(full.headers.get("Cache-Control")).toBe("no-store");
        const stale = await from("192.0.2.1", "/board/race/today");
        expect(stale.status).toBe(200); expect(stale.headers.get("Cache-Control")).toBe("no-store"); expect(await stale.json<unknown>()).toEqual(board());
        expect(calls).toHaveLength(600);
    });
    test("a rate limiter that fails or is missing, or an edge cache that fails, is an outage, never a crash: the last copy answers, else a 503", async () => {
        const broken = async () => {throw new Error("offline");}, ip = {headers: {"CF-Connecting-IP": "198.51.100.4"}};
        const stored = setup(); await stored.call("/board/race/today");
        const cache = {match: async (key: Request) => stored.entries.get(key.url)?.clone(), put: async () => undefined} as unknown as Cache;
        for (const misses of [{network: {limit: broken}, all: {limit: broken}}, {}]) {
            const down = setup(undefined, {misses}), refused = await down.call("/board/race/today", ip);
            expect(refused.status).toBe(503); expect(refused.headers.get("Retry-After")).toBe("5"); expect(await refused.json<unknown>()).toEqual({error: {code: "ranking_unavailable"}});
            expect(down.calls).toHaveLength(0);
            const stale = await setup(undefined, {misses, now: now + 31_000, cache: Promise.resolve(cache)}).call("/board/race/today", ip);
            expect(stale.status).toBe(200); expect(stale.headers.get("Cache-Control")).toBe("no-store"); expect(await stale.json<unknown>()).toEqual(board());
        }
        const unreadable = {match: broken, put: broken} as unknown as Cache;
        expect((await setup(undefined, {cache: Promise.resolve(unreadable)}).call("/board/race/today")).status).toBe(200);
    });
    test("a seller that says when to come back is quoted, within reason", async () => {
        const wait = async (value?: string) => (await setup(() => Response.json({}, {status: 503, headers: value === undefined ? {} : {"Retry-After": value}})).call("/board/race/today")).headers.get("Retry-After");
        expect(await wait("12")).toBe("12");
        for (const value of [undefined, "0", "-3", "1.5", "86400", "soon", "Wed, 21 Oct 2026 07:28:00 GMT"]) expect(await wait(value)).toBe("5");
    });
    test("no token, seller errors, redirects, oversize and malformed answers are 503 and never cached", async () => {
        expect((await setup().call("/board/race/today", {})).status).toBe(200);
        expect((await rankingApi(new Request(origin + "/board/race/today"), {misses: siteBudget("RANKING")})).status).toBe(503);
        for (const answer of [() => new Response(null, {status: 302, headers: {Location: "https://evil.test"}}), () => Response.json({error: {code: "disabled"}}, {status: 503}),
            () => new Response("{}", {headers: {"Content-Length": String(65 * 1024)}}), () => new Response(`{"x":"${"a".repeat(70_000)}"}`), () => new Response("not json"),
            () => Response.json({...board(), rows: still(rowOf(2))})]) {
            const {entries, call} = setup(answer);
            const response = await call("/board/race/today");
            expect(response.status).toBe(503); expect(await response.json<unknown>()).toEqual({error: {code: "ranking_unavailable"}}); expect(entries.size).toBe(0);
        }
    });
    test("past its max-age a copy is asked for again; while the seller fails, the last good copy answers and no browser keeps it", async () => {
        const {entries, cache} = memoryCache(), calls: string[] = [], key = origin + "/board/race/today";
        let answer: () => Response = () => Response.json(board());
        const call = (at: number, path = "/board/race/today") => rankingApi(new Request(origin + path), {receiptToken, now: at, cache: Promise.resolve(cache),
            fetcher: async url => {calls.push(url); return answer();}, misses: siteBudget("RANKING")});
        expect((await call(now)).status).toBe(200);
        expect((await call(now + 29_999)).status).toBe(200); expect(calls).toHaveLength(1);
        const failures: (() => Response)[] = [() => {throw new DOMException("The operation timed out.", "TimeoutError");}, () => Response.json({error: {code: "disabled"}}, {status: 503}),
            () => new Response(null, {status: 404}), () => Response.json({...board(), rows: still(rowOf(2))})];
        for (const [i, fail] of failures.entries()) {
            answer = fail;
            const stale = await call(now + 30_000);
            expect(stale.status).toBe(200); expect(stale.headers.get("Cache-Control")).toBe("no-store"); expect(stale.headers.has("X-Mapae-Fresh-Until")).toBe(false);
            expect(await stale.json<unknown>()).toEqual(board()); expect(calls).toHaveLength(2 + i);
        }
        // The stale copy is never stored again; the seller's next answer replaces it with a life of its own.
        expect(entries.get(key)!.headers.get("X-Mapae-Fresh-Until")).toBe(String(now + 30_000));
        const next = board([{...rowOf(1, "9"), prev: null}]);
        answer = () => Response.json(next);
        expect(await (await call(now + 60_000)).json<unknown>()).toEqual(next);
        expect(entries.get(key)!.headers.get("X-Mapae-Fresh-Until")).toBe(String(now + 90_000));
        // With no copy at all, a failure is still an outage.
        answer = () => Response.json({error: {code: "disabled"}}, {status: 503});
        expect((await call(now, "/board/shop/today")).status).toBe(503);
    });
    test("a copy of a day still running is kept no later than its midnight; a closed day's or a sealed hall's copy keeps the full hour", async () => {
        const kept = async (answer: unknown, path: string, at: number) => {
            const {entries, call} = setup(() => Response.json(answer), {now: at});
            expect((await call(path)).status).toBe(200);
            return entries.get(origin + path)!.headers.get("Cache-Control");
        };
        // 23:59:30 KST: tomorrow's tries must not read as spent, so the copy goes with its fresh life.
        const late = Date.parse("2026-10-14T14:59:30Z");
        expect(await kept(standings(), "/guardians/2", late)).toBe("public, max-age=30");
        expect(await kept(board(), "/board/race/today", late)).toBe("public, max-age=30");
        expect(await kept(status(), "/season", Date.parse("2026-10-14T14:59:59Z"))).toBe("public, max-age=60");
        expect(await kept({...board(), period: "yesterday", from: "2026-10-13", to: "2026-10-13"}, "/board/race/yesterday", late)).toBe("public, max-age=3630");
        expect(await kept(hall(), "/hall/s1", late)).toBe("public, max-age=7200");
        expect(await kept(standings(), "/guardians/2", now)).toBe("public, max-age=3610");
    });
});

describe("strict copies", () => {
    test("boards: well-formed ranks, seeds, scores and counts; unknown fields dropped", () => {
        const extra = {...board(), owner: "0x1111111111111111111111111111111111111111", rows: [{...rowOf(1), prev: 2, actor: "x"}, {...rowOf(2), prev: null}]};
        expect(parseRankingBoard(extra, "race", "today")).toEqual(board());
        expect(parseRankingBoard(board(still(rowOf(1)), false), "race", "today")?.moves).toBe(false);
        const bad: unknown[] = [
            {...board(), board: "shop"}, {...board(), period: "week"}, {...board(), from: "2026-10-15"}, {...board(), entrants: 1},
            {...board(), entrants: 5}, board(still(rowOf(1), rowOf(3))), board(still(rowOf(1), rowOf(2, "1"))), board(still(rowOf(1, "1", 1), rowOf(2, "2", 5))),
            board(still({...rowOf(1), seed: "0x12"})), board(still({...rowOf(1), score: 1_000_000_001})), board(still({...rowOf(1), tokenId: "01"})),
            {...board(still(...Array.from({length: 11}, (_, i) => rowOf(i + 1, String(i + 1), 50)))), entrants: 11}, {...board(), closesAt: -1},
            // Movement: a flag on every board, an earlier rank only while it compares, and a real place when given.
            {...board(), moves: undefined}, {...board(), moves: "yes"}, board([{...rowOf(1), prev: 2}], false),
            ...[undefined, 0, "2", 1.5, 10_001].map(prev => ({...board(), entrants: 1, rows: [{...rowOf(1), prev}]})),
            board([{...rowOf(1), prev: 3}, {...rowOf(2), prev: 3}]),
        ];
        for (const value of bad) expect(parseRankingBoard(value, "race", "today")).toBeNull();
        const devotion = {board: "devotion", period: "28d", from: "2026-09-17", to: "2026-10-14", closesAt: null, entrants: 3, moves: false, rows: still(rowOf(1, "1", 5), rowOf(1, "2", 5), rowOf(3, "3", 2))};
        expect(parseRankingBoard(devotion, "devotion", "28d")?.rows.map(r => r.rank)).toEqual([1, 1, 3]);
        // Devotion shares places, so two guardians tied yesterday both carry that earlier place.
        const tied = {...devotion, moves: true, rows: devotion.rows.map((r, i) => ({...r, prev: i < 2 ? 2 : null}))};
        expect(parseRankingBoard(tied, "devotion", "28d")?.rows.map(r => r.prev)).toEqual([2, 2, null]);
        for (const rows of [still(rowOf(1, "1", 5), rowOf(2, "2", 5)), still(rowOf(1, "1", 5), rowOf(3, "2", 2)), still(rowOf(1, "1", 29))]) expect(parseRankingBoard({...devotion, rows, entrants: rows.length}, "devotion", "28d")).toBeNull();
    });
    test("season boards: shared places, each row's days inside the window and a run no longer than them, points within what those days can earn", () => {
        expect(parseRankingBoard(seasonBoard(), "season", "s1")).toEqual(seasonBoard());
        expect(parseRankingBoard({...seasonBoard(), closesAt: null}, "season", "s1")?.closesAt).toBeNull();
        expect(parseRankingBoard({...seasonBoard(), closesAt: Date.parse("2026-10-14T15:00:00Z")}, "season", "s1")?.closesAt).toBe(Date.parse("2026-10-14T15:00:00Z"));
        // A first day: nothing to compare with, one day each, a point for taking part.
        expect(parseRankingBoard({...seasonBoard([seasonRow(1, "3", 30, 1), seasonRow(2, "9", 1, 1)], false), from: "2026-10-14"}, "season", "s1")?.rows.map(r => r.score)).toEqual([30, 1]);
        // A row says nothing about its bonus: seven scattered days at a point each, or fourteen days with one run and 20 points, are whole boards.
        expect(parseRankingBoard(seasonBoard([seasonRow(1, "3", 7, 7, 1)], false), "season", "s1")?.rows[0]!.score).toBe(7);
        expect(parseRankingBoard({...seasonBoard([seasonRow(1, "3", 20, 14, 2)], false), from: "2026-10-01"}, "season", "s1")?.rows[0]!.score).toBe(20);
        expect(parseRankingBoard(seasonBoard([seasonRow(1, "3", 6, 7, 1)], false), "season", "s1")).toBeNull();
        const edit = (change: (rows: ReturnType<typeof seasonRow>[]) => void) => {const b = seasonBoard(); change(b.rows as ReturnType<typeof seasonRow>[]); return b;};
        const bad: unknown[] = [
            {...seasonBoard(), closesAt: Date.parse("2026-10-13T15:00:00Z")}, {...seasonBoard(), closesAt: Date.parse("2026-10-14T16:00:00Z")}, {...seasonBoard(), period: "s2"},
            edit(r => {r[0]!.days = 11;}), edit(r => {r[0]!.days = 0;}), edit(r => {r[1]!.streak = 10;}), edit(r => {delete (r[3] as Partial<typeof r[3]>).days;}), edit(r => {r[2]!.streak = -1;}),
            edit(r => {r[2]!.days = 1.5;}), edit(r => {r[0]!.score = 281;}), edit(r => {r[3]!.score = 0;}), edit(r => {r[3]!.score = 31;}), edit(r => {r[1]!.score = 121;}),
            edit(r => {r[2]!.rank = 3;}), edit(r => {r[3]!.rank = 3;}), edit(r => {r[3]!.prev = 0;}),
        ];
        for (const value of bad) expect(parseRankingBoard(value, "season", "s1")).toBeNull();
        // Two rows may share an earlier place on the season board, never on a game board; days and streak belong to the season board only.
        expect(parseRankingBoard(edit(r => {r[1]!.prev = 3;}), "season", "s1")?.rows.map(r => r.prev)).toEqual([2, 3, 3, null]);
        expect(parseRankingBoard({...board(), rows: [{...rowOf(1), prev: 2, days: 1, streak: 1}, {...rowOf(2), prev: null}]}, "race", "today")).toBeNull();
        expect(parseRankingBoard({...board(), rows: [{...rowOf(1), prev: 2}, {...rowOf(2), prev: null, streak: 0}]}, "race", "today")).toBeNull();
        const page = {...seasonBoard(), offset: 10, focus: null, entrants: 12, rows: [seasonRow(9, "40", 5, 2, 0, 11), seasonRow(12, "41", 2, 1, 1, null)]};
        const {closesAt: _, ...asked} = page;
        expect(parseRankingPage(asked, "season", "s1", {offset: 10})?.rows.map(r => [r.rank, r.days, r.streak])).toEqual([[9, 2, 0], [12, 1, 1]]);
        expect(parseRankingPage({...asked, rows: [seasonRow(9, "40", 5, 2, 3, 11), asked.rows[1]!]}, "season", "s1", {offset: 10})).toBeNull();
    });
    test("team boards: twelve teams once each in order, shared places, counts the window can pay, a top member born into its team", () => {
        expect(parseTeamBoard({...teamBoard(), extra: 1, rows: teamBoard().rows.map(r => ({...r, owner: "0x11"}))}, "week")).toEqual(teamBoard());
        expect(parseTeamBoard(seasonTeams(), "s1")).toEqual(seasonTeams());
        expect(parseTeamBoard({...seasonTeams(), closesAt: null}, "s1")?.closesAt).toBeNull();
        expect(parseTeamBoard({...seasonTeams(), closesAt: Date.parse("2026-10-14T15:00:00Z")}, "s1")?.closesAt).toBe(Date.parse("2026-10-14T15:00:00Z"));
        // A season window of ten days pays at most 300 + 10 a member; a week at most 210. Uppercase seeds are kept lowercase.
        expect(parseTeamBoard(seasonTeams([teamRow(1, "tiger", 620, 2, ["12", 310]), ...teamRows().slice(1)]), "s1")?.rows[0]!.points).toBe(620);
        expect(parseTeamBoard(teamBoard([teamRow(1, "tiger", 420, 2, ["12", 210]), ...teamRows().slice(1)]), "week")?.rows[0]!.points).toBe(420);
        const loud = seedFor("tiger", 0xabc), shouted = `0x${loud.slice(2).toUpperCase()}` as Hex;
        expect(shouted).not.toBe(loud);
        expect(parseTeamBoard(teamBoard([{...teamRows()[0]!, top: {tokenId: "12", seed: shouted, points: 187}}, ...teamRows().slice(1)]), "week")?.rows[0]!.top!.seed).toBe(loud);
        const edit = (change: (rows: TeamRow[]) => void) => {const b = teamBoard(); change(b.rows); return {...b, entrants: b.rows.reduce((n, r) => n + r.members, 0)};};
        const bad: [unknown, "week" | "s1"][] = [
            [{...teamBoard(), period: "s1"}, "week"], [{...teamBoard(), to: "2026-10-17"}, "week"], [{...teamBoard(), closesAt: null}, "week"], [{...teamBoard(), closesAt: Date.parse("2026-10-19T15:00:00Z")}, "week"],
            [{...seasonTeams(), closesAt: Date.parse("2026-10-13T15:00:00Z")}, "s1"], [{...seasonTeams(), closesAt: Date.parse("2026-11-01T16:00:00Z")}, "s1"], [{...seasonTeams(), period: "s2"}, "s1"],
            [{...teamBoard(), entrants: 6}, "week"], [{...teamBoard(), rows: teamBoard().rows.slice(1)}, "week"], [{...teamBoard(), rows: [...teamBoard().rows, teamRow(5, "dog", 0, 0, null)]}, "week"],
            [edit(r => {r[11] = teamRow(5, "tiger", 0, 0, null);}), "week"], [edit(r => {r[1]!.rank = 3;}), "week"], [edit(r => {r[2]!.rank = 3;}), "week"], [edit(r => {r[3]!.rank = 3;}), "week"],
            [edit(r => {r[4]!.rank = 4;}), "week"], [edit(r => {[r[1], r[2]] = [r[2]!, r[1]!];}), "week"], [edit(r => {[r[0], r[1]] = [r[1]!, r[0]!];}), "week"],
            [edit(r => {r[0]!.points = 421;}), "week"], [edit(r => {r[3]!.points = 0;}), "week"], [edit(r => {r[3]!.members = 0;}), "week"], [edit(r => {r[4]!.members = 1;}), "week"],
            [edit(r => {r[4]!.top = r[3]!.top;}), "week"], [edit(r => {r[3]!.top = null;}), "week"], [edit(r => {r[0]!.top!.points = 308;}), "week"], [edit(r => {r[0]!.top!.points = 153;}), "week"],
            [edit(r => {r[0]!.top!.points = 0;}), "week"], [edit(r => {r[0]!.top!.seed = seedFor("rat");}), "week"], [edit(r => {r[0]!.top!.seed = "0x12" as Hex;}), "week"],
            [edit(r => {r[0]!.top!.tokenId = "0";}), "week"], [edit(r => {r[0]!.members = 10_001; r[0]!.points = 10_001;}), "week"], [edit(r => {r[0]!.zodiac = "cat" as GuardianZodiac;}), "week"],
            [edit(r => {r[0]!.members = 1.5;}), "week"], [seasonTeams([teamRow(1, "tiger", 621, 2, ["12", 311]), ...teamRows().slice(1)]), "s1"],
            [seasonTeams([teamRow(1, "tiger", 620, 2, ["12", 311]), ...teamRows().slice(1)]), "s1"], [null, "week"], [[], "week"],
        ];
        for (const [i, [value, period]] of bad.entries()) expect([i, parseTeamBoard(value, period)]).toEqual([i, null]);
    });
    test("pages: the asked offset or a found focus, consecutive places from it, and a length that fits the entrants", () => {
        expect(parseRankingPage(page(), "race", "today", {offset: 10})).toEqual(page());
        expect(parseRankingPage(page(110), "race", "today", {offset: 110})?.rows).toHaveLength(27);
        expect(parseRankingPage(page(160), "race", "today", {offset: 160})?.rows).toEqual([]);
        expect(parseRankingPage(page(60, "74"), "race", "today", {around: ["5", "74"]})?.focus).toBe("74");
        expect(parseRankingPage(page(10), "race", "today", {around: ["5", "500"]})?.focus).toBeNull();
        const shift = (p: RankingPage, change: (r: RankingPage["rows"]) => void) => {const rows = structuredClone(p.rows); change(rows); return {...p, rows};};
        const bad: [unknown, Parameters<typeof parseRankingPage>[3]][] = [
            [page(60), {offset: 10}], [page(10, "11"), {offset: 10}], [{...page(), offset: 11}, {offset: 10}], [{...page(), board: "shop"}, {offset: 10}],
            [{...page(), entrants: 50}, {offset: 10}], [{...page(110), entrants: 120}, {offset: 110}], [{...page(), rows: page().rows.slice(1)}, {offset: 10}],
            [shift(page(), r => {r[0]!.rank = 1;}), {offset: 10}], [shift(page(), r => {r[3]!.rank = 13;}), {offset: 10}], [shift(page(), r => {r[2]!.tokenId = "11";}), {offset: 10}],
            [shift(page(), r => {r[1]!.prev = r[0]!.prev;}), {offset: 10}], [{...page(), moves: false}, {offset: 10}], [{...page(), rows: [...page().rows, page(60).rows[0]]}, {offset: 10}],
            [page(60, "74"), {around: ["5"]}], [page(60, "200"), {around: ["200"]}], [page(60), {around: ["74"]}], [{...page(60, "74"), offset: 50}, {around: ["74"]}],
        ];
        for (const [value, at] of bad) expect(parseRankingPage(value, "race", "today", at)).toBeNull();
        // Devotion pages may open on a place shared with the rows above them.
        const devotion = {board: "devotion", period: "28d", from: "2026-09-17", to: "2026-10-14", entrants: 13, moves: false, offset: 10, focus: null,
            rows: still(rowOf(9, "11", 2), rowOf(9, "12", 2), rowOf(13, "13", 1))};
        expect(parseRankingPage(devotion, "devotion", "28d", {offset: 10})?.rows.map(r => r.rank)).toEqual([9, 9, 13]);
        for (const rows of [still(rowOf(12, "11", 2), rowOf(12, "12", 2), rowOf(13, "13", 1)), still(rowOf(9, "11", 2), rowOf(9, "12", 2), rowOf(12, "13", 1))])
            expect(parseRankingPage({...devotion, rows}, "devotion", "28d", {offset: 10})).toBeNull();
    });
    test("standings: the requested guardians in order, with consistent ranks, attempts, streaks and titles", () => {
        expect(parseRankingStandings(standings(), ["2"])).toEqual(standings());
        const corrupt: ((s: RankingStandings) => void)[] = [
            s => {s.guardians[0]!.tokenId = "3";}, s => {s.guardians.push(s.guardians[0]!);}, s => {s.guardians[0]!.games.race.attemptsUsed = 4;},
            s => {s.guardians[0]!.games.race.attemptsUsed = 0;}, s => {s.guardians[0]!.games.race.today!.above = null;},
            s => {s.guardians[0]!.games.race.today!.nearby = [1, 2, 3, 4, 5, 6].map(n => rowOf(n));}, s => {s.guardians[0]!.games.race.today!.leader = 97;},
            s => {s.leaders.race = 120;}, s => {s.guardians[0]!.streak.freezes = 3;}, s => {s.guardians[0]!.streak.current = 5;},
            s => {s.guardians[0]!.devotion = {rank: null, days: 3};}, s => {s.guardians[0]!.titles.push({game: "race", place: 1});},
            s => {s.guardians[0]!.titles = [{game: "race", place: 11}];}, s => {delete (s.guardians[0]!.games as Partial<typeof s.guardians[0]["games"]>).shop;},
            s => {s.closesAt.week = s.closesAt.day - 1;}, s => {delete (s.guardians[0]!.games.race.today as Partial<RankingStanding>).moves;},
            s => {s.guardians[0]!.games.race.today!.moves = false;}, s => {s.guardians[0]!.games.race.today!.prev = 0;},
            // The season standing: null or whole, with days, run, bonus and today inside what the days allow.
            s => {delete (s.guardians[0] as Partial<typeof s.guardians[0]>).season;}, s => {s.guardians[0]!.season!.rank = 0;}, s => {s.guardians[0]!.season!.entrants = 1;},
            s => {s.guardians[0]!.season!.streak = 10;}, s => {s.guardians[0]!.season!.bonus = 5;}, s => {s.guardians[0]!.season!.bonus = 20;}, s => {s.guardians[0]!.season!.today = 31;},
            s => {s.guardians[0]!.season!.points = 281;}, s => {s.guardians[0]!.season!.points = 18;}, s => {s.guardians[0]!.season!.days = 0;}, s => {s.guardians[0]!.season!.prev = 0;},
            s => {s.guardians[0]!.season!.moves = false;}, s => {s.guardians[0]!.season = {} as SeasonStanding;},
            // This week's points: a count, no more than seven full days, and never zero with a place on today's board.
            s => {delete (s.guardians[0] as Partial<typeof s.guardians[0]>).weekPoints;}, s => {s.guardians[0]!.weekPoints = 211;}, s => {s.guardians[0]!.weekPoints = -1;},
            s => {s.guardians[0]!.weekPoints = 1.5;}, s => {s.guardians[0]!.weekPoints = 0;},
        ];
        for (const change of corrupt) {const value = standings(); change(value); expect(parseRankingStandings(value, ["2"])).toBeNull();}
        const none = standings(); none.guardians[0]!.season = null;
        expect(parseRankingStandings(none, ["2"])?.guardians[0]!.season).toBeNull();
        const idle = standings(); idle.guardians[0]!.games.race = empty; idle.guardians[0]!.weekPoints = 0;
        expect(parseRankingStandings(idle, ["2"])?.guardians[0]!.weekPoints).toBe(0);
        expect(parseRankingStandings({...standings(), guardians: [{...standings().guardians[0]!, season: {...mySeason(), points: 280, bonus: 10, today: 30}}]}, ["2"])?.guardians[0]!.season?.points).toBe(280);
    });
    test("hall of fame: podium places over the participants, winning teams, champions in week order, a sorted pool and the raffle the block draws", () => {
        const ok = hall();
        expect(parseSeasonHall(ok, 1)).toEqual(ok);
        expect(parseSeasonHall({...ok, podium: ok.podium.map(r => ({...r, seed: r.seed.toUpperCase().replace("0X", "0x")}))}, 1)).toEqual(ok);
        expect(parseSeasonHall(unsealed, 1)).toEqual(unsealed);
        const pool = ok.streakPool, teams = ok.teams, podium = ok.podium, champions = ok.champions;
        for (const bad of [
            {...ok, season: 2}, {...ok, sealed: "yes"}, {...unsealed, sealsAt: unsealed.sealsAt + 1}, {...unsealed, extra: 1}, {...ok, sealedAt: ok.sealedAt - 1}, {...ok, end: "2026-10-04"},
            {...ok, entrants: 5}, {...ok, participants: ["5", "12", "7", "88"]}, {...ok, participants: ["5", "7", "12", "88", "88"]}, {...ok, podium: []}, {...ok, podium: podium.slice(0, 2)},
            {...ok, podium: [podium[0]!, {...podium[1]!, rank: 3}, podium[2]!]}, {...ok, podium: [podium[0]!, podium[2]!, podium[1]!]}, {...ok, podium: [{...podium[0]!, tokenId: "13"}, podium[1]!, podium[2]!]},
            {...ok, podium: [{...podium[0]!, seed: seedFor("ox")}, podium[1]!, podium[2]!]}, {...ok, podium: [{...podium[0]!, days: 0}, podium[1]!, podium[2]!]}, {...ok, podium: [{...podium[0]!, points: 8}, podium[1]!, podium[2]!]},
            {...ok, teams: []}, {...ok, teams: [{...teams[0]!, rank: 2}]}, {...ok, teams: [teams[0]!, teamRow(1, "ox", 307, 3, ["5", 120])]}, {...ok, teams: [teamRow(1, "tiger", 307, 2, ["13", 187])]},
            {...ok, champions: [champions[1]!, champions[0]!, champions[2]!]}, {...ok, champions: [champions[0]!, champions[0]!]}, {...ok, champions: [{...champions[0]!, week: "2026-09-28"}]},
            {...ok, champions: [{...champions[0]!, week: "2026-10-06"}]}, {...ok, champions: [{...champions[0]!, game: "golf"}]}, {...ok, champions: [{...champions[0]!, score: -1}]},
            {...ok, streakPool: [pool[1]!, pool[0]!]}, {...ok, streakPool: [{...pool[0]!, runs: 0}]}, {...ok, streakPool: [{...pool[0]!, runs: 5}]}, {...ok, streakPool: [{...pool[0]!, tokenId: "6"}]},
            {...ok, raffle: [...ok.raffle].reverse()}, {...ok, raffle: ok.raffle.slice(1)}, {...ok, closeBlock: {number: "031700000", hash: BLOCK_HASH}}, {...ok, closeBlock: {number: "1", hash: "0x12"}},
            {...ok, closeBlock: {number: 31700000, hash: BLOCK_HASH}}, {...ok, more: 1}, [], null,
        ]) expect(parseSeasonHall(bad, 1)).toBeNull();
        expect(parseSeasonHall({...ok, streakPool: [], raffle: []}, 1)).toMatchObject({raffle: []});
        expect((parseSeasonHall({...ok, teams: [teams[0]!, teamRow(1, "pig", 307, 2, ["7", 187])]}, 1) as SealedHall).teams).toHaveLength(2);
        // A week's champion may have scored nothing (every entrant at zero), and a season nobody entered seals empty, with no winning team.
        expect(parseSeasonHall({...ok, champions: [{...champions[0]!, score: 0}]}, 1)).not.toBeNull();
        const nobody = {...ok, entrants: 0, participants: [], podium: [], teams: [], champions: [], streakPool: [], raffle: []};
        expect(parseSeasonHall(nobody, 1)).toEqual(nobody);
        expect(parseSeasonHall({...nobody, teams}, 1)).toBeNull();
    });
    test("season status: our id, dates as a pair of ranking days or none, and the phase those dates give today", () => {
        for (const phase of ["pending", "announced", "open", "closed"] as const) expect(parseSeasonStatus(status(phase))).toEqual(status(phase));
        expect(parseSeasonStatus({...status(), extra: 1})).toEqual(status());
        expect(parseSeasonStatus({...status(), id: 2}, {id: 2, start: null, end: null})).toEqual({...status(), id: 2});
        for (const bad of [{...status(), id: 2}, {...status(), id: "1"}, {...status(), phase: "announced"}, {...status(), today: "2026-10-14T00:00"}, {...status(), start: "2026-10-04x"},
            {...status("pending"), end: "2026-11-01"}, {...status(), today: "2026-10-32"}, null, [], "open"]) expect(parseSeasonStatus(bad)).toBeNull();
    });
});

describe("real seller contract", () => {
    const stores: {close(): void}[] = [];
    afterEach(() => {for (const s of stores.splice(0)) s.close();});
    test("the seller's own boards and standings pass the proxy validator unchanged", async () => {
        const {OutingStore} = await import("../../../../delegated-seller/outings/store");
        const season = {id: 1, start: "2026-10-05", end: "2026-11-01"};
        const {RankingReader} = await import("../../../../delegated-seller/ranking/board");
        const {createRankingApp} = await import("../../../../delegated-seller/ranking/routes");
        const store = new OutingStore(":memory:"); stores.push(store);
        const collection = "0x5555555555555555555555555555555555555555" as const;
        const add = (tokenId: string, game: string, day: string, attempt: number, score: number) => store.db.query("INSERT INTO arcade_guardian_ranked VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
            .run(`${tokenId}:${game}:${day}:${attempt}`, collection, tokenId, seedOf(tokenId), ARCADE_RULESET_VERSION, game, day, kstWeek(day), attempt, score, 0, now - 1000 + Number(tokenId));
        for (let i = 1; i <= 14; i++) add(String(i), "race", "2026-10-14", 1, 500 - i * 3);
        add("12", "race", "2026-10-13", 1, 7); add("12", "shop", "2026-10-06", 1, 70); add("3", "stamp", "2026-10-01", 1, 9); add("4", "stamp", "2026-10-02", 1, 9);
        const app = createRankingApp({token: receiptToken, reader: new RankingReader(store, collection, () => now, season)});
        const fetcher = async (url: string, init?: RequestInit) => app.request(new Request(url.replace("https://seller.mapae.io/arcade/ranking", "https://seller.local"), init));
        const deps: RankingDependencies = {receiptToken, fetcher, misses: siteBudget("RANKING"), now};
        for (const path of ["/board/race/today", "/board/race/week", "/board/race/yesterday", "/board/shop/lastweek", "/board/stamp/today", "/board/devotion/28d", "/guardians/3,12,40", "/season", "/board/season/s1",
            "/board/team/week", "/board/team/s1"]) {
            const response = await rankingApi(new Request(origin + path), deps);
            expect(response.status).toBe(200);
        }
        const mine = await (await rankingApi(new Request(origin + "/guardians/12"), deps)).json() as RankingStandings;
        expect(mine.guardians[0]!.games.race.today).toMatchObject({rank: 12, entrants: 14, moves: true, prev: 1});
        // Token 12: #1 alone on 13 Oct (10) and #12 today (1); its shop round of 6 Oct settled after that week sealed, so it earns nothing. Tokens 3 and 4 played before the season.
        expect(mine.guardians[0]!.season).toEqual({moves: true, prev: 1, points: 11, rank: 1, entrants: 14, days: 2, streak: 2, bonus: 0, today: 1});
        expect(mine.guardians[0]!.weekPoints).toBe(11);
        const teams = await (await rankingApi(new Request(origin + "/board/team/week"), deps)).json() as TeamBoard;
        expect(teams).toMatchObject({period: "week", from: "2026-10-12", to: "2026-10-18", entrants: 14}); expect(teams.rows).toHaveLength(12);
        expect(teams.rows.reduce((n, r) => n + r.points, 0)).toBe(10 + 7 + 5 + 3 * 7 + 1 * 4 + 10);
        expect((await (await rankingApi(new Request(origin + "/board/team/s1"), deps)).json() as TeamBoard).rows.reduce((n, r) => n + r.points, 0)).toBe(teams.rows.reduce((n, r) => n + r.points, 0));
        expect(await (await rankingApi(new Request(origin + "/season"), deps)).json<unknown>()).toEqual({...season, today: "2026-10-14", phase: "open"});
        const s1 = await (await rankingApi(new Request(origin + "/board/season/s1"), deps)).json() as RankingBoard;
        expect(s1.rows[0]).toMatchObject({tokenId: "12", score: 11, days: 2, streak: 2}); expect(s1.entrants).toBe(14); expect(s1.closesAt).toBe(Date.parse("2026-11-01T15:00:00Z"));
        const race = await (await rankingApi(new Request(origin + "/board/race/today"), deps)).json() as RankingBoard;
        expect(race.moves).toBe(true); expect(race.rows.map(r => r.prev)).toEqual(Array(10).fill(null)); expect(mine.guardians[0]!.streak).toMatchObject({current: 2});
        // 75 entrants: a page past the top ten, a short last page, an empty one past the end, and around lookups.
        for (let i = 15; i <= 75; i++) add(String(i), "race", "2026-10-14", 1, 100 - i);
        for (const path of ["/board/race/today/from/10", "/board/race/today/from/60", "/board/race/today/from/110", "/board/race/today/around/3,70", "/board/race/today/around/40",
            "/board/devotion/28d/from/10", "/board/shop/lastweek/around/12", "/board/season/s1/from/10", "/board/season/s1/around/3,70"]) {
            const response = await rankingApi(new Request(origin + path), deps);
            expect(response.status).toBe(200);
        }
        const around = await (await rankingApi(new Request(origin + "/board/race/today/around/3,70"), deps)).json() as RankingPage;
        expect(around).toMatchObject({entrants: 75, offset: 60, focus: "70"}); expect(around.rows).toHaveLength(15);
    });
});
