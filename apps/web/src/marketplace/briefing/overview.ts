import {ownerPayerAccount} from "@mapae/delegation/account-bootstrap";
import {fromTokenAmount} from "@mapae/shared";
import {RELEASE_CHECK_PREFIX} from "@mapae/shared/marketplace";
import {getAddress} from "viem";
import {deployment} from "../../lib/chain-client";
import type {MarketDb} from "../passkey-api";
import {savedAgents, ttl, type Store} from "../tools/store";

const month = 30 * 86400000;

// Count by start time. The runner verifies paid steps even if its secondary sales update fails.
// Both paths can record a receipt. A payment cannot appear in both totals.
async function spending(db: MarketDb, owner: string, now: number) {
    const {address: payer} = await ownerPayerAccount(deployment.environment, getAddress(owner));
    const {results} = await db
        .prepare(
            `
        WITH scheduled AS MATERIALIZED (
            SELECT s.leaf,lower(s.tx) tx,s.price,s.started
              FROM market_tasks t CROSS JOIN market_steps s INDEXED BY market_steps_paid ON s.task=t.id
             WHERE t.owner=? AND s.state='paid' AND s.tx IS NOT NULL
        ), receipts AS (
            SELECT 1 booked, tx, price FROM scheduled WHERE started BETWEEN ? AND ?
            UNION ALL
            SELECT 0 booked,lower(m.tx) tx,m.price FROM market_sales m
             WHERE m.payer=? AND m.created BETWEEN ? AND ?
               AND m.tx IS NOT NULL AND m.confirmed BETWEEN m.created AND ? AND m.slug NOT GLOB ?
               AND lower(m.tx) NOT IN (SELECT tx FROM scheduled)
               AND m.leaf NOT IN (SELECT leaf FROM scheduled)
        ), distinct_payments AS (
            SELECT tx,max(booked) booked,max(price) price FROM receipts GROUP BY tx
        )
        SELECT booked,CAST(sum(price) AS TEXT) amount,count(*) n
          FROM distinct_payments GROUP BY booked
    `,
        )
        .bind(owner, now - month, now, getAddress(payer), now - month, now, now, RELEASE_CHECK_PREFIX + "*")
        .all<{booked: number; amount: string; n: number}>();
    const receipt = (kind: number) => {
        const row = results.find((r) => r.booked === kind);
        return {count: row?.n ?? 0, amount: fromTokenAmount(BigInt(row?.amount ?? 0))};
    };
    return {
        direct: receipt(0),
        scheduled: receipt(1),
        total: fromTokenAmount(results.reduce((total, row) => total + BigInt(row.amount), 0n)),
    };
}

/** Only names, scheduling state and report ids leave this verified owner scope. */
export async function inboxOverview(store: Store, owner: string, now: number) {
    const [saved, history, spend] = await Promise.all([
        savedAgents(store, owner),
        store.db
            .prepare(
                `SELECT agent,MAX(id) latest,SUM(unread) unread
            FROM market_tool_runs WHERE owner=? AND created BETWEEN ? AND ? GROUP BY agent`,
            )
            .bind(owner, now - ttl, now)
            .all<{agent: string; latest: number; unread: number}>(),
        spending(store.db, owner, now),
    ]);
    const agents = saved
        .map(({plan, schedule, id, revision, next, last, paused, issue}) => {
            const runs = history.results.find((row) => row.agent === id);
            return {
                id,
                revision,
                name: plan.name,
                cadence: schedule.cadence,
                zone: schedule.zone,
                next,
                last,
                paused,
                issue,
                latest: runs?.latest ?? null,
                unread: runs?.unread ?? 0,
            };
        })
        .sort(
            (a, b) =>
                Number(!!b.issue) - Number(!!a.issue) ||
                b.unread - a.unread ||
                (a.next ?? Infinity) - (b.next ?? Infinity) ||
                a.name.localeCompare(b.name),
        );
    return {agents, spend};
}
export type Overview = Awaited<ReturnType<typeof inboxOverview>>;
