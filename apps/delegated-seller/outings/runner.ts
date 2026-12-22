import type {Address, Hex} from 'viem';
import {chooseOutingGame, runArcadeSimulation} from '@mapae/arcade/simulation';
import type {ActivityOutcome} from '@mapae/arcade';
import {OutingStore, unresolved, type Job, type Pending} from './store';
import {OutingError} from './validation';
import {resultId} from '../guardians/ledger';
import type {GuardianReader} from '../guardians/types';
import {ARCADE_RULESET_VERSION} from '@mapae/arcade';
import {kstDay, RANKED_ATTEMPTS, rankedSeed} from '@mapae/arcade/ranking';

export interface OutingPayment {
    /** persist(header) must complete synchronously before any signed request leaves. */
    pay(job: Job, pending: Pending, persist: (header: string) => void): Promise<Hex>;
}
/** The longest `maxTimeoutSeconds` a ticket may ask for, and so the longest a signed header can be settled. */
export const MAX_LEAF_SECONDS = 300;
/** Past this age a header can no longer settle: its longest life, and a minute for clocks and block times that disagree. */
export const LEAF_DEAD_MS = (MAX_LEAF_SECONDS + 60) * 1000;
/** How old a header must be to be given up without a verdict: a settlement that will be answerable at all is answerable within a day of outages. */
export const GIVE_UP_MS = 24 * 60 * 60 * 1000;
/**
 * A payment that brought no ticket. `not_charged` is the seller's verdict, `settled` a charge claimed without proof, `unknown` an answer
 * that is neither, and `unavailable` no answer at all: "not now", or a request that never came back.
 */
export class OutingPaymentError extends Error {
    constructor(message: string, readonly outcome: 'not_charged' | 'unavailable' | 'unknown' | 'settled',
        /** A transaction the seller named and the chain has not refuted. */ readonly transaction?: Hex) {super(message);}
}
export class OutingRunner {
    private busy = false;
    private timer?: ReturnType<typeof setInterval>;
    constructor(readonly store: OutingStore, readonly agent: Address, readonly payment: OutingPayment, readonly guardians: Pick<GuardianReader, 'inspect'>,
        readonly now: () => number = Date.now,
        readonly simulate: typeof runArcadeSimulation = runArcadeSimulation) {}
    start(): void {this.timer ??= setInterval(() => {void this.tick().catch(() => {/* DB failure leaves durable intent recoverable. */});}, 2000); this.timer.unref();}
    stopPolling(): void {if (this.timer) clearInterval(this.timer); this.timer = undefined;}
    control(owner: Address, id: string, action: 'stop' | 'resume'): void {
        const job = this.store.get(id);
        if (!job || job.owner.toLowerCase() !== owner.toLowerCase()) throw new OutingError('not_found');
        if (job.status === 'complete' || job.status === 'stopped') return;
        if (action === 'stop') {
            job.stopRequested = true;
            // A paid or in-flight ticket finishes once; stopping never creates a replacement.
            if (job.status !== 'running') {
                if (job.pending?.header || job.pending?.transaction) job.status = 'queued';
                else {job.status = 'stopped'; job.context = '0x';}
            }
        } else {
            if (job.agent !== this.agent && !job.pending?.transaction) throw new OutingError('invalid_permission');
            if (!job.pending?.header && !job.pending?.transaction && job.expiresAt <= this.now()) throw new OutingError('invalid_permission');
            // Work already in line keeps its turn: pressing again must not send it to the back.
            if (job.status !== 'paused') return;
            job.status = 'queued'; job.error = null;
        }
        job.updatedAt = this.now(); this.store.save(job);
    }
    async tick(): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        try {
            if (!this.store.lease(this.now())) return;
            heartbeat = setInterval(() => {try {this.store.lease(this.now());} catch { /* Before dispatch we recheck lease. */ }}, 10_000);
            this.store.expireUnsubmitted(this.now());
            const job = this.store.next(this.now() - LEAF_DEAD_MS);
            if (!job) return;
            // Counted from the signing, so nothing done to the row meanwhile moves the time at which a refusal is final.
            const presented = unresolved(job), age = presented ? this.now() - job.pending!.signedAt! : 0, leafDead = age >= LEAF_DEAD_MS;
            if (!job.pending?.header && !job.pending?.transaction && job.expiresAt <= this.now()) {
                job.status = 'stopped'; job.error = 'permission_expired'; job.context = '0x'; job.pending = null;
                job.updatedAt = this.now(); this.store.save(job); return;
            }
            // An expired outing can make no new admission, exactly like a stopped one, so it gives up its place while its payment is open.
            if (job.expiresAt <= this.now()) {job.stopRequested = true; this.store.save(job);}
            // An interrupted sender is quarantined on restart until the owner resumes the same
            // durable authorization or its leaf dies. Never guess that the charge failed.
            if (job.status === 'running') {this.pause(job, job.pending?.header ? 'payment_unresolved' : null); return;}
            // Asking about a dead leaf needs no key and can move no money.
            if (job.agent !== this.agent && !job.pending?.transaction && !leafDead) {this.pause(job, 'key_changed'); return;}
            if (job.stopRequested && !job.pending?.header && !job.pending?.transaction) {job.status = 'stopped'; job.context = '0x'; job.updatedAt = this.now(); this.store.save(job); return;}
            // A different owner/epoch may never create another signed admission. Existing
            // headers are financial intents: reconcile them even after transfer or expiry.
            if (!job.pending?.header && !job.pending?.transaction) {
                try {
                    const current = await this.guardians.inspect(job.guardian.tokenId);
                    if (current.owner.toLowerCase() !== job.owner.toLowerCase() || current.ownershipEpoch !== job.guardian.ownershipEpoch ||
                        current.collection.toLowerCase() !== job.guardian.collection.toLowerCase() || current.seed !== job.guardian.seed) {
                        job.status = 'stopped'; job.context = '0x'; job.pending = null; job.error = 'owner_changed'; job.updatedAt = this.now(); this.store.save(job); return;
                    }
                } catch {this.pause(job, 'guardian_unavailable'); return;}
            }
            if (!job.pending?.header && !job.pending?.transaction && this.store.get(job.id)?.stopRequested) return;
            const outdated = job.guardian.ruleset !== ARCADE_RULESET_VERSION;
            if (outdated && !presented) {this.pause(job, 'ruleset_changed'); return;}
            job.pending ??= this.admission(job);
            job.status = 'running'; job.updatedAt = this.now(); this.store.save(job);
            try {
                if (!job.pending.transaction) {
                    if (!this.store.lease(this.now())) return;
                    job.pending.transaction = await this.payment.pay(job, job.pending, header => {
                        const current = this.store.get(job.id)!;
                        if (!this.store.lease(this.now()) || current.status !== 'running' || current.agent !== this.agent || current.stopRequested || current.expiresAt <= this.now()) throw new Error('dispatch_refused');
                        if (current.pending?.header && current.pending.header !== header) throw new Error('header_conflict');
                        current.pending!.header = header; current.pending!.signedAt = current.updatedAt = this.now(); this.store.save(current);
                    });
                    const current = this.store.get(job.id)!;
                    current.pending!.transaction = job.pending.transaction; current.updatedAt = this.now(); this.store.save(current);
                }
                if (outdated) {this.pause(job, 'ruleset_changed'); return;}
                const latest = this.store.get(job.id)!;
                const outcome: ActivityOutcome = this.simulate({game: latest.pending!.game, seed: latest.pending!.seed,
                    profile: latest.profile, locale: latest.locale, shopMemory: latest.shopMemory});
                if (Buffer.byteLength(JSON.stringify(outcome), 'utf8') > 16_384) throw new Error('outcome_too_large');
                const {ranked} = latest.pending!;
                this.store.result(job.id, {id: resultId(latest), game: latest.pending!.game, seed: latest.pending!.seed,
                    at: this.now(), transaction: latest.pending!.transaction!, outcome, ...(ranked ? {ranked} : {})}, this.now());
            } catch (error) {
                const current = this.store.get(job.id)!;
                if (current.status === 'complete' || current.status === 'stopped') return;
                // Any other error is a fault of our own, a locked database for one, and no answer about the payment.
                const failure = error instanceof OutingPaymentError ? error : new OutingPaymentError('payment_unresolved', 'unavailable', current.pending?.broadcast);
                let abandoned = false;
                if (unresolved(current)) {
                    // "Not charged" clears the header only when nothing can collect it afterwards: our own seller refused its first
                    // presentation, or the leaf is dead. Answers that settle nothing are given up after a day, by an outing that is over;
                    // no answer at all never is, because the payment may have settled behind the outage.
                    if (failure.outcome === 'not_charged' && (!presented || leafDead)) current.pending = null;
                    else {
                        current.pending!.broadcast = failure.transaction;
                        abandoned = age >= GIVE_UP_MS && failure.outcome === 'unknown' && !failure.transaction;
                    }
                }
                const expired = current.expiresAt <= this.now(), open = !!current.pending?.header || !!current.pending?.transaction;
                if ((current.stopRequested || expired) && (!open || abandoned)) {
                    current.status = 'stopped'; current.context = '0x';
                    current.error = abandoned ? 'payment_unresolved' : expired ? 'permission_expired' : null;
                    // An abandoned header stays in the row: it is what an operator can still trace.
                    if (!abandoned) current.pending = null;
                } else {
                    // The permission may have expired while the payment was out.
                    if (expired) current.stopRequested = true;
                    current.status = 'paused';
                    current.error = current.pending?.transaction ? 'simulation_failed' : open ? 'payment_unresolved' : current.agent !== this.agent ? 'key_changed' : null;
                }
                current.updatedAt = this.now(); this.store.save(current);
            }
        } finally {if (heartbeat) clearInterval(heartbeat); try {this.store.release();} finally {this.busy = false;}}
    }
    /** The next admission: one of the guardian's ranked attempts for today while any remain, otherwise an unranked random round. */
    private admission(job: Job): Pending {
        const game = chooseOutingGame(job.profile, job.choice, job.results.map(r => r.game)), day = kstDay(this.now());
        const taken = this.store.rankedAttemptsTaken(job.guardian.collection, job.guardian.tokenId, day, job.id)[game];
        const attempt = Array.from({length: RANKED_ATTEMPTS}, (_, i) => i + 1).find(n => !taken.includes(n));
        if (attempt) {
            return {game, seed: rankedSeed(game, day, attempt, job.guardian.tokenId), header: null, transaction: null, ranked: {day, attempt}};
        }
        return {game, seed: crypto.getRandomValues(new Uint32Array(1))[0]!, header: null, transaction: null};
    }
    private pause(job: Job, error: string | null): void {
        const current = this.store.get(job.id);
        if (!current || current.status === 'complete' || current.status === 'stopped') return;
        const open = !!current.pending?.header || !!current.pending?.transaction;
        // A round paid under another ruleset is never played, so its proven charge has nothing left to wait for. It stays in the row as evidence.
        const unplayable = error === 'ruleset_changed' && !!current.pending?.transaction;
        if (current.stopRequested && (!open || unplayable)) {
            current.status = 'stopped'; current.context = '0x';
            if (!open) current.pending = null;
        } else current.status = 'paused';
        current.error = error; current.updatedAt = this.now(); this.store.save(current);
    }
}
