# Mapae

[English](README.md) | **한국어**

> **GIWA 위에서 자율 결제에 한도를 새기는 인프라.**

마패는 AI 에이전트가 사용자가 한 번 서명한 한도 안에서 스스로 결제하게 합니다.
자금은 사용자의 스마트 계정에 그대로 있고, 한도는 GIWA의 컨트랙트가 지키며, 계정
생성·정산·권한 회수의 가스는 마패가 냅니다.

[![Network: GIWA Sepolia](https://img.shields.io/badge/network-GIWA%20Sepolia-111827)](https://docs.giwa.io/giwa-chain/en/get-started/connect-to-giwa)
![x402 v2](https://img.shields.io/badge/x402-v2-635BFF)
![ERC-7710](https://img.shields.io/badge/delegation-ERC--7710-3C3C3D)
![Tests](https://img.shields.io/badge/tests-2957%20TS%20%2B%2079%20Foundry-16A34A)

**마패는 특권의 증표가 아니라 한계의 증표다.**

## 써 보기

아래는 모두 GIWA Sepolia에서 테스트넷 USDC(tUSDC)로 동작합니다. 지갑과 결제 화면에 표시되는 토큰 심볼은 `mUSDC`입니다.

| | |
|---|---|
| [Studio](https://app.mapae.io) | 금액·주기·만료를 정해 한 번 서명합니다. 마패가 지불 계정을 만들고 가스를 냅니다. 내 에이전트에서 여러 권한의 한도와 결제 내역을 보고 한 번에 회수 절차를 시작할 수 있습니다. |
| Claude Desktop 확장 | Studio에서 `mapae.mcpb`를 받아 설치한 뒤 Claude에게 *"마패로 아메리카노 사 줘"*라고 말합니다. 설치: [MCP 가이드](docs/mcp-guide.md) |
| [마패 오락실](https://mapae.io/arcade) | 마패가 운영하는 첫 상점. 서명한 용돈 한도 안에서 에이전트가 입장권을 결제합니다. |
| [마켓](https://marketplace.mapae.io/ko) | 대화로 상품을 비교하거나 마패 상승지수와 원화 기준가를 보여주는 [크립토 브리핑](https://marketplace.mapae.io/ko#briefing)을 비롯한 무료 도구 11종과 공식 에이전트 7종을 이용합니다. [작업 관리](https://marketplace.mapae.io/ko#tasks)에서 여러 상품을 한 예산에 담고, 매시간·매일·매주 또는 지정한 시각에 실행합니다. |
| [도구함](https://marketplace.mapae.io/ko#tools) | 웹 모니터링, 리서치, 문서, 개발자, GIWA, 글쓰기 35종을 제공합니다. [템플릿](https://marketplace.mapae.io/ko#tools/templates)을 조합하고 [내 에이전트](https://marketplace.mapae.io/ko#tools/agents)에서 예약, 기록, 공유를 관리합니다. |
| [공식 에이전트](docs/marketplace-priorities.ko.md) | 모닝 브리핑, 대규모 이체 추적, 마켓 레이더, GIWA 탐색기, 지갑 분석, 릴리스 추적, 출처 비교 리서치를 마켓에서 검색합니다. 설정을 저장하면 내 에이전트에서 실행하거나 예약할 수 있습니다. |
| [GIWA 탐색기](https://marketplace.mapae.io/ko#briefing/explorer) | L1 기록의 주간 비중을 확인하고, GIWA 공지와 정식 노드 버전을 추적합니다. 지정한 주소의 테스트 토큰 입출금과 주요 상대 주소도 확인합니다. |
| [내 대시보드](https://marketplace.mapae.io/ko#briefing/inbox) | 관심 종목과 알림을 수정하고 에이전트를 일시정지하거나 다시 시작합니다. 실행 결과와 최근 30일의 직접·예약 지출을 확인합니다. |
| [오늘의 GIWA](https://marketplace.mapae.io/ko#briefing/daily) | 지갑 없이 GIWA 테스트넷의 전체 트랜잭션, L1 정보 기록, 활성 주소, MAPAE에서 확인한 x402 결제를 14일 차트로 봅니다. 활성 주소는 일평균으로 주간 비교합니다. “매일 오전 8시에 BTC, ETH 브리핑”을 입력하면 시간과 종목이 채워집니다. 직접 저장하면 알림함에 도착합니다. |
| [마켓 레이더](https://marketplace.mapae.io/ko#briefing/radar) | 20개 종목에서 1시간과 24시간 등락 방향이 다르거나 변동폭이 큰 코인을 찾습니다. 종목 옆 종을 누르면 현재 조건과 적용할 관심 코인을 확인한 뒤 알림을 저장할 수 있습니다. 출처별 현물 등락률을 비교하고 BTC·ETH의 현물과 선물 가격 차이 및 시간당 펀딩비에 조건을 걸 수 있습니다. |
| [관심 코인](https://marketplace.mapae.io/ko#briefing/watch) | 20종 중 최대 8개를 고르고 급등락 알림과 매일 브리핑을 [알림함](https://marketplace.mapae.io/ko#briefing/inbox)에서 받습니다. [GIWA 자금 흐름](https://marketplace.mapae.io/ko#briefing/flows)은 지갑 없이 확인할 수 있습니다. |
| [판매자 센터](https://marketplace.mapae.io/ko#sell) | 가게를 열거나 `@mapae/seller` API에 입력 필드를 연결합니다. 패스키로 작업 결과와 판매 통계를 다시 볼 수 있습니다. |
| [개발자 도구](https://marketplace.mapae.io/ko#developers) | 서명 없이 HTTP 402 응답과 매니페스트를 검사합니다. [Python](https://marketplace.mapae.io/sdk/mapae.py)과 [JavaScript](https://marketplace.mapae.io/sdk/mapae.mjs)로 조회하고 구매자에게 결제 링크를 전달합니다. |
| [Faucet](https://faucet.mapae.io) | 지불 계정에 테스트넷 토큰을 받습니다. |
| [퍼실리테이터](https://facilitator.mapae.io/supported) | 운영 중인 x402 퍼실리테이터. 브라우저로 열면 상태 페이지가 나옵니다. |
| [제품 시연 (64초)](https://youtu.be/oc38PcC62ho) | Studio에서 한도를 정하고, Claude Desktop에서 결제하고, 한도를 넘는 요청이 거절되는 과정입니다. |

## 왜 마패인가

에이전트에게 결제를 맡기는 가장 쉬운 방법은 자금이 든 지갑 키를 넘기는 것입니다.
그러면 에이전트가 잔액 전부를 쓸 수 있고, 한도는 애플리케이션 코드 속 약속일 뿐입니다.
마패는 결제를 실행하는 에이전트와 자금을 가진 사용자를 분리합니다.

| | 자금이 든 봇 지갑 | 마패 |
|---|---|---|
| 자금 소유 | 에이전트가 쥔 EOA | 사용자의 스마트 계정 |
| 에이전트 권한 | 지갑 전체 | 위임된 세션 범위만 |
| 지출 한도 | 애플리케이션 코드 | 온체인 caveat |
| 정산 가스 | 지불자 | 퍼실리테이터 릴레이어 |
| 계정 생성 가스 | 사용자 | 온보딩 스폰서 |
| 권한 회수 | 지갑 키 교체 | 위임 비활성화 |

권한에는 다음을 조합할 수 있습니다.

- 주기별 ERC-20 지출 한도, 선택적인 누적 총액 한도
- 만료 시각 (Studio에서 1~90일)
- 고정 수취인
- 고정 퍼실리테이터(redeemer)
- 매니저가 하위 에이전트에게 재위임, 하위 전체 합계는 상위 한도를 넘지 못함
- 소유자가 언제든 회수

## 동작 방식

```mermaid
flowchart LR
    Owner["계정 소유자<br/>지갑"] -->|"배포 전<br/>서명"| Bootstrap["account-bootstrap<br/>스폰서 가스"]
    Bootstrap -->|"CREATE2 배포"| Account["HybridDeleGator<br/>스마트 계정"]
    Owner -->|"루트 위임"| Account
    Account -->|"주기 / 만료 / 수취인 caveat"| Session["에이전트 세션 키"]
    Session -->|"결제별 ERC-7710 leaf"| Agent["AI 에이전트"]
    Agent -->|"GET resource"| Seller["x402 판매자"]
    Seller -->|"402 Payment Required"| Agent
    Agent -->|"Payment-Signature"| Seller
    Seller -->|"verify / settle"| Facilitator["ERC-7710 퍼실리테이터"]
    Facilitator -->|"redeemDelegations"| Manager["DelegationManager"]
    Manager -->|"MockUSDC.transfer"| Seller
```

1. **권한 부여.** 소유자가 Studio에서 루트 위임에 서명합니다. 계정은 서명 뒤에
   만들어져도 됩니다. 스폰서가 CREATE2로 배포하고, 배포 후 서명이 ERC-1271로
   검증됩니다. 소유자는 ETH를 가질 필요가 없습니다.
2. **결제.** 에이전트가 리소스를 요청해 x402 `402`를 받고, 세션 키로 서명한 결제별
   ERC-7710 leaf로 답합니다.
3. **정산.** 퍼실리테이터가 실제 GIWA 상태에서 `redeemDelegations`를 시뮬레이션한 뒤
   전송합니다. caveat 인포서가 한도, 만료, 수취인을 확인합니다. 한도를 넘는 결제는
   전송 전에 인포서가 거절합니다.
4. **회수.** 소유자가 서명 한 번으로 위임을 비활성화합니다. 마패의 스폰서드 경로가
   회수 시점에 EntryPoint 예치금을 채웁니다.

## GIWA Sepolia에서

**사용 현황.** 2026-11-26(블록 42,305,592) 기준 마패로 위임 결제 6,501건이
정산됐습니다. 팀 외부 계정 32개가 5,933건, 팀 계정 2개가 568건입니다. 수취인은 모두
오락실과 자사 데모 상점이 함께 쓰는 마패의 수취 주소이고, 지불자가 낸 가스는 0입니다.

| 기능 | 근거 |
|---|---|
| 위임 결제 | 가스 없이 정산: [`0xe897…a97d`](https://sepolia-explorer.giwa.io/tx/0xe897fe55048b91c0f6728d0af313e30db2b425af8955ee89f7174a16c6aaa97d), [`0x71d7…6ce4`](https://sepolia-explorer.giwa.io/tx/0x71d7144213a04ae7b463f1c0e2b021c672938f10c7d92d5d4fe367e532f46ce4) |
| 에이전트 결제 | MCP 도구 호출 한 번, 사람 개입 없음, 지불자 가스 0: [`0x533c…9964c`](https://sepolia-explorer.giwa.io/tx/0x533c5cb2945b89c7a56abf681ef049124deb4daf141e1a52b280385cefd9964c) |
| 가스 대납 온보딩 | 계정이 생기기 전에 만든 서명으로 배포: [`0xed21…9902`](https://sepolia-explorer.giwa.io/tx/0xed21ac71881cc587cc742862fea9ce16e5d2a09370a3516118884c66e1599902), 계정 [`0x1528…3301`](https://sepolia-explorer.giwa.io/address/0x15286FE9A48d52504607bEaaa021B29194353301) |
| x402 직접 결제 | EIP-3009 기준선: [`0xc9ab…b7a9`](https://sepolia-explorer.giwa.io/tx/0xc9ab58de064e88776cf2681851849cb4d79ad5c443d2675c60cbdd6ffaa3b7a9) |
| 컨트랙트 | Mapae가 GIWA Sepolia에 배포한 위임 프레임워크 38개 유닛, MockUSDC, Mapae Guardians: [docs/deployed-contracts.md](docs/deployed-contracts.md) |

MockUSDC는 [`0xcfeb…e92`](https://sepolia-explorer.giwa.io/address/0xcfeb694719A09caeb80798e2011298F29CDa4e92)이고,
온체인 심볼은 `mUSDC`입니다.

한도 초과와 만료 결제에는 링크할 트랜잭션이 없습니다. 퍼실리테이터가 전송 전에
시뮬레이션하므로 인포서의 revert가 `/verify`에서 돌아오고, 실패할 트랜잭션은 보내지
않습니다. 거절 하나하나는 아래 negative-path 스위트에서 볼 수 있습니다.

## 빠른 시작

### 준비물

- [Bun](https://bun.sh/) 1.4.5
- [Node.js](https://nodejs.org/) 24.24.0 (`.nvmrc` 참고)
- [Foundry 1.10.1](https://book.getfoundry.sh/getting-started/installation)

### 설치와 검증

```bash
git clone --recurse-submodules https://github.com/kooroot/Mapae.git
cd Mapae
git clone https://github.com/kooroot/Mapae-arcade-asset.git tmp/arcade-assets
git -C tmp/arcade-assets checkout --detach 17811d4513458c7e86cddbd7f00b0c55289b54fb
bun install --frozen-lockfile
MAPAE_ARCADE_ASSET_DIR="$PWD/tmp/arcade-assets" bun scripts/sync-arcade-assets.ts
bun run check
```

`bun run check`는 키가 필요 없고, 의존성 권고 검사만 네트워크가 필요합니다. 엄격한 TypeScript 검사, 문서·로깅·저장소·
의존성 권고·테스트 수 검사, 모든 TypeScript 스위트, 웹과 문서 빌드, Foundry 스위트를
실행합니다. GitHub Actions가 모든 PR과 `main` 푸시에서 이를 돌립니다.

- 회귀 검증: **2957 TypeScript tests (핵심 패키지·서비스 1772 + MCP 51 + 웹 1099 + 문서 35)
  + 79 Foundry tests**, `check:counts`가 실제 스위트와 대조합니다.

운영 빌드를 확인할 때는 Chromium을 한 번 설치한 뒤 다음 명령을 실행합니다.

```bash
(cd apps/web && ./node_modules/.bin/playwright install --only-shell chromium)
bun run check:release
```

네 사이트의 빌드와 배포 사전 검사, 한영 20개 페이지, 검색 파일, 로컬 D1 정리,
브라우저 키로 Faucet에 돌아오는 과정과 Docs를 검증합니다. GitHub CI를 수동으로
실행하면 공개 RPC에서 상태를 읽는 로컬 Anvil 포크에서 계정 생성·회수 대납도 검사합니다.

### 한도가 결제를 거절하는 것 보기

```bash
cd apps/delegation-lab
bun run test:negative
```

일회용 Anvil 체인을 띄워 고정된 38개 유닛 프레임워크와 MockUSDC를 배포하고, 인포서
바이트코드에 24개 케이스를 돌립니다. 주기 한도와 재설정, 만료, 재사용, 잘못된
redeemer, 바뀐 수취인, 퍼실리테이터가 이득을 보려는 여섯 가지 시도, 계정과
EntryPoint 양쪽 경로의 회수입니다. 키도 네트워크도 필요 없고, 거절마다 인포서와
revert 문자열을 출력합니다.

같은 24개 케이스를 GIWA에 배포된 컨트랙트에 대해 공개 RPC의 로컬 포크로도 돌립니다.
아무것도 전송하지 않습니다. GIWA는 오래된 상태를 지우므로 최근 블록에서 포크합니다.

```bash
SUITE_TARGET=fork SUITE_FORK_BLOCK=$(( $(cast block-number --rpc-url https://sepolia-rpc.giwa.io) - 300 )) bun run test:negative
```

### Studio 로컬 실행

```bash
cd apps/web
bun run dev
```

`/app`에서 권한, 이번 주기의 남은 한도, 정산 영수증, 회수 버튼을 볼 수 있습니다.
모두 체인에서 바로 읽으므로 데이터베이스가 필요 없습니다. 배포본은
[app.mapae.io](https://app.mapae.io)입니다.

### 로컬 프레임워크 시나리오

```bash
anvil --silent --chain-id 31337 --port 8545
```

다른 터미널에서:

```bash
cd contracts && forge build
cd ../apps/delegation-lab
bun run test:local
```

MetaMask Delegation Framework를 로컬 체인에 배포하고, 3 tUSDC 주기 한도 아래 1 tUSDC
결제 세 번, 같은 주기의 네 번째 결제 거절, 고정 수취인 밖 결제 거절을 확인합니다.

## 보안 모델

### 퍼실리테이터가 탈취되면 할 수 있는 일

퍼실리테이터는 릴레이어 키를 갖고 있고, 모든 leaf가 지정하는 redeemer입니다. 서명
대상은 권한이지 실행이 아닙니다. `redeemDelegations`는 실행 calldata를 호출자에게서
받습니다(`DelegationManager.sol:126-133`). 그래서 탈취된 퍼실리테이터를 막는 것은
leaf의 caveat이고, caveat은 실제로 이를 막아 냅니다.

| 시도 | 거절하는 인포서 | revert |
|---|---|---|
| 판매자 대신 자기에게 지불 | `AllowedCalldataEnforcer` | `invalid-calldata` |
| 주기 한도 안에서 금액 부풀리기 | `ERC20TransferAmountEnforcer` | `allowance-exceeded` |
| 일회 결제를 상시 allowance로 바꾸기 | `ERC20TransferAmountEnforcer` | `invalid-method` |
| 다른 컨트랙트로 호출 돌리기 | `ERC20TransferAmountEnforcer` | `invalid-contract` |
| 호출에 네이티브 값 붙이기 | `ValueLteEnforcer` | `value-too-high` |
| 실행 대상을 지불 계정 자신으로 바꾸기 | `ERC20TransferAmountEnforcer` | `invalid-contract` |
| 같은 leaf 두 번 사용 | `ERC20TransferAmountEnforcer` | `allowance-exceeded` |

각 행은 `negative-path-suite.ts`의 케이스이고, 조작하지 않은 대조군은 정산됩니다.
남는 것은 가용성뿐입니다. 탈취된 퍼실리테이터는 지불자가 이미 승인한 결제를 거부하거나
늦출 수는 있지만, 훔치거나 돌리거나 한도를 넘길 수는 없습니다.

온보딩 스폰서와 회수 스폰서는 각자 작은 지갑을 쓰는 별도 서비스입니다. 위임 권한이
없으므로 공격자가 낭비시킬 수 있는 최대치는 그 가스 예산입니다.

### 결제 바인딩

- 퍼실리테이터는 서명된 `permissionContext`의 루트 위임에서 지불자를 정하고, 전송 필드
  `payload.delegator`는 그와 같아야 합니다.
- 멱등 키는 네트워크, 자산, 금액, 수취인, 매니저, 권한 해시에 대한 도메인 분리 ABI
  해시입니다. 같은 결제의 동시 요청은 정산 하나로 합쳐집니다.
- 트랜잭션 해시는 전송 전에 저장되므로, 재시작해도 영수증을 되찾고 두 번 결제하지
  않습니다. 결과가 아직 확정되지 않은 결제는 `PAYMENT_REJECTED`가 아니라
  `SETTLEMENT_UNKNOWN`을 돌려줍니다.
- 권한 컨텍스트와 결제 서명은 bearer 권한으로 다루고 로그에 남기지 않습니다.
- 정산·온보딩·회수·faucet 서비스는 loopback에만 바인딩하고, 공개 호스트는 그 앞의
  Cloudflare Tunnel입니다.

자세한 내용: [기술 문서](https://docs.mapae.io),
[퍼실리테이터 README](apps/facilitator-erc7710/README.md).

### 경계

- 회수는 EntryPoint를 거치고, EntryPoint는 계정의 예치금을 씁니다. Studio의 스폰서드
  경로는 회수 시점에 예치금을 채웁니다. 소유자가 직접 채워 두면 마패 서비스 없이도
  회수할 수 있습니다. [회수 런북](docs/revocation-runbook.md).
- MockUSDC는 테스트넷 레일입니다. 실제 스테이블코인은 쓰기 전에 토큰 동작을 따로
  검토합니다.

## 설정

주소와 키는 코드에 넣지 않습니다.

```bash
cp apps/delegation-lab/.env.example apps/delegation-lab/.env
```

| 변수 | 역할 |
|---|---|
| `CASE_1_OWNER_ADDRESS` | 스마트 계정과 루트 위임의 소유자 |
| `CASE_2_VENDOR_ADDRESS` | 수취인 정책이 고정하는 수취인 |
| `FRAMEWORK_ADMIN_ADDRESS` | DelegationManager 소유권과 일시 정지 |
| `DEPLOYER_ADDRESS` | 프레임워크와 소유자 계정 배포 서명자 |
| `FACILITATOR_SIGNER_ADDRESS` | 정산 서명자, 배포에는 쓰지 않음 |

역할마다 키가 따로이고, 각 개인 키는 설정된 주소와 일치해야 하며 아니면 전송 전에
멈춥니다. 자금이 든 서비스는 같은 호스트에 설정된 다른 역할의 주소와 키가 겹치면 부팅을 거부합니다. `.env`,
`.secrets`, 브로드캐스트 기록, 권한 파일은 Git에서 제외됩니다.

## 배포 안전장치

배포 명령은 기본이 미리보기입니다. 프레임워크와 소유자 계정 배포에는 `--broadcast`와
배포 구성에 고정된 승인 문구가 함께 필요합니다. account-bootstrap 서비스는
`BOOTSTRAP_ENABLED`와 별도 승인 문구가 필요합니다. 이 저장소에서 재현할 수 있는
모든 것은 일회용 체인이나 로컬 포크에서 돌고, end-to-end 스크립트는 모든 프로세스가
loopback 노드에만 연결될 때만 시작합니다.

## GIWA 연동

| | |
|---|---|
| 네트워크 | GIWA Sepolia |
| Chain ID | `91342` |
| CAIP-2 | `eip155:91342` |
| RPC | `https://sepolia-rpc.giwa.io` |
| Explorer | `https://sepolia-explorer.giwa.io` |
| EntryPoint | `0x0000000071727De22E5E9d8BAf0edAc6f37da032` |

기본 경로는 permissionless입니다. 검증된 B2B 용도에는 나중에 GIWA
[Dojang](https://github.com/giwa-io/dojang) `Verified Address` 증명을 선택적 KYC
게이트로 더할 수 있습니다. 지금 정산 경로에는 Dojang이 들어 있지 않습니다.

## 저장소 구조

```text
contracts/                  MockUSDC와 고정된 프레임워크 배포 (Foundry)
facilitator/                x402-rs EIP-3009 기준선 설정
packages/shared/            체인, 토큰, x402 v2 타입, 에러 모델
packages/delegation/        caveat, 서명, 재위임, 회수, ERC-7710
packages/seller/            @mapae/seller: Hono 결제 미들웨어와 상점 manifest
packages/store/             SQLite 상태: 정산 저널, 예산, 상점, 예약
packages/arcade/            오락실 게임과 랭킹 로직
apps/web/                   랜딩(mapae.io), Studio(app.mapae.io), 마켓플레이스(marketplace.mapae.io)
apps/docs/                  docs.mapae.io
apps/agent-mcp/             MCP 서버와 Claude Desktop 확장(mapae.mcpb)
apps/delegated-agent/       결제 에이전트 런타임
apps/delegated-seller/      호스티드 상점과 마켓플레이스 서비스 (seller.mapae.io)
apps/facilitator-erc7710/   위임 정산 (facilitator.mapae.io)
apps/account-bootstrap/     가스 대납 지불 계정 배포
apps/revocation-submitter/  가스 대납 권한 회수
apps/faucet/                테스트넷 토큰 faucet (faucet.mapae.io)
apps/arcade-service/        로컬 오락실 실험: 에이전트 판단, 시뮬레이션·포크 결제
apps/payment-scheduler/     한도 있는 예약 결제
apps/ops-monitor/           외부 상태 점검과 경보
apps/metrics-collector/     시간별 장부 점검과 일간 온체인 지표
apps/delegation-lab/        시나리오, 배포 미리보기, end-to-end 검증
docs/                       가이드, 런북, 배포 컨트랙트 목록
```

## 문서

- [기술 문서](https://docs.mapae.io)
- [MCP 가이드](docs/mcp-guide.md): Claude Desktop 확장과 다른 MCP 클라이언트
- [셀러 가이드](docs/seller-guide.md): `@mapae/seller`로 마패 결제 받기
  (`npm i @mapae/seller`), 마켓플레이스에 가게 올리기
- [회수 런북](docs/revocation-runbook.md)
- [Arcade Guardians 릴리스](docs/arcade-guardians-release.md)
- [예약 결제](apps/payment-scheduler/README.md)
- [배포 컨트랙트](docs/deployed-contracts.md)

## 라이선스

MIT, [LICENSE](LICENSE) 참고. `contracts/lib/` 아래 서브모듈은 각자의 라이선스를 따릅니다.
