<!-- 생성된 파일 — 직접 수정하지 말 것. 정본은 `docs/tech-notes.md`, 재생성은 `bun run gitbook:build`. -->

# 1. 시스템 구성

| 컴포넌트 | 역할 | 런타임 |
|---|---|---|
| `contracts/` | MockUSDC (EIP-3009) | Solidity 0.8.28 / Foundry |
| `facilitator/` | x402 결제 검증·정산 브로드캐스트 | x402-rs (Rust, 컨테이너 운영) |
| `packages/shared` | 체인·토큰·x402 타입·에러 모델 | TypeScript |
| `packages/delegation` | Framework 환경·caveat·서명·재위임·취소·ERC-7710 | Smart Accounts Kit 1.7 |
| `apps/facilitator-erc7710` | ERC-7710 verify/settle 어댑터 | Bun + viem |
| `apps/delegated-agent` | parent 위임에서 결제별 leaf 생성 | Bun |
| `apps/delegated-seller` | ERC-7710 호스티드 상점 — 가게 매니페스트·유료 티켓·주문 장부, 마켓플레이스의 가게 등록·공개 목록(`/marketplace`)과 운영자 CLI | Bun + Hono |
| `apps/agent-mcp` | 결제 루프와 마켓플레이스 상점·상품 조회를 MCP tool로 노출 | Bun + MCP SDK (stdio) |
| `apps/payment-scheduler` | 같은 판매자 리소스를 고정 간격으로 구매 — 슬롯·예산·실행 이력·재시도를 DB에 들고 claim 단위로 결제 | Bun + SQLite (`@mapae/store`) |
| `apps/revocation-submitter` | owner 서명 회수 UserOp 수신 → `handleOps` — 핀(단일 payer·loopback) / 스폰서드(공개, 예치금 대납) 두 모드 | Bun + Hono |
| `apps/account-bootstrap` | 배포 전 서명에서 owner 복원 → payer 계정 CREATE2 대납 배포 | Bun + Hono |
| `apps/faucet` | faucet.mapae.io 뒤의 테스트넷 지급: 지불 계정 tUSDC 목표 잔액 보충, 운영자가 켜면 지갑에 GIWA Sepolia ETH 0.0005 | Bun + Hono + SQLite |
| `apps/delegation-lab` | 배포 preview·negative-path·e2e 수트·fork 오케스트레이션 | Bun |
| `apps/web` | 공개 랜딩 + Studio (스폰서드 온보딩·위임 발급·조회·회수) + 마켓플레이스(marketplace.mapae.io — 웹 AI 에이전트·작업 예약·판매 분석·개발자 도구) | TanStack Start + Cloudflare |

**언어 선택 근거** — 위임 레이어가 ERC-7710/7715 TS SDK인 MetaMask Smart
Accounts Kit(구 Delegation Toolkit)에 의존하고 이는 TypeScript 전용이므로
애플리케이션 계층은 TS다. 온체인 Delegation Framework 컨트랙트는 이 SDK와
별개의 산출물로 GIWA에 배포되어 있다. facilitator는 자체 구현 대신 x402-rs
컨테이너를 **운영**하는 포지션이다.
