/** Sending a transaction, and what a failed send says about it, for every service that does. */
import {giwaSepolia} from "@mapae/shared";
import {keccak256, type Address, type Hex, type PublicClient, type TransactionReceipt} from "viem";
import {nonceManager, type PrivateKeyAccount} from "viem/accounts";
import {isRateLimitError} from "./rpc.js";

/**
 * viem nests the error it decoded as the `cause` of the action that was running, so a
 * classifier walks the chain rather than read the top link. Eight is deeper than any shape
 * our services raise, and bounds a cause cycle.
 */
export function* causeChain(error: unknown): Generator<Error> {
    let current: unknown = error;
    for (let depth = 0; current instanceof Error && depth < 8; depth += 1) {
        yield current;
        current = current.cause;
    }
}

const BROADCAST_REFUSALS =
    /insufficient funds|max fee per gas less than block base fee|intrinsic gas too low|nonce too low|replacement transaction underpriced/i;

function says(error: unknown, pattern: RegExp): boolean {
    for (const link of causeChain(error)) {
        const details = (link as {details?: unknown}).details;
        if (pattern.test(`${link.message} ${typeof details === "string" ? details : ""}`)) return true;
    }
    return false;
}

/**
 * Whether a failed `eth_sendRawTransaction` means the node did not take these bytes. A
 * timeout, a 5xx and `already known` leave the transaction possibly accepted, and for
 * those only a receipt decides. A rate-limited post was turned away before anyone read it.
 *
 * This is a verdict about one send, not about the transaction: the same bytes may sit in
 * a pool this node cannot see, or be mined already (`nonce too low` is what a mined
 * transaction's own re-send gets). The caller may act on it only for bytes that have never
 * been sent before. For those, `nonce too low` and `replacement transaction underpriced` mean
 * the nonce was handed out from a stale pending-nonce read and something else holds it; giving
 * up on them is what lets the retry take a live one.
 */
export function isBroadcastRefusal(error: unknown): boolean {
    return says(error, BROADCAST_REFUSALS) || isRateLimitError(error);
}

/** viem's own waits between the repeats of a request, which it does not make for a transaction. */
const REPOST_AFTER_MS = [150, 300, 600];
/** Past this a post has hung, not failed, and repeating it further only delays the receipt. */
const REPOST_WITHIN_MS = 2_000;

/**
 * Post signed bytes, and post the same bytes again while the answer is lost, for about a second.
 *
 * A gateway can lose the post as well as the answer, and nobody can tell which: without another
 * post, one 502 leaves a transaction that no node has, and its sender waiting for a receipt that
 * never comes. The same bytes are the same transaction, so this cannot spend twice.
 *
 * Throws only when the node refused the first post, so nobody holds the bytes. Otherwise the
 * receipt decides, and the result says whether a node acknowledged them. A refusal of a later
 * post is no verdict: of a transaction that is mined by then, the node says `nonce too low`.
 */
export async function postSigned(post: () => Promise<unknown>): Promise<boolean> {
    const startedAt = Date.now();
    for (let repeats = 0; ; repeats += 1) {
        try {
            await post();
            return true;
        } catch (error) {
            if (says(error, /already known/i)) return true;
            if (isBroadcastRefusal(error)) {
                if (repeats === 0) throw error;
                return false;
            }
        }
        const wait = REPOST_AFTER_MS[repeats];
        if (wait === undefined || (repeats > 0 && Date.now() - startedAt > REPOST_WITHIN_MS)) return false;
        await new Promise((resolve) => setTimeout(resolve, wait));
    }
}

/** A transaction that left, with what it takes to ask the chain about it later. */
export interface SentTransaction {
    hash: Hex;
    from: Address;
}

/** What the caller has to know about a broadcast to charge a budget for it. */
export interface BroadcastObserver {
    /** The transaction is about to leave, so from here on it may be mined. */
    onSend(sent: SentTransaction): void;
    /** The node did not take it, so it never will be. */
    onRefused(): void;
    onReceipt(sent: SentTransaction, receipt: TransactionReceipt): void;
}

/** The last send of each wallet; it never rejects. */
const lines = new Map<Address, Promise<unknown>>();

/** One at a time per wallet, in the order of the calls. */
function inLine<T>(wallet: Address, send: () => Promise<T>): Promise<T> {
    const turn = (lines.get(wallet) ?? Promise.resolve()).then(send);
    lines.set(wallet, turn.catch(() => undefined));
    return turn;
}

/**
 * Sign one transaction, send it, and wait for its receipt.
 *
 * In steps rather than through viem's `sendTransaction`, which reports a failure to read the
 * nonce and a request that timed out after the node took the transaction in the same way.
 * Only the first is free, so `onSend` runs between them and whatever fails after it is a
 * transaction that may still be mined — unless the node says it did not take it.
 *
 * A wallet sends one transaction at a time, from taking the nonce to the node's answer. Two
 * callers at the same moment would otherwise have consecutive nonces before either is known to
 * have arrived, and when the first is refused or lost, the second waits behind a gap or finds
 * its own nonce handed out again. Waiting for the receipt is not part of the turn.
 *
 * `nonceManager` counts on from the last nonce, because the node behind a load balancer that is
 * asked next may not have seen that transaction yet. Without a node's acknowledgement or a
 * receipt this process knows nothing about the nonce it used, so it forgets the count and the
 * next broadcast asks the node: counting on, one transaction that no node has would keep every
 * later one waiting behind it until a restart.
 */
export async function broadcastAndWait(
    {client, account, receiptTimeoutMs}: {client: PublicClient; account: PrivateKeyAccount; receiptTimeoutMs: number},
    transaction: {
        to: Address;
        data: Hex;
        value: bigint;
        gas: bigint;
        maxFeePerGas: bigint;
        maxPriorityFeePerGas: bigint;
    },
    observer?: BroadcastObserver,
): Promise<TransactionReceipt> {
    const sender = {address: account.address, chainId: giwaSepolia.id};
    const sent = await inLine(account.address, async () => {
        let acknowledged = false;
        try {
            const nonce = await nonceManager.consume({...sender, client});
            const serializedTransaction = await account.signTransaction({
                ...transaction,
                type: "eip1559",
                chainId: giwaSepolia.id,
                nonce,
            });
            const leaving: SentTransaction = {hash: keccak256(serializedTransaction), from: account.address};
            observer?.onSend(leaving);
            acknowledged = await postSigned(() => client.sendRawTransaction({serializedTransaction})).catch(
                (refusal: unknown) => {
                    observer?.onRefused();
                    throw refusal;
                },
            );
            return leaving;
        } finally {
            if (!acknowledged) nonceManager.reset(sender);
        }
    });
    try {
        const receipt = await client.waitForTransactionReceipt({
            hash: sent.hash,
            confirmations: 1,
            timeout: receiptTimeoutMs,
        });
        observer?.onReceipt(sent, receipt);
        return receipt;
    } catch (error) {
        nonceManager.reset(sender);
        throw error;
    }
}
