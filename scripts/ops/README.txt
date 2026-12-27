Mapae operations tools

Use the authorized management connection to reach the serving environment.
Run store operations inside the active backend environment with the actual
persistent volumes mounted. Confirm the running revision, executable or
image, runtime version, service identity and absolute store paths first.
A checkout on a management computer can have its own stale data. Do not
start another funded facilitator, seller or collector for verification.

Commands below assume the repository root and the frozen lockfile.
Run database checks against an identified store only. Never create a store
or run a seed command to work around a missing production file.

LOCAL MACOS INVENTORY
  python3 scripts/ops/inventory.py
This checks only the Mac executing it. It lists launchd service paths, listeners
(including Faucet on 8084), free space and hashes of configured Bun, Node and
cloudflared binaries. It never invokes a configured binary or prints its
environment or arguments. A live PID must have runningFileConfirmed=true to
associate the hash with a running process. A missing or false value is
inconclusive. Never treat this output as evidence of a remote runtime.
Use the active hosting environment's process or deployment information to
verify the serving runtime and disk space.

PUBLIC CHECK (may run on another existing computer, independently of the server)
  bun scripts/ops/check.ts
The JSON level is OK, WARN or FAIL. A partial briefing emits WARN with the
affected component and reason. A warning alone leaves the command successful.
FAIL takes priority and exits 1. The briefing checks share one HTTP response.
Exit 1 means an unhealthy/missing dependency, incorrect token quote, exposed
profile, a faucet tab turned off (ETH off usually means the faucet wallet fell
below its floor), or local disk below 10%/5 GiB. Local disk means the machine
executing this command. It does not infer the remote server's disk space.
Check public-shops and seller-shops separately. A healthy web directory can
filter a release fixture that is still listed by the seller service.
Optional operator metrics:
  bun scripts/ops/check.ts --metrics-key-file /private/path/metrics.json
The chmod-600 JSON file contains existing seller and facilitator metrics tokens:
  {"seller":"...", "facilitator":"..."}
It checks remaining gas budget above 10% and <20% failed attempts (at least 20
attempts). This incident signal counts rejected requests as failed. The daily
broadcast success rate uses a separate denominator. No notification is sent by this command. An independent
monitor must alert on nonzero exit / missing scheduled heartbeat; a stopped host
cannot report its own death. Test actual notification delivery separately.
The primary monitor is apps/ops-monitor. A Cloudflare Worker runs every five
minutes. It checks rendered pages and origin-specific robots and sitemaps as
well as APIs. Its GET /health fails after 15 minutes without a completed run.
A manual /status cannot keep this clock alive.
The engagement-cleanup probe fails when Landing's last successful daily
retention batch is missing, older than 26 hours or read at least 500,000
rows. Inspect arcade_engagement_cleanup on ARCADE_DB and the Landing cron
logs before intervening. Probing the endpoint never runs retention.

.github/workflows/monitor.yml is an independent check. GitHub schedules it at
:07 and :37 but the actual interval can be several hours. Check the run times
when investigating gaps. Its browser check exercises both Faucet tabs in English
and Korean with all API calls intercepted. This runner measures its own disk.
See apps/ops-monitor/README.md.

BACKEND UPGRADE GIWA QuickNode and order recovery
Follow scripts/ops/upgrade-giwa.ko.md for the active Cloud Run or VM target.
Only for a systemd VM, download the script outside the
serving checkout and never run git pull there while the services are running.
The rollback command changes the source only and keeps the active databases.

ENCRYPTED SQLITE SNAPSHOT
Create a private 32-byte hex key file with openssl rand -hex 32 redirected into a
new chmod-600 file. Keep a second copy of that key OFF the serving host, separate
from backup files. Never paste it into an issue, chat, log or shell argument.
  bun scripts/ops/backup.ts backup /absolute/service.sqlite /backup/new.enc /private/key
  bun scripts/ops/backup.ts drill /backup/new.enc /private/key
VACUUM INTO takes a consistent committed snapshot including WAL. Encryption is
AES-256-GCM with fresh nonces; wrong keys/tampering fail authentication. Output
must not already exist. The drill decrypts into a temporary private directory,
checks SQLite integrity/foreign keys, and removes the temporary plaintext.
The current encryption step buffers the snapshot in memory: do one service at
a time, with free RAM and disk greater than three times that database's size.
Backups on the same disk are NOT disaster recovery. Copy encrypted files to an
existing independent disk/off-device destination and test the copied file.
Do not automatically prune the last verified off-device copy.

RESTORE TO A NEW FILE (does not change the running service)
  bun scripts/ops/backup.ts restore /backup/new.enc /recovery/new.sqlite /private/key
Refuses to overwrite any destination. Stop affected service(s) before replacing
active files manually; keep originals INCLUDING WAL/SHM as evidence. Before a
financial service resumes, reconcile chain receipts, signer nonce and budget
reservations since the snapshot. Old budgets/nonce journals must never simply
be started as if no newer transactions happened. No tool here sends a transaction.

READ-ONLY FINANCIAL RECONCILIATION
  bun scripts/ops/reconcile.ts /absolute/seller.sqlite /absolute/facilitator.sqlite
  # --chain requires server-only GIWA_SEPOLIA_RPC_URL (GIWA Sepolia QuickNode).
  bun scripts/ops/reconcile.ts /absolute/seller.sqlite /absolute/facilitator.sqlite --chain
Optional --profiles /recovery/d1-export.sqlite joins durable cloud admissions.
The cloud file is an isolated SQLite database loaded from a D1 export, never a
Worker's live storage directory. It contains private profile data; chmod 600.
--chain reads the public GIWA RPC for anomalous rows only. It never replays,
refunds, reassigns nonces, clears pending rows, or fabricates a missing ticket.
Investigate missing hosted orders, order mismatches, uncertain sources, pending
intents or bindings older than five minutes, and a full binding queue. A request
binding proves a hosted attempt. An external match needs a unique registered
shop with a matching payee and price, an item predating the attempt, and no
hosted payee overlap. The journal has no resource URL. Review provenance before
taking any repair action. Preserve unresolved IDs until the outcome is known.
A 404, timeout, or empty mempool is NOT proof that a payment failed.

NFT ARCADE SESSION RESTORE / ROLLOUT
Mutable character profile sync and standalone browser checkout are retired.
The current Workers authenticate /api/arcade/profile/session and proxy only NFT
roster, growth and server outings. Old arcade_profiles and arcade_checkouts rows
are historical evidence, never a source of playable characters or NFT growth.
The --profiles reconciliation option above is for those historical exports only.

Before reopening traffic after a D1 restore, clear restored session/challenge
rows so an earlier logout is not undone. Reconcile seller payment journals and
NFT ownership independently of D1. Do not republish old character-sync Workers.

For the NFT-only web cutover, deploy BOTH Workers and refresh old open tabs:
  bun run deploy:landing
  bun run deploy:app
No seller restart, NFT redeployment or database deletion is needed for this web
cleanup. Finish any earlier standalone payment reconciliation before updating;
the removed browser checkout is not a compatibility recovery path. Current NFT
outing retries and transaction recovery remain available. The full first-time
NFT deployment steps are in docs/arcade-guardians-release.md.
