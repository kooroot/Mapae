# Mapae web surfaces

하나의 TanStack Start 코드베이스를 네 개의 공개 표면으로 배포한다.

| 공개 주소 | Cloudflare Worker | 표면 | 역할 |
|---|---|---|---|
| `https://mapae.io` | `mapae` | `landing` | 제품 설명, 기술 근거, Studio 진입 |
| `https://app.mapae.io` | `mapae-app` | `app` | 스폰서드 온보딩(계정 대납 배포)과 위임 발급, permission context 기반 온체인 권한·정산·회수 상태 확인 |
| `https://faucet.mapae.io` | `mapae-faucet` | `faucet` | 테스트넷 토큰 받기 |
| `https://marketplace.mapae.io` | `mapae-marketplace` | `marketplace` | 가게 둘러보기, 지갑 로그인으로 호스팅 가게 열기와 내 서버 연결 |

로컬 개발의 기본값은 `combined`다. `/`에서 랜딩을, `/app`에서 Studio를 함께
확인할 수 있다.

Mapae Arcade는 `/ko/arcade`(한국어), `/arcade`(영어)에서 제공한다.
지갑 연결 → 로그인 메시지 서명 → 내 캐릭터 불러오기/직접 생성 → GIWA 용돈 승인 → 에이전트 외출 순서다.
캐릭터 자동 생성·데모 잔액·코인 충전 기능은 없고, 직접 연습은 생성한 캐릭터로 무료 이용한다.
캐릭터·외형·설정·최고 기록·외출/연습 기록은 지갑 소유자 주소를 기준으로 Cloudflare D1에
저장한다. 두 웹 Worker는 같은 `ARCADE_DB`를 사용한다. 소리·화면 흔들림·현재 선택만
기기별 설정이다. 기존 모바일 기록은 해당 브라우저에서 처음 로그인할 때 합치며,
서버 저장 확인 전에는 원본을 지우지 않는다. 이후 다른 기기에서 같은 지갑으로 로그인하면 이어진다.

`/api/arcade/profile/challenge` → `/login`은 5분짜리 일회용 SIWE 메시지와
현재 EOA 소유자 서명을 검증한다. 7일 세션은 Secure/HttpOnly/SameSite 쿠키로 유지하며
DB에는 토큰 해시만 저장한다. `/profile` GET/PUT은 로그인 지갑과 요청 지갑의 일치를
확인하고, revision 조건부 저장과 3방향 병합으로 동시 편집의 덮어쓰기를 막는다.
화면 복귀·재연결·30초 주기에 새 기록을 확인한다. 실패한 저장은 기기 복구 초안에 보관한다.
같은 항목의 편집 충돌은 사용자에게 알리고, 서버 기록을 선택하기 전 별도 초안을 보존한다.
게임 점수는 개인 기록이며 서버 검증 랭킹이나 결제 증명이 아니다.
로그인 서명은 결제 위임과 별개다. 에이전트 비밀키·위임 서명·가짜 잔액은 프로필에 저장하지 않는다.

최초 DB 설정은 `apps/web`에서 아래 스키마를 적용한 뒤 배포한다. 기존 프로필은 보존한다.

```bash
bunx wrangler d1 execute ARCADE_DB --local --file schema/arcade.sql
# 운영 초기 설정: 두 Worker가 동일한 D1 UUID를 바인딩해야 한다.
bunx wrangler d1 execute ARCADE_DB --env landing --remote --file schema/arcade.sql
```
게임·결제 구현은 `src/arcade/`, 판매 입장권 등록은
`apps/delegated-seller/seed-arcade.ts`에서 관리한다.
아케이드 이미지 에셋은 별도 공개 저장소
[Mapae-arcade-asset](https://github.com/kooroot/Mapae-arcade-asset)에서 관리한다.
웹을 빌드하거나 배포하기 전에 메인 저장소의 상위 디렉터리에서 두 저장소를 나란히
두고 다음 명령으로 복사한다. 에셋 저장소의 `.git`은 웹의 `public/`에 넣지 않는다.

```bash
test -d ../Mapae-arcade-asset/.git || git clone https://github.com/kooroot/Mapae-arcade-asset.git ../Mapae-arcade-asset
git -C ../Mapae-arcade-asset pull --ff-only origin main
(cd ../Mapae-arcade-asset && shasum -a 256 -c SHA256SUMS)
mkdir -p apps/web/public/arcade
rsync -a ../Mapae-arcade-asset/arcade/ apps/web/public/arcade/
test -f apps/web/public/arcade/lobby-scene.webp
```

같은 일을 `bun scripts/sync-arcade-assets.ts` 한 줄로도 할 수 있다. 이 스크립트는 `.claude/worktrees` 아래 연결 워크트리에서도 메인 체크아웃 옆의 에셋 저장소를 찾고, `SHA256SUMS`를 검증한 뒤 `arcade/`만 복사한다.

CI는 `.github/workflows/ci.yml`에 고정한 에셋 커밋을 내려받아 `SHA256SUMS`를
검증하고 이미지 디렉터리만 복사한 뒤 전체 검사를 실행한다. 새 에셋을 적용할 때는
해당 workflow의 에셋 `ref`도 새 커밋으로 갱신한다.

```bash
bun run dev
```

프로덕션 빌드와 배포는 표면을 반드시 명시한다.

```bash
# mapae.io
bun run build:landing
bun run deploy:landing

# app.mapae.io
bun run build:app
bun run deploy:app

# faucet.mapae.io
bun run build:faucet
bun run deploy:faucet

# marketplace.mapae.io
bun run build:marketplace
bun run deploy:marketplace
```

네 빌드 명령은 `VITE_SITE_SURFACE`와 `CLOUDFLARE_ENV`를 같이 고정한다. 따라서
`mapae` Worker의 `/`는 항상 랜딩, `mapae-app` Worker의 `/`는 항상 Studio,
`mapae-faucet` Worker의 `/`는 항상 테스트 토큰 페이지, `mapae-marketplace` Worker의 `/`는
항상 마켓플레이스다.
각 환경의 `routes[].custom_domain`도 `wrangler.jsonc`에 고정되어 있어 배포할 때
Cloudflare가 `mapae.io`, `app.mapae.io`, `faucet.mapae.io`, `marketplace.mapae.io`의 DNS 레코드와
인증서를 관리한다.

faucet은 별도 출처라서 Turnstile 스크립트(`challenges.cloudflare.com`)를 CSP에 여는
문서는 faucet.mapae.io뿐이다(개발 서버는 `/faucet`, `/ko/faucet`). 첫 배포 전에
Cloudflare 대시보드에서 호스트명 `faucet.mapae.io`의 Turnstile 위젯(Managed)을 만들고
`--env faucet`에 비밀 네 개를 넣는다. 하나라도 없으면 `/api/faucet/*`가 모두 503
`faucet_off`로 답하고 페이지는 "지금은 쉬고 있어요"를 보인다.

```bash
cd apps/web
bunx wrangler secret put TURNSTILE_SITE_KEY --env faucet
bunx wrangler secret put TURNSTILE_SECRET_KEY --env faucet
bunx wrangler secret put FAUCET_SERVICE_TOKEN --env faucet   # apps/faucet/.env와 같은 값
bunx wrangler secret put FAUCET_IP_SALT --env faucet         # 32자 이상 무작위
```

키를 쥔 faucet 서비스와 터널 경로 규칙은 `apps/faucet/README.md`를 따른다. 랜딩·아케이드·Studio의
테스트 토큰 링크는 `VITE_FAUCET_URL`(기본 `https://faucet.mapae.io`, 개발 서버는 `/faucet`)을 쓴다.
`workers.dev` 및 버전별 preview URL은 공개하지 않는다.

## marketplace.mapae.io

가게 목록(둘러보기)과 판매자 대시보드(판매하기)를 한 페이지에서 탭으로 전환한다. 가게는 두 종류다 —
가게 서비스가 호스팅하는 가게와, 판매자가 `@mapae/seller`로 직접 운영하는 서버(외부 가게). 개발 서버는
`/marketplace`, `/ko/marketplace`다. faucet과 같은 규칙으로 별도 출처이며, 이 Worker는 `/`, `/ko`,
`/api/marketplace/*`만 답하고 나머지 주소는 `mapae.io`로 보낸다(다른 표면의 `/marketplace`는 이쪽으로 온다).

브라우저는 가게 서비스(`seller.mapae.io`)를 직접 부르지 않는다. 모든 호출은 같은 출처의
`/api/marketplace/*`를 거치므로 CSP `connect-src`는 그대로다.

| 경로 | 인증 | 하는 일 |
|---|---|---|
| `GET /shops`, `GET /shops/:slug` | 없음 | 서비스의 `GET /marketplace/shops`와 가게 매니페스트 `GET /s/:slug`를 읽어 검증한 값만 돌려준다. 30초 edge 캐시, IP당 분당 120회 |
| `POST /challenge`, `/login`, `/logout`, `GET /session` | SIWE | faucet과 같은 `siwe-session`. 쿠키 `__Host-mapae-market-session`(24시간), 이 출처에 묶인다 |
| `GET /mine`, `POST /shops`, `PUT /shops/:slug`, `PUT /shops/:slug/items/:key` | 세션 | 서비스의 `/marketplace/*`로 전달한다. `Authorization: Bearer`는 Worker 비밀, `X-Mapae-Owner`는 세션의 소유자만 쓴다 |
| `PUT /external/:slug` | 세션 | 본문은 `{origin}` 하나. Worker가 그 서버의 `/.well-known/mapae.json`을 읽고(리디렉션 미추종, 5초, 64KiB, `application/json`), `owner`가 세션의 지갑일 때만 걸러 낸 `{name, origin, endpoints}`를 서비스의 `PUT /marketplace/external/:slug`로 보낸다. 응답은 `{shop, imported, skipped}`. 새 가게 등록과 "서버에서 다시 불러오기"가 같은 경로다 |

쓰기는 10분에 소유자당 30회, IP당 60회로 제한한다. 서버 연결은 Worker가 방문자가 적은 주소를 읽는
유일한 요청이라 더 좁다 — 10분에 소유자당 10회, IP당 20회. 서버 주소는 공개 HTTPS 도메인만 받고
(`@mapae/shared/marketplace`의 `parsePublicOrigin`), 매니페스트 거절은 `manifest_unreachable`·
`manifest_invalid`·`facilitator_unsupported`·`owner_missing`·`owner_mismatch`·`no_listable_endpoints`
가운데 하나로 답한다. 서비스의 거절 코드는 정해진 집합만 그대로 전달하고
나머지는 `unavailable`로 답한다. 가격·이름·한도 판정은 서비스가 하고, 폼의 검사는 같은 규칙을 미리
보여 주는 용도다(`src/marketplace/contract.ts`).

배포 전에 비밀 하나를 넣는다. 없거나 32자 미만이면 판매자 경로만 503 `marketplace_off`로 답하고,
둘러보기와 로그인은 그대로 동작한다.

```bash
cd apps/web
bunx wrangler secret put MARKETPLACE_SERVICE_TOKEN --env marketplace   # apps/delegated-seller/.env와 같은 값
```

로컬에서 가게 서비스까지 함께 띄울 때는 `apps/web/.dev.vars`에 `MARKETPLACE_SERVICE_TOKEN`과
`MARKETPLACE_DEV_UPSTREAM=http://127.0.0.1:3001`을 적는다. 이 값은 loopback 개발 서버에서만,
loopback 주소일 때만 쓰이고 배포본은 항상 `https://seller.mapae.io`를 부른다. 다른 표면의 링크는
`VITE_MARKETPLACE_URL`(기본 `https://marketplace.mapae.io`, 개발 서버는 `/marketplace`)을 쓴다.

랜딩의 Studio CTA는 `VITE_APP_URL`, Studio의 Mapae 링크는
`VITE_LANDING_URL`을 사용한다. 기본 프로덕션 값은 각각
`https://app.mapae.io`, `https://mapae.io`다.

랜딩의 아케이드 초대장은 오른쪽 아래에 고정되어 본문 스크롤 중에도 유지된다. 말풍선은
접고 펼칠 수 있으며, 접었을 때도 작은 캐릭터를 눌러 입장할 수 있다. 방문 시 십이지신
하나를 선택하고 같은 탭의 직전 등장과는 겹치지 않는다. 화면을 보는 동안 선택은 유지된다.
캐릭터는 선명한 원본 아트로 표시하고 `prefers-reduced-motion`에서는 인사 움직임을 끈다. 탭 저장소에는 공개
zodiac enum 하나만 기록한다(`landing/arcade-greeter-store.ts`). 저장소가 막혀 있어도
입장 링크는 작동한다. 게임·의복 설명은 아케이드에 두고 랜딩의 제품 본문은 유지한다.

랜딩과 Studio의 기술 문서 링크는 `VITE_DOCS_URL`을 사용한다. 기본 프로덕션
값은 `https://docs.mapae.io`이며, GitHub 원문 URL을 제품 UI에 직접
하드코딩하지 않는다.

스폰서드 온보딩 엔드포인트는 `VITE_BOOTSTRAP_URL`로 지정한다. 프로덕션 값은
`https://facilitator.mapae.io`이고, 변수를 비우면 온보딩 단계가 UI에서 빠진다.
두 안전장치가 빌드에 걸려 있다: `vite.config.ts`가 허용 호스트(프로덕션
엔드포인트 또는 loopback)가 아니면 빌드를 거부하고, CSP `connect-src`에 이
origin이 포함되어야 브라우저가 요청을 내보낸다. 빌드 시점에 번들로 인라인되는
값이므로, env 없이 `deploy:app`을 실행하면 온보딩이 빠진 채 배포된다 — env를
준 빌드 후 `wrangler deploy`를 따로 실행한다.

회수 대납 엔드포인트는 `VITE_REVOCATION_SUBMITTER_PUBLIC_URL`로 지정한다 —
로컬 전용 `VITE_REVOCATION_SUBMITTER_URL`(loopback 강제)과는 별개 변수이고,
같은 이유의 빌드 가드(허용 호스트 핀)와 CSP `connect-src`가 걸려 있다. 변수를
비우면 Studio의 회수 버튼이 "엔드포인트 미설정"으로 비활성화된다.

공개 Studio가 연결하는 submitter는 **스폰서드 모드**의 것이다. 아무 계정이나
받는 일반 목적 릴레이가 아니다: 검증기가 회수 대상 위임의 delegator ==
sender를 강제하므로 자기 권한의 회수만 나를 수 있고, 예치금을 대납하기 전에
계정 자신의 ERC-1271(`isValidSignature`)로 서명을 판정하므로 소유자가 서명하지
않은 요청은 스폰서의 지출 없이 거절된다. 스폰서드 프로파일의 수수료 상한과
일일 예산이 나머지를 묶는다. 온보딩 스폰서와 같은 논리다 — 침해돼도 자기
잔액만큼의 가스가 전부이고, 호출자가 지명할 수 있는 것이 없다.

## 초기 화면 검증

배포 루트는 `src/surfaces/`에서 빌드 시 선택한다. 라우터가 페이지 코드와 CSS를
함께 preload하도록 두고, 루트에 `React.lazy`를 중첩하지 않는다. 전역에는 토큰·기본 UI 폰트만
두고 각 화면이 자신의 CSS와 추가 글꼴을 import한다. 명조는 랜딩·아케이드,
한글 고정폭은 랜딩·아케이드·Studio에서만 선언한다. 한글 폰트는 Fontsource의 `600.css`처럼
`unicode-range`로 나눈 weight entrypoint를 사용한다 (`korean-600.css`는 전체 글꼴).

빌드 후 `bun run preview --port 5202`를 켜고 아래 검사를 실행한다. dev 서버는
JS로 CSS를 주입하므로 초기 SSR 스타일 누락을 검증할 수 없다.

```bash
node scripts/check-loading.mjs http://localhost:5202 faucet
# 다른 빌드는 마지막 인자를 landing, app 또는 marketplace로 바꾼다.
```

브라우저 검증도 캐시를 비우고 JavaScript 요청을 지연한 첫 화면부터 확인한다.
네트워크가 idle이 된 후의 스크린샷만으로 초기 로딩을 판정하지 않는다.

초기 화면 검사는 아케이드의 여섯 경로를 한·영 모두 확인한다. `.sr-only`, 오류 화면 버튼처럼
여러 표면에서 쓰는 스타일은 `tokens.css`에 두어 랜딩을 거치지 않은 직접 진입에서도 유지한다.
게임 엔진은 `PracticeGames.tsx`에서 선택한 게임만 로드하고, 내부 Suspense 경계가 헤더를 유지한다.
랭킹은 기록이 있는 데이터로 배지·50개 목록·페이지 이동까지, NFT는 로그인·빈 명부·탄생 대기·
진행 중 외출·기록·읽기 실패 상태를 모바일에서도 확인한다. 체인 쓰기를 대체한 브라우저 fixture
검증은 실제 결제·발행 검증과 구분한다.
