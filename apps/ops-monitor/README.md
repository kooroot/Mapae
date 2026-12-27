# ops-monitor

The Cloudflare Worker that watches Mapae from outside the backend and talks to the
operator over Telegram. It is the only holder of the bot token.

| Entry | What it does |
|---|---|
| cron `*/5 * * * *` | Runs the public probes (`src/probes.ts`, shared with `scripts/ops/check.ts`) and checks collector heartbeats, then alerts on state transitions |
| `GET /health` | Exposes only whether a scheduled run completed in the last 15 minutes. Returns 503 before the first run, when the clock is stale, or when D1 is unavailable |
| `POST /ingest` | Bearer `INGEST_TOKEN`. The metrics collector's hourly invariants and daily snapshot. A daily one also sends the reports below |
| `POST /telegram` | Bot webhook. `/status`, `/report`, `/help` from `TELEGRAM_CHAT_ID` only |

## Reports

All reports come from `src/report.ts` and are sent as Telegram HTML. Every value in them
is escaped. Each message has a fixed set of rows and shows at most five failure reasons,
so it stays under 4096 characters without being cut.

- **Daily**, on every daily ingest, including a re-run of the same day. It shows the eight
  headline figures for that KST day in three columns (`int`/`coh`/`other`), each with a
  delta against the previous day's snapshot: root settlements, broadcast success
  (confirmed / broadcast, excluding `broadcast_refused` and `broadcast_lost`), non-internal payee addresses, payee top-1 share, paying wallets, repeat
  paying wallets, payments not relayed by Mapae (target 0; defined in
  `apps/metrics-collector/README.md`), and limit rejections. Limit rejections are the
  attempts the facilitator journalled as refused by the delegation's own limits (period
  cap, amount allowance, expiry, revocation; `LIMIT_REJECTIONS` in
  `packages/shared/src/ops-ingest.ts`), at `/verify` or `/settle`. It is a count of
  attempts, so a retried request counts again. If no snapshot exists for the previous day, the report
  says so and shows no deltas. `other` means unclassified wallets. A missing cohort file is shown explicitly. Payee counts do not establish independent merchants.
- **Weekly**, for the latest Monday-to-Sunday week whose Sunday snapshot is stored. It
  normally goes out with the Monday 00:30 run that closes Sunday. It is built from the
  stored Sunday snapshot and compared with the snapshot from seven days earlier. Shares
  and retention are shown as numerator/denominator. W1/W4 retention is retained/eligible
  per column. The week is stored in `weekly_reports`, keyed by its Sunday, only after
  Telegram accepts the message. A failed or late send goes out with the next daily
  ingest, and a re-run never sends it twice.
- **`/report`** sends the daily report for the latest stored snapshot.

## Clock and coverage

This five-minute Worker is the primary monitor. It checks the rendered Arcade,
Landing, Studio, Faucet, Marketplace and Docs pages as well as robots and sitemap
responses on each host. A redirect or a sitemap for a different origin fails the
check. The Marketplace and seller directories are probed separately. An empty
first page or a release fixture on either page fails its check, even if the web
filter hides the seller's error. The independent GitHub schedule can start late. It loads the
published pages in Chromium to verify the Arcade browser-key handoff for both
languages and token tabs. It intercepts every API request, never signs a
message and keeps the disposable key only in the browser context.

The `engagement-cleanup` check reads `https://mapae.io/api/arcade/engagement/health`.
Landing runs retention at 15:17 UTC daily. A missing run, a run older than
26 hours or a batch reading at least 500,000 D1 rows fails this check. The
public response exposes only `ok`. Inspect `arcade_engagement_cleanup` on the
Arcade database for the last successful batch's time and read/write counts.

Only the cron writes `monitor_runs.completed_at`, after processing the results.
`/status` reports that time without refreshing it. A missed interval longer than
15 minutes is reported on the next completed run. For an external check, require
HTTP 200 and `{"ok":true}` from `/health`. Run `schema.sql` before deploying.
No manual probe sends a payment, opens a session or writes to the seller.

## Marketplace briefing

The independent `market-giwa-rpc` probe posts only `{"tool":"network"}` to
`/api/marketplace/data`. It uses the same GIWA reader as the Marketplace and needs
no RPC key in the monitor. It requires Sepolia chain ID 91342, a positive block
height, valid transaction count and gas usage, and a timestamp no more than two
minutes old or one minute ahead. Check the returned block and age in `/status`.
An HTTP error points to the Marketplace read path. It does not establish a
network-wide outage or describe the seller's or facilitator's RPC configuration.

One request to `/api/marketplace/briefing` supplies the core check and the component
checks below. A 200 response can contain partial data. The Worker, `/status` and
`bun scripts/ops/check.ts` use the same assessment.

| Signal | Meaning |
| --- | --- |
| `FAIL market-briefing` | Request failed, body is invalid, the MAPAE observation expired, or neither BTC nor ETH has a valid reference price. |
| `WARN market-briefing/freshness` | A previous five-minute slot is still visible. Scheduled alerts and reports exclude that observation. |
| `WARN market-briefing/coverage` | A major price, its 24h return or the breadth score is missing or invalid. Zero is a valid score. |
| `WARN market-briefing/GIWA` | The GIWA status page is unavailable, stale, or reports a non-operational Testnet. Check `market-giwa-rpc` separately. |
| `WARN market-briefing/GIWA-history` | A GIWA explorer series is missing or inconsistent, or the verified payment counts are invalid. |
| `WARN market-briefing/Hyperliquid` | The perpetual feed is missing, rate limited, stale or incomplete. Check BTC and ETH separately. Zero funding is valid. |
| `WARN market-briefing/sources` | The comparison list is absent or malformed. Each configured spot venue has its own check. |

For a rate limit, the message gives the provider, HTTP 429 and the affected feature.
Check `checked` and `next_at` on `market_brief_venues` before investigating a missed
refresh. The market Worker shares one observation with the radar and scheduled agents.
The minute scheduler checks when the next Hyperliquid subscription is due.
One WebSocket supplies both BTC and ETH every five minutes. An interrupted
or incomplete snapshot can reconnect once after 45 seconds, with a shared
limit of 12 additional attempts per UTC day. A 429 blocks all callers for
the longer of five minutes and the provider's retry delay. Check `retries`
for the extra attempts already spent today. A partial pair keeps its warning
until the monitor observes both contracts in a fresh snapshot.

Both Workers use `packages/shared/src/briefing.ts`. Measure the feed age at the OP
block (21 minutes for BTC and ETH). Measure the age of that observation against
the current clock (15 minutes). Individual price alerts keep their own 15-minute
cutoff. A missing response leaves existing component incidents open. A valid source
list that removes an optional venue closes its warning with a configuration note.

The explorer publishes UTC daily series independently. The first UTC hour allows
for the daily close. If all other observations are valid, yesterday's active
addresses alone may remain pending until 04:00 UTC, the
[Blockscout daily job](https://github.com/blockscout/blockscout-rs/blob/main/stats/config/blockscout_instance/update_groups.json).
The publisher keeps the 13 closed days and rechecks the pending line after five
minutes. An absent or approximate final point contributes no value to a weekly
comparison. A pending close cannot clear a previously open warning. Invalid
counts, dates and payment evidence get no grace period.

## Alerting rules

- Each check has its own row in `alert_state`. All `FAIL` checks and explicit
  incidents such as a reported Testnet outage or invalid counts page immediately
  with hourly reminders. All transitions from one run go out in one message.
- A missing GIWA status feed, unavailable explorer series or delayed OP reference
  appears in the CLI and `/status` immediately after any publication window.
  The first failed observation records `ok=0` and `last_notified=NULL`. Telegram
  waits for another failed observation about ten minutes later, then reminds at
  six-hour intervals. A quick recovery is silent. An announced incident gets one
  `RECOVERED` measured from the first failed observation. Cron jitter allows one
  minute of slack. Delayed prices stay excluded from scheduled alerts and reports.
- Search Worker logs for `probe_state_changed` to compare changed checks with the
  Marketplace RPC result on that tick, including short gaps that clear silently.
  Only scheduled probes contribute these summaries. Upstream response bodies,
  request headers and collector payloads are excluded.
- If Telegram does not accept a message, the transition is not stored, so the next run
  sends it again.
- Collector heartbeats: `collector-heartbeat-hourly` fails after 2 h without an hourly
  ingest, `collector-heartbeat-daily` after 26 h. A kind that has never sent anything
  does not alert. The first ingest turns the check on.
- Hourly items are stored as `hourly:<name>`. Each missing ledger check, ledger
  readability result or facilitator signer balance is a failure until a passing
  observation arrives. The heartbeat still records receipt of the partial report.
  Removing an optional wallet resolves its old alert as "no longer reported".

## `/ingest` contract

The type and parser are `packages/shared/src/ops-ingest.ts`, imported by both this Worker
and `apps/metrics-collector`, which validates every payload with the same parser before
sending. The daily snapshot's shape is `DailySnapshot` in that module.

```jsonc
// hourly — the collector decides pass/fail; the Worker decides when to notify
{"kind": "hourly", "items": [{"name": "pending-intents", "ok": false, "detail": "2 older than 5m"}]}
// daily — one snapshot per day; sending the same day again replaces it
{"kind": "daily", "day": "2026-10-12", "snapshot": { /* a full DailySnapshot for that day */ }}
```

`parseDailySnapshot` checks the whole daily snapshot at ingest. It refuses unknown keys,
negative or fractional counts, and a share whose part exceeds its whole. A snapshot the
reports could not read is rejected right away, rather than surfacing later as a broken
report.

Item names match `^[a-z0-9][a-z0-9-]{0,47}$`. There are at most 64 items. `detail` is
optional, one line, up to 200 characters. It is sent to Telegram as written, so it must
never contain a secret, a URL, or a raw error. Unknown keys are rejected, and the body
can be at most 256 KiB. Times come from the Worker's clock, not from the sender.

## Tests

```bash
cd apps/ops-monitor && bun test     # also part of the root `bun run test:ts`
```

Telegram, the probe targets and D1 are all faked. `src/snapshot-fixture.ts` builds a valid snapshot. D1 runs as `schema.sql` on `bun:sqlite`.

## Deploy runbook

These steps need the operator's approval. Nothing below runs automatically. Every
command runs from `apps/ops-monitor`. The steps keep each secret out of shell arguments
(argv is visible in `ps`). Secrets are read from chmod-600 files or a hidden prompt.

1. **Create the bot.** In Telegram, open @BotFather, send `/newbot`, and copy the token.
   Then load it into this shell without echoing it:

   ```bash
   read -rs TELEGRAM_BOT_TOKEN && export TELEGRAM_BOT_TOKEN
   ```

2. **Find the chat id.** Send any message to the new bot, then:

   ```bash
   printf 'url = "https://api.telegram.org/bot%s/getUpdates"\n' "$TELEGRAM_BOT_TOKEN" \
     | curl -s --config - | jq '.result[].message.chat.id'
   ```

   `printf` is a shell builtin, so the token goes to curl on stdin and never appears in
   a process list.

3. **Generate the two Worker-only secrets** (no trailing newline, because Telegram
   compares the webhook secret byte for byte):

   ```bash
   mkdir -p ~/.mapae && chmod 700 ~/.mapae
   (umask 077; openssl rand -hex 32 | tr -d '\n' > ~/.mapae/ops-ingest-token)
   (umask 077; openssl rand -hex 32 | tr -d '\n' > ~/.mapae/ops-telegram-webhook-secret)
   ```

   The running collector needs the same ingest token. Provision it through the
   existing secret store or a private file with mode `0600`. Keep it out of chat.

4. **Create D1 and apply the schema.**

   ```bash
   bunx wrangler d1 create mapae-ops
   # set the printed database_id in wrangler.jsonc, and decline wrangler's offer to add a binding
   bunx wrangler d1 execute mapae-ops --remote --file schema.sql
   ```

5. **Register the secrets.** `secret put` prompts for each value, or reads it from stdin:

   ```bash
   printf %s "$TELEGRAM_BOT_TOKEN" | bunx wrangler secret put TELEGRAM_BOT_TOKEN
   bunx wrangler secret put TELEGRAM_CHAT_ID            # the id from step 2
   bunx wrangler secret put TELEGRAM_WEBHOOK_SECRET < ~/.mapae/ops-telegram-webhook-secret
   bunx wrangler secret put INGEST_TOKEN < ~/.mapae/ops-ingest-token
   bunx wrangler secret put SELLER_METRICS_TOKEN        # the seller's METRICS_TOKEN
   bunx wrangler secret put FACILITATOR_METRICS_TOKEN   # the facilitator's METRICS_TOKEN
   ```

6. **Deploy.**

   ```bash
   bun run deploy
   ```

   It prints the `https://mapae-ops-monitor.<account>.workers.dev` URL.

7. **Register the webhook.** Telegram calls this URL, and every call carries the secret
   header:

   ```bash
   printf 'url = "https://api.telegram.org/bot%s/setWebhook"\n' "$TELEGRAM_BOT_TOKEN" \
     | curl -s --config - \
       --data-urlencode "url=https://mapae-ops-monitor.<account>.workers.dev/telegram" \
       --data-urlencode "secret_token@$HOME/.mapae/ops-telegram-webhook-secret" \
       --data-urlencode 'allowed_updates=["message"]' \
       --data 'drop_pending_updates=true'
   ```

8. **Verify.** Send `/help` and `/status` to the bot. `bunx wrangler tail` shows the cron
   runs. A failing probe shows up within five minutes.

To run it locally, copy `.dev.vars.example` to `.dev.vars`, then use `bun run dev` and
`curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=*/5+*+*+*+*"`. With real values in
`.dev.vars`, that local run sends real Telegram messages.

If the Worker later moves to `ops.mapae.io`, keep the `global_fetch_strictly_public`
compatibility flag. Without it, a fetch to a Worker on the same zone is routed internally,
so the probes would no longer see what a visitor sees.
