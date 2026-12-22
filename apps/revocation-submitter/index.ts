import {Hono, type Context} from "hono";
import {
    FRAMEWORK_COMPOSITION_ID,
    FixedWindowLimiter,
    PaymentIntentSingleFlight,
    assertFundedKeySeparation,
    buildSponsoredRevocationApproval,
    judgeCorsRequest,
    SPONSORED_BROWSER_ORIGINS,
    parseActiveDeploymentArtifactJson,
    parseBootstrapOrigins,
    parseCorsAllowlist,
    throttledHttp,
    validateRevocationSubmission,
    type RevocationSubmissionPolicy,
    type ValidatedRevocationSubmission,
} from "@mapae/delegation";
import {
    GIWA_SEPOLIA_CAIP2,
    giwaSepolia,
    ipBucket,
    isLoopbackHost,
    parseNodeRpcUrl,
    redactForLog,
} from "@mapae/shared";
import {EntryPoint as EntryPointAbi} from "@metamask/delegation-abis";
import {openStore} from "@mapae/store";
import {
    createPublicClient,
    encodeAbiParameters,
    getAddress,
    isAddress,
    keccak256,
    zeroAddress,
    type Address,
    type Hex,
} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {
    SubmissionRefused,
    createPinnedSubmitter,
    createSponsoredSubmitter,
    type CarrierConfig,
    type RevokeRefusal,
    type RevokeResponse,
} from "./submission.js";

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
 * stays because it is the one that answers with this service's own closed enum and log
 * line. It is the smaller number so that a body the runtime lets through and the route
 * still refuses gets that answer rather than a bare 413; UTF-8 never has fewer bytes
 * than characters, so nothing between the two slips past both. A legitimate submission
 * is a few kB — the ~2 kB permission context, once as itself and once inside `callData`.
 */
const MAX_BODY_BYTES = 200_000;
const MAX_BODY_CHARACTERS = 150_000;

function readPort(): number {
    const value = Number(process.env.PORT ?? 8082);
    if (!Number.isInteger(value) || value < 1 || value > 65_535) {
        throw new Error("PORT must be an integer between 1 and 65535");
    }
    return value;
}

function readHost(): string {
    const value = process.env.HOST?.trim() || "127.0.0.1";
    // Literal list, not `isLoopbackHost`: that helper accepts `0.0.0.0`, which is right
    // for a destination and is the one value a bind must refuse.
    if (!["127.0.0.1", "localhost", "::1"].includes(value)) {
        throw new Error("HOST must be loopback; the Cloudflare Tunnel is the only public path");
    }
    return value;
}

function readKeyEnv(name: string): Hex {
    const value = process.env[name]?.trim() ?? "";
    if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
        throw new Error(`${name} must be a 32-byte hex private key`);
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
const RECEIPT_TIMEOUT_MS = Number(readPositiveInteger("REVOCATION_RECEIPT_TIMEOUT_MS", 60_000n));
/**
 * Bun closes a connection after `idleTimeout` seconds without bytes, and its default is 10 s.
 * A sponsored request can wait out two receipts (deposit, then the operation), so the
 * server has to out-wait both or Cloudflare answers the browser with a CORS-less 502 and
 * the owner reads "unreachable" while the transaction still lands. Bun caps it at 255 s;
 * the browser's own timeout (`AbortSignal.timeout` in apps/web) sits outside this one.
 */
const IDLE_TIMEOUT_SECONDS = 2 * Math.ceil(RECEIPT_TIMEOUT_MS / 1000) + 15;
if (IDLE_TIMEOUT_SECONDS > 255) throw new Error("REVOCATION_RECEIPT_TIMEOUT_MS must leave two receipt waits under Bun's 255 s idle timeout");
/**
 * The tip the relayer offers, clamped per broadcast to the operation's own fee.
 *
 * 1,000,000 wei is what GIWA suggests and what this repo's other sponsor already uses. It
 * is stated rather than estimated for the same reason the bootstrap sponsor states it:
 * viem's default is 1 gwei, which exceeds the sponsored fee ceiling outright and makes the
 * node refuse every broadcast with an error that reads like a node problem.
 */
const REVOCATION_RELAYER_PRIORITY_FEE_WEI = readPositiveInteger(
    "REVOCATION_RELAYER_PRIORITY_FEE_WEI",
    1_000_000n,
);

// This wallet's global name is REVOCATION_RELAYER_*. The legacy RELAYER_* spelling is
// refused outright rather than accepted, because in *this* service that spelling was the
// trap the rename exists to kill: `RELAYER_ADDRESS` in a bootstrap or facilitator `.env`
// names the settlement signer, so a copied file would configure the one wallet this
// service must never broadcast from. Refusal is safe here where it is not in the two live
// services — this one has never been deployed, so there is no `.env` to keep booting.
for (const legacy of [
    "RELAYER_ADDRESS",
    "RELAYER_PRIVATE_KEY",
    "RELAYER_PRIORITY_FEE_WEI",
] as const) {
    if (process.env[legacy]?.trim()) {
        throw new Error(
            `${legacy} is not a variable of this service — its own sender is ` +
                `REVOCATION_${legacy}. In the bootstrap and facilitator .env files the ` +
                "RELAYER_* spelling names the settlement signer, which this service must " +
                "never broadcast from; a copied .env would assert exactly that. Rename or " +
                "remove the variable.",
        );
    }
}

const relayer = privateKeyToAccount(readKeyEnv("REVOCATION_RELAYER_PRIVATE_KEY"));
const expectedRelayer = readAddressEnv("REVOCATION_RELAYER_ADDRESS");
if (relayer.address !== expectedRelayer) {
    throw new Error(
        `REVOCATION_RELAYER_PRIVATE_KEY resolves to ${relayer.address}, expected ${expectedRelayer}`,
    );
}

// Checked in *both* modes, because the relayer broadcasts `handleOps` in both. The
// facilitator entry matters across hosts. The facilitator is a separate
// OS process settling payments from its own signer, so sharing that key here does not
// stall a revocation — it stalls settlement, which is the outage nobody would attribute
// to this service. The variables are optional so a host that runs only this service
// needs none.
assertFundedKeySeparation({
    REVOCATION_RELAYER_ADDRESS: relayer.address,
    FACILITATOR_SIGNER_ADDRESS: readOptionalAddressEnv("FACILITATOR_SIGNER_ADDRESS"),
    DEPLOYER_ADDRESS: readOptionalAddressEnv("DEPLOYER_ADDRESS"),
    BOOTSTRAP_ADDRESS: readOptionalAddressEnv("BOOTSTRAP_ADDRESS"),
});

const deployment = await readDeployment();
const entryPoint = getAddress(deployment.environment.EntryPoint);

/**
 * Which of the two shapes this process is.
 *
 * `PAYER_ACCOUNT_ADDRESS` set → **pinned**: the original loopback deployment that serves
 * exactly one account, funded by that account's own EntryPoint deposit, driven by the
 * console. Unset → **sponsored**: the public shape behind the tunnel, serving any account
 * revoking its own grant, with the sponsor arming the deposit at revoke time. The mode is
 * structural rather than a flag so that deleting one env var cannot silently turn the
 * single-payer service into an open one — sponsored mode refuses to boot without the kill
 * switch, the approval phrase, and a dedicated sponsor key below.
 */
const PINNED_PAYER = readOptionalAddressEnv("PAYER_ACCOUNT_ADDRESS");
const SPONSORED = PINNED_PAYER === undefined;

/**
 * Ceilings default to the exact values the matching builder profile emits.
 *
 * This is not the usual "generous cap with headroom". Everything this service accepts is
 * built by one function in this repo, so anything larger is a differently-shaped
 * operation, and the operator should have to say so out loud rather than discover it from
 * a gas bill. In sponsored mode the fee ceiling is 1% of the pinned one: the prefund is
 * the *sponsor's* exposure — the EntryPoint refunds the unused part into the requester's
 * own deposit, where their owner can withdraw it — so the ceiling is what turns a
 * per-request faucet into a number the daily budget can bound. In numbers: the prefund
 * is (300,000 + 300,000 + 100,000) × 10,000,000 = 7e12 wei (0.000007 ETH) per request,
 * and whatever `handleOps` does not consume of it stays in the requester's deposit —
 * most of it, since the operation uses a fraction of its limits. That gift is accepted:
 * it is bounded at 7e12 wei per request and by `REVOCATION_DAILY_WEI` (7e14 wei) per
 * day — 70 requests while each holds its 1e13 reservation, the prefund plus 60,000 × 5e7
 * of `depositTo` gas (see `ratePerHour`), roughly 99 once each settles at the measured
 * ~7.04e12 — and the requester still had to produce their own account's ERC-1271
 * signature to collect it.
 */
const policy: RevocationSubmissionPolicy = {
    ...(PINNED_PAYER === undefined ? {} : {payer: PINNED_PAYER}),
    maxCallGasLimit: readPositiveInteger("MAX_CALL_GAS_LIMIT", 300_000n),
    maxVerificationGasLimit: readPositiveInteger("MAX_VERIFICATION_GAS_LIMIT", 300_000n),
    maxPreVerificationGas: readPositiveInteger("MAX_PRE_VERIFICATION_GAS", 100_000n),
    maxFeePerGas: readPositiveInteger("MAX_FEE_PER_GAS", SPONSORED ? 10_000_000n : 1_000_000_000n),
    // A floor as well as a ceiling, in sponsored mode only. Without it an operation signed
    // just above the base fee (267 wei measured on GIWA) is accepted, reimburses the
    // relayer at a fraction of the ~1,000,267 wei/gas it actually pays, and — because a
    // low fee also means a small prefund — barely touches the daily budget. Defaulting
    // both bounds to the same value states what this service already claims elsewhere:
    // everything it accepts is built by one function in this repo.
    ...(SPONSORED
        ? {minFeePerGas: readPositiveInteger("MIN_FEE_PER_GAS", 10_000_000n)}
        : {}),
};

const publicClient = createPublicClient({chain: giwaSepolia, transport: throttledHttp(RPC_URL)});

// The relayer is named as the handleOps beneficiary, so the EntryPoint pays it. If the
// relayer address carries code — an EIP-7702 designator most of all — `_compensate`
// pays into a contract that can do more than receive gas. This exact drain was measured
// on a GIWA fork and the e2e asserts against it; the production service must enforce it
// too, not just the test harness. A clean EOA returns undefined from getCode.
if ((await publicClient.getCode({address: relayer.address})) !== undefined) {
    throw new Error(
        "relayer address carries code (EIP-7702 designator?) — handleOps would compensate into it; use a clean EOA",
    );
}

/**
 * Sponsored-mode configuration. Every read below happens only when SPONSORED, so a pinned
 * deployment needs none of these variables.
 */
function readSponsorConfig() {
    // The kill switch, default off — a deployment that merely *forgot* PAYER_ACCOUNT_ADDRESS
    // must fail loudly instead of becoming a public spender.
    if (!readFlag("REVOCATION_SPONSOR_ENABLED")) {
        throw new Error(
            "PAYER_ACCOUNT_ADDRESS is unset, which selects sponsored mode — it requires " +
                "REVOCATION_SPONSOR_ENABLED=true (or set PAYER_ACCOUNT_ADDRESS for the pinned mode)",
        );
    }
    const expectedApproval = buildSponsoredRevocationApproval(FRAMEWORK_COMPOSITION_ID);
    if (process.env.REVOCATION_SPONSOR_APPROVAL?.trim() !== expectedApproval) {
        throw new Error(
            `sponsored mode requires REVOCATION_SPONSOR_APPROVAL to match this composition; expected ${expectedApproval}`,
        );
    }

    const account = privateKeyToAccount(readKeyEnv("REVOCATION_SPONSOR_PRIVATE_KEY"));
    const expected = readAddressEnv("REVOCATION_SPONSOR_ADDRESS");
    if (account.address !== expected) {
        throw new Error(
            `REVOCATION_SPONSOR_PRIVATE_KEY resolves to ${account.address}, expected ${expected}`,
        );
    }
    // Key separation, enforced rather than remembered.
    //
    // The sponsor and the relayer stay apart for a *funding* reason, not the nonce reason
    // this comment used to give: viem's shared nonceManager does serialise two accounts
    // built from one key inside one process (measured 8/8 against a 1/8 unmanaged control),
    // so nonces alone would not have justified it. What does: merging them merges their
    // balances, and an account that armed its own EntryPoint deposit needs no sponsor at
    // all. That self-funded path is the censorship-resistant one, and a griefing run that
    // drains the sponsored budget must not take it down with it. The relayer's own daily
    // budget is a separate total for the same reason.
    assertFundedKeySeparation({
        REVOCATION_SPONSOR_ADDRESS: account.address,
        REVOCATION_RELAYER_ADDRESS: relayer.address,
        FACILITATOR_SIGNER_ADDRESS: readOptionalAddressEnv("FACILITATOR_SIGNER_ADDRESS"),
        DEPLOYER_ADDRESS: readOptionalAddressEnv("DEPLOYER_ADDRESS"),
        BOOTSTRAP_ADDRESS: readOptionalAddressEnv("BOOTSTRAP_ADDRESS"),
    });

    return {
        account,
        /** depositTo measured ~44k; larger is a different transaction. */
        depositGas: readPositiveInteger("REVOCATION_DEPOSIT_GAS", 60_000n),
        /** ~50x the measured 1,000,266 wei — same ceiling the bootstrap sponsor uses. */
        maxFeePerGas: readPositiveInteger("REVOCATION_SPONSOR_FEE_PER_GAS", 50_000_000n),
        priorityFeePerGas: readPositiveInteger("REVOCATION_SPONSOR_PRIORITY_FEE_WEI", 1_000_000n),
        minBalance: readPositiveInteger("REVOCATION_MIN_SPONSOR_BALANCE_WEI", 1_000_000_000_000n),
        /**
         * 0.0007 ETH — roughly 70 sponsored revocations at the worst case. Sized
         * independently of the bootstrap budget on purpose: one revocation's deposit
         * (0.000007 ETH) costs more than ten account deploys, because most of it is the
         * refundable-to-the-requester prefund rather than gas.
         */
        dailyBudget: readPositiveInteger("REVOCATION_DAILY_WEI", 700_000_000_000_000n),
        /**
         * What the relayer may lose in a day, to operations that reverted, never got a
         * receipt, or were paid back short. The same 0.0007 ETH as the sponsor's: one
         * operation holds 773,999 gas × 1e7 plus 1e12 for the L1 fee = 8.74e12 wei, less than
         * the 1e13 a sponsored one holds there, and all of it comes back once the EntryPoint
         * has paid the relayer. So this total is not the first to run out on honest traffic.
         */
        relayerDailyBudget: readPositiveInteger("REVOCATION_RELAYER_DAILY_WEI", 700_000_000_000_000n),
        /**
         * Sized against the budget, not picked for feel.
         *
         * One sponsored request reserves shortfall (7e12) + deposit gas (3e12) = 1e13 wei,
         * so the 7e14 daily budget is 70 requests. At 10/hour a single IP could spend all
         * 70 in seven hours and leave every other owner with `budget_exhausted` — the kill
         * switch unavailable, which is the loss that matters here, the ETH being testnet.
         * At 2/hour one IP reaches 48/day, comfortably inside the budget.
         *
         * The same limit governs the per-sender bucket. Note what that bucket is *not*:
         * an identity that costs anything to mint. This repo's own `account-bootstrap`
         * deploys a real `HybridDeleGator` for any keypair at sponsor expense, and
         * `disableDelegation` accepts a hash that was never granted, so a fresh sender
         * with a genuine owner signature is free. The per-sender bucket shapes one
         * account's burst; the budgets are what actually bound the day.
         */
        ratePerHour: Number(readPositiveInteger("REVOCATION_RATE_PER_HOUR", 2n)),
    };
}

const sponsorConfig = SPONSORED ? readSponsorConfig() : undefined;
if (sponsorConfig) {
    if (sponsorConfig.priorityFeePerGas > sponsorConfig.maxFeePerGas) {
        throw new Error(
            "REVOCATION_SPONSOR_PRIORITY_FEE_WEI must not exceed REVOCATION_SPONSOR_FEE_PER_GAS; the node would refuse every broadcast",
        );
    }
    // Same EIP-7702 hazard as the relayer: the sponsor never receives handleOps
    // compensation, but a designator on a funded key is a drain either way.
    if ((await publicClient.getCode({address: sponsorConfig.account.address})) !== undefined) {
        throw new Error(
            "sponsor address carries code (EIP-7702 designator?) — use a clean, dedicated EOA",
        );
    }
}

const carrier: CarrierConfig = {
    publicClient,
    entryPoint,
    relayer,
    relayerPriorityFeePerGas: REVOCATION_RELAYER_PRIORITY_FEE_WEI,
    receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
};

const HOUR_MS = 3_600_000;
/**
 * `sender_busy` tells the owner to try again shortly, so doing that must not use up the two
 * tries an hour they have: the wait is ten minutes at most, and running out of tries locks them
 * out for the rest of the hour. One retry every 30 s of that wait is free. The bound is there
 * because each answer still costs a validation and one read of the chain.
 */
const BUSY_ANSWERS_PER_HOUR = 20;

function openSponsoredService(sponsor: ReturnType<typeof readSponsorConfig>) {
    const accountImplementation = deployment.environment.implementations.HybridDeleGatorImpl;
    if (!accountImplementation) throw new Error("the deployment artifact names no HybridDeleGator");
    // A public spender's daily ceilings must survive a process restart. Keep them in a
    // dedicated SQLite file and refuse an in-memory store in sponsored mode.
    const storePath = process.env.STORE_PATH?.trim() || "./data/revocation.sqlite";
    if (storePath === ":memory:") {
        throw new Error("sponsored revocation requires a persistent STORE_PATH");
    }
    const limiter = new FixedWindowLimiter(sponsor.ratePerHour, HOUR_MS);
    const busyAnswers = new FixedWindowLimiter(BUSY_ANSWERS_PER_HOUR, HOUR_MS);
    const submitter = createSponsoredSubmitter({
        ...carrier,
        delegationManager: getAddress(deployment.environment.DelegationManager),
        accountImplementation: getAddress(accountImplementation),
        sponsor,
        relayerDailyBudget: sponsor.relayerDailyBudget,
        budgets: openStore(storePath).budget,
        limiter,
        now: Date.now,
    });
    return {
        ...submitter,
        sponsor: sponsor.account.address,
        limiter,
        /** Take one of this address's tries. False when it has none left. */
        admit(address: string): boolean {
            const now = Date.now();
            limiter.sweep(now);
            busyAnswers.sweep(now);
            return limiter.tryConsume(address, now);
        },
        /** Give the try back to an address that was only told to wait. */
        excuse(address: string): void {
            const now = Date.now();
            if (busyAnswers.tryConsume(address, now)) limiter.giveBack(address, now);
        },
    };
}

const sponsored = sponsorConfig ? openSponsoredService(sponsorConfig) : undefined;
const submit = sponsored ? sponsored.submit : createPinnedSubmitter(carrier);

/**
 * A stable identity for one signed operation.
 *
 * Only used to coalesce concurrent submissions of the same op — the chain's own nonce is
 * what actually prevents replay. Hashing the whole struct (rather than, say, the
 * signature alone) means two requests coalesce exactly when they would produce the same
 * transaction.
 */
function submissionKey(submission: ValidatedRevocationSubmission): Hex {
    const {packed} = submission;
    return keccak256(
        encodeAbiParameters(
            [
                {type: "address"},
                {type: "uint256"},
                {type: "bytes"},
                {type: "bytes32"},
                {type: "uint256"},
                {type: "bytes32"},
                {type: "bytes"},
            ],
            [
                packed.sender,
                packed.nonce,
                packed.callData,
                packed.accountGasLimits,
                packed.preVerificationGas,
                packed.gasFees,
                packed.signature,
            ],
        ),
    );
}

const singleFlight = new PaymentIntentSingleFlight<RevokeResponse>();

/**
 * Pinned mode keeps the loopback console allowlist; sponsored mode must admit the public
 * Studio origin, so it uses the bootstrap parser — which is exactly why its CORS list is
 * *not* access control there (a non-browser client sends no Origin at all). In sponsored
 * mode the budgets, the rate limiter, the account checks and the ceilings are the entire
 * defense; the origin list only keeps a stray page from queueing work.
 */
const CORS_POLICY = {
    allowedOrigins: SPONSORED
        ? parseBootstrapOrigins(
              process.env.REVOCATION_ALLOWED_ORIGINS,
              SPONSORED_BROWSER_ORIGINS,
              "REVOCATION_ALLOWED_ORIGINS",
          )
        : parseCorsAllowlist(process.env.REVOCATION_CONSOLE_ORIGINS, isLoopbackHost, [
              // `vite` (pinned to 127.0.0.1:5173 in vite.config.ts) and `vite preview`
              // (4173), each under both spellings of loopback. A revoke button that works
              // under `dev` and dies under `preview` is the same split this whole fix
              // exists to close.
              "http://127.0.0.1:5173",
              "http://localhost:5173",
              "http://127.0.0.1:4173",
              "http://localhost:4173",
          ]),
};

const app = new Hono();

app.use("*", async (c, next) => {
    const decision = judgeCorsRequest(c.req.header("origin"), CORS_POLICY);
    // A disallowed origin is refused here rather than being allowed to run and then
    // stripped of its header on the way out: the browser would block the response either
    // way, but only this order keeps an unauthorised page from spending relayer gas.
    if (!decision.allowed) {
        return c.json({success: false, network: GIWA_SEPOLIA_CAIP2, reason: "origin_refused"}, 403);
    }
    await next();
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    for (const [name, value] of Object.entries(decision.headers)) c.header(name, value);
});

// Hono has no implicit OPTIONS handler, so without this the preflight 404s and every
// header above is moot.
app.options("/revoke", (c) => {
    const decision = judgeCorsRequest(c.req.header("origin"), CORS_POLICY, true);
    if (!decision.allowed) return c.body(null, 403);
    for (const [name, value] of Object.entries(decision.headers)) c.header(name, value);
    return c.body(null, 204);
});

/**
 * Operator-facing. The sponsored deployment must keep this off the tunnel ingress — it
 * names the sponsor, what both wallets have left to spend today and the limiter load, a
 * targeting oracle for anyone deciding whether a griefing run is worth starting. The tunnel
 * exposes `POST /revoke` and nothing else.
 */
app.get("/health", async (c) => {
    const relayerBalance = await publicClient
        .getBalance({address: relayer.address})
        .catch(() => undefined);
    if (sponsored) {
        sponsored.limiter.sweep(Date.now());
        return c.json({
            ok: relayerBalance !== undefined && relayerBalance > 0n,
            network: GIWA_SEPOLIA_CAIP2,
            mode: "sponsored",
            entryPoint,
            submitter: relayer.address,
            sponsor: sponsored.sponsor,
            relayerFunded: relayerBalance === undefined ? null : relayerBalance > 0n,
            ...sponsored.spend(),
            rateLimiterKeys: sponsored.limiter.size,
        });
    }
    const deposit = await publicClient
        .readContract({
            address: entryPoint,
            abi: EntryPointAbi,
            functionName: "balanceOf",
            args: [PINNED_PAYER!],
        })
        .then((value) => value as bigint)
        .catch(() => undefined);
    return c.json({
        ok: relayerBalance !== undefined && relayerBalance > 0n,
        network: GIWA_SEPOLIA_CAIP2,
        mode: "pinned",
        entryPoint,
        payer: PINNED_PAYER!,
        submitter: relayer.address,
        relayerFunded: relayerBalance === undefined ? null : relayerBalance > 0n,
        // The kill switch's readiness, in the one place an operator will look for it.
        payerDeposit: deposit === undefined ? null : String(deposit),
    });
});

app.post("/revoke", async (c) => {
    // Rate limit before any chain read, so an unauthenticated flood costs us nothing.
    // Cloudflare sets `CF-Connecting-IP`; the tunnel is the only public path, so a
    // request arriving without it came over loopback. IPv6 is keyed by its /64, the
    // block a client owns outright, so hopping addresses inside it buys nothing.
    const requester = c.req.header("cf-connecting-ip");
    const caller = `ip:${requester === undefined ? "loopback" : ipBucket(requester)}`;
    if (sponsored && !sponsored.admit(caller)) return refuse(c, "rate_limited", 429);

    let submission: ValidatedRevocationSubmission;
    try {
        submission = validateRevocationSubmission(await readJson(c), policy);
    } catch (error) {
        console.error(`[revoke] rejected — ${redactForLog(error)}`);
        if (SPONSORED) return refuse(c, "invalid_submission", 400);
        // Pinned mode is loopback-only and answers the caller's own malformed request;
        // the message is the fastest path to a working submission and leaks nothing the
        // caller did not already send.
        const response: RevokeResponse = {
            success: false,
            network: GIWA_SEPOLIA_CAIP2,
            reason: "invalid_submission",
            detail: {message: redactForLog(error, 200)},
        };
        return c.json(response, 400);
    }

    try {
        const response = await singleFlight.run(submissionKey(submission), () => submit(submission));
        console.log(`[revoked] delegation=${submission.delegationHash} tx=${response.transaction}`);
        return c.json(response);
    } catch (error) {
        console.error(`[revoke] failed — ${redactForLog(error)}`);
        if (error instanceof SubmissionRefused) {
            if (error.reason === "sender_busy") sponsored?.excuse(caller);
            const response: RevokeResponse = {
                success: false,
                network: GIWA_SEPOLIA_CAIP2,
                reason: error.reason,
                detail: error.detail,
            };
            return c.json(response, error.httpStatus as never);
        }
        if (SPONSORED) return refuse(c, "submission_failed", 502);
        const response: RevokeResponse = {
            success: false,
            network: GIWA_SEPOLIA_CAIP2,
            reason: "submission_failed",
            detail: {message: redactForLog(error, 200)},
        };
        return c.json(response, 502);
    }
});

function refuse(c: Context, reason: RevokeRefusal, status: number) {
    // `as never` narrows Hono's literal status union; every value used here is a real code.
    return c.json({success: false, network: GIWA_SEPOLIA_CAIP2, reason}, status as never);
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

console.log(`revocation submitter listening on ${HOST}:${PORT}`);
console.log(`  network    ${GIWA_SEPOLIA_CAIP2}`);
console.log(`  mode       ${SPONSORED ? "sponsored" : "pinned"}`);
console.log(`  entryPoint ${entryPoint}`);
if (PINNED_PAYER) console.log(`  payer      ${PINNED_PAYER}`);
if (sponsorConfig) console.log(`  sponsor    ${sponsorConfig.account.address}`);
console.log(`  submitter  ${relayer.address}`);

// `satisfies` because Bun ignores an option it does not know: a misspelled
// `maxRequestBodySize` would leave the 128 MB default in place with no error anywhere.
export default {
    hostname: HOST,
    port: PORT,
    idleTimeout: IDLE_TIMEOUT_SECONDS,
    maxRequestBodySize: MAX_BODY_BYTES,
    fetch: app.fetch,
} satisfies Bun.Serve.Options<undefined>;
