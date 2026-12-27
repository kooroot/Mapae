# metrics-collector

Run one collector where the authoritative seller and facilitator databases
are available. The collector reads both stores in read-only mode, indexes
three Framework events from GIWA, and sends the results to the
`apps/ops-monitor` Worker at `POST /ingest`. It knows nothing about Telegram. The Worker
is the only sender.

| Mode | Schedule | Sends |
|---|---|---|
| `hourly` | every hour | `{kind: "hourly", items}`: named pass/fail invariants |
| `daily` | 00:30 KST | `{kind: "daily", day, snapshot}`: the day that just closed in Korea |

The payload type, its parser and the token rule live in `packages/shared/src/ops-ingest.ts`,
and both this app and the Worker import them. Before every POST, the collector runs the
payload through the Worker's own parser, so a payload the Worker would refuse fails on
this machine first.

Both schedules require the same private GIWA Sepolia QuickNode URL in
`GIWA_SEPOLIA_RPC_URL`. Set it on the job that runs the collector. A secret on the
Cloudflare monitor cannot configure this process. Keep the token in the service
environment. The transport sends it in the `x-token` header and refuses redirects.

## Hourly items

| Item | Fails when |
|---|---|
| `pending-intents` | a settlement intent has had no terminal event for over 5 minutes |
| `settled-without-order` | a hosted settlement has no seller order |
| `order-settlement-mismatch` | an order disagrees with the journal |
| `unattributed-settlements` | the journal has no corresponding order and the source cannot be identified |
| `pending-bindings` | an unresolved request ID is over five minutes old or the queue is full |
| `full-reconciliation` | the last full reconciliation found an order or source discrepancy |
| `settlement-errors-24h` | any intent ended in `error` in the last 24 h |
| `relayer-budget` | 10% or less of today's (UTC) relayer gas budget is left |
| `ledger-readable` | a ledger or the private checkpoint is unavailable. All eight items above are then sent as failures marked `not measured` |
| `wallet-<role>` | a funded wallet is below `WALLET_MIN_WEI`, or its balance cannot be read |

The first six checks use `scripts/ops/reconcile.ts`. Each run covers the last 24 hours
of orders and terminal events plus every pending intent and unresolved binding.
At startup and every 24 hours a full audit replaces that scan. Its discrepancies
stay visible until the next full audit. The checkpoint contains only aggregates.
To view the latest full audit locally, run the following command.

```sh
sqlite3 -readonly "$METRICS_DB_PATH" 'SELECT at,issues,summary FROM reconciliation'
```

`shops` counts registered, currently listed and listed shops with a matching
payment, split into hosted and external. It excludes internal and reserved QA
shops. A match excludes the shop owner, payee and known internal hosted payees.
`externalMatch` is an inference from a unique registered payee and price at the
time of comparison. A journal has no resource URL. These counts cannot establish
independent customers or prove attribution. See `scripts/ops/README.txt`.

## Daily snapshot

The indexer starts at the block of the Framework's first deployment transaction
(`deployments/giwa-sepolia.framework-chain-journal.json`) and reads up to the `finalized`
head. It reads at most `METRICS_LOG_SPAN` blocks per `eth_getLogs` call. The default is
10,000. Set a lower limit for a plan that requires it. The first run covers every block
since that deployment, plus a receipt and a block for every event found. An interrupted first run resumes at its cursor. Its cursor and decoded events
are stored in `METRICS_DB_PATH`, keyed by `(txHash, logIndex)`. A repeated or interrupted
run never counts an event twice. Use separate files for the seller, facilitator and
collector. Create the private parent directory of `METRICS_DB_PATH` before the first
run. Both modes reject unrelated tables and newer versions before changing the
database. Only a recognized older chain index is rebuilt from the start block.
The full reconciliation checkpoint is retained.

If the finalized head has not reached the end of the measured KST day, the run fails
instead of sending a short snapshot. No daily heartbeat arrives, and the Worker reports
that. Re-running `bun run index.ts daily` later the same morning overwrites the day.

- **Settlement**: a `RedeemedDelegation` with `authority == ROOT_AUTHORITY` and
  `redeemer ==` the settlement signer. Each payment emits its root link next to its leaf,
  so the collector indexes roots only. It indexes every root, whoever redeemed it, and
  stores the redeemer. Only the signer's count as settlements. The payee is the recipient
  of the token `Transfer` out of the payer in the same receipt.
- **Payment not relayed by Mapae** (`payerGasViolations`, target 0): a root redemption
  whose payer is a Mapae payer and whose transaction the settlement signer did not send.
  A Mapae payer is an account with at least one settlement by the end of the window, or
  one deployed by `BOOTSTRAP_ADDRESS`. The signer pays a payment's gas only by sending
  its transaction, so any other sender means the gas came from the payer's side (the
  owner, the agent key, or the account's EntryPoint deposit) or from a facilitator Mapae
  does not run. The chain does not say which, so the figure is an upper bound on "the
  payer paid gas". Revocations are not counted. They go through the EntryPoint and are
  charged to the account's deposit, which the revocation sponsor fills, so a
  `UserOperationEvent` cannot show whose money paid.
- **Revocation**: `DisabledDelegation`. **Onboarding**: `SimpleFactory.Deployed` in a
  transaction sent by `BOOTSTRAP_ADDRESS`.
- **Columns**: an address is `internal` if the deployment artifacts (Framework, and the
  Guardians record's signers and canary account), the D3 session addresses, the arcade's payee and redeemer, the configured wallets,
  `METRICS_INTERNAL_ADDRESSES`, or a seller shop marked `internal` name it. It is `cohort`
  if `METRICS_COHORT_FILE` lists it. The wire field `organic` appears as `other` (unclassified) in reports. A missing cohort file leaves the cohort unknown. If an address is in both
  lists, internal wins. Each figure goes in its payer's column.
- **Days** are KST calendar days. A repeat payer is a payer whose settlements fall on two
  or more distinct KST days.
- **Self-payments** (payer == payTo) are counted only as `selfPayments`.
- `chain.toBlock` and `chain.blockHash` record exactly which chain state the figures
  describe. Token amounts are left out on purpose: MockUSDC can be minted freely.

- **Retention** (`retention.w1`, `retention.w4`) counts from the KST day of a payer's
  first settlement. A payer is retained in week N if it settled on any day in
  [first+7N, first+7N+7). The denominator includes only payers whose week N had fully
  ended by the end of the measured day, so a new payer is never counted as churned.
- **Payee concentration** (`payeeTop1`) is reported as a part and a whole, not as a
  ratio, so 0/0 can be told apart from 0%.

`ledger` holds the facilitator journal's figures for the same KST day, and `week_ledger`
holds the figures for the seven days ending on that day. The success rate is
settled / (settled + error − broadcast_refused − broadcast_lost). Rejected requests and attempts without a confirmed broadcast are excluded. A zero denominator means the rate is unavailable.

## Run

```bash
cp .env.example .env && chmod 600 .env    # fill in; see the comments there
bun run index.ts hourly
bun run index.ts daily
bun test                                  # also part of the root `bun run test:ts`
```

## Scheduling

Use the active service scheduler to run `hourly` every hour and `daily` at
00:30 Asia/Seoul. Confirm the current jobs and their working directory first.
A second collector will duplicate reports. Running either command with the
production ingest URL and token sends data to the Worker and can trigger alerts.

## Local launchd setup on macOS

Use the plists only when the collector itself runs on macOS and has the active
stores mounted. A Mac used to administer a remote service does not need its own
collector. The calendar interval uses the Mac's local time zone. The example
below assumes Asia/Seoul. Replace every placeholder before loading either job.

```bash
REPO=$(pwd); D=~/Library/LaunchAgents
cp apps/metrics-collector/launchd/io.mapae.metrics-*.plist "$D"/
sed -i '' "s|/Users/USER/mapae|$REPO|" "$D"/io.mapae.metrics-*.plist
sed -i '' "s|/Users/USER/.bun/bin/bun|$(command -v bun)|" "$D"/io.mapae.metrics-*.plist
sed -i '' "s|/Users/USER|$HOME|" "$D"/io.mapae.metrics-*.plist
grep -c USER "$D"/io.mapae.metrics-*.plist    # 0 for both
plutil -lint ~/Library/LaunchAgents/io.mapae.metrics-*.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/io.mapae.metrics-hourly.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/io.mapae.metrics-daily.plist
```

The plists hold no secrets. Bun reads `.env` from `WorkingDirectory`.

Run the first `daily` by hand before loading the daily agent, so the two never index
into the same file at once.
