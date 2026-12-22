import {afterEach, expect, test} from "bun:test";
import {Database} from "bun:sqlite";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openStore, type MapaeStore, type SettlementInput} from "./index.js";
const A = `0x${"1".repeat(40)}` as const;
const B = `0x${"2".repeat(40)}` as const;
const ID = `0x${"a".repeat(64)}` as const;
const HASH = `0x${"b".repeat(64)}` as const;
const NOW = Date.UTC(2026, 8, 13, 23, 59);
const INPUT: SettlementInput = {paymentIntentId: ID, txHash: HASH, signer: A, chainId: 91342, nonce: 3,
    gas: 100n, maxFeePerGas: 10n, maxPriorityFeePerGas: 1n, payer: A, payTo: B, amountBase: 25n, createdAt: NOW};
const LIMITS = {total: 5000n, payer: 2000n};
const dirs: string[] = [], stores: MapaeStore[] = [];
function file() {const dir = mkdtempSync(join(tmpdir(), "mapae-journal-")); dirs.push(dir); return join(dir, "test.sqlite");}
function open(path = ":memory:") {const s = openStore(path); stores.push(s); return s;}
afterEach(() => {for (const s of stores.splice(0)) s.close(); for (const d of dirs.splice(0)) rmSync(d, {recursive: true, force: true});});

test("claim and both budgets persist together; reopening reconciles actual cost on the original day once", () => {
    const path = file(), first = open(path);
    first.settlements.claim(INPUT, LIMITS); first.close();
    const second = open(path);
    expect(second.budget.load("2026-09-13")).toBe(1000n);
    expect(second.budget.scoped(`payer:${A}`).load("2026-09-13")).toBe(1000n);
    const r = second.settlements.finish(ID, {at: NOW + 120000, gasUsed: 50n, actualCost: 103n});
    expect(r.terminal?.outcome).toBe("settled"); expect(r.actualCost).toBe(103n);
    expect(second.budget.load("2026-09-13")).toBe(103n);
    expect(second.budget.scoped(`payer:${A}`).load("2026-09-13")).toBe(103n);
    expect(second.budget.load("2026-09-14")).toBe(0n);
    second.settlements.finish(ID, {at: NOW + 500000, gasUsed: 80n, actualCost: 800n});
    expect(second.budget.load("2026-09-13")).toBe(103n); expect(second.ledger.list()).toHaveLength(1);
});
test("two connections cannot reserve beyond either payer or total caps", () => {
    const path = file(), a = open(path), b = open(path);
    a.settlements.claim(INPUT, {total: 1500n, payer: 1000n});
    const next = {...INPUT, nonce: 4, paymentIntentId: HASH, txHash: ID};
    expect(() => b.settlements.claim(next, {total: 1500n, payer: 1000n})).toThrow("payer_budget_exhausted");
    expect(() => b.settlements.claim({...next, payer: B}, {total: 1500n, payer: 1000n})).toThrow("budget_exhausted");
    expect(b.settlements.get(HASH)).toBeNull(); expect(b.budget.load("2026-09-13")).toBe(1000n);
});
test("a failed second budget write rolls back the claim and first budget", () => {
    const path = file(), store = open(path), raw = new Database(path);
    raw.exec("CREATE TRIGGER fail_share BEFORE INSERT ON budget_days WHEN NEW.scope != 'total' BEGIN SELECT RAISE(ABORT, 'injected disk failure'); END");
    expect(() => store.settlements.claim(INPUT, LIMITS)).toThrow("injected disk failure");
    expect(store.settlements.get(ID)).toBeNull(); expect(store.budget.load("2026-09-13")).toBe(0n); raw.close();
});
test("a failed final ledger write rolls back gas reconciliation and leaves a recoverable claim", () => {
    const path = file(), store = open(path), raw = new Database(path);
    store.settlements.claim(INPUT, LIMITS);
    raw.exec("CREATE TRIGGER fail_ledger BEFORE INSERT ON settlement_events BEGIN SELECT RAISE(ABORT, 'injected ledger failure'); END");
    expect(() => store.settlements.finish(ID, {at: NOW, gasUsed: 50n, actualCost: 103n})).toThrow();
    expect(store.settlements.get(ID)?.terminal).toBeNull(); expect(store.budget.load("2026-09-13")).toBe(1000n);
    raw.exec("DROP TRIGGER fail_ledger"); raw.close();
    store.settlements.finish(ID, {at: NOW, gasUsed: 50n, actualCost: 103n});
    expect(store.budget.load("2026-09-13")).toBe(103n);
});
test("a claimed nonce is unavailable after restart even when the node has never seen it", () => {
    const path = file(), a = open(path); a.settlements.claim(INPUT, LIMITS); a.close();
    const b = open(path); expect(b.settlements.nextNonce(A, 91342, 3)).toBe(4);
    expect(b.settlements.nextNonce(A, 91342, 9)).toBe(9);
    expect(() => b.settlements.claim({...INPUT, paymentIntentId: HASH, txHash: ID}, LIMITS)).toThrow();
});
test("duplicate claims return the immutable original without charging twice", () => {
    const s = open(); const first = s.settlements.claim(INPUT, LIMITS);
    expect(s.settlements.claim({...INPUT, nonce: 20, txHash: ID}, LIMITS)).toEqual(first);
    expect(s.budget.load("2026-09-13")).toBe(1000n);
});
test("invalid input and gas envelopes fail before budgets change", () => {
    const s = open();
    for (const patch of [{gas: -1n}, {nonce: -1}, {maxPriorityFeePerGas: 11n}, {paymentIntentId: "0xbad"}, {amountBase: -1n}]) {
        expect(() => s.settlements.claim({...INPUT, ...patch} as SettlementInput, LIMITS)).toThrow();
    }
    expect(s.budget.load("2026-09-13")).toBe(0n);
});
test("mined errors and actual cost exceeding the estimate are recorded once", () => {
    const s = open(); s.settlements.claim(INPUT, LIMITS);
    const r = s.settlements.finish(ID, {at: NOW, gasUsed: 100n, actualCost: 1200n, errorCode: "settlement_reverted"});
    expect(r.terminal).toMatchObject({outcome: "error", txHash: HASH, gasUsed: 100n, errorCode: "settlement_reverted"});
    s.settlements.finish(ID, {at: NOW, gasUsed: 100n, actualCost: 1200n});
    expect(s.ledger.summary({sinceMs: 0})).toMatchObject({total: 1, succeeded: 0, failed: 1});
    expect(s.budget.load("2026-09-13")).toBe(1200n);
});
test("the lowest free nonce at or above the node's is handed out, so a gap is filled rather than stepped over", () => {
    const s = open();
    s.settlements.claim({...INPUT, nonce: 4}, LIMITS);
    s.settlements.claim({...INPUT, paymentIntentId: HASH, txHash: ID, nonce: 6}, LIMITS);
    expect(s.settlements.nextNonce(A, 91342, 3)).toBe(3);
    expect(s.settlements.nextNonce(A, 91342, 4)).toBe(5);
    expect(s.settlements.nextNonce(A, 91342, 6)).toBe(7);
    expect(s.settlements.nextNonce(B, 91342, 4)).toBe(4);
});
test("a released claim returns its reservation, leaves one error event, and frees both its nonce and its intent", () => {
    const s = open(); s.settlements.claim(INPUT, LIMITS);
    expect(s.settlements.unsettled(A, 91342).map((r) => r.nonce)).toEqual([3]);
    s.settlements.release(ID, {at: NOW, actualCost: 7n, errorCode: "broadcast_lost"});
    expect(s.settlements.get(ID)).toBeNull(); expect(s.settlements.unsettled(A, 91342)).toEqual([]);
    expect(s.budget.load("2026-09-13")).toBe(7n);
    expect(s.ledger.list()).toMatchObject([{outcome: "error", errorCode: "broadcast_lost", txHash: HASH, gasUsed: 0n}]);
    expect(s.settlements.nextNonce(A, 91342, 3)).toBe(3);
    // The same payment is claimable again: nothing was charged for the first attempt.
    expect(s.settlements.claim({...INPUT, txHash: ID}, LIMITS).txHash).toBe(ID);
    s.settlements.release(ID, {at: NOW, actualCost: 0n, errorCode: "broadcast_refused"});
    expect(s.ledger.list()).toHaveLength(2);
});
test("a terminal claim is never released", () => {
    const s = open(); s.settlements.claim(INPUT, LIMITS);
    s.settlements.finish(ID, {at: NOW, gasUsed: 50n, actualCost: 103n});
    s.settlements.release(ID, {at: NOW, actualCost: 0n, errorCode: "broadcast_lost"});
    expect(s.settlements.get(ID)?.terminal?.outcome).toBe("settled"); expect(s.budget.load("2026-09-13")).toBe(103n);
    expect(s.settlements.unsettled(A, 91342)).toEqual([]);
});
const DAY = "2026-09-13", NEXT = {...INPUT, nonce: 4, paymentIntentId: HASH, txHash: ID};
/** A claim made with POOLED also draws from the day's open pool; one made with WHOLE_DAY is not held to it. */
const WHOLE_DAY = {total: 5000n, payer: 5000n}, POOLED = {...WHOLE_DAY, open: 1500n};
/** The payment intents marked as drawing on the open pool, read from the file itself. */
function holds(path: string): string[] {
    const raw = new Database(path, {readonly: true});
    try {return raw.query<{scope: string}, []>("SELECT scope FROM budget_days WHERE scope LIKE 'open:%' ORDER BY scope").all().map(({scope}) => scope.slice(5));}
    finally {raw.close();}
}
test("a claim that draws on the open pool draws on the day too, and running the pool dry leaves the rest of the day to the other claims", () => {
    const s = open(), openPool = s.budget.scoped("open");
    s.settlements.claim(INPUT, POOLED);
    expect([s.budget.load(DAY), openPool.load(DAY)]).toEqual([1000n, 1000n]);
    expect(() => s.settlements.claim(NEXT, POOLED)).toThrow("budget_exhausted");
    // The refusal reserved nothing anywhere.
    expect(s.settlements.get(HASH)).toBeNull();
    expect([s.budget.load(DAY), s.budget.scoped(`payer:${A}`).load(DAY), openPool.load(DAY)]).toEqual([1000n, 1000n, 1000n]);
    s.settlements.claim(NEXT, WHOLE_DAY);
    expect([s.budget.load(DAY), openPool.load(DAY)]).toEqual([2000n, 1000n]);
});
test("finishing and releasing give the open pool back what they give the total, on the original day, after a restart, and leave no mark", () => {
    const path = file(), first = open(path), other = `0x${"c".repeat(64)}` as const;
    first.settlements.claim(INPUT, POOLED);
    first.settlements.claim({...NEXT, gas: 50n}, POOLED);
    first.settlements.claim({...INPUT, nonce: 5, paymentIntentId: other, txHash: `0x${"d".repeat(64)}`}, WHOLE_DAY);
    expect(holds(path)).toEqual([ID, HASH]);
    first.close();
    const s = open(path), openPool = s.budget.scoped("open");
    expect([s.budget.load(DAY), openPool.load(DAY)]).toEqual([2500n, 1500n]);
    s.settlements.finish(ID, {at: NOW + 120000, gasUsed: 50n, actualCost: 103n});
    expect([s.budget.load(DAY), openPool.load(DAY)]).toEqual([1603n, 603n]);
    // One row for every payment the pool ever carried would grow the table without end.
    expect(holds(path)).toEqual([HASH]);
    s.settlements.release(HASH, {at: NOW + 120000, actualCost: 7n, errorCode: "broadcast_lost"});
    expect([s.budget.load(DAY), openPool.load(DAY)]).toEqual([1110n, 110n]);
    expect(holds(path)).toEqual([]);
    // The third claim never drew on the pool, so closing it does not either.
    s.settlements.finish(other, {at: NOW + 120000, gasUsed: 50n, actualCost: 103n});
    expect([s.budget.load(DAY), openPool.load(DAY)]).toEqual([213n, 110n]);
    expect(openPool.load("2026-09-14")).toBe(0n);
});
test("a refused, a duplicate and a twice-closed claim leave the pool as one claim would", () => {
    const path = file(), s = open(path), openPool = s.budget.scoped("open");
    s.settlements.claim(INPUT, POOLED);
    // The original stands: a second claim of the same payment neither joins the pool nor leaves it.
    s.settlements.claim(INPUT, WHOLE_DAY);
    expect(() => s.settlements.claim(NEXT, POOLED)).toThrow("budget_exhausted");
    expect(holds(path)).toEqual([ID]);
    for (const actualCost of [103n, 800n]) s.settlements.finish(ID, {at: NOW, gasUsed: 50n, actualCost});
    expect(openPool.load(DAY)).toBe(103n); expect(holds(path)).toEqual([]);
});
test("an open pool of nothing, or above the day, is an invalid limit", () => {
    const s = open();
    for (const wei of [0n, 5001n]) expect(() => s.settlements.claim(INPUT, {...WHOLE_DAY, open: wei})).toThrow("invalid settlement limits");
    expect(s.budget.load(DAY)).toBe(0n);
});
