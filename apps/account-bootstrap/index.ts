import {Hono, type Context} from "hono";
import {
    FRAMEWORK_COMPOSITION_ID,
    FixedWindowLimiter,
    PaymentIntentSingleFlight,
    SpendBudget,
    SPONSORED_BROWSER_ORIGINS,
    assertFundedKeySeparation,
    broadcastAndWait,
    buildSponsoredBootstrapApproval,
    costOfReceipt,
    judgeCorsRequest,
    parseActiveDeploymentArtifactJson,
    parseBootstrapOrigins,
    throttledHttp,
    validateAccountBootstrap,
    type AccountBootstrapPolicy,
    type ValidatedAccountBootstrap,
} from "@mapae/delegation";
import {openStore} from "@mapae/store";
import {
    GIWA_SEPOLIA_CAIP2,
    giwaSepolia,
    ipBucket,
    parseNodeRpcUrl,
    redactForLog,
} from "@mapae/shared";
import {
    createPublicClient,
    getAddress,
    isAddress,
    zeroAddress,
    type Address,
    type Hex,
} from "viem";
import {privateKeyToAccount} from "viem/accounts";

/**
 * Two body bounds, in two units, because they are enforced at two different layers.
 *
 * `MAX_BODY_BYTES` goes to Bun as `maxRequestBodySize`. Measured on bun 1.4.0: a
 * `Content-Length` body over the cap is answered 413 without `fetch` ever running; a
 * chunked body does reach the route, and `c.req.text()` rejects with "Request body
 * exceeded maxRequestBodySize" once the stream passes the cap — the route's catch logs
 * it, but the 400 it builds is discarded and the client still sees the runtime's 413.
 * Either way nothing buffers past `MAX_BODY_BYTES`; before it, `readJson` was the only
 * bound and could refuse a chunked body only after buffering all of it.
 * `MAX_BODY_CHARACTERS` is the second guard, on the decoded string inside the route, and
 * stays because it is the one that answers with this service's closed enum and log line.
 * It is the smaller number so that a body the runtime lets through and the route still
 * refuses gets that answer rather than a bare 413; UTF-8 never has fewer bytes than
 * characters, so nothing between the two slips past both. A legitimate body is one
 * permission context, ~2 kB.
 */
const MAX_BODY_BYTES = 200_000;
const MAX_BODY_CHARACTERS = 150_000;

/**
 * Every refusal this service can emit, as a closed set.
 *
 * The body is an enum and nothing else — no `error.message`, no viem string, no address
 * beyond the account the caller already sent us. Two reasons, both measured rather than
 * stylistic. `apps/web/src/dapp/GrantOnboarding.tsx` renders a failure message straight
 * into the DOM, and `bun run check:logging` only covers `console.*`, so a response body is
 * the one sink no gate inspects. This service holds a funded key and a path-keyed RPC URL,
 * and viem embeds the whole transport URL in its errors.
 *
 * `apps/revocation-submitter` puts `redactForLog(error)` in its body only in its pinned
 * loopback mode, where it answers the account's own owner; its sponsored public mode uses
 * a closed enum for exactly the reasons above. This service answers the public internet.
 */
type BootstrapRefusal =
    | "origin_refused"
    | "bootstrap_disabled"
    | "malformed_request"
    | "rate_limited"
    | "budget_exhausted"
    | "sponsor_unfunded"
    | "fee_too_high"
    | "gas_estimate_rejected"
    | "bootstrap_unavailable";

// These obsolete names once referred to different wallets in different services.
for (const name of ["RELAYER_ADDRESS", "RELAYER_PRIVATE_KEY"]) {
    if (process.env[name]?.trim()) throw new Error(`${name} is obsolete; use FACILITATOR_SIGNER_*`);
}
// The testnet top-up moved to apps/faucet (faucet.mapae.io). A leftover setting here would
// read as "still minting" to whoever finds it, so it stops the boot instead.
for (const name of ["BOOTSTRAP_FAUCET_ENABLED", "BOOTSTRAP_FAUCET_TARGET_BASE", "MAX_BOOTSTRAP_MINT_GAS"]) {
    if (process.env[name]?.trim()) throw new Error(`${name} is obsolete; the testnet top-up is apps/faucet`);
}

function readPort(): number {
    const value = Number(process.env.PORT ?? 8083);
    if (!Number.isInteger(value) || value < 1 || value > 65_535) {
        throw new Error("PORT must be an integer between 1 and 65535");
    }
    return value;
}

function readHost(): string {
    const value = process.env.HOST?.trim() || "127.0.0.1";
    // Literal list, not `isLoopbackHost`: that helper accepts `0.0.0.0`, which is right for
    // a destination and is the one value a bind must refuse.
    if (!["127.0.0.1", "localhost", "::1"].includes(value)) {
        throw new Error("HOST must be loopback; the Cloudflare Tunnel is the only public path");
    }
    return value;
}

function readBootstrapKey(): Hex {
    const value = process.env.BOOTSTRAP_PRIVATE_KEY?.trim() ?? "";
    if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
        throw new Error("BOOTSTRAP_PRIVATE_KEY must be a 32-byte hex private key");
    }
    return value as Hex;
}

function readAddressEnv(name: string): Address {
    const value = process.env[name]?.trim() ?? "";
    if (!isAddress(value)) throw new Error(`${name} must be an address`);
    const address = getAddress(value);
    if (address === zeroAddress) throw new Error(`${name} must not be zero`);
    return address;
}

function readOptionalAddressEnv(name: string): Address | undefined {
    const value = process.env[name]?.trim();
    if (!value) return undefined;
    if (!isAddress(value)) throw new Error(`${name} must be an address`);
    return getAddress(value);
}

function readPositiveInteger(name: string, fallback: bigint): bigint {
    const raw = process.env[name]?.trim() || String(fallback);
    if (!/^[1-9]\d*$/.test(raw)) throw new Error(`${name} must be a positive integer`);
    return BigInt(raw);
}

function readFlag(name: string): boolean {
    return (process.env[name]?.trim().toLowerCase() ?? "false") === "true";
}

async function readDeployment() {
    const path =
        process.env.DELEGATION_DEPLOYMENT_PATH ?? "../../deployments/giwa-sepolia.framework.json";
    const file = Bun.file(path);
    if (!(await file.exists())) {
        throw new Error(`delegation deployment artifact not found: ${path}`);
    }
    return parseActiveDeploymentArtifactJson(await file.text());
}

const HOST = readHost();
const PORT = readPort();
const RPC_URL = parseNodeRpcUrl(
    process.env.GIWA_SEPOLIA_RPC_URL?.trim() || giwaSepolia.rpcUrls.default.http[0],
);

/**
 * The kill switch, and it defaults to off.
 *
 * Same posture as `deploy:preview`'s `broadcast BLOCKED`: a service that spends the
 * operator's money should not start spending it because a deployment forgot a variable.
 */
const ENABLED = readFlag("BOOTSTRAP_ENABLED");

/**
 * The approval phrase, checked at boot and pinned to the composition.
 *
 * A per-request phrase is impossible for an always-on service, so the approval is granted
 * once to a service *shape*. Pinning it to the composition means a framework redeploy —
 * which changes exactly which contracts the sponsor pays to instantiate — invalidates the
 * approval instead of silently inheriting it.
 */
const EXPECTED_APPROVAL = buildSponsoredBootstrapApproval(FRAMEWORK_COMPOSITION_ID);
if (ENABLED && process.env.BOOTSTRAP_APPROVAL?.trim() !== EXPECTED_APPROVAL) {
    throw new Error(
        `BOOTSTRAP_ENABLED is true but BOOTSTRAP_APPROVAL does not match this composition; expected ${EXPECTED_APPROVAL}`,
    );
}

const sponsor = privateKeyToAccount(readBootstrapKey());
const expectedSponsor = readAddressEnv("BOOTSTRAP_ADDRESS");
if (sponsor.address !== expectedSponsor) {
    throw new Error(
        `BOOTSTRAP_PRIVATE_KEY resolves to ${sponsor.address}, expected ${expectedSponsor}`,
    );
}

/**
 * Key separation, enforced rather than remembered.
 *
 * The facilitator relayer is treated as a single-consumer key across this repo — the
 * hosting runbook already forbids two facilitator instances because a shared nonce space
 * drops in-flight settlements. A sponsor driven at internet request rate would be a third
 * consumer, and the failure would not be an ETH loss but a settlement outage. The deployer
 * is worse still: five call sites, none of them using `nonceManager`.
 *
 * Wallet variable names are global: one wallet, one name, in every service. The
 * facilitator's signer is `FACILITATOR_SIGNER_ADDRESS` here for the same reason it is in
 * the revocation submitter — this file used to call it `RELAYER_ADDRESS` while the
 * submitter used the same spelling for its *own* sender, and that collision of meanings is
 * how a settlement key nearly became another service's broadcast sender. Only
 * FACILITATOR_SIGNER_ADDRESS is read.
 */
function readFacilitatorSignerReference(): Address | undefined {
    const value = process.env.FACILITATOR_SIGNER_ADDRESS?.trim() || undefined;
    if (value === undefined) return undefined;
    if (!isAddress(value)) throw new Error("FACILITATOR_SIGNER_ADDRESS must be an address");
    return getAddress(value);
}
assertFundedKeySeparation({
    BOOTSTRAP_ADDRESS: sponsor.address,
    FACILITATOR_SIGNER_ADDRESS: readFacilitatorSignerReference(),
    DEPLOYER_ADDRESS: readOptionalAddressEnv("DEPLOYER_ADDRESS"),
    REVOCATION_SPONSOR_ADDRESS: readOptionalAddressEnv("REVOCATION_SPONSOR_ADDRESS"),
});

const deployment = await readDeployment();

const policy: AccountBootstrapPolicy = {
    environment: deployment.environment,
    approval: EXPECTED_APPROVAL,
};

/** 1.32x the measured 189,374 for a HybridDeleGator proxy. Larger is a different shape. */
const MAX_DEPLOY_GAS = readPositiveInteger("MAX_BOOTSTRAP_GAS", 250_000n);
/** ~50x the measured 1,000,266 wei. A fee spike above this is the operator's call. */
const MAX_FEE_PER_GAS = readPositiveInteger("MAX_BOOTSTRAP_FEE_PER_GAS", 50_000_000n);
/**
 * The tip, set explicitly because viem's default is 1 gwei and that is 20x this service's
 * whole fee cap on an L2 whose measured gas price is ~0.001 gwei.
 *
 * Leaving it unset does not merely overpay — the node refuses the transaction outright
 * (`tip cannot be higher than the fee cap`), so every deployment fails at broadcast with
 * an error that reads like a node problem. Found by the e2e rather than in production,
 * which is the only reason it is a comment and not an incident.
 */
const PRIORITY_FEE_PER_GAS = readPositiveInteger("BOOTSTRAP_PRIORITY_FEE_WEI", 1_000_000n);
if (PRIORITY_FEE_PER_GAS > MAX_FEE_PER_GAS) {
    throw new Error(
        "BOOTSTRAP_PRIORITY_FEE_WEI must not exceed MAX_BOOTSTRAP_FEE_PER_GAS; the node would refuse every broadcast",
    );
}
const MIN_SPONSOR_BALANCE = readPositiveInteger("BOOTSTRAP_MIN_BALANCE_WEI", 1_000_000_000_000n);
const DAILY_BUDGET = readPositiveInteger("BOOTSTRAP_DAILY_WEI", 500_000_000_000_000n);
/**
 * A per-IP cap, generous on purpose.
 *
 * The first gate here was 20/hour and was removed because it bounded the wrong thing:
 * keypairs are free, so a griefer with a block of addresses was never slowed, while a
 * shared office NAT was refused — the commit that removed it records two people in one
 * office being blocked. That was right about what a per-IP gate cannot do and wrong
 * about what it can. With no gate, one machine behind one address posts fresh keypairs
 * until `BOOTSTRAP_DAILY_WEI` is gone — a deploy settles at roughly 1.9e11 wei (189,374
 * measured gas at 1,000,266 wei/gas), so the 5e14 default is ~2,600 accounts, and nothing in the path ever asked that machine to
 * wait: the drain fits in well under an hour. Thirty an hour is a speed bump for exactly
 * that single-machine drain — the same address now needs ~70 hours — while the daily
 * budget remains the bound, and an office of thirty still gets through. The key is the
 * address for IPv4 and the /64 for IPv6 (`ipBucket`): a v6 client owns 2^64 addresses,
 * and keyed per address it would never share a key with itself.
 */
const RATE_PER_HOUR = Number(readPositiveInteger("BOOTSTRAP_RATE_PER_HOUR", 30n));
const RECEIPT_TIMEOUT_MS = Number(readPositiveInteger("BOOTSTRAP_RECEIPT_TIMEOUT_MS", 60_000n));
/**
 * Bun closes a connection after `idleTimeout` seconds without bytes, and its default is 10 s.
 * A sponsored request waits out the deployment's receipt, so the server has to out-wait it or Cloudflare answers the browser with a CORS-less 502 and
 * the owner reads "unreachable" while the transaction still lands. Bun caps it at 255 s;
 * the browser's own timeout (`AbortSignal.timeout` in apps/web) sits outside this one.
 */
const IDLE_TIMEOUT_SECONDS = Math.ceil(RECEIPT_TIMEOUT_MS / 1000) + 15;
if (IDLE_TIMEOUT_SECONDS > 255) throw new Error("BOOTSTRAP_RECEIPT_TIMEOUT_MS must leave the receipt wait under Bun's 255 s idle timeout");
/** `:memory:` is accepted for dry runs; anything else is a file whose directory is created. */
const STORE_PATH = process.env.STORE_PATH?.trim() || "./data/bootstrap.sqlite";
if (ENABLED && STORE_PATH === ":memory:") {
    throw new Error("enabled bootstrap requires a persistent STORE_PATH");
}

const publicClient = createPublicClient({chain: giwaSepolia, transport: throttledHttp(RPC_URL)});
// Its own queue: a deployment does not stand behind the reads of every other visitor.
const broadcastClient = createPublicClient({chain: giwaSepolia, transport: throttledHttp(RPC_URL)});

// The day's charged gas lives in the store, so a redeploy resumes it instead of resetting
// it — a bound a restart clears is not a bound.
const store = openStore(STORE_PATH);
const budget = new SpendBudget(DAILY_BUDGET, Date.now(), store.budget);
const limiter = new FixedWindowLimiter(RATE_PER_HOUR, 3_600_000);
const singleFlight = new PaymentIntentSingleFlight<BootstrapResponse>();

const CORS_POLICY = {
    allowedOrigins: parseBootstrapOrigins(process.env.BOOTSTRAP_ALLOWED_ORIGINS, SPONSORED_BROWSER_ORIGINS),
};

interface BootstrapResponse {
    status: "deployed" | "already_deployed";
    account: Address;
    transaction?: Hex;
    network: typeof GIWA_SEPOLIA_CAIP2;
}

class Refused extends Error {
    constructor(readonly refusal: BootstrapRefusal, readonly httpStatus: number) {
        super(refusal);
        this.name = "Refused";
    }
}

/**
 * Deploy one account, charging the budget for what it actually cost.
 *
 * Ordering matters and is not arbitrary: every check that can refuse without spending runs
 * before the reservation, the reservation happens before the broadcast so a concurrent
 * request cannot double-spend the same budget, and the settle is in a `finally` so a
 * thrown broadcast still returns the hold. A reverted deploy charges its real gas — a
 * griefer whose transactions always revert must not ride for free.
 */
async function bootstrap(validated: ValidatedAccountBootstrap): Promise<BootstrapResponse> {
    const existing = await publicClient.getCode({address: validated.account});
    // Already deployed is what the caller asked for: answered without spending anything.
    if (existing && existing !== "0x") return {status: "already_deployed", account: validated.account, network: GIWA_SEPOLIA_CAIP2};

    const [balance, block] = await Promise.all([
        publicClient.getBalance({address: sponsor.address}),
        publicClient.getBlock({blockTag: "latest"}),
    ]);
    if (balance < MIN_SPONSOR_BALANCE) throw new Refused("sponsor_unfunded", 503);

    // A base fee we cannot read is not a base fee of zero. Refuse rather than guess — the
    // same trap `judgeSubmissionReadiness` documents on the revocation path.
    const baseFee = block.baseFeePerGas;
    if (baseFee === null || baseFee === undefined) throw new Refused("bootstrap_unavailable", 503);
    if (baseFee > MAX_FEE_PER_GAS) throw new Refused("fee_too_high", 503);

    let deployGas: bigint;
    try {
        deployGas = await publicClient.estimateGas({
            account: sponsor,
            to: validated.factoryTarget,
            data: validated.factoryData,
            value: 0n,
        });
    } catch {
        throw new Refused("gas_estimate_rejected", 400);
    }
    if (deployGas > MAX_DEPLOY_GAS) throw new Refused("gas_estimate_rejected", 400);

    const reservation = deployGas * MAX_FEE_PER_GAS;

    // The node's own upfront rule is `balance >= gasLimit * maxFeePerGas`, which is exactly
    // the reservation. Checking only MIN_SPONSOR_BALANCE (a floor, not a cost) left a band
    // where the gate passed and then every broadcast was refused by the node — the caller
    // got an opaque 502 instead of the `sponsor_unfunded` that tells the operator to top up.
    if (balance < MIN_SPONSOR_BALANCE + reservation) throw new Refused("sponsor_unfunded", 503);
    const hold = budget.reserve(reservation, Date.now());
    if (!hold) throw new Refused("budget_exhausted", 503);

    let charged = 0n;
    try {
        const receipt = await broadcastAndWait(
            {client: broadcastClient, account: sponsor, receiptTimeoutMs: RECEIPT_TIMEOUT_MS},
            {
                to: validated.factoryTarget,
                data: validated.factoryData,
                value: 0n,
                gas: deployGas,
                maxFeePerGas: MAX_FEE_PER_GAS,
                maxPriorityFeePerGas: PRIORITY_FEE_PER_GAS,
            },
            {
                // The sponsor's gas is committed the moment this leaves. Whatever is thrown from
                // here — a lost answer, a receipt timeout — leaves a transaction that may still
                // mine, so the pessimistic charge goes in *now* and the measured one replaces it.
                // Settling 0 for a broadcast we merely failed to observe is how a daily cap
                // quietly stops bounding anything.
                onSend: () => {
                    charged = reservation;
                },
                onRefused: () => {
                    charged = 0n;
                },
                onReceipt: (_, mined) => {
                    charged = costOfReceipt(mined, reservation);
                },
            },
        );
        if (receipt.status !== "success") throw new Refused("bootstrap_unavailable", 502);
        return {status: "deployed", account: validated.account, transaction: receipt.transactionHash, network: GIWA_SEPOLIA_CAIP2};
    } finally {
        budget.settle(hold, charged, Date.now());
    }
}

const app = new Hono();

app.use("*", async (c, next) => {
    const decision = judgeCorsRequest(c.req.header("origin"), CORS_POLICY);
    if (!decision.allowed) {
        return refuse(c, "origin_refused", 403);
    }
    await next();
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    for (const [name, value] of Object.entries(decision.headers)) c.header(name, value);
});

app.options("/bootstrap", (c) => {
    const decision = judgeCorsRequest(c.req.header("origin"), CORS_POLICY, true);
    if (!decision.allowed) return c.body(null, 403);
    for (const [name, value] of Object.entries(decision.headers)) c.header(name, value);
    return c.body(null, 204);
});

/**
 * Operator-facing, and deliberately not in the tunnel's ingress.
 *
 * It reports the sponsor's address, its balance and the remaining budget — a targeting
 * oracle for anyone deciding whether a griefing run is worth starting. The facilitator's
 * `/health` is public, but that was a separate judgement about a service whose spend is
 * bound by on-chain caveats; there is no reason to inherit it here.
 */
app.get("/health", (c) => {
    const now = Date.now();
    limiter.sweep(now);
    return c.json({
        ok: ENABLED,
        enabled: ENABLED,
        network: GIWA_SEPOLIA_CAIP2,
        sponsor: sponsor.address,
        rateLimiterKeys: limiter.size,
        budgetRemainingWei: String(budget.remaining(now)),
        spentTodayWei: String(budget.spentToday(now)),
    });
});

app.post("/bootstrap", async (c) => {
    if (!ENABLED) return refuse(c, "bootstrap_disabled", 503);

    // Before the body is read, so a flood costs a header lookup. Cloudflare sets
    // `CF-Connecting-IP` on everything that crosses the tunnel, and the tunnel is the only
    // public path, so a request without it came over loopback — the operator's own curl or
    // the fork e2e, which the cap must not trip — and is not counted. The cap is sized in
    // the comment on `RATE_PER_HOUR`; the daily budget is still the bound once a request
    // proves it owns an account.
    const requester = c.req.header("cf-connecting-ip");
    const now = Date.now();
    limiter.sweep(now);
    if (requester !== undefined && !limiter.tryConsume(`ip:${ipBucket(requester)}`, now)) {
        return refuse(c, "rate_limited", 429);
    }

    let validated: ValidatedAccountBootstrap;
    try {
        validated = await validateAccountBootstrap(await readJson(c), policy);
    } catch (error) {
        console.error(`[bootstrap] rejected — ${redactForLog(error)}`);
        return refuse(c, "malformed_request", 400);
    }

    try {
        const response = await singleFlight.run(validated.account, () => bootstrap(validated));
        console.log(
            `[bootstrap] ${response.status} account=${response.account} tx=${response.transaction ?? "-"}`,
        );
        return c.json(response);
    } catch (error) {
        console.error(`[bootstrap] failed — ${redactForLog(error)}`);
        if (error instanceof Refused) return refuse(c, error.refusal, error.httpStatus);
        return refuse(c, "bootstrap_unavailable", 502);
    }
});

function refuse(c: Context, reason: BootstrapRefusal, status: number) {
    // `as never` narrows Hono's literal status union; every value used here is a real code.
    return c.json({network: GIWA_SEPOLIA_CAIP2, reason}, status as never);
}

/**
 * `maxRequestBodySize` bounds what the read below can buffer at `MAX_BODY_BYTES` — by
 * refusing a `Content-Length` body before the route, by rejecting the read for a chunked
 * one (the throw lands in the route's catch; the client sees 413 either way). The
 * character check is the second guard.
 */
async function readJson(c: Context): Promise<unknown> {
    const contentType = c.req.header("content-type")?.toLowerCase() ?? "";
    if (!contentType.startsWith("application/json")) throw new Error("content-type must be JSON");
    const text = await c.req.text();
    if (text.length === 0 || text.length > MAX_BODY_CHARACTERS) {
        throw new Error("request body is empty or too large");
    }
    return JSON.parse(text) as unknown;
}

console.log(`account bootstrap listening on ${HOST}:${PORT}`);
console.log(`  network   ${GIWA_SEPOLIA_CAIP2}`);
console.log(`  enabled   ${ENABLED}`);
console.log(`  sponsor   ${sponsor.address}`);
console.log(`  daily     ${DAILY_BUDGET} wei`);
console.log(`  rate      ${RATE_PER_HOUR}/hour per IP (loopback exempt)`);
console.log(`  store     ${STORE_PATH}`);

// `satisfies` because Bun ignores an option it does not know: a misspelled
// `maxRequestBodySize` would leave the 128 MB default in place with no error anywhere.
export default {
    hostname: HOST,
    port: PORT,
    idleTimeout: IDLE_TIMEOUT_SECONDS,
    maxRequestBodySize: MAX_BODY_BYTES,
    fetch: app.fetch,
} satisfies Bun.Serve.Options<undefined>;
