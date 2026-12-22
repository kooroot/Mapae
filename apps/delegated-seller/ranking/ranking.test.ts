import {afterEach, describe, expect, test} from 'bun:test';
import {pad, toHex, type Address, type Hex} from 'viem';
import {ARCADE_RULESET_VERSION, type GameId} from '@mapae/arcade';
import {GUARDIAN_HATS, GUARDIAN_ZODIACS, guardianTraitsHash, guardianZodiac, type GuardianZodiac} from '@mapae/arcade/guardians';
import type {GuardianFitting} from '@mapae/arcade/guardian-art';
import {addDays, kstWeek, rankedSeed, type RankingBoard, type RankingPage, type RankingStandings} from '@mapae/arcade/ranking';
import {raffleDraw, type SeasonHall} from '@mapae/arcade/hall';
import {type Season, type SeasonStatus} from '@mapae/arcade/season';
import {SHARE_LAYER_NAMES, type ShareCardArt} from '@mapae/arcade/share-card';
import {CARD_REVISION} from '@mapae/arcade/share-card/contract';
import {decodePng} from '@mapae/arcade/share-card/png';
import {createMapae} from '@mapae/seller';
import {IN_MEMORY, openStore} from '@mapae/store';
import {createShopApp} from '../app';
import type {TeamBoard} from '@mapae/arcade/team';
import {OutingStore} from '../outings/store';
import {RankingReader, type CloseBlock} from './board';
import {GuardianHonorBook} from './honors';
import {createRankingApp} from './routes';
import {CARD_DRAWS, CARD_DRAW_WINDOW_MS, CARDS_HELD, cardSettled, shareCardArt} from './share-card';

const collection = '0x5555555555555555555555555555555555555555' as Address;
const owner = '0x1111111111111111111111111111111111111111' as Address;
const now = Date.parse('2026-10-14T03:00:00Z'); // Wednesday 12:00 KST; the week began Monday 2026-10-12.
const at = (day: string, minute = 0) => Date.parse(`${day}T03:00:00Z`) + minute * 60_000;
const seedOf = (tokenId: string) => `0x${tokenId.padStart(64, '0')}` as Hex;
const stores: OutingStore[] = [];
afterEach(() => {for (const s of stores.splice(0)) s.close();});
/** Season 1 open since last Monday, so the seller's week seal (Tuesday 00:00 KST) falls inside it. */
const season1: Season = {id: 1, start: '2026-10-05', end: '2026-11-01'};
/** The share card's layer art, present when the asset repository has been copied into the web's public directory (as CI does). */
const ART_DIR = new URL('../../web/public/arcade/', import.meta.url).pathname, hasArt = await Bun.file(`${ART_DIR}share/head-dragon.png`).exists();
/** The season's close block as a fake chain answers it; `calls` records each instant asked for. */
const closeBlock = {number: '31700000', hash: `0x${'ab'.repeat(32)}` as Hex};
function setup(season?: Season, findBlock?: CloseBlock) {
    const store = new OutingStore(':memory:'); stores.push(store);
    let clock = now; const calls: number[] = [];
    const add = (tokenId: string, game: GameId | string, day: string, attempt: number, score: number, minute = attempt, ruleset = ARCADE_RULESET_VERSION, seed = seedOf(tokenId)) => {
        store.db.query('INSERT INTO arcade_guardian_ranked VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(`${tokenId}:${game}:${day}:${attempt}:${ruleset}`, collection.toLowerCase(), tokenId,
            seed, ruleset, game, day, kstWeek(day), attempt, score, 0, at(day, minute));
    };
    const reader = new RankingReader(store, collection, () => clock, season, findBlock ?? (async at => {calls.push(at); return closeBlock;}));
    return {store, add, reader, calls, tick: (at: number) => {clock = at;}};
}

describe('boards', () => {
    test('today ranks each guardian by its best attempt; an equal score goes to whoever reached it first, then the lower token', () => {
        const {add, reader} = setup();
        add('5', 'race', '2026-10-14', 1, 40); add('5', 'race', '2026-10-14', 2, 90, 30);
        add('3', 'race', '2026-10-14', 1, 90, 10);
        add('9', 'race', '2026-10-14', 1, 90, 10); add('2', 'race', '2026-10-14', 1, 10);
        add('4', 'stamp', '2026-10-14', 1, 999); add('6', 'race', '2026-10-13', 1, 999);
        const board = reader.board('race', 'today');
        expect(board).toEqual({board: 'race', period: 'today', from: '2026-10-14', to: '2026-10-14', closesAt: Date.parse('2026-10-14T15:00:00Z'), entrants: 4, moves: true, rows: [
            {rank: 1, tokenId: '3', seed: seedOf('3'), score: 90, prev: null}, {rank: 2, tokenId: '9', seed: seedOf('9'), score: 90, prev: null},
            {rank: 3, tokenId: '5', seed: seedOf('5'), score: 90, prev: null}, {rank: 4, tokenId: '2', seed: seedOf('2'), score: 10, prev: null},
        ]});
        expect(reader.board('race', 'yesterday')).toMatchObject({from: '2026-10-13', closesAt: null, entrants: 1});
    });
    test('only the current ruleset ranks, and a board shows ten rows of every entrant', () => {
        const {add, reader} = setup();
        add('1', 'shop', '2026-10-14', 1, 5000, 1, ARCADE_RULESET_VERSION - 1);
        for (let i = 2; i <= 13; i++) add(String(i), 'shop', '2026-10-14', 1, i);
        const board = reader.board('shop', 'today');
        expect(board.entrants).toBe(12); expect(board.rows).toHaveLength(10); expect(board.rows[0]!.tokenId).toBe('13');
    });
    test('the week adds the best five of seven daily bests; an equal total goes to whoever completed it first', () => {
        const {add, reader} = setup();
        const days = ['2026-10-12', '2026-10-13', '2026-10-14'];
        // Token 7 plays seven days last week; only the best five days count.
        for (let i = 0; i < 7; i++) add('7', 'stamp', addDays('2026-10-05', i), 1, 10 * (i + 1));
        add('7', 'stamp', '2026-10-11', 2, 5);
        add('8', 'stamp', '2026-10-05', 1, 250);
        days.forEach((day, i) => {add('1', 'stamp', day, 1, 10); add('1', 'stamp', day, 2, 20 + i);});
        add('2', 'stamp', '2026-10-12', 1, 66); add('3', 'stamp', '2026-10-13', 1, 66, 0);
        const week = reader.board('stamp', 'week');
        expect(week).toMatchObject({from: '2026-10-12', to: '2026-10-18', closesAt: Date.parse('2026-10-18T15:00:00Z'), entrants: 3});
        expect(week.rows.map(r => [r.tokenId, r.score])).toEqual([['2', 66], ['3', 66], ['1', 63]]);
        const last = reader.board('stamp', 'lastweek');
        expect(last).toMatchObject({from: '2026-10-05', to: '2026-10-11', closesAt: null});
        // Equal totals: token 8 completed its 250 on Monday, token 7 only on Sunday.
        expect(last.rows.map(r => [r.tokenId, r.score])).toEqual([['8', 250], ['7', 30 + 40 + 50 + 60 + 70]]);
    });
    test('devotion counts distinct ranked days in the last 28 KST days, across games and rulesets, with shared ranks', () => {
        const {add, reader} = setup();
        add('1', 'race', '2026-10-14', 1, 1); add('1', 'shop', '2026-10-14', 1, 1); add('1', 'race', '2026-09-17', 1, 1);
        add('1', 'race', '2026-09-16', 1, 1); // 28 days back is outside
        add('2', 'stamp', '2026-10-01', 1, 1, 1, ARCADE_RULESET_VERSION - 1); add('2', 'stamp', '2026-10-02', 1, 1);
        add('3', 'stamp', '2026-10-03', 1, 1);
        const board = reader.board('devotion', '28d');
        expect(board).toMatchObject({from: '2026-09-17', to: '2026-10-14', closesAt: Date.parse('2026-10-14T15:00:00Z'), entrants: 3});
        expect(board.rows.map(r => [r.rank, r.tokenId, r.score])).toEqual([[1, '1', 2], [1, '2', 2], [3, '3', 1]]);
    });
});

describe('movement', () => {
    test('ranks compare with the whole earlier board: up, down, unchanged, new, and a climb from below the shown rows', () => {
        const {add, reader} = setup();
        for (let i = 1; i <= 14; i++) add(String(i), 'race', '2026-10-13', 1, 100 - i);
        add('14', 'race', '2026-10-14', 1, 500); add('1', 'race', '2026-10-14', 1, 400); add('3', 'race', '2026-10-14', 1, 300); add('20', 'race', '2026-10-14', 1, 200);
        const board = reader.board('race', 'today');
        expect(board.moves).toBe(true);
        // Token 14 was 14th, off yesterday's top ten but on the board, so it climbs 13 rather than reading new; token 2 dropped out.
        expect(board.rows.map(r => [r.tokenId, r.rank, r.prev])).toEqual([['14', 1, 14], ['1', 2, 1], ['3', 3, 3], ['20', 4, null]]);
        expect(reader.standings(['14']).guardians[0]!.games.race.today).toMatchObject({rank: 1, moves: true, prev: 14});
        // Yesterday's board compares with the day before, which nobody played: nothing to compare, so no row reads new.
        const yesterday = reader.board('race', 'yesterday');
        expect(yesterday.moves).toBe(false); expect(yesterday.rows.every(r => r.prev === null)).toBe(true);
        expect(reader.board('stamp', 'today')).toMatchObject({moves: false, rows: []});
    });
    test('devotion compares with the 28 days ending yesterday, shared ranks on both sides', () => {
        const {add, reader} = setup();
        for (const day of ['2026-09-16', '2026-10-10', '2026-10-11']) add('1', 'race', day, 1, 1);
        for (const day of ['2026-10-12', '2026-10-13']) add('2', 'stamp', day, 1, 1);
        add('3', 'shop', '2026-10-13', 1, 1); add('3', 'shop', '2026-10-14', 1, 1); add('2', 'shop', '2026-10-14', 1, 1); add('4', 'race', '2026-10-14', 1, 1);
        // Yesterday: 1 had 3 days, 2 had 2, 3 had 1. Today the 16 Sep day ages out of token 1's window.
        expect(reader.board('devotion', '28d').rows.map(r => [r.tokenId, r.rank, r.prev])).toEqual([['2', 1, 2], ['1', 2, 1], ['3', 2, 3], ['4', 4, null]]);
    });
    test('weeks compare with the week before under the same ruleset only', () => {
        const {add, reader} = setup(), old = ARCADE_RULESET_VERSION - 1;
        add('1', 'stamp', '2026-10-06', 1, 50); add('2', 'stamp', '2026-10-06', 1, 40); add('2', 'stamp', '2026-10-13', 1, 70); add('1', 'stamp', '2026-10-13', 1, 30);
        expect(reader.board('stamp', 'week')).toMatchObject({moves: true, rows: [{tokenId: '2', prev: 2}, {tokenId: '1', prev: 1}]});
        expect(reader.standings(['2']).guardians[0]!.games.stamp.week).toMatchObject({rank: 1, moves: true, prev: 2});
        // Last week closed under an older ruleset: its scores came from other courses, so this week shows no movement.
        const bumped = setup();
        bumped.add('5', 'shop', '2026-10-06', 1, 90, 1, old); bumped.add('6', 'shop', '2026-10-07', 1, 80, 1, old); bumped.add('6', 'shop', '2026-09-30', 1, 70, 1, old);
        bumped.add('5', 'shop', '2026-10-13', 1, 10);
        expect(bumped.reader.board('shop', 'week')).toMatchObject({moves: false, rows: [{tokenId: '5', prev: null}]});
        expect(bumped.reader.standings(['5']).guardians[0]!.games.shop.week).toMatchObject({rank: 1, moves: false, prev: null});
        // Last week against the week before: both closed under that same older ruleset, so they compare.
        expect(bumped.reader.board('shop', 'lastweek')).toMatchObject({moves: true, rows: [{tokenId: '5', prev: null}, {tokenId: '6', prev: 1}]});
    });
    test('at midnight KST the day just ended becomes yesterday and still compares with the day before it', () => {
        const {store, add} = setup();
        add('1', 'race', '2026-10-13', 1, 10); add('2', 'race', '2026-10-13', 1, 20); add('1', 'race', '2026-10-14', 1, 30); add('2', 'race', '2026-10-14', 1, 5);
        const at = (instant: number) => new RankingReader(store, collection, () => instant);
        const before = at(Date.parse('2026-10-14T14:59:59Z')), after = at(Date.parse('2026-10-14T15:00:00Z'));
        const moves = [{tokenId: '1', rank: 1, prev: 2}, {tokenId: '2', rank: 2, prev: 1}];
        expect(before.board('race', 'today')).toMatchObject({from: '2026-10-14', moves: true, rows: moves});
        expect(after.board('race', 'today')).toMatchObject({from: '2026-10-15', moves: true, rows: []});
        expect(after.board('race', 'yesterday')).toMatchObject({from: '2026-10-14', moves: true, rows: moves});
    });
});

describe('whole board pages', () => {
    /** 137 entrants today, token n at #n; yesterday the same tokens in reverse, so token n was #(138 − n). */
    function crowd() {
        const s = setup();
        for (let i = 1; i <= 137; i++) {s.add(String(i), 'race', '2026-10-14', 1, 1000 - i); s.add(String(i), 'race', '2026-10-13', 1, 1000 + i);}
        return s;
    }
    const places = (page: RankingPage) => page.rows.map(r => r.rank);
    test('fifty rows from an offset below the top ten, a short last page, and nothing past the end', () => {
        const {reader} = crowd();
        const first = reader.page('race', 'today', {offset: 10});
        expect(first).toMatchObject({board: 'race', period: 'today', from: '2026-10-14', to: '2026-10-14', entrants: 137, moves: true, offset: 10, focus: null});
        expect(places(first)).toEqual(Array.from({length: 50}, (_, i) => 11 + i));
        expect(first.rows[0]).toEqual({rank: 11, tokenId: '11', seed: seedOf('11'), score: 989, prev: 127});
        expect(places(reader.page('race', 'today', {offset: 110}))).toEqual(Array.from({length: 27}, (_, i) => 111 + i));
        expect(reader.page('race', 'today', {offset: 160})).toMatchObject({entrants: 137, offset: 160, rows: []});
        // The top board and the first page meet without a gap or an overlap.
        expect(reader.board('race', 'today').rows.at(-1)!.rank).toBe(10);
        expect(reader.page('stamp', 'today', {offset: 10})).toMatchObject({entrants: 0, moves: false, rows: []});
    });
    test('around finds the page of the best placed named guardian below the top ten', () => {
        const {reader} = crowd();
        const mid = reader.page('race', 'today', {around: ['74']});
        expect(mid).toMatchObject({offset: 60, focus: '74'}); expect(mid.rows.find(r => r.tokenId === '74')).toMatchObject({rank: 74, prev: 64});
        // A guardian in the top ten is already on the board; the next one below it decides the page.
        expect(reader.page('race', 'today', {around: ['5', '74', '120']})).toMatchObject({offset: 60, focus: '74'});
        expect(reader.page('race', 'today', {around: ['11']})).toMatchObject({offset: 10, focus: '11'});
        expect(reader.page('race', 'today', {around: ['137']})).toMatchObject({offset: 110, focus: '137'});
        for (const around of [['5'], ['500']]) expect(reader.page('race', 'today', {around})).toMatchObject({offset: 10, focus: null, rows: expect.any(Array)});
        expect(places(reader.page('race', 'today', {around: ['500']}))[0]).toBe(11);
    });
    test('devotion pages keep shared places across the page edge', () => {
        const {add, reader} = setup();
        // Tokens 1–8 played three days, 9–15 two days, 16 one day: places 1, 9 (shared by seven) and 16.
        for (let i = 1; i <= 16; i++) for (const day of ['2026-10-14', '2026-10-13', '2026-10-12'].slice(0, i <= 8 ? 3 : i <= 15 ? 2 : 1)) add(String(i), 'race', day, 1, 1);
        const page = reader.page('devotion', '28d', {offset: 10});
        expect(page.rows.map(r => [r.tokenId, r.rank, r.score])).toEqual([['11', 9, 2], ['12', 9, 2], ['13', 9, 2], ['14', 9, 2], ['15', 9, 2], ['16', 16, 1]]);
        expect(reader.page('devotion', '28d', {around: ['16']})).toMatchObject({offset: 10, focus: '16'});
    });
    test('no movement on any page after a ruleset change', () => {
        const {add, reader} = setup(), old = ARCADE_RULESET_VERSION - 1;
        for (let i = 1; i <= 12; i++) {add(String(i), 'shop', '2026-10-06', 1, 100 + i, 1, old); add(String(i), 'shop', '2026-10-13', 1, 100 - i);}
        expect(reader.page('shop', 'week', {offset: 10})).toMatchObject({moves: false, rows: [{rank: 11, prev: null}, {rank: 12, prev: null}]});
        // Last week against the week before it: both under the older ruleset, but the week before had nobody, so no comparison either.
        expect(reader.page('shop', 'lastweek', {offset: 10})).toMatchObject({moves: false, rows: [{rank: 11, tokenId: '2', prev: null}, {rank: 12, tokenId: '1', prev: null}]});
    });
});

describe('sealed weeks', () => {
    const late = (day: string) => (Date.parse('2026-10-13T03:00:00Z') - at(day)) / 60_000; // settled Tuesday 12:00 KST, past last week's seal
    test('a round settled after the cutoff never changes the closed week board', () => {
        const {add, reader} = setup();
        add('1', 'race', '2026-10-07', 1, 50); add('2', 'race', '2026-10-08', 1, 40);
        const before = reader.board('race', 'lastweek');
        add('3', 'race', '2026-10-11', 1, 999, late('2026-10-11')); add('2', 'race', '2026-10-11', 1, 999, late('2026-10-11'));
        expect(reader.board('race', 'lastweek')).toEqual(before);
        expect(before.rows.map(r => [r.tokenId, r.score])).toEqual([['1', 50], ['2', 40]]);
        // Inside the grace day a late settlement still counts.
        add('4', 'race', '2026-10-11', 1, 60, (Date.parse('2026-10-12T14:59:00Z') - at('2026-10-11')) / 60_000);
        expect(reader.board('race', 'lastweek').rows[0]!.tokenId).toBe('4');
    });
    test('a closed week keeps the ruleset it closed under after a bump; the open week takes the current one', () => {
        const {add, reader} = setup(), old = ARCADE_RULESET_VERSION - 1;
        add('1', 'shop', '2026-10-06', 1, 70, 1, old); add('2', 'shop', '2026-10-07', 1, 60, 1, old);
        add('3', 'shop', '2026-10-13', 1, 80, 1, old);
        expect(reader.board('shop', 'lastweek').rows.map(r => r.tokenId)).toEqual(['1', '2']);
        expect(reader.board('shop', 'week').rows).toEqual([]);
        expect(reader.standings(['1']).guardians[0]!.titles).toEqual([{game: 'shop', place: 1}]);
        // Once the week closed under a newer ruleset, only that ruleset's rows rank it.
        add('4', 'stamp', '2026-10-09', 1, 5);
        expect(reader.board('shop', 'lastweek').rows).toEqual([]);
    });
});

describe('honor book', () => {
    const tuesday = Date.parse('2026-10-12T15:00:00Z'); // last week (2026-10-05, week 2961) seals now
    test('nothing before the seal; titles add up across sealed weeks; the longest run counts only rows settled before the cutoff', () => {
        const {store, add} = setup(), book = new GuardianHonorBook(store.db, collection);
        for (const day of ['2026-09-30', '2026-10-01', '2026-10-02', '2026-10-06']) add('1', 'stamp', day, 1, 10);
        add('1', 'stamp', '2026-10-07', 1, 10);
        add('2', 'race', '2026-10-06', 1, 90); add('1', 'race', '2026-10-06', 1, 50); add('3', 'race', '2026-10-06', 1, 10);
        expect(book.honor('1', tuesday - 1)).toEqual({week: 2960, longestStreak: 3, titles: [{champion: 1, podium: 0, top10: 0}, {champion: 0, podium: 0, top10: 0}, {champion: 0, podium: 0, top10: 0}]});
        expect(book.honor('9', tuesday - 1)).toBeNull();
        expect(book.honor('1', Date.parse('2026-09-28T15:00:00Z'))).toBeNull();
        const sealed = {week: 2961, longestStreak: 3, titles: [{champion: 2, podium: 0, top10: 0}, {champion: 0, podium: 1, top10: 0}, {champion: 0, podium: 0, top10: 0}]};
        expect(book.honor('1', tuesday)).toEqual(sealed);
        expect(book.honor('3', tuesday)).toMatchObject({week: 2961, longestStreak: 1, titles: [{champion: 0}, {podium: 1}, {top10: 0}]});
        // A late round would have joined the run and taken the race crown; both settled after the seal, so neither counts.
        add('1', 'stamp', '2026-10-03', 1, 10, (Date.parse('2026-10-13T00:00:00Z') - at('2026-10-03')) / 60_000);
        add('1', 'stamp', '2026-10-04', 1, 10, (Date.parse('2026-10-13T00:00:00Z') - at('2026-10-04')) / 60_000);
        add('1', 'stamp', '2026-10-05', 1, 10, (Date.parse('2026-10-13T00:00:00Z') - at('2026-10-05')) / 60_000);
        add('1', 'race', '2026-10-08', 1, 999, (Date.parse('2026-10-13T00:00:00Z') - at('2026-10-08')) / 60_000);
        expect(book.honor('1', now)).toEqual(sealed);
        expect(store.db.query('SELECT week, game, token_id, place FROM arcade_guardian_titles ORDER BY week, game, place').all()).toEqual([
            {week: '2026-09-28', game: 'stamp', token_id: '1', place: 1},
            {week: '2026-10-05', game: 'race', token_id: '2', place: 1}, {week: '2026-10-05', game: 'race', token_id: '1', place: 2}, {week: '2026-10-05', game: 'race', token_id: '3', place: 3},
            {week: '2026-10-05', game: 'stamp', token_id: '1', place: 1},
        ]);
    });
});

describe('standings', () => {
    test('rank, leader, the guardian above, two either side, pending attempts, streak, titles and unknown tokens', () => {
        const {store, add, reader} = setup();
        for (let i = 1; i <= 15; i++) add(String(i), 'race', '2026-10-14', 1, 100 - i);
        add('12', 'race', '2026-10-14', 2, 1);
        for (const day of ['2026-10-12', '2026-10-13']) add('12', 'shop', day, 1, 3);
        add('12', 'shop', '2026-10-06', 1, 77); add('20', 'shop', '2026-10-06', 1, 80);
        // An active outing's pending ranked admission counts as used.
        store.db.query("INSERT INTO arcade_outings VALUES (?,?,?,?,?,?)").run('pending-job', owner.toLowerCase(), `0x${'aa'.repeat(32)}`, now, 'queued', JSON.stringify({
            id: 'pending-job', guardian: {chainId: 91342, collection, tokenId: '12', owner, ownershipEpoch: '1', seed: seedOf('12'), traitsHash: guardianTraitsHash(seedOf('12')), ruleset: ARCADE_RULESET_VERSION},
            pending: {game: 'race', seed: rankedSeed('race', '2026-10-14', 3, '12'), header: 'h', transaction: null, ranked: {day: '2026-10-14', attempt: 3}}}));
        const standings = reader.standings(['12', '40']);
        expect(standings).toMatchObject({day: '2026-10-14', week: '2026-10-12', closesAt: {day: Date.parse('2026-10-14T15:00:00Z'), week: Date.parse('2026-10-18T15:00:00Z')},
            leaders: {race: 99, shop: null, stamp: null}});
        const mine = standings.guardians[0]!;
        expect(mine.games.race.attemptsUsed).toBe(3);
        expect(mine.games.race.today).toEqual({rank: 12, score: 88, moves: false, prev: null, entrants: 15, leader: 99, above: {rank: 11, tokenId: '11', seed: seedOf('11'), score: 89},
            nearby: [10, 11, 12, 13, 14].map(n => ({rank: n, tokenId: String(n), seed: seedOf(String(n)), score: 100 - n}))});
        expect(mine.games.shop).toMatchObject({attemptsUsed: 0, today: null, week: {rank: 1, score: 6, above: null}});
        expect(mine.games.stamp).toEqual({attemptsUsed: 0, today: null, week: null});
        expect(mine.streak).toEqual({current: 3, best: 3, freezes: 0, playedToday: true});
        expect(mine.devotion).toEqual({rank: 1, days: 4});
        expect(mine.titles).toEqual([{game: 'shop', place: 2}]);
        // This week: #12 in today's race (1) and two shop days alone (10 each); last week's shop round is outside the window.
        expect(mine.weekPoints).toBe(21);
        expect(standings.guardians[1]).toEqual({tokenId: '40', streak: {current: 0, best: 0, freezes: 0, playedToday: false}, devotion: {rank: null, days: 0}, season: null, weekPoints: 0, titles: [],
            games: {stamp: {attemptsUsed: 0, today: null, week: null}, race: {attemptsUsed: 0, today: null, week: null}, shop: {attemptsUsed: 0, today: null, week: null}}});
    });
    test('this week\'s points follow the team board: daily-board points of the open week, no bonus, whatever the season', () => {
        const {add, reader} = setup(season1);
        for (let i = 0; i < 9; i++) add('1', 'race', addDays('2026-10-05', i), 1, 100);
        add('2', 'race', '2026-10-13', 1, 50); add('3', 'race', '2026-10-11', 1, 999);
        const [one, two, three] = reader.standings(['1', '2', '3']).guardians;
        expect(one!.season).toMatchObject({points: 97, bonus: 10}); expect(one!.weekPoints).toBe(20);
        expect(two!.weekPoints).toBe(7); expect(three!.weekPoints).toBe(0);
        expect(setup().reader.standings(['1']).guardians[0]!.weekPoints).toBe(0);
    });
});

describe('routes', () => {
    const token = 'ranking-bridge-token'.repeat(3), auth = {Authorization: `Bearer ${token}`};
    test('bearer only, no owner header, strict board and id shapes', async () => {
        const {add, reader} = setup(); add('1', 'race', '2026-10-14', 1, 50);
        const app = createRankingApp({token, reader});
        expect((await app.request('/board/race/today')).status).toBe(401);
        expect((await app.request('/board/race/today', {headers: {Authorization: 'Bearer wrong'}})).status).toBe(401);
        const ok = await app.request('/board/race/today', {headers: auth});
        expect(ok.status).toBe(200); expect(ok.headers.get('Cache-Control')).toBe('private, no-store');
        expect(((await ok.json()) as RankingBoard).rows[0]!.tokenId).toBe('1');
        expect((await app.request('/guardians/1,2', {headers: auth})).status).toBe(200);
        for (const path of ['/board/xp/today', '/board/race/28d', '/board/devotion/today', '/board/season/s2', '/board/season/today', '/board/race/s1', '/guardians/2,1', '/guardians/1,1',
            '/guardians/1,2,3,4', '/guardians/0', '/guardians/10001'])
            expect((await app.request(path, {headers: auth})).status).toBe(400);
        expect((await app.request('/board/race/today/from/10', {headers: auth})).status).toBe(200);
        expect((await app.request('/board/devotion/28d/around/1,3', {headers: auth})).status).toBe(200);
        for (const path of ['/board/race/today/from/0', '/board/race/today/from/9', '/board/race/today/from/11', '/board/race/today/from/010', '/board/race/today/from/10010',
            '/board/race/today/around/2,1', '/board/race/today/around/0', '/board/race/today/at/10', '/board/race/28d/from/10', '/board/xp/today/around/1'])
            expect((await app.request(path, {headers: auth})).status).toBe(400);
        expect((await createRankingApp({token}).request('/board/race/today', {headers: auth})).status).toBe(503);
        expect((await createRankingApp({token}).request('/board/race/today/from/10', {headers: auth})).status).toBe(503);
        expect((await createRankingApp({}).request('/board/race/today', {headers: auth})).status).toBe(401);
    });
    test('responses never carry an actor, payer, payment or owner', async () => {
        const {add, reader} = setup(season1); add('1', 'race', '2026-10-14', 1, 50); add('1', 'race', '2026-10-06', 1, 50);
        const app = createRankingApp({token, reader});
        for (const path of ['/board/race/today', '/board/race/lastweek', '/board/devotion/28d', '/board/race/today/from/10', '/board/race/today/around/1', '/guardians/1', '/season',
            '/board/season/s1', '/board/season/s1/from/10', '/board/season/s1/around/1', '/board/team/week', '/board/team/s1']) {
            const body = await (await app.request(path, {headers: auth})).text();
            for (const key of ['actor', 'payer', 'transaction', 'paymentTx', 'payment_tx', 'owner', '0x1111']) expect(body).not.toContain(key);
        }
        const standings = await (await app.request('/guardians/1', {headers: auth})).json() as RankingStandings;
        expect(standings.guardians[0]!.titles).toEqual([{game: 'race', place: 1}]);
    });
});

describe('season', () => {
    const rows = (board: RankingBoard | RankingPage) => board.rows.map(r => [r.tokenId, r.rank, r.score, r.prev, r.days, r.streak]);
    test('each day pays 10, 7, 5, 3 to the top ten and 1 to every other entrant, per game; totals share places and compare with yesterday', () => {
        const {add, reader} = setup(season1);
        for (let i = 1; i <= 11; i++) add(String(i), 'race', '2026-10-13', 1, 100 - i);
        add('11', 'shop', '2026-10-14', 1, 50); add('1', 'shop', '2026-10-14', 1, 40);
        const board = reader.board('season', 's1');
        expect(board).toMatchObject({board: 'season', period: 's1', from: '2026-10-05', to: '2026-10-14', closesAt: Date.parse('2026-11-01T15:00:00Z'), entrants: 11, moves: true});
        expect(rows(board)).toEqual([['1', 1, 17, 1, 2, 2], ['11', 2, 11, 11, 2, 2], ['2', 3, 7, 2, 1, 1], ['3', 4, 5, 3, 1, 1],
            ...['4', '5', '6', '7', '8', '9'].map(id => [id, 5, 3, 4, 1, 1])]);
        expect(board.rows[0]!.seed).toBe(seedOf('1'));
        const mine = reader.standings(['11', '2', '40']).guardians;
        expect(mine[0]!.season).toEqual({moves: true, prev: 11, points: 11, rank: 2, entrants: 11, days: 2, streak: 2, bonus: 0, today: 10});
        expect(mine[1]!.season).toMatchObject({rank: 3, prev: 2, today: 0, streak: 1}); expect(mine[2]!.season).toBeNull();
    });
    test('an equal daily score pays whoever reached it first, then the lower token; three wins make the daily thirty', () => {
        const {add, reader} = setup(season1);
        add('9', 'stamp', '2026-10-14', 1, 90, 10); add('3', 'stamp', '2026-10-14', 1, 90, 10); add('5', 'stamp', '2026-10-14', 1, 90, 30);
        for (const game of ['race', 'shop', 'stamp'] as const) add('7', game, '2026-10-14', 1, 999, 40);
        expect(rows(reader.board('season', 's1'))).toEqual([['7', 1, 30, null, 1, 1], ['3', 2, 7, null, 1, 1], ['9', 3, 5, null, 1, 1], ['5', 4, 3, null, 1, 1]]);
        expect(reader.board('season', 's1').moves).toBe(false);
    });
    test('only the season\'s days count, the window stops at the end, and a closed season has no clock and no movement', () => {
        const {add, reader} = setup(season1);
        add('1', 'race', '2026-10-04', 1, 50); add('2', 'race', '2026-10-05', 1, 50);
        expect(rows(reader.board('season', 's1'))).toEqual([['2', 1, 10, 1, 1, 0]]);
        const short = setup({id: 1, start: '2026-10-05', end: '2026-10-10'});
        short.add('1', 'race', '2026-10-10', 1, 50); short.add('1', 'race', '2026-10-09', 1, 50); short.add('2', 'race', '2026-10-11', 1, 50);
        expect(short.reader.board('season', 's1')).toMatchObject({from: '2026-10-05', to: '2026-10-10', closesAt: null, entrants: 1, moves: false, rows: [{tokenId: '1', score: 20, prev: null, days: 2, streak: 2}]});
        expect(short.reader.standings(['1']).guardians[0]!.season).toMatchObject({moves: false, prev: null});
        expect(short.reader.standings(['1']).guardians[0]!.season).toMatchObject({points: 20, rank: 1, today: 10});
    });
    test('a round settled after its week sealed never adds points; the open week takes every settlement', () => {
        const {add, reader} = setup(season1), late = (day: string, iso: string) => (Date.parse(iso) - at(day)) / 60_000;
        add('2', 'race', '2026-10-11', 1, 50); add('3', 'race', '2026-10-11', 1, 999, late('2026-10-11', '2026-10-13T03:00:00Z'));
        add('4', 'race', '2026-10-11', 1, 60, late('2026-10-11', '2026-10-12T14:59:00Z'));
        add('5', 'race', '2026-10-12', 1, 10, late('2026-10-12', '2026-10-14T02:00:00Z'));
        expect(rows(reader.board('season', 's1')).map(r => r.slice(0, 3))).toEqual([['4', 1, 10], ['5', 1, 10], ['2', 3, 7]]);
    });
    test('a day ranks under the highest ruleset played that day, so a bump mid-season keeps earlier days whole', () => {
        const {add, reader} = setup(season1), old = ARCADE_RULESET_VERSION - 1;
        add('1', 'shop', '2026-10-12', 1, 5, 1, old);
        add('1', 'shop', '2026-10-13', 1, 999, 1, old); add('2', 'shop', '2026-10-13', 1, 10);
        expect(rows(reader.board('season', 's1')).map(r => r.slice(0, 3))).toEqual([['1', 1, 10], ['2', 1, 10]]);
    });
    test('every seven-day attendance run inside the season adds ten; a rest day keeps the run', () => {
        const {add, reader} = setup(season1);
        for (const day of ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11', '2026-10-13', '2026-10-14']) add('1', 'race', day, 1, 100);
        for (const day of ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10']) add('2', 'race', day, 1, 50);
        expect(rows(reader.board('season', 's1'))).toEqual([['1', 1, 100, 1, 9, 9], ['2', 2, 42, 2, 6, 0]]);
        expect(reader.standings(['1', '2']).guardians.map(g => g.season)).toEqual([
            {moves: true, prev: 1, points: 100, rank: 1, entrants: 2, days: 9, streak: 9, bonus: 10, today: 10},
            {moves: true, prev: 2, points: 42, rank: 2, entrants: 2, days: 6, streak: 0, bonus: 0, today: 0}]);
        // A run that began before the season only counts from its first day: six days before plus one inside is a one-day run.
        const spill = setup(season1);
        for (let i = -6; i <= 0; i++) spill.add('3', 'race', addDays('2026-10-05', i), 1, 1);
        expect(rows(spill.reader.board('season', 's1'))).toEqual([['3', 1, 10, 1, 1, 0]]);
    });
    test('pages and around lookups work on the season board; the first day compares with nothing', () => {
        const {add, reader} = setup(season1);
        for (let i = 1; i <= 60; i++) {add(String(i), 'race', '2026-10-13', 1, 1000 - i); add(String(i), 'race', '2026-10-14', 1, 1000 + i);}
        const page = reader.page('season', 's1', {offset: 10});
        expect(page).toMatchObject({board: 'season', period: 's1', from: '2026-10-05', to: '2026-10-14', entrants: 60, moves: true, offset: 10, focus: null});
        // Token n placed #n yesterday and #(61 − n) today, so places pair up and share: 1, 1, 3, 3, 5, 5, then fourteen at #7 and forty at #21.
        expect(page.rows).toHaveLength(50); expect(page.rows[0]).toMatchObject({rank: 7, days: 2, streak: 2}); expect(page.rows[20]).toMatchObject({rank: 21, score: 2});
        expect(page.rows.every(r => typeof r.prev === 'number')).toBe(true);
        expect(reader.page('season', 's1', {around: ['1', '30']})).toMatchObject({offset: 10, focus: '30'});
        const opening = setup({id: 1, start: '2026-10-14', end: '2026-11-01'});
        opening.add('1', 'race', '2026-10-13', 1, 5); opening.add('1', 'race', '2026-10-14', 1, 5);
        expect(opening.reader.board('season', 's1')).toMatchObject({from: '2026-10-14', to: '2026-10-14', moves: false, rows: [{tokenId: '1', score: 10, prev: null, days: 1, streak: 1}]});
        expect(opening.reader.page('season', 's1', {offset: 10})).toMatchObject({moves: false, rows: []});
    });
    test('the status says the phase; before the season opens the board is a bad request and standings carry no season', async () => {
        const token = 'ranking-bridge-token'.repeat(3), auth = {Authorization: `Bearer ${token}`};
        const pending = setup(); pending.add('1', 'race', '2026-10-14', 1, 50);
        let app = createRankingApp({token, reader: pending.reader});
        expect(await (await app.request('/season', {headers: auth})).json<SeasonStatus>()).toEqual({id: 1, start: null, end: null, today: '2026-10-14', phase: 'pending'});
        expect((await app.request('/board/season/s1', {headers: auth})).status).toBe(400);
        expect((await app.request('/board/season/s1/from/10', {headers: auth})).status).toBe(400);
        expect(pending.reader.standings(['1']).guardians[0]!.season).toBeNull();
        const announced = setup({id: 1, start: '2026-10-19', end: '2026-11-15'});
        expect(announced.reader.seasonStatus()).toMatchObject({phase: 'announced'});
        expect(() => announced.reader.board('season', 's1')).toThrow();
        const open = setup(season1); open.add('1', 'race', '2026-10-14', 1, 50);
        app = createRankingApp({token, reader: open.reader});
        expect(await (await app.request('/season', {headers: auth})).json<SeasonStatus>()).toEqual({id: 1, start: '2026-10-05', end: '2026-11-01', today: '2026-10-14', phase: 'open'});
        expect((await app.request('/board/season/s1', {headers: auth})).status).toBe(200);
        expect((await app.request('/board/season/s1/around/1', {headers: auth})).status).toBe(200);
        expect((await app.request('/season')).status).toBe(401);
        expect((await createRankingApp({token}).request('/season', {headers: auth})).status).toBe(503);
        // The board answers to the reader's season, not the shipped constant.
        const second = createRankingApp({token, reader: setup({...season1, id: 2}).reader});
        expect((await second.request('/board/season/s2', {headers: auth})).status).toBe(200);
        expect((await second.request('/board/season/s1', {headers: auth})).status).toBe(400);
    });
});

describe('hall of fame', () => {
    const token = 'ranking-bridge-token'.repeat(3), auth = {Authorization: `Bearer ${token}`};
    const seedFor = (zodiac: GuardianZodiac) => {for (let i = 0; ; i++) {const seed = pad(toHex(i), {size: 32}); if (guardianZodiac(seed) === zodiac) return seed;}};
    const TIGER = seedFor('tiger'), RABBIT = seedFor('rabbit');
    /** Season 1 closes at 00:00 KST after its last day and seals at that week's cutoff, Tuesday 00:00 KST. */
    const closed = Date.parse('2026-11-01T15:00:00Z'), sealsAt = Date.parse('2026-11-02T15:00:00Z');
    /** Nine race days for 12 (one full run), a seven-day stamp run for 7, one race day for 88; 12 and 7 are tigers. */
    function season(findBlock?: CloseBlock) {
        const s = setup(season1, findBlock);
        for (let i = 0; i < 9; i++) s.add('12', 'race', addDays('2026-10-06', i), 1, 100, 1, ARCADE_RULESET_VERSION, TIGER);
        for (let i = 0; i < 7; i++) s.add('7', 'stamp', addDays('2026-10-20', i), 1, 10, 1, ARCADE_RULESET_VERSION, TIGER);
        s.add('88', 'race', '2026-10-14', 1, 50, 1, ARCADE_RULESET_VERSION, RABBIT);
        return s;
    }
    test('unsealed from the close to the cutoff; sealed once at the first read after it, from the final boards, and never again', async () => {
        const {store, add, reader, calls, tick} = season();
        tick(closed - 1); expect(reader.hall('s1')).rejects.toThrow('invalid_request');
        tick(closed); expect(await reader.hall('s1')).toEqual({season: 1, sealed: false, sealsAt}); expect(calls).toEqual([]);
        expect((await reader.seasonCard('12')).marks).toEqual([]);
        expect(cardSettled(await reader.seasonCard('12'))).toBe(false); // the Worker keeps a closed, unsealed card a minute, not an hour
        tick(sealsAt);
        const hall = await reader.hall('s1');
        expect(calls).toEqual([closed]);
        expect(hall).toEqual({
            season: 1, sealed: true, sealedAt: sealsAt, start: '2026-10-05', end: '2026-11-01', entrants: 3,
            podium: [{rank: 1, tokenId: '12', seed: TIGER, points: 100, days: 9}, {rank: 2, tokenId: '7', seed: TIGER, points: 80, days: 7}, {rank: 3, tokenId: '88', seed: RABBIT, points: 7, days: 1}],
            teams: [{rank: 1, zodiac: 'tiger', points: 180, members: 2, top: {tokenId: '12', seed: TIGER, points: 100}}],
            champions: [
                {week: '2026-10-05', game: 'race', tokenId: '12', seed: TIGER, score: 500}, {week: '2026-10-12', game: 'race', tokenId: '12', seed: TIGER, score: 300},
                {week: '2026-10-19', game: 'stamp', tokenId: '7', seed: TIGER, score: 50}, {week: '2026-10-26', game: 'stamp', tokenId: '7', seed: TIGER, score: 10},
            ],
            streakPool: [{tokenId: '7', seed: TIGER, runs: 1}, {tokenId: '12', seed: TIGER, runs: 1}], closeBlock, raffle: raffleDraw(closeBlock.hash, ['7', '12']), participants: ['7', '12', '88'],
        });
        expect(new Set((hall as SeasonHall & {sealed: true}).raffle)).toEqual(new Set(['7', '12']));
        // The second read answers from the table: no block read, and a late-settled round changes nothing on record.
        add('88', 'race', '2026-10-30', 1, 9999, (Date.parse('2026-11-03T00:00:00Z') - at('2026-10-30')) / 60_000);
        tick(sealsAt + 60_000);
        expect(await reader.hall('s1')).toEqual(hall); expect(calls).toEqual([closed]);
        expect(store.db.query<{n: number}, []>('SELECT COUNT(*) AS n FROM arcade_season_hall').get()!.n).toBe(1);
        // The weekly champions are the honor book's first places over the same weeks.
        const book = new GuardianHonorBook(store.db, collection); book.seal(sealsAt);
        expect(store.db.query<{week: string; game: string; token_id: string}, []>("SELECT week, game, token_id FROM arcade_guardian_titles WHERE place=1 AND week BETWEEN '2026-10-05' AND '2026-11-01' ORDER BY week, game").all())
            .toEqual(hall.sealed ? hall.champions.map(c => ({week: c.week, game: c.game, token_id: c.tokenId})) : []);
        // Marks on the season card: podium, team and entrant for 12; a rabbit off the podium is an entrant only.
        expect((await reader.seasonCard('12')).marks).toEqual([{season: 1, kind: 'podium', place: 1}, {season: 1, kind: 'team', zodiac: 'tiger'}, {season: 1, kind: 'entrant'}]);
        expect((await reader.seasonCard('88')).marks).toEqual([{season: 1, kind: 'podium', place: 3}, {season: 1, kind: 'entrant'}]);
        expect(cardSettled(await reader.seasonCard('88'))).toBe(true);
        // Another season on the same store still reads season 1 from the table; its own hall is not open yet.
        const next = new RankingReader(store, collection, () => sealsAt, {id: 2, start: null, end: null});
        expect(await next.hall('s1')).toEqual(hall); expect(next.hall('s2')).rejects.toThrow('invalid_request'); expect(next.hall('s3')).rejects.toThrow('not_found');
    });
    test('without the close block the season stays unsealed and the next read tries the chain again', async () => {
        let failures = 1;
        const {reader, tick} = season(async () => {if (failures-- > 0) throw new Error('rpc down https://rpc.example/key'); return closeBlock;});
        tick(sealsAt);
        expect(await reader.hall('s1')).toEqual({season: 1, sealed: false, sealsAt});
        expect(await reader.hall('s1')).toMatchObject({sealed: true, closeBlock});
        const blind = setup(season1, undefined); blind.add('1', 'race', '2026-10-14', 1, 50);
        const reader2 = new RankingReader(blind.store, collection, () => sealsAt, season1);
        expect(await reader2.hall('s1')).toEqual({season: 1, sealed: false, sealsAt});
    });
    test('routes: a season by id, 400 before it closes or for a malformed id, 404 for a season never held, bearer only, nothing about owners', async () => {
        const {reader, tick} = season(), app = createRankingApp({token, reader});
        expect((await app.request('/hall/s1', {headers: auth})).status).toBe(400); expect((await app.request('/hall/s2', {headers: auth})).status).toBe(404);
        tick(sealsAt);
        const ok = await app.request('/hall/s1', {headers: auth});
        expect(ok.status).toBe(200); expect(ok.headers.get('Cache-Control')).toBe('private, no-store');
        const body = await ok.text(); expect(JSON.parse(body)).toMatchObject({sealed: true, entrants: 3});
        for (const key of ['actor', 'payer', 'owner', '0x1111']) expect(body).not.toContain(key);
        expect((await app.request('/hall/s9', {headers: auth})).status).toBe(404);
        for (const path of ['/hall/s0', '/hall/S1', '/hall/s01', '/hall/1', '/hall/s1x']) expect((await app.request(path, {headers: auth})).status).toBe(400);
        expect((await app.request('/hall/s1')).status).toBe(401);
        expect((await createRankingApp({token}).request('/hall/s1', {headers: auth})).status).toBe(503);
        const pending = createRankingApp({token, reader: setup().reader});
        expect((await pending.request('/hall/s1', {headers: auth})).status).toBe(400);
    });
});

describe('team boards', () => {
    const V = ARCADE_RULESET_VERSION;
    /** The lowest numbered seed born into `zodiac`. */
    const seedFor = (zodiac: GuardianZodiac) => {for (let i = 0; ; i++) {const seed = pad(toHex(i), {size: 32}); if (guardianZodiac(seed) === zodiac) return seed;}};
    const TIGER = seedFor('tiger'), RAT = seedFor('rat'), OX = seedFor('ox'), DOG = seedFor('dog'), RABBIT = seedFor('rabbit');
    const teams = (board: TeamBoard) => board.rows.map(r => [r.rank, r.zodiac, r.points, r.members, r.top?.tokenId ?? null, r.top?.points ?? null]);
    const empty = (rank: number, ...taken: string[]) => (['rat', 'ox', 'tiger', 'rabbit', 'dragon', 'snake', 'horse', 'goat', 'monkey', 'rooster', 'dog', 'pig'] as const).filter(z => !taken.includes(z)).map(z => [rank, z, 0, 0, null, null]);
    test('this week adds the Monday-to-Sunday daily-board points of every game per team, no bonus, season or not', () => {
        const {add, reader} = setup();
        add('1', 'race', '2026-10-12', 1, 90, 1, V, TIGER); add('2', 'race', '2026-10-12', 1, 80, 1, V, TIGER); add('3', 'race', '2026-10-12', 1, 70, 1, V, RAT);
        add('1', 'stamp', '2026-10-13', 1, 50, 1, V, TIGER); add('3', 'shop', '2026-10-14', 1, 5, 1, V, RAT); add('5', 'race', '2026-10-14', 1, 1, 1, V, DOG);
        add('4', 'race', '2026-10-11', 1, 999, 1, V, RAT); // last week: not this window
        const board = reader.teamBoard('week');
        expect(board).toMatchObject({period: 'week', from: '2026-10-12', to: '2026-10-18', closesAt: Date.parse('2026-10-18T15:00:00Z'), entrants: 4});
        // Tiger: token 1 won Monday's race and Tuesday's stamp (20), token 2 was second on Monday (7). Rat: third on Monday (5) and Wednesday's shop alone (10).
        expect(teams(board)).toEqual([[1, 'tiger', 27, 2, '1', 20], [2, 'rat', 15, 1, '3', 15], [3, 'dog', 10, 1, '5', 10], ...empty(4, 'tiger', 'rat', 'dog')]);
        expect(board.rows[0]!.top!.seed).toBe(TIGER);
    });
    test('the season board regroups season points, attendance bonus included; before the season, or for another id, it is a bad request', () => {
        const {add, reader} = setup(season1);
        for (let i = 0; i < 9; i++) add('1', 'race', addDays('2026-10-05', i), 1, 100, 1, V, TIGER);
        add('2', 'race', '2026-10-13', 1, 50, 1, V, RAT); add('3', 'race', '2026-10-04', 1, 999, 1, V, OX);
        const season = reader.teamBoard('s1');
        expect(season).toMatchObject({period: 's1', from: '2026-10-05', to: '2026-10-14', closesAt: Date.parse('2026-11-01T15:00:00Z'), entrants: 2});
        expect(teams(season).slice(0, 2)).toEqual([[1, 'tiger', 100, 1, '1', 100], [2, 'rat', 7, 1, '2', 7]]);
        // The same rows this week: two race wins (20) and one second place (7), no bonus.
        expect(teams(reader.teamBoard('week')).slice(0, 2)).toEqual([[1, 'tiger', 20, 1, '1', 20], [2, 'rat', 7, 1, '2', 7]]);
        expect(() => reader.teamBoard('s2')).toThrow('invalid_request');
        expect(() => setup().reader.teamBoard('s1')).toThrow('invalid_request');
        const closed = setup({id: 1, start: '2026-10-05', end: '2026-10-10'}); closed.add('1', 'race', '2026-10-10', 1, 1, 1, V, TIGER);
        expect(closed.reader.teamBoard('s1')).toMatchObject({from: '2026-10-05', to: '2026-10-10', closesAt: null, entrants: 1});
        expect(closed.reader.teamBoard('s1').rows[0]).toMatchObject({zodiac: 'tiger', points: 10});
    });
    test('equal totals share a place in zodiac order; the top member is the higher score, then the lower token; twelve rows always', () => {
        const {add, reader} = setup();
        add('40', 'shop', '2026-10-13', 1, 10, 1, V, OX); add('40', 'shop', '2026-10-14', 1, 10, 1, V, OX);
        add('9', 'race', '2026-10-14', 1, 10, 1, V, DOG); add('3', 'stamp', '2026-10-14', 1, 10, 1, V, DOG); add('1', 'race', '2026-10-14', 1, 5, 1, V, RABBIT);
        const board = reader.teamBoard('week');
        expect(board.rows).toHaveLength(12); expect(board.entrants).toBe(4);
        expect(teams(board)).toEqual([[1, 'ox', 20, 1, '40', 20], [1, 'dog', 20, 2, '3', 10], [3, 'rabbit', 7, 1, '1', 7], ...empty(4, 'ox', 'dog', 'rabbit')]);
        expect(teams(setup().reader.teamBoard('week'))).toEqual(empty(1));
    });
    test('routes: this week or the season by id, no pages, bearer only', async () => {
        const token = 'ranking-bridge-token'.repeat(3), auth = {Authorization: `Bearer ${token}`};
        const pending = setup(); pending.add('1', 'race', '2026-10-14', 1, 50, 1, V, TIGER);
        const app = createRankingApp({token, reader: pending.reader});
        const ok = await app.request('/board/team/week', {headers: auth});
        expect(ok.status).toBe(200); expect(ok.headers.get('Cache-Control')).toBe('private, no-store');
        expect(((await ok.json()) as TeamBoard).rows[0]).toMatchObject({rank: 1, zodiac: 'tiger', points: 10, members: 1, top: {tokenId: '1', points: 10}});
        for (const path of ['/board/team/s1', '/board/team/s2', '/board/team/today', '/board/team/lastweek', '/board/team/week/from/10', '/board/team/week/around/1', '/board/team/Week'])
            expect((await app.request(path, {headers: auth})).status).toBe(400);
        expect((await app.request('/board/team/week')).status).toBe(401);
        expect((await createRankingApp({token}).request('/board/team/week', {headers: auth})).status).toBe(503);
        const open = createRankingApp({token, reader: setup(season1).reader});
        expect((await open.request('/board/team/s1', {headers: auth})).status).toBe(200);
        expect((await open.request('/board/team/s2', {headers: auth})).status).toBe(400);
        const second = createRankingApp({token, reader: setup({...season1, id: 2}).reader});
        expect((await second.request('/board/team/s2', {headers: auth})).status).toBe(200);
        expect((await second.request('/board/team/s1', {headers: auth})).status).toBe(400);
    });
});

describe('share cards', () => {
    const token = 'ranking-bridge-token'.repeat(3), auth = {Authorization: `Bearer ${token}`};
    test('a day card reads the day board under the current ruleset: today open, a past day final, a year back at most', () => {
        const {add, reader} = setup();
        add('5', 'race', '2026-10-14', 1, 40); add('5', 'race', '2026-10-14', 2, 90, 30); add('3', 'race', '2026-10-14', 1, 90, 10);
        add('5', 'race', '2026-10-13', 1, 70); add('5', 'race', addDays('2026-10-14', -365), 1, 7); add('5', 'race', '2026-10-01', 1, 1, 1, ARCADE_RULESET_VERSION - 1);
        expect(reader.card('race', '2026-10-14', '5')).toEqual({game: 'race', day: '2026-10-14', tokenId: '5', seed: seedOf('5'), score: 90, rank: 2, entrants: 2, leader: 90, final: false, season: null});
        expect(reader.card('race', '2026-10-13', '5')).toMatchObject({score: 70, rank: 1, entrants: 1, leader: 70, final: true});
        expect(reader.card('race', addDays('2026-10-14', -365), '5')).toMatchObject({score: 7, final: true});
        for (const [day, code] of [['2026-10-15', 'invalid_request'], [addDays('2026-10-14', -366), 'invalid_request'], ['2026-10-01', 'not_found'], ['2026-10-14', 'not_found']] as const)
            expect(() => reader.card('race', day, day === '2026-10-14' ? '9' : '5')).toThrow(code);
        expect(() => reader.card('stamp', '2026-10-14', '5')).toThrow('not_found');
    });
    test('the season standing rides on a day card while a season runs, and the season card needs a record in it', async () => {
        const {add, reader} = setup(season1);
        for (let i = 0; i < 9; i++) add('12', 'race', addDays('2026-10-06', i), 1, 100);
        add('88', 'race', '2026-10-14', 1, 50); add('12', 'shop', '2026-10-13', 1, 5);
        const card = reader.card('race', '2026-10-13', '12');
        expect(card).toMatchObject({score: 100, rank: 1, entrants: 1, final: true});
        expect(card.season).toEqual({moves: true, prev: 1, points: 9 * 10 + 10 + 10, rank: 1, entrants: 2, days: 9, streak: 9, bonus: 10, today: 10});
        expect(await reader.seasonCard('12')).toEqual({tokenId: '12', seed: seedOf('12'), status: {id: 1, start: '2026-10-05', end: '2026-11-01', today: '2026-10-14', phase: 'open'}, season: card.season, marks: []});
        expect(await reader.seasonCard('88')).toMatchObject({season: {points: 7, rank: 2, entrants: 2, days: 1, streak: 1, bonus: 0, today: 7}});
        expect(reader.seasonCard('7')).rejects.toThrow('not_found');
        const pending = setup(); pending.add('12', 'race', '2026-10-14', 1, 100);
        expect(pending.reader.card('race', '2026-10-14', '12').season).toBeNull();
        expect(pending.reader.seasonCard('12')).rejects.toThrow('invalid_request');
    });
    test('card routes: strict shapes, 404 without a record, and nothing about the owner in the answer', async () => {
        const {add, reader} = setup(season1); add('1', 'race', '2026-10-14', 1, 50);
        const app = createRankingApp({token, reader});
        const ok = await app.request('/card/race/2026-10-14/1', {headers: auth});
        expect(ok.status).toBe(200); expect(ok.headers.get('Cache-Control')).toBe('private, no-store');
        expect(await ok.json()).toMatchObject({game: 'race', day: '2026-10-14', tokenId: '1', score: 50, rank: 1, final: false, season: {points: 10, today: 10}});
        expect((await app.request('/card/season/1', {headers: auth})).status).toBe(200);
        for (const path of ['/card/race/2026-10-14/2', '/card/race/2026-10-13/1', '/card/season/2']) expect((await app.request(path, {headers: auth})).status).toBe(404);
        for (const path of ['/card/xp/2026-10-14/1', '/card/race/2026-13-01/1', '/card/race/2026-10-14/0', '/card/race/2026-10-14/10001', '/card/race/2026-10-15/1', '/card/season/01'])
            expect((await app.request(path, {headers: auth})).status).toBe(400);
        expect((await app.request('/card/race/2026-10-14/1')).status).toBe(401);
        expect((await createRankingApp({token}).request('/card/race/2026-10-14/1', {headers: auth})).status).toBe(503);
        for (const path of ['/card/race/2026-10-14/1', '/card/season/1']) {
            const body = await (await app.request(path, {headers: auth})).text();
            for (const key of ['actor', 'payer', 'transaction', 'paymentTx', 'owner', '0x1111']) expect(body).not.toContain(key);
        }
    });
    const pixel = (png: {width: number; data: Uint8ClampedArray}, x: number, y: number) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 3)].map(c => c.toString(16).padStart(2, '0')).join('');
    const hasInk = (png: {width: number; data: Uint8ClampedArray}, x0: number, y0: number, w: number, h: number, hex: string) => {
        for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (pixel(png, x, y) === hex) return true;
        return false;
    };
    test.skipIf(!hasArt)('the serving shop preserves only successful share PNG cache lifetimes through its outer security middleware', async () => {
        const {add, reader} = setup(season1); add('1', 'race', '2026-10-14', 1, 50);
        add('1', 'race', '2026-10-13', 2, 40);
        const store = openStore(IN_MEMORY);
        try {
            const app = createShopApp({store, mapae: createMapae({facilitator: 'http://127.0.0.1:8081', baseUrl: 'http://shop.test'}), baseUrl: 'http://shop.test', facilitatorUrl: 'https://facilitator.test', name: 'Card test'});
            app.route('/arcade/ranking', createRankingApp({token, reader, art: shareCardArt(ART_DIR)}));
            for (const [path, lifetime] of [['race/2026-10-14/1/png', 'public, max-age=60'], ['race/2026-10-13/1/png', 'public, max-age=3600'], ['season/1/png', 'public, max-age=60']]) {
                const response = await app.request('/arcade/ranking/card/' + path, {headers: auth});
                expect(response.status).toBe(200);
                expect(response.headers.get('Content-Type')).toBe('image/png');
                expect(response.headers.get('Cache-Control')).toBe(lifetime);
                expect(response.headers.get('ETag')).toEndWith(`-${CARD_REVISION}"`);
                expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
            }
            for (const [path, headers, status] of [['race/2026-10-14/1/png', {}, 401], ['race/2026-10-14/2/png', auth, 404], ['race/2026-10-14/1', auth, 200]] as const) {
                const response = await app.request('/arcade/ranking/card/' + path, {headers});
                expect(response.status).toBe(status);
                expect(response.headers.get('Cache-Control')).toBe('no-store');
            }
        } finally {store.close();}
    });
    test.skipIf(!hasArt)('a card PNG is drawn from the layer art with the tag and cache life the Worker stores it under, and says nothing about the owner', async () => {
        const {add, reader} = setup(season1); add('1', 'race', '2026-10-14', 1, 50);
        const past = setup(); past.add('1', 'race', '2026-10-13', 1, 40);
        const art = shareCardArt(ART_DIR), app = createRankingApp({token, reader, art});
        const ok = await app.request('/card/race/2026-10-14/1/png', {headers: auth});
        expect(ok.status).toBe(200); expect(ok.headers.get('Content-Type')).toBe('image/png');
        expect(ok.headers.get('Cache-Control')).toBe('public, max-age=60'); expect(ok.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(ok.headers.get('ETag')).toBe(`"card-1-race-2026-10-14-50-1-1-10-1-${CARD_REVISION}"`);
        const bytes = new Uint8Array(await ok.arrayBuffer()), png = await decodePng(bytes);
        expect(Number(ok.headers.get('Content-Length'))).toBe(bytes.byteLength);
        expect(png.width).toBe(1200); expect(png.height).toBe(630);
        expect(pixel(png, 10, 10)).toBe('0e0c0a'); // the card's own background
        expect(hasInk(png, 600, 318, 528, 80, 'f2c14e')).toBe(true); // the score's gold
        expect(hasInk(png, 600, 96, 528, 24, 'e9c99f')).toBe(true); // MAPAE ARCADE
        expect(new TextDecoder('latin1').decode(bytes)).not.toContain('0x1111');
        if (process.env.MAPAE_SHARE_CARD_DIR) await Bun.write(`${process.env.MAPAE_SHARE_CARD_DIR}/seller-card-race-1.png`, bytes);
        const settled = await createRankingApp({token, reader: past.reader, art}).request('/card/race/2026-10-13/1/png', {headers: auth});
        expect(settled.status).toBe(200); expect(settled.headers.get('Cache-Control')).toBe('public, max-age=3600');
        expect(settled.headers.get('ETag')).toMatch(new RegExp(`^"card-1-race-2026-10-13-40-1-1-.*-${CARD_REVISION}"$`));
        const season = await app.request('/card/season/1/png', {headers: auth});
        expect(season.status).toBe(200); expect(season.headers.get('ETag')).toBe(`"card-1-season-10-1-1-0-${CARD_REVISION}"`);
        expect((await decodePng(new Uint8Array(await season.arrayBuffer()))).height).toBe(630);
        for (const path of ['/card/race/2026-10-14/2/png', '/card/season/2/png']) {
            const missing = await app.request(path, {headers: auth});
            expect(missing.status).toBe(404); expect(missing.headers.get('Cache-Control')).toBe('private, no-store');
        }
        expect((await app.request('/card/race/2026-10-14/1/png')).status).toBe(401);
        expect((await app.request('/card/season/01/png', {headers: auth})).status).toBe(400);
    });
    test('without the layer art the PNG routes are unavailable, and the next card tries the files again; without an art source they are disabled', async () => {
        const {add, reader} = setup(season1); add('1', 'race', '2026-10-14', 1, 50);
        const missing = createRankingApp({token, reader, art: shareCardArt(`${ART_DIR}no-such-dir/`)});
        for (let i = 0; i < 2; i++) {
            const response = await missing.request('/card/race/2026-10-14/1/png', {headers: auth});
            expect(response.status).toBe(503); expect(await response.json()).toEqual({error: {code: 'ranking_unavailable'}});
        }
        expect((await missing.request('/card/race/2026-10-14/1', {headers: auth})).status).toBe(200);
        const disabled = await createRankingApp({token, reader}).request('/card/season/1/png', {headers: auth});
        expect(disabled.status).toBe(503); expect(await disabled.json()).toEqual({error: {code: 'disabled'}});
    });
    describe('what drawing costs the shop', () => {
        /** Stand-in layers, so the real renderer runs without the asset repository; `drawn` counts the cards that reached it. */
        function studio() {
            const layer = {width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4).fill(200)};
            const layers: ShareCardArt = {images: new Map(SHARE_LAYER_NAMES.map(name => [name, layer])), fitting: {
                heads: Object.fromEntries(GUARDIAN_ZODIACS.map(z => [z, {x: 200, y: 115, width: 110}])) as GuardianFitting['heads'],
                hats: Object.fromEntries(GUARDIAN_HATS.filter(h => h !== 'none').map(h => [h, {ratio: 1, opening: {x: .5, y: .7, width: .9}}])) as GuardianFitting['hats'],
            }};
            const {add, reader, tick} = setup(), counter = {drawn: 0}, time = {now};
            const app = createRankingApp({token, reader, now: () => time.now, art: {load: async () => {counter.drawn++; return layers;}}});
            const png = (tokenId: string, day = '2026-10-14') => app.request(`/card/race/${day}/${tokenId}/png`, {headers: auth});
            return {add, tick, counter, time, png};
        }
        test('one card asked for many times at once, or again later, is drawn once', async () => {
            const {add, counter, png} = studio(); add('1', 'race', '2026-10-14', 1, 50);
            const crowd = await Promise.all(Array.from({length: 30}, () => png('1'))), again = await png('1');
            const bytes = await Promise.all([...crowd, again].map(async response => {expect(response.status).toBe(200); return Bun.hash(await response.arrayBuffer());}));
            expect(new Set(bytes).size).toBe(1); expect(counter.drawn).toBe(1);
            // A new score is a new card.
            add('1', 'race', '2026-10-14', 2, 60);
            expect(Bun.hash(await (await png('1')).arrayBuffer())).not.toBe(bytes[0]!); expect(counter.drawn).toBe(2);
        });
        test('a card drawn as today\'s is drawn again once its day has closed, though its score and tag are the same', async () => {
            const {add, tick, counter, png} = studio(); add('1', 'race', '2026-10-14', 1, 50);
            const today = await png('1'); tick(now + 24 * 3_600_000); const settled = await png('1');
            expect(settled.headers.get('ETag')).toBe(today.headers.get('ETag')); expect(settled.headers.get('Cache-Control')).toBe('public, max-age=3600');
            expect(Bun.hash(await settled.arrayBuffer())).not.toBe(Bun.hash(await today.arrayBuffer())); expect(counter.drawn).toBe(2);
        });
        test('past the drawing budget new cards wait with a Retry-After while the ones already drawn are still served', async () => {
            const {add, counter, time, png} = studio(), count = CARD_DRAWS + 5;
            for (let i = 1; i <= count; i++) add(String(i), 'race', '2026-10-14', 1, 50);
            time.now += 1_000;
            const answers = await Promise.all(Array.from({length: count}, (_, i) => png(String(i + 1))));
            expect(answers.map(response => response.status)).toEqual([...Array(CARD_DRAWS).fill(200), ...Array(5).fill(503)]);
            expect(counter.drawn).toBe(CARD_DRAWS);
            time.now += 4_000;
            const refused = await png(String(count));
            expect(refused.status).toBe(503); expect(refused.headers.get('Retry-After')).toBe(String(CARD_DRAW_WINDOW_MS / 1000 - 4));
            expect(await refused.json()).toEqual({error: {code: 'ranking_unavailable'}});
            expect((await png('1')).status).toBe(200); expect(counter.drawn).toBe(CARD_DRAWS);
            time.now += CARD_DRAW_WINDOW_MS - 4_000;
            expect((await png(String(count))).status).toBe(200); expect(counter.drawn).toBe(CARD_DRAWS + 1);
        });
        test('drawn cards are held up to a limit, the oldest making room', async () => {
            const {add, counter, time, png} = studio();
            for (let i = 1; i <= CARDS_HELD + 1; i++) {add(String(i), 'race', addDays('2026-10-14', -i), 1, 50); time.now += CARD_DRAW_WINDOW_MS; await png(String(i), addDays('2026-10-14', -i));}
            expect(counter.drawn).toBe(CARDS_HELD + 1);
            await png('2', addDays('2026-10-14', -2)); expect(counter.drawn).toBe(CARDS_HELD + 1);
            await png('1', addDays('2026-10-14', -1)); expect(counter.drawn).toBe(CARDS_HELD + 2);
        });
    });
});
