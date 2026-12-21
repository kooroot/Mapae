# Mapae

**English** | [한국어](README.ko.md)

> **Bounded authority for autonomous payments on GIWA.**

Mapae lets an AI agent pay for things on its own, within a limit the user signs once.
The funds stay in the user's smart account, the limit is enforced by contracts on
GIWA, and Mapae pays the gas for account creation, settlement and revocation.

[![Network: GIWA Sepolia](https://img.shields.io/badge/network-GIWA%20Sepolia-111827)](https://docs.giwa.io/giwa-chain/en/get-started/connect-to-giwa)
![x402 v2](https://img.shields.io/badge/x402-v2-635BFF)
![ERC-7710](https://img.shields.io/badge/delegation-ERC--7710-3C3C3D)
![Tests](https://img.shields.io/badge/tests-2983%20TS%20%2B%2079%20Foundry-16A34A)

**Mapae is not a symbol of unlimited authority. It is a proof of where authority
ends.**

## Try it

Everything below runs on GIWA Sepolia with testnet USDC(tUSDC). The wallet and checkout display the on-chain symbol `mUSDC`.

| | |
|---|---|
| [Studio](https://app.mapae.io) | Sign one limit (amount, period, expiry). Mapae deploys your payer account and pays the gas. Open My agents to review spending, limits and activity across grants or start revoking them together. |
| Claude Desktop extension | From Studio, download `mapae.mcpb` and install it. Then ask Claude: *"마패로 아메리카노 사 줘"* (buy me an americano with Mapae). Setup: [MCP guide](docs/mcp-guide.md). |
| [Mapae Arcade](https://mapae.io/arcade) | Mapae's own first shop: games where an agent pays the entry fee within the allowance you signed. |
| [Market](https://marketplace.mapae.io) | Compare products in chat or explore seven official agents and eleven free utilities including the [crypto briefing](https://marketplace.mapae.io/#briefing) with MAPAE Breadth and KRW estimates. In [Tasks](https://marketplace.mapae.io/#tasks), combine purchases under one budget and run once, hourly, daily or weekly. |
| [Tools](https://marketplace.mapae.io/#tools) | Explore 35 tasks for web monitoring, research, documents, developers, GIWA and writing. Combine [templates](https://marketplace.mapae.io/#tools/templates) and manage schedules, reports and sharing in [My agents](https://marketplace.mapae.io/#tools/agents). |
| [Official agents](docs/marketplace-priorities.ko.md) | Find Morning Brief, Whale Watch, Market Radar, GIWA Explorer, Wallet Analyst, Release Watch and Research Agent in the market. Review inputs before starting a run or setting up a schedule. |
| [GIWA Explorer](https://marketplace.mapae.io/#briefing/explorer) | Inspect the weekly share of L1 records, check node releases and notices, or look up a testnet address to compare transfers by period and counterparty. |
| [My dashboard](https://marketplace.mapae.io/#briefing/inbox) | Edit watchlists and alerts, pause or resume agents and read their latest results. See direct and scheduled spending over 30 days. |
| [GIWA Daily](https://marketplace.mapae.io/#briefing/daily) | Compare two weeks of testnet transactions, L1 data records, daily active addresses and x402 payments verified by MAPAE. The chart uses average daily senders for weekly address comparisons. No wallet needed. Type “Daily ETH briefing at 8:30 pm” to fill in delivery settings. Only saving them starts inbox delivery. |
| [Market Radar](https://marketplace.mapae.io/#briefing/radar) | Scan 20 coins for large moves or opposing 1h and 24h returns. Select a bell to review the threshold and the coins it covers before saving a shared alert. Compare 24h spot returns across sources and set alerts for the BTC and ETH perpetual premium and hourly funding. |
| [Watchlist](https://marketplace.mapae.io/#briefing/watch) | Follow up to 8 of 20 coins, set price alerts and receive a daily briefing in your [inbox](https://marketplace.mapae.io/#briefing/inbox). View [GIWA flows](https://marketplace.mapae.io/#briefing/flows) without a wallet. |
| [Seller center](https://marketplace.mapae.io/#sell) | Open a shop, add query fields to an `@mapae/seller` API and check settlement and repeat buyers. Use a passkey to revisit sales and task results. |
| [Developer tools](https://marketplace.mapae.io/#developers) | Test HTTP 402 offers and manifests without signing. Use [Python](https://marketplace.mapae.io/sdk/mapae.py) or [JavaScript](https://marketplace.mapae.io/sdk/mapae.mjs) to check listings and share a checkout link. |
| [Faucet](https://faucet.mapae.io) | Testnet tokens for your payer account. |
| [Facilitator](https://facilitator.mapae.io/supported) | The live x402 facilitator. Open it in a browser for its status page. |
| [Product demo (64 s)](https://youtu.be/oc38PcC62ho) | Grant a limit in Studio, pay from Claude Desktop, and see an over-limit request refused. |

## Why Mapae

The easy way to let an agent pay is to give it a funded wallet key. Then it can
spend the whole balance, and any spending limit is a promise in application code.
Mapae separates the agent that executes a payment from the user who owns the funds.

| | Funded bot wallet | Mapae |
|---|---|---|
| Fund ownership | Agent-controlled EOA | User-owned smart account |
| Agent authority | Entire wallet | Delegated session scope only |
| Spending limits | Application code | Onchain caveats |
| Settlement gas | Payer | Facilitator relayer |
| Account creation gas | User | Onboarding sponsor |
| Revocation | Rotate the wallet key | Disable the delegation |

A permission can combine:

- an ERC-20 spending limit per period, with an optional lifetime total
- an expiry (1 to 90 days in Studio)
- a fixed recipient
- a fixed facilitator (redeemer)
- re-delegation from a manager to child agents under the parent's aggregate limit
- owner revocation at any time

## How it works

```mermaid
flowchart LR
    Owner["Account owner<br/>wallet"] -->|"pre-deployment<br/>signature"| Bootstrap["account-bootstrap<br/>sponsor gas"]
    Bootstrap -->|"CREATE2 deploy"| Account["HybridDeleGator<br/>smart account"]
    Owner -->|"root delegation"| Account
    Account -->|"period / expiry / vendor caveats"| Session["Agent session key"]
    Session -->|"payment-specific ERC-7710 leaf"| Agent["AI agent"]
    Agent -->|"GET resource"| Seller["x402 seller"]
    Seller -->|"402 Payment Required"| Agent
    Agent -->|"Payment-Signature"| Seller
    Seller -->|"verify / settle"| Facilitator["ERC-7710 facilitator"]
    Facilitator -->|"redeemDelegations"| Manager["DelegationManager"]
    Manager -->|"MockUSDC.transfer"| Seller
```

1. **Grant.** The owner signs a root delegation in Studio. The account can be
   deployed after the signature: the sponsor deploys it with CREATE2, and the
   signature verifies through ERC-1271 once it exists. The owner needs no ETH.
2. **Pay.** The agent asks for a resource, receives an x402 `402`, and answers with
   a payment-specific ERC-7710 leaf signed by its session key.
3. **Settle.** The facilitator simulates `redeemDelegations` against live GIWA state,
   then broadcasts it. The caveat enforcers check the limit, the expiry and the
   recipient. A payment over the limit is refused by the enforcer before anything
   is broadcast.
4. **Revoke.** The owner disables the delegation with one signature. Mapae's
   sponsored path funds the EntryPoint deposit at revoke time.

## On GIWA Sepolia

**Usage.** As of 2026-11-26 (block 42,305,592), 6,501 delegated payments have
settled through Mapae: 5,933 from 32 accounts outside the team and 568 from 2 team
accounts. All of them are paid to Mapae's own payee address, which the Arcade and
Mapae's demo shops share. Payers spent 0 gas on all of them.

| Capability | Evidence |
|---|---|
| Delegated payment | Settled gaslessly: [`0xe897…a97d`](https://sepolia-explorer.giwa.io/tx/0xe897fe55048b91c0f6728d0af313e30db2b425af8955ee89f7174a16c6aaa97d), [`0x71d7…6ce4`](https://sepolia-explorer.giwa.io/tx/0x71d7144213a04ae7b463f1c0e2b021c672938f10c7d92d5d4fe367e532f46ce4) |
| Agent payment | One MCP tool call, no human step, payer gas 0: [`0x533c…9964c`](https://sepolia-explorer.giwa.io/tx/0x533c5cb2945b89c7a56abf681ef049124deb4daf141e1a52b280385cefd9964c) |
| Sponsored onboarding | Account deployed from a signature made before it existed: [`0xed21…9902`](https://sepolia-explorer.giwa.io/tx/0xed21ac71881cc587cc742862fea9ce16e5d2a09370a3516118884c66e1599902), account [`0x1528…3301`](https://sepolia-explorer.giwa.io/address/0x15286FE9A48d52504607bEaaa021B29194353301) |
| Direct x402 payment | EIP-3009 baseline: [`0xc9ab…b7a9`](https://sepolia-explorer.giwa.io/tx/0xc9ab58de064e88776cf2681851849cb4d79ad5c443d2675c60cbdd6ffaa3b7a9) |
| Contracts | The 38-unit Delegation Framework Mapae deployed on GIWA Sepolia, MockUSDC and Mapae Guardians: [docs/deployed-contracts.md](docs/deployed-contracts.md) |

MockUSDC is [`0xcfeb…e92`](https://sepolia-explorer.giwa.io/address/0xcfeb694719A09caeb80798e2011298F29CDa4e92);
its onchain symbol is `mUSDC`.

Over-limit and expired payments have no transaction to link. The facilitator
simulates before it broadcasts, so the enforcer's revert arrives at `/verify` and no
failing transaction is sent. The negative-path suite below shows each refusal.

## Quick start

### Prerequisites

- [Bun](https://bun.sh/) 1.4.5
- [Node.js](https://nodejs.org/) 24.24.0 (see `.nvmrc`)
- [Foundry 1.10.1](https://book.getfoundry.sh/getting-started/installation)

### Install and verify

```bash
git clone --recurse-submodules https://github.com/kooroot/Mapae.git
cd Mapae
git clone https://github.com/kooroot/Mapae-arcade-asset.git tmp/arcade-assets
git -C tmp/arcade-assets checkout --detach 17811d4513458c7e86cddbd7f00b0c55289b54fb
bun install --frozen-lockfile
MAPAE_ARCADE_ASSET_DIR="$PWD/tmp/arcade-assets" bun scripts/sync-arcade-assets.ts
bun run check
```

`bun run check` needs no keys; only its dependency-advisory step needs network access. It runs strict TypeScript, the documentation,
logging, storage, dependency-advisory and test-count checks, every TypeScript
suite, the web and docs builds, and the Foundry suite. GitHub Actions runs it on
every pull request and push to `main`.

- Regression suite: **2983 TypeScript tests (1787 core packages and services + 51 MCP + 1110 web + 35 docs)
  + 79 Foundry tests**, checked against the suites by `check:counts`.

For release checks, install Chromium once and run the following from the root.

```bash
(cd apps/web && ./node_modules/.bin/playwright install --only-shell chromium)
bun run check:release
```

This builds and dry-runs all four Workers, checks 20 localized pages, search files,
local D1 cleanup, the browser-key handoff to the faucet and the Docs site.
A manual GitHub CI run also exercises sponsored onboarding and revocation on
local Anvil forks that read state from the public GIWA RPC.

### See the limits refuse a payment

```bash
cd apps/delegation-lab
bun run test:negative
```

This starts a disposable Anvil chain, deploys the pinned 38-unit Framework and
MockUSDC, and runs 24 cases against the enforcer bytecode: the period cap and its
reset, expiry, replay, a wrong redeemer, a swapped recipient, six ways a compromised
facilitator could try to profit, and revocation through both the account and the
EntryPoint. It needs no keys and no network. Each refusal prints the enforcer and
its revert string.

The same 24 cases also run against the contracts deployed on GIWA, on a local fork
of the public RPC. Nothing is broadcast. Fork from a recent block, because GIWA
prunes old state:

```bash
SUITE_TARGET=fork SUITE_FORK_BLOCK=$(( $(cast block-number --rpc-url https://sepolia-rpc.giwa.io) - 300 )) bun run test:negative
```

### Run Studio locally

```bash
cd apps/web
bun run dev
```

Open `/app` to see the permission, its remaining period balance, the settlement
receipts and the revoke button. Studio reads all of this from chain, so it needs
no database. The hosted build is [app.mapae.io](https://app.mapae.io).

### Run the local Framework scenario

```bash
anvil --silent --chain-id 31337 --port 8545
```

In a second terminal:

```bash
cd contracts && forge build
cd ../apps/delegation-lab
bun run test:local
```

It deploys the MetaMask Delegation Framework to the local chain and checks three
1 tUSDC payments under a 3 tUSDC period limit, the refusal of a fourth in the same
period, and the refusal of a recipient outside the fixed-vendor policy.

## Security model

### What a compromised facilitator can do

The facilitator holds the relayer key and is the redeemer every leaf names. The
signature covers the permission, not the execution: `redeemDelegations` takes the
execution calldata from the caller (`DelegationManager.sol:126-133`). So the caveats
on the leaf are what stop a compromised facilitator, and they hold.

| Attempt | Refused by | Enforcer revert |
|---|---|---|
| Pay itself instead of the vendor | `AllowedCalldataEnforcer` | `invalid-calldata` |
| Inflate the amount, even within the period cap | `ERC20TransferAmountEnforcer` | `allowance-exceeded` |
| Turn a one-shot payment into a standing allowance | `ERC20TransferAmountEnforcer` | `invalid-method` |
| Redirect the call to another contract | `ERC20TransferAmountEnforcer` | `invalid-contract` |
| Attach native value to the call | `ValueLteEnforcer` | `value-too-high` |
| Aim the execution at the payer account itself | `ERC20TransferAmountEnforcer` | `invalid-contract` |
| Redeem the same leaf twice | `ERC20TransferAmountEnforcer` | `allowance-exceeded` |

Each row is a case in `negative-path-suite.ts`, with an untampered control that
settles. What remains is liveness: a compromised facilitator can refuse or delay a
payment the payer already authorized. It cannot steal, redirect, or exceed the cap.

The onboarding sponsor and the revocation sponsor are separate services with
separate, small wallets. They hold no delegation authority, so the most an attacker
can waste is their gas budget.

### Payment binding

- The facilitator takes the payer from the root delegation in the signed
  `permissionContext`, and the wire field `payload.delegator` must match it.
- The idempotency key is a domain-separated ABI hash over the network, asset, amount,
  recipient, manager and permission-context hash. Concurrent requests for the same
  payment become one settlement.
- Transaction hashes are stored before sending, so a restart recovers the receipt
  instead of paying twice. A payment whose outcome is not yet known returns
  `SETTLEMENT_UNKNOWN`, never `PAYMENT_REJECTED`.
- Permission contexts and payment signatures are bearer authorizations and are never
  logged.
- The settlement, onboarding, revocation and faucet services bind to loopback; their
  public hostnames are a Cloudflare Tunnel in front of them.

Details: [technical documentation](https://docs.mapae.io) and the
[facilitator README](apps/facilitator-erc7710/README.md).

### Boundaries

- Revocation goes through the EntryPoint, which charges the account's deposit.
  Studio's sponsored path funds that deposit at revoke time; an owner can also fund
  it directly for a path that needs no Mapae service.
  [Revocation runbook](docs/revocation-runbook.md).
- MockUSDC is a testnet rail. A production stablecoin needs its own token-behaviour
  review before it is used.

## Configuration

Addresses and keys are never hardcoded.

```bash
cp apps/delegation-lab/.env.example apps/delegation-lab/.env
```

| Variable | Role |
|---|---|
| `CASE_1_OWNER_ADDRESS` | Owner of the smart account and root delegations |
| `CASE_2_VENDOR_ADDRESS` | Recipient pinned by the vendor policy |
| `FRAMEWORK_ADMIN_ADDRESS` | DelegationManager ownership and pause |
| `DEPLOYER_ADDRESS` | Signer for Framework and owner-account deployment |
| `FACILITATOR_SIGNER_ADDRESS` | Settlement signer, never used for deployment |

Every role is a separate key, and each private key must resolve to its configured
address or the operation stops before broadcast. Funded services refuse to boot if
their key matches another role's address configured on the same host. `.env`, `.secrets`, broadcasts and permission
artifacts are excluded from Git.

## Deployment safety

Deployment commands are previews by default. Framework and owner-account
deployments need `--broadcast` and an approval phrase pinned to the exact
composition. The account-bootstrap service needs `BOOTSTRAP_ENABLED` and its own
approval phrase. Everything reproducible from this repository runs against a
disposable chain or a local fork, and the end-to-end scripts refuse to start unless
every process talks to a loopback node.

## GIWA integration

| | |
|---|---|
| Network | GIWA Sepolia |
| Chain ID | `91342` |
| CAIP-2 | `eip155:91342` |
| RPC | `https://sepolia-rpc.giwa.io` |
| Explorer | `https://sepolia-explorer.giwa.io` |
| EntryPoint | `0x0000000071727De22E5E9d8BAf0edAc6f37da032` |

The default path is permissionless. GIWA [Dojang](https://github.com/giwa-io/dojang)
`Verified Address` attestations can be added later as an optional KYC gate for
verified B2B use. Dojang is not part of the settlement path today.

## Repository

```text
contracts/                  MockUSDC and the pinned Framework deployment (Foundry)
facilitator/                x402-rs EIP-3009 baseline configuration
packages/shared/            chain, token, x402 v2 types, error model
packages/delegation/        caveats, signing, re-delegation, revocation, ERC-7710
packages/seller/            @mapae/seller: Hono paywall middleware and shop manifest
packages/store/             SQLite state: settlement journal, budgets, shops, schedules
packages/arcade/            Arcade game and ranking logic
apps/web/                   landing (mapae.io), Studio (app.mapae.io), marketplace (marketplace.mapae.io)
apps/docs/                  docs.mapae.io
apps/agent-mcp/             MCP server and the Claude Desktop extension (mapae.mcpb)
apps/delegated-agent/       payment agent runtime
apps/delegated-seller/      hosted shops and the marketplace service (seller.mapae.io)
apps/facilitator-erc7710/   delegated settlement (facilitator.mapae.io)
apps/account-bootstrap/     sponsored payer-account deployment
apps/revocation-submitter/  sponsored revocation
apps/faucet/                testnet token faucet (faucet.mapae.io)
apps/arcade-service/        local Arcade lab: agent turns, simulated and fork payments
apps/payment-scheduler/     bounded scheduled payments
apps/ops-monitor/           external health checks and alerts
apps/metrics-collector/     hourly ledger checks and daily onchain metrics
apps/delegation-lab/        scenarios, deployment previews, end-to-end proofs
docs/                       guides, runbooks, deployed-contract reference
```

## Documentation

- [Technical documentation](https://docs.mapae.io)
- [MCP guide](docs/mcp-guide.md): Claude Desktop extension and other MCP clients
- [Seller guide](docs/seller-guide.md): accept Mapae payments with `@mapae/seller`
  (`npm i @mapae/seller`) and list your shop in the marketplace
- [Revocation runbook](docs/revocation-runbook.md)
- [Arcade Guardians release](docs/arcade-guardians-release.md)
- [Scheduled payments](apps/payment-scheduler/README.md)
- [Deployed contracts](docs/deployed-contracts.md)

## License

MIT, see [LICENSE](LICENSE). The submodules under `contracts/lib/` keep their own
licenses.
