/**
 * The operator's numbers for the relayer's gas, read once at boot. Every refusal here names
 * the variable to fix, and a share above the day is refused rather than clamped: a share
 * above the ceiling is a configuration that says one thing and does another.
 */
import {getAddress, isAddress, zeroAddress} from "viem";

export type Env = Record<string, string | undefined>;

/** The day's part for every payment that is not reserved, and the sellers (lowercase payTo) the rest is kept for. */
export interface OpenPool {
    wei: bigint;
    reserved: ReadonlySet<string>;
}

export interface RelayerLimits {
    dailyWei: bigint;
    payerDailyWei: bigint;
    ipDailyWei: bigint;
    /** Absent while no seller is listed: then every payment draws on the whole day. */
    open: OpenPool | undefined;
}

export function readPositiveInteger(env: Env, name: string, fallback: bigint): bigint {
    const raw = env[name]?.trim() || String(fallback);
    if (!/^[1-9]\d*$/.test(raw)) throw new Error(`${name} must be a positive integer`);
    return BigInt(raw);
}

/**
 * The day divided by `parts` unless set. A day too small to divide — a dry-run figure for
 * exercising `budget_exhausted` — is refused naming the share to set: handing the "0" to
 * the integer check would blame a variable the operator never wrote.
 */
function readShare(env: Env, name: string, dailyWei: bigint, parts: bigint): bigint {
    const fallback = dailyWei / parts;
    if (fallback === 0n && !env[name]?.trim()) {
        throw new Error(`RELAYER_DAILY_WEI under ${parts} wei leaves no default share; set ${name}`);
    }
    const share = readPositiveInteger(env, name, fallback);
    if (share > dailyWei) throw new Error(`${name} must not exceed RELAYER_DAILY_WEI`);
    return share;
}

/** Lowercase, as they are compared. A mistyped entry would leave its seller in the open pool. */
function readSellers(raw: string): ReadonlySet<string> {
    return new Set(raw.split(",").map((entry) => {
        const value = entry.trim();
        if (!isAddress(value) || getAddress(value) === zeroAddress) {
            throw new Error("RELAYER_RESERVED_SELLERS must be comma-separated payTo addresses");
        }
        return value.toLowerCase();
    }));
}

export function readRelayerLimits(env: Env): RelayerLimits {
    const dailyWei = readPositiveInteger(env, "RELAYER_DAILY_WEI", 500_000_000_000_000n);
    const listed = env.RELAYER_RESERVED_SELLERS?.trim();
    if (!listed && env.RELAYER_OPEN_DAILY_WEI?.trim()) {
        throw new Error("RELAYER_OPEN_DAILY_WEI is what RELAYER_RESERVED_SELLERS leaves to everyone else, and that is not set");
    }
    return {
        dailyWei,
        payerDailyWei: readShare(env, "RELAYER_PAYER_DAILY_WEI", dailyWei, 10n),
        ipDailyWei: readShare(env, "RELAYER_IP_DAILY_WEI", dailyWei, 2n),
        open: listed ? {reserved: readSellers(listed), wei: readShare(env, "RELAYER_OPEN_DAILY_WEI", dailyWei, 2n)} : undefined,
    };
}
