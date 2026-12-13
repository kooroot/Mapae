# Mapae web surfaces

하나의 TanStack Start 코드베이스를 네 개의 공개 표면으로 배포한다.

| 공개 주소 | Cloudflare Worker | 표면 | 역할 |
|---|---|---|---|
| `https://mapae.io` | `mapae` | `landing` | 제품 설명, 기술 근거, Studio 진입 |
| `https://app.mapae.io` | `mapae-app` | `app` | 스폰서드 온보딩(계정 대납 배포)과 위임 발급, permission context 기반 온체인 권한·정산·회수 상태 확인 |
| `https://faucet.mapae.io` | `mapae-faucet` | `faucet` | 테스트넷 토큰 받기 |
| `https://marketplace.mapae.io` | `mapae-marketplace` | `marketplace` | 웹 AI 에이전트, 상품 검색·결제, 호스팅 가게와 판매자 서버 관리 |

로컬 개발의 기본값은 `combined`다. `/`에서 랜딩을, `/app`에서 Studio를 함께
확인할 수 있다.

Mapae Arcade는 `/ko/arcade`(한국어), `/arcade`(영어)에서 제공한다.
수호신 NFT와 외출 기록은 로그인한 지갑의 프로필 API에서 조회한다.
`/api/arcade/profile/challenge`와 `/login`은 SIWE 서명을 검증한다. 7일 세션은
Secure/HttpOnly/SameSite 쿠키에 담고 D1에는 토큰 해시를 보관한다. `/session`,
`/logout`, `/guardians`, `/outings`가 현재 프로필 경로다. 로그인 서명과 결제 위임은 별개다.

네 Worker가 같은 `ARCADE_DB`를 사용한다. Landing과 App에서 아케이드 프로필·랭킹·공유와
참여 이벤트를 처리한다. Faucet은 `/api/faucet/*`과 `/api/arcade/engagement`만,
Marketplace는 `/api/marketplace/*`만 처리한다. 만료 데이터 정리는 Landing에서만
매일 15:17 UTC에 실행한다. 이벤트를 수집할 때는 전체 정리 작업을 실행하지 않는다.
`arcade_engagement_cleanup`에 마지막 정리 시간과 D1 배치의 읽기·쓰기 행 수만 남긴다.
`GET https://mapae.io/api/arcade/engagement/health`는 성공 여부만 반환한다.
아직 실행되지 않았거나 26시간이 지났거나 한 번에 50만 행 이상을 읽으면 503이다.
전체 DB의 시간대별 읽기량은 `bunx wrangler d1 insights mapae-arcade-profiles --env landing --time-period 6h --sort-by reads --limit 100`으로 쿼리별로 확인한다.

비공개 `engagementReport`의 `studio`는 같은 브라우저가 권한 발급을 완료하고,
활동 탭에서 정산 영수증을 처음 확인하고, 회수를 확인한 순서로 집계한다.
활동 탭을 열지 않으면 두 번째 단계에 잡히지 않는다. 여러 권한을 쓴 브라우저도
한 번만 집계하므로 권한별 전환율로 해석하지 않는다. Studio 이벤트에 지갑 주소,
서명, 결제 금액, 거래 해시, 권한 코드를 넣지 않는다.

새 D1은 `apps/web`에서 기본 스키마와 참여 이벤트 스키마를 모두 적용한다.
`wrangler.jsonc`에서 네 환경의 DB UUID가 같은지 확인한 뒤 운영 DB에 한 번만 적용한다.

```bash
bunx wrangler d1 execute ARCADE_DB --local --file schema/arcade.sql
bunx wrangler d1 execute ARCADE_DB --local --file src/arcade/engagement/schema.sql
bunx wrangler d1 execute ARCADE_DB --env landing --remote --file schema/arcade.sql
bunx wrangler d1 execute ARCADE_DB --env landing --remote --file src/arcade/engagement/schema.sql
```

게임·결제 구현은 `src/arcade/`, 판매 입장권 등록은
`apps/delegated-seller/seed-arcade.ts`에서 관리한다.
아케이드 이미지 에셋은 별도 공개 저장소
[Mapae-arcade-asset](https://github.com/kooroot/Mapae-arcade-asset)에서 관리한다.
저장소 루트에서 CI와 같은 에셋 커밋을 준비한다. 새 체크아웃을 기준으로 한다.

```bash
git clone https://github.com/kooroot/Mapae-arcade-asset.git ../Mapae-arcade-asset
git -C ../Mapae-arcade-asset checkout --detach 17811d4513458c7e86cddbd7f00b0c55289b54fb
bun scripts/sync-arcade-assets.ts
cd apps/web
```

CI는 `.github/workflows/ci.yml`에 고정한 에셋 커밋을 내려받아 `SHA256SUMS`를
검증하고 이미지 디렉터리만 복사한 뒤 전체 검사를 실행한다. 새 에셋을 적용할 때는
해당 workflow의 에셋 `ref`도 새 커밋으로 갱신한다.

```bash
bun run dev
```

운영 빌드에는 `.env.example`의 두 공개 후원 주소가 필요하다. Landing과 App은
`VITE_BOOTSTRAP_URL`과 `VITE_REVOCATION_SUBMITTER_PUBLIC_URL`이
`https://facilitator.mapae.io`인지 검사한다. 운영 빌드에는 개인 키나 전용 RPC를 넣지 않는다.
`build:app`만 빌드 마지막에 `dist/client/mapae.mcpb`를 만든다. 과거 빌드가 남긴
`public/mapae.mcpb`가 있다면 생성된 파일을 제거한다. `deploy:*`도 각 빌드를 실행한다.

배포 전에는 이 폴더에서 `./node_modules/.bin/playwright install --only-shell chromium`으로
Chromium을 준비하고 저장소 루트에서 `bun run check:release`를 실행한다. 기존 `dist`를
매번 비운 뒤 각각 빌드한다. 임시 D1에서 정리 전후의 상태를 확인하며 브라우저는 로컬
Worker에만 연결한다. 한·영 화면에서 Faucet의 두 탭과 서명 거절 후 재진입을 확인한다.
지갑 연결 전에는 권한 해석 코드를 내려받지 않는다. 브라우저 키로 다시 연결한 뒤에는
RPC를 차단한 상태에서도 저장해 둔 서명 없는 테스트 권한이 지갑 화면에 표시되는지 확인한다.
테스트용 브라우저 키와 권한은 컨텍스트 종료와 함께 사라진다.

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

AI 마켓, 상점 목록(`#browse`), 판매자 센터(`#sell`)가 같은 카탈로그를 사용한다.
`bun run dev`의 `/marketplace`, `/ko/marketplace`에서 화면을 확인할 수 있다.
실제 Workers AI를 사용하려면 `bun run dev:marketplace`로 시작해서 `/` 또는 `/ko`를 연다.
이 명령은 Cloudflare에 연결해 모델을 호출하므로 개발 중에도 사용량이 발생한다.
로컬 D1에는 `schema/arcade.sql`이 필요하다. API에 게재되는 상품은 테스트 토큰으로
구매하는 호스팅 가게 티켓과 판매자가 `@mapae/seller`로 공개한 고정 GET 경로다.

마켓 Worker는 별도 출처에서 `/`, `/ko`,
`/api/marketplace/*`만 답하고 나머지 주소는 `mapae.io`로 보낸다(다른 표면의 `/marketplace`는 이쪽으로 온다).

`release-check-`로 시작하는 이름은 배포 검증용으로 예약한다. 검증은 로컬 상점에서 진행한다.
운영에서 확인을 마칠 때 공개 목록과 개별 진열 화면에 검증용 상점이 없는지 확인한다.
운영에 남은 검증 상점은 판매자 서버에서 주문 수를 확인하고 `bun marketplace/admin.ts suspend <slug>`로 판매를 중지한다.
기존 주문과 티켓은 삭제하지 않는다.

브라우저는 가게 서비스(`seller.mapae.io`)를 직접 부르지 않는다. 모든 호출은 같은 출처의
`/api/marketplace/*`를 거치므로 CSP `connect-src`는 그대로다.

| 경로 | 인증 | 하는 일 |
|---|---|---|
| `GET /shops`, `GET /shops/:slug` | 없음 | 서비스의 `GET /marketplace/shops`와 가게 매니페스트 `GET /s/:slug`를 읽어 검증한 값만 돌려준다. 30초 edge 캐시, IP당 분당 120회 |
| `POST /agent` | 없음 | Workers AI로 검색·한영 번역·요약. IP당 분당 6회, 전체 UTC 하루 180회 |
| `POST /quote` | 없음 | 판매자의 최신 공개 상품과 퍼실리테이터의 서명 주소를 조회한다. IP당 분당 30회 |
| `POST /purchase` | x402 | 구매 전 402 조회와 결제 제출 양쪽에서 등록 정보와 주소를 대조한다. IP당 분당 30회 |
| `POST /bootstrap` | 서명된 루트 위임 | 새 지불 계정 생성을 위해 고정된 퍼실리테이터로 전달한다. IP당 분당 3회 |
| `POST /challenge`, `/login`, `/logout`, `GET /session` | SIWE | faucet과 같은 `siwe-session`. 쿠키 `__Host-mapae-market-session`(24시간), 이 출처에 묶인다 |
| `GET /mine`, `POST /shops`, `PUT /shops/:slug`, `PUT /shops/:slug/items/:key` | 세션 | 서비스의 `/marketplace/*`로 전달한다. `Authorization: Bearer`는 Worker 비밀, `X-Mapae-Owner`는 세션의 소유자만 쓴다 |
| `PUT /external/:slug` | 세션 | 본문은 `{origin}` 하나. Worker가 그 서버의 `/.well-known/mapae.json`을 읽고(리디렉션 미추종, 5초, 64KiB, `application/json`), `owner`가 세션의 지갑일 때만 걸러 낸 `{name, origin, endpoints}`를 서비스의 `PUT /marketplace/external/:slug`로 보낸다. 응답은 `{shop, imported, skipped}`. 새 가게 등록과 "서버에서 다시 불러오기"가 같은 경로다 |

`wrangler.jsonc`의 `marketplace` 환경만 `AI` 바인딩을 가진다. 입력은 1,800자까지 받는다.
검색에는 바로 앞 검색 질문에서 최대 400자와 공개 상품 요약 최대 24개를 함께 전달한다.
번역·요약을 직접 선택하면 원문만 보낸다. 모델은 결제 요청을 만들거나 서명할 수 없다.
대화와 판매자 응답을 D1에 저장하지 않는다. AI 이용 한도를 넘겨도 카탈로그와 GIWA 조회는 동작한다.

잔여 예산은 이 페이지에서 확인한 결제만 차감한다. 블록체인 권한은 주문마다 별도로 서명하며,
수취인과 누적 금액을 고정하고 5분 뒤 만료된다. 같은 브라우저의 중복 결제를 막기 위해
서명 제출 직전에 공개 주문 참조를 브라우저에 기록한다. 미확정 주문은 재전송하지 않는다.
정산 확인은 같은 거래의 위임 사용 이벤트와 토큰 이체를 모두 대조한다.
브라우저 키로 토큰을 받을 때는 Faucet이 마켓 출처로 돌아와 로그인 서명을 요청한다.

`bun run check:release`는 저장소 루트에서 실행한다. 브라우저 테스트는 모델·체인·결제 경로를 로컬 응답으로 대체한다.
`node scripts/check-marketplace.mjs`는 배포된 정적 화면으로 같은 경로를 확인한다.

판매자 쓰기는 10분에 소유자당 30회, IP당 60회로 제한한다. 서버 연결은 Worker가 방문자가 적은 주소를 읽는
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
