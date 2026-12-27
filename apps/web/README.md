# Mapae web surfaces

하나의 TanStack Start 코드베이스를 네 개의 공개 표면으로 배포한다.

| 공개 주소 | Cloudflare Worker | 표면 | 역할 |
|---|---|---|---|
| `https://mapae.io` | `mapae` | `landing` | 제품 설명, 기술 근거, Studio 진입 |
| `https://app.mapae.io` | `mapae-app` | `app` | 스폰서드 온보딩(계정 대납 배포)과 위임 발급, permission context 기반 온체인 권한·정산·회수 상태 확인 |
| `https://faucet.mapae.io` | `mapae-faucet` | `faucet` | 테스트넷 토큰 받기 |
| `https://marketplace.mapae.io` | `mapae-marketplace` | `marketplace` | 웹 AI 에이전트, 작업 예약, 상점과 판매 통계, 개발자 도구 |

로컬 개발의 기본값은 `combined`다. `/`에서 랜딩을, `/app`에서 Studio를 함께
확인할 수 있다.

Mapae Arcade는 `/ko/arcade`(한국어), `/arcade`(영어)에서 제공한다.
수호신 NFT와 외출 기록은 로그인한 지갑의 프로필 API에서 조회한다.
`/api/arcade/profile/challenge`와 `/login`은 SIWE 서명을 검증한다. 7일 세션은
Secure/HttpOnly/SameSite 쿠키에 담고 D1에는 토큰 해시를 보관한다. `/session`,
`/logout`, `/guardians`, `/outings`가 현재 프로필 경로다. 로그인 서명과 결제 위임은 별개다.

네 Worker가 같은 `ARCADE_DB`를 사용한다. Landing과 App에서 아케이드 프로필·랭킹·공유와
참여 이벤트를 처리한다. Faucet은 `/api/faucet/*`과 `/api/arcade/engagement`만,
Marketplace는 `/api/marketplace/*`만 처리한다. 오락실의 만료 데이터는 마켓 Worker가 공유 DB에서 매일 15:17 UTC에 한 번 정리한다.
랜딩의 상태 API가 같은 DB에서 결과를 확인한다. 이벤트를 수집할 때는 전체 정리 작업을 실행하지 않는다.
`arcade_engagement_cleanup`에 마지막 정리 시간과 D1 배치의 읽기·쓰기 행 수만 남긴다.
`GET https://mapae.io/api/arcade/engagement/health`는 성공 여부만 반환한다.
아직 실행되지 않았거나 26시간이 지났거나 한 번에 50만 행 이상을 읽으면 503이다.
참여 이벤트는 UTC 하루 전체 2,000건, 네트워크 하나(IPv4 주소 또는 IPv6 /64)에서 분당 120건·하루 500건, 새 방문자는 하루 50명까지 받는다.
전체 한도를 다 쓴 날에는 읽기만 하고 거절한다. 이벤트 하나가 11~18행, 새 네트워크의 첫 방문자는 27행을 쓰므로, D1 Free의 하루 10만 행 쓰기를 이벤트가 혼자 쓰지 않게 하는 값이다.
랭킹·공유 카드·수호신 이미지는 가장자리 캐시에 없는 요청에만 한도를 적용한다. 순위와 공유 페이지는 네트워크당 분당 120회·전체 600회,
판매자가 그리는 카드 PNG는 20회·120회, RPC를 읽는 수호신 이미지는 60회·300회다. 네트워크 한도는 429, 전체 한도는 이전 사본이나 503으로 답하며 `Retry-After: 60`을 붙인다.
이 횟수는 D1에 쓰지 않고 `wrangler.jsonc`의 [`ratelimits` 바인딩](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)으로 센다. Cloudflare 지역마다 따로 대략 세므로 정확한 상한이 아니다.
카드 그리기의 실제 상한은 판매자의 10초당 새 카드 20장이다. 바인딩이 없거나 실패하면 요청을 통과시키지 않고 이전 사본이나 503으로 답한다.
바인딩은 환경에 상속되지 않는다. 값을 바꿀 때는 `landing`, `app`, 로컬 개발용 최상위 설정을 함께 고친다. 두 사이트는 같은 `namespace_id`로 횟수를 함께 쓴다.
`faucet`과 `marketplace`는 이 경로에 답하지 않아 바인딩이 없다. 이 두 환경에 `ratelimits`가 없다고 wrangler가 경고해도 그대로 둔다.
판매자가 없다고 답한 카드와 공유 페이지의 404는 가장자리에 30초 보관한다.
전체 DB의 시간대별 읽기량은 `bunx wrangler d1 insights mapae-arcade-profiles --env landing --time-period 6h --sort-by reads --limit 100`으로 쿼리별로 확인한다.

비공개 `engagementReport`의 `studio`는 같은 브라우저가 권한 발급을 완료하고,
활동 탭에서 정산 영수증을 처음 확인하고, 회수를 확인한 순서로 집계한다.
활동 탭을 열지 않으면 두 번째 단계에 잡히지 않는다. 여러 권한을 쓴 브라우저도
한 번만 집계하므로 권한별 전환율로 해석하지 않는다. Studio 이벤트에 지갑 주소,
서명, 결제 금액, 거래 해시, 권한 코드를 넣지 않는다.

새 D1에는 `apps/web`에서 기본 스키마, 참여 이벤트 스키마, 마켓 스키마를 순서대로 적용한다.
`wrangler.jsonc`에서 네 환경의 DB UUID가 같은지 확인한 뒤 운영 DB에 한 번만 적용한다.

```bash
bunx wrangler d1 execute ARCADE_DB --local --file schema/arcade.sql
bunx wrangler d1 execute ARCADE_DB --local --file src/arcade/engagement/schema.sql
bunx wrangler d1 execute ARCADE_DB --local --file schema/market.sql
bunx wrangler d1 execute ARCADE_DB --env landing --remote --file schema/arcade.sql
bunx wrangler d1 execute ARCADE_DB --env landing --remote --file src/arcade/engagement/schema.sql
bunx wrangler d1 execute ARCADE_DB --env marketplace --remote --file schema/market.sql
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

[마켓의 공식 에이전트와 내 대시보드](../../docs/marketplace-priorities.ko.md)는 공개 시세·GIWA 조회와 로그인 후 설정을 분리한다. 예약 결제 승인은 기존 작업 관리 화면에서만 처리한다.

- 마켓의 **공식 에이전트**에서 모닝 브리핑과 마켓 레이더, GIWA 탐색기, 대규모 이체 추적, 지갑 분석, 릴리스 추적, 출처 비교 리서치를 연다. 지갑 도구에서는 마패 오락실의 공개 테스트넷 주소로 예시를 입력할 수 있다. 실행 전에는 주소를 조회하지 않는다.
- `#briefing/explorer`에서 입력한 공개 주소는 지갑 분석과 대규모 이체 추적의 초안으로 넘긴다. 주소를 URL에 넣지 않는다. `#tools/releases/giwa`에서는 GIWA 공식 노드 저장소와 공지 링크를 채운다. 초안은 자동 실행하거나 저장하지 않는다.
- `#briefing/inbox`에서 관심 목록과 구독, 에이전트 일정·리포트, 최근 30일 확정 지출을 관리한다. 화면이 요청할 때만 현재 계정의 지출과 일정 요약을 읽는다. 직접 결제와 예약 결제가 같은 트랜잭션이나 승인 서명을 가리키면 한 번만 센다. 새 Worker를 배포하기 전에 기존 `schema/market.sql`을 적용해 `market_sales_payer`와 `market_steps_paid` 인덱스를 생성한다.

AI 도구함(`#tools`)에서 첫 실행은 `POST /api/marketplace/tools`, 저장·예약·기록·내 비용 분석은 계정을 확인하는 `POST /api/marketplace/agents`를 쓴다.
에이전트 설정과 비교 기준은 `market_tool_agents`, 실행 결과는 `market_tool_runs`에 기존 `MARKET_TASK_KEY`로 암호화한다.
배포 전에 같은 `schema/market.sql`을 적용한다. 키를 변경하면 저장한 작업과 이전 결과를 읽을 수 없게 된다.
매분 만기가 된 행을 색인으로 최대 10건 읽고 기존 `MARKET_JOBS`에 `tools:`와 임의 ID만 전달한다. 결제 권한을 만들거나 사용하지 않는다.
예약 시각은 기기의 시간대를 기본으로 한다. 같은 실행을 동시에 처리할 수 없으며 설정이 바뀌거나 삭제되면 진행 중이던 결과를 발행하지 않는다.
기존 브리핑을 연결한 경우에만 일반 알림을 함께 남긴다. 보고서는 30일간 조회할 수 있고 매시 37분 만료 레코드를 정리한다.
페이지별로 공개 HTTPS와 DNS, 수집 정책을 검사한다. 요청 헤더와 쿠키를 전달하지 않고 리디렉션을 거절한다.
일반 페이지 응답은 768KiB, 마크다운과 JSON 상태 확인 응답은 128KiB까지 읽는다. AI 호출은 마켓 전체의 하루 180회 한도를 함께 사용하고, IP 하나는 그중 60회까지 쓴다. 긴 번역은 조각마다 한 번씩 호출하므로 실행 한 번이 여러 회로 집계된다. 남은 한도가 한 단계에 모자라면 모델을 부르지 않고 멈춘다.
PDF.js, Tesseract와 한영 인식 데이터는 마켓 빌드의 `document-assets/`에서 지연 로드한다. 원본 파일은 브라우저에 남는다.
`bun run check:release`는 격리된 D1에서 채팅 초안, PDF, 사진 인식, CSV, 실제 브라우저 키 로그인, 예약 제어와 템플릿 공유를 검증한다.

크립토 브리핑(`#briefing`)은 공개 `GET /api/marketplace/briefing` 한 번으로 마패 기준가와 상승지수, 기와 상태와 공지, Bitcoin Core와 이더리움 재단의 공식 발표를 읽는다.
마켓 Worker는 고정된 주소로만 요청한다. 질문, 지갑 주소, 쿠키, 판매자 인증 정보를 출처로 보내지 않는다. 한국어 제목 번역은 사용자가 선택한 경우에만 기존 AI 한도를 사용한다.

#### MAPAE 상승지수

로컬과 운영 모두 외부 시세 제공자를 설정하지 않으면 `mapae`를 반환한다. 업비트나 CMC 계정, 지갑, API 키는 필요 없다. 공개 관측은 결제와 분리한다.

- [OP Mainnet](https://docs.optimism.io/op-mainnet/network-information/connecting-to-op)의 [Chainlink USD 피드](https://docs.chain.link/data-feeds/price-feeds/addresses?network=optimism) 20개를 읽기 전용 `eth_call`로 조회한다. 체인 ID, 블록 높이·시각, 시퀀서 복구 1시간 경과, 피드 이름과 단위, 가격과 갱신 시각을 검사한다. 과거 관측은 2초마다 생성되는 블록의 높이를 지정하고 목표 시각과의 차이가 2초 미만인지 확인한다.
- 각 시점과 5분 전, 10분 전의 가격 세 개가 모두 있으면 중앙값을 사용한다. BTC·ETH·SOL·DOGE·BNB·LINK·AVAX·AAVE·UNI는 [20분 주기가 지나면 갱신을 시작한다](https://docs.chain.link/data-feeds/overview). 마패는 블록 반영에 1분을 허용해 최대 21분까지 사용한다. 다른 피드의 상한은 6시간이다. 1시간과 24시간 전에도 같은 방식으로 계산한다. 1시간 등락률은 각 관측 시점에서 갱신 후 1시간 미만인 가격만 쓴다. 관측 누락은 `null`로 표시한다.
- USDT를 제외한 19종 중 BTC와 ETH를 포함한 최소 15종이 있어야 상승지수와 순위를 낸다. 24시간 변동률을 소수 둘째 자리까지 반올림해 보합을 정한다. `round(100 × (상승 수 + 0.5 × 보합 수) / 비교 가능 수)`로 계산한다. 1시간 변동폭은 절댓값, 24시간 상승·하락은 방향별 상위 3종이다. 동률이면 종목 기호순이다.
- BTC·ETH 기간별 비교는 7·30·90일 전 UTC 0시의 가격을 사용한다. 차트는 7일 전을 100으로 놓고 7개 일별 관측과 현재 기준가를 잇는다.
- [유럽중앙은행 기준환율](https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml)을 출처와 발표일, EUR당 원화·달러 단위로 표시한다. [ECB 통계 재사용 정책](https://www.ecb.europa.eu/stats/ecb_statistics/governance_and_quality_framework/html/usage_policy.en.html)을 따른다. 원화 환산가는 마패가 달러 기준가에 EUR당 KRW를 곱하고 EUR당 USD로 나눠 계산한다. 발표일이 7일 이상 지났거나 값이 불완전하면 원화를 비활성화한다.
- 기존 분 단위 작업과 웹 조회가 `market_brief_index`의 수집 권한을 공유한다. 이번 5분 구간의 블록은 [dRPC](https://drpc.org/docs/optimism-api), 과거 비교 블록은 [OnFinality](https://www.onfinality.io/en/networks/optimism)에서 읽는다. 모두 같은 OP 메인넷의 동일한 피드 계약을 조회한다. 전체 요청은 분당 1개 블록으로 제한하며 실패 시 다른 회선으로 재시도하지 않는다. [OP 레지스트리](https://github.com/ethereum-optimism/superchain-registry/blob/main/superchain/configs/mainnet/op.toml)의 Bedrock 시작점에서 블록을 지정하고 시각과 높이가 모두 일치할 때만 반영한다. 매 5분 경계 15초 전을 기준으로 잡고 자정 가격은 직전 블록(23:59:59 UTC)을 사용한다.
- `market_brief_points`는 최근 24시간 20분의 관측값과 오늘·내일의 비교에 필요한 BTC·ETH 일별 표본만 남긴다. 초기화 시 현재가와 해당 시점의 비교 자료를 먼저 수집한다. 다음 한 시간에 필요한 과거 블록도 다른 요청이 없는 분에 하나씩 채운다. 하루가 지나면 보통 5분마다 새 블록 1개와 날마다 추가 일별 표본 3개를 조회한다. 과거 자료가 모두 있는 경우 같은 분의 페이지와 알림은 추가 RPC 호출을 하지 않는다.
- 화면에서는 갱신 실패 시 마지막 정상값을 관측 시각부터 최대 15분간 지연 표시와 함께 제공한다. 지연된 표본은 알림과 정기 리포트에 쓰지 않는다. 알림은 피드 갱신 후 15분 이내의 연속 관측만 사용한다. 환율은 페이지 요청 때 시간 단위로 확인한다.

#### 시장 동향과 거래소 비교

마켓 Worker의 `MARKET_COMPARISON_SOURCES`에 표시·저장 권한을 확인한 출처만 쉼표로 구분해 지정한다. 기본값은 빈 목록이다. 로컬에서는 `apps/web/.dev.vars`에 설정하고 로컬 D1에 `schema/market.sql`을 적용한다.

```dotenv
MARKET_COMPARISON_SOURCES=coinmarketcap,coingecko,bitstamp,binance,kraken,hyperliquid
```

- `coinmarketcap`을 선택하면 Worker 비밀 `CMC_PRO_API_KEY`를 비교에만 사용한다. CoinGecko는 `COINGECKO_PRO_API_KEY`를 사용한다. 두 서비스의 무키 공개 API는 루프백 개발 서버에서만 호출한다. 운영에서 키가 없으면 해당 출처는 집계에서 제외한다. [CoinMarketCap 요금제](https://coinmarketcap.com/api/pricing/)와 [CoinGecko 표시·상업 이용 조건](https://support.coingecko.com/articles/1043089972-what-are-the-differences-between-commercial-and-custom-licenses)을 확인한다. CoinGecko 자료에는 [표시 지침](https://brand.coingecko.com/resources/attribution-guide)에 따른 링크를 제공한다. [Bitstamp의 상업 이용 안내](https://www.bitstamp.net/api/)와 [Kraken API 이용 조건](https://docs-legacy.kraken.com/api/docs/guides/global-intro/) 등 거래소별 권한은 별도로 확인한다.
- MAPAE 기준가 모드의 화면과 채팅에서 `comparison`을 요청한다. 별도로 저장한 시장 조건 알림은 Binance와 Hyperliquid의 설정된 출처만 사용한다. `UPBIT_KRW_DISPLAY=true`이거나 비교 목록 밖의 CMC 키를 기본 시세로 쓰는 경우에는 아래 외부 시세 모드를 사용한다. 마패 상승지수, 관심 코인 가격 알림, 모닝 브리핑과 결제에는 비교 값을 쓰지 않는다.
- [CoinMarketCap](https://coinmarketcap.com/api/documentation/pro-api-reference/cryptocurrency), [CoinGecko](https://docs.coingecko.com/reference/simple-price), [Bitstamp](https://www.bitstamp.net/api/) 현물 USD의 24시간 등락률을 비교한다. 종목별 관측 시각 차이가 5분 이내이고 같은 종목이 두 곳 이상에 있으면 등락률 중앙값을 구한다. 가격 차이는 (최고가 ÷ 최저가 − 1) × 100이다. [Kraken](https://docs.kraken.com/api-reference/market-data/get-ticker-information)의 시가는 UTC 자정 기준이므로 BTC·ETH 현재가 비교에만 쓴다.
- 19종 중 모든 유효한 USD 등락률 출처에서 공통으로 확인한 BTC·ETH 포함 15종 이상이면 24시간 분포와 순위를 중앙값으로 표시한다. 반올림 전 값으로 중앙값을 구한 후 소수 둘째 자리에서 비교한다. 자료가 부족할 때는 마패 기준 분포와 순위임을 표시한다. 1시간 변동폭과 기간별 수익률은 항상 마패 기준이다. 출처별 방향이 다른 종목은 상세 보기에 나열한다. 마패 산출 시각과 현물 자료의 차이가 5분 이내이면 등락 방향이 다른 종목의 두 수치를 나란히 표시한다. 지연된 마패 기준가는 이 비교에서 제외한다.
- [Binance](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints)의 24시간 USDT 현물 통계는 별도 행에 표시한다. [Hyperliquid](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions)는 공개 WebSocket `activeAssetCtx`로 BTC·ETH [시간당 펀딩률](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding), 미결제약정 추정액(수량 × 표시가격, [USDT 기준](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/contract-specifications)), 표시가격과 오라클 가격의 차이를 보여준다. USDT 현물과 무기한 선물은 USD 통계에 넣지 않는다.
- `#briefing/radar`의 **출처별 시세와 24시간 등락률**에서는 달러 등락 방향이 갈린 종목을 먼저 표시한다. 달러 등락률이 한 곳에서만 들어오면 같은 시간대의 Binance USDT와 나란히 표시하되 중앙값과 달러 방향 비교는 생략한다. 요청 한도를 초과한 출처와 기타 조회 실패를 구분한다.
- `#tools/signals`는 BTC·ETH의 무기한 선물 표시가격과 Binance 현물의 차이, 시간당 펀딩비를 확인한다. 가격 차이는 같은 USDT 기준, 관측 간격 5분 이내에만 계산한다. 기본값은 각각 ±0.5%, ±0.01%다. 변화가 있을 때만 알리는 경우 최초 기준 도달, 상태 변화와 복구를 구분한다. 일시적으로 자료가 없으면 기존 기준을 보존한다.
- 공유 D1의 `market_brief_venues`는 출처당 한 행만 사용한다. 현물은 화면과 조건 알림에서 요청할 때 UTC 5분 구간마다 최대 한 번 조회한다. 10분이 지난 종목은 재사용하지 않는다. 실패한 출처는 화면에 표시하고 남은 자료로 다시 계산한다. 원본 응답과 API 키는 클라이언트에 보내지 않는다.
- MAPAE 기준가 모드에서 Hyperliquid를 활성화하면 기존 1분 예약 작업이 다음 수집 시각을 확인한다. 화면·조건 알림·예약 작업이 5분 구간당 한 연결을 공유한다. `wss://api.hyperliquid.xyz/ws`에서 BTC·ETH를 함께 구독하고, 첫 유효 응답을 종목별로 한 건씩 받거나 3.5초가 지나면 닫는다. 구독 자료에는 거래소 시각이 없어 연결 시각을 관측 시각으로 쓴다. 한 종목만 들어오면 해당 종목만 표시하고 빠진 종목의 알림 기준은 보존한다.
- 일시적인 접속 오류나 자료 누락 시 45초 후부터 같은 구간에 한 번만 재연결할 수 있다. 추가 시도는 UTC 하루 12회까지다. 정상 288회와 합쳐 하루 최대 300회다. [요청 제한](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits)으로 HTTP 429를 받으면 최소 5분과 `Retry-After` 중 더 긴 시간만큼 기다린다.

#### 별도 설정한 외부 시세

아래 제공자를 지정하면 해당 제공자의 시세 화면과 알림 규칙을 사용한다. 출처별 등락률은 섞지 않는다.

- [업비트 원화 마켓](https://docs.upbit.com/kr/reference/list-quote-tickers)은 19종의 최근 체결가와 전일 종가 대비 변동률을 보여준다. 매일 한국 시각 오전 9시에 기준을 다시 잡는다. 마지막 체결이 15분을 넘기면 표시하지 않는다. 원화 마켓에 없는 LTC는 글로벌 USD에서만 조회한다.
- [업비트 코인동향](https://www.upbit.com/trends)과 연결된 원화마켓 동향은 마패가 위 현재가 응답으로 직접 집계한다. 최근 15분 동안 체결된 원화마켓 전체에서 당일 체결과 가격, 거래대금이 검증된 종목만 대상으로 삼는다. 상승·보합·하락 종목 수와 등락률 순위는 전일 종가 기준이고 거래대금 순위는 최근 24시간 기준이다. 각 순위는 최대 3종목을 표시한다. 업비트 웹사이트의 순위와 집계 시점이나 대상이 다를 수 있다. 관심 코인과 알림 대상은 기존 19종 그대로다.
- BTC·ETH의 7일·30일·90일 등락률은 현재 체결가를 각 일수 전 [일봉](https://docs.upbit.com/kr/reference/list-candles-days) 종가와 비교한다. 차트는 직전 7개 종가와 현재가를 잇는다. 진행 중인 봉은 제외한다. 누락·중복이 있거나 전일 종가와 현재가 자료가 일치하지 않는 종목은 기간별 수치를 생략한다. 에이전트에서 `업비트 코인동향` 또는 `Upbit trends`를 입력해도 같은 브리핑을 사용하며 AI 호출은 없다.
- [CoinMarketCap](https://coinmarketcap.com/api/documentation/pro-api-reference/cryptocurrency)은 20종의 고정 ID를 한 번에 조회한다. USD 가격과 1시간·24시간 변동률을 사용한다. [공포·탐욕 지수](https://coinmarketcap.com/api/documentation/pro-api-reference/global-metrics/)는 최신 관측과 UTC 자정 기준 7일 이력을 구분한다.
- 글로벌 시세에만 [Chainlink OP Mainnet](https://docs.chain.link/data-feeds/price-feeds/addresses?network=optimism) USD 피드를 대조한다. 공개 OP RPC에서 `eth_call` 한 번으로 블록과 시퀀서, 피드 이름, 소수 자릿수, 가격과 시각을 확인한다. 시퀀서 중단 또는 복구 후 1시간 이내에는 대조하지 않는다. 양쪽 모두 15분 이내, 시각 차이 5분 이내, 가격 차이 1% 이하일 때만 일치로 표시한다. 기준을 넘는 가격 차이가 확인되면 해당 종목의 USD 알림을 보류한다. 대조 자료가 없거나 시간 차이가 크면 유효한 CMC 시세만 사용하고 일치로 표시하지 않는다.
- 기와 상태와 공지는 `status.giwa.io`와 `docs.giwa.io`에서 읽는다. 자금 흐름은 GIWA Sepolia 공식 탐색기의 최근 거래 표본이며 주소별 tUSDC 조회에는 기와 RPC를 사용한다.

로컬과 운영 모두 [업비트 Open API 이용약관](https://upbit.com/open_api_agreement)상 시세 표시·저장·알림 이용 권한을 확인한 뒤 마켓 Worker에 `UPBIT_KRW_DISPLAY=true`를 설정한다. 기본값은 꺼짐이다.
이 모드의 글로벌 시세와 지수는 마켓 Worker 비밀 `CMC_PRO_API_KEY`가 필요하다. 클라이언트에 키를 제공하지 않는다. 키가 없으면 CMC 급등락 알림을 켤 수 없으며, 기존 알림을 끄고 관심 목록을 저장할 수 있다.
브리핑 응답에서 사용할 수 없는 제공자의 필드(`mapae`, `market`, `upbit`)는 생략한다. 설정된 제공자의 일시적인 조회 실패는 `null`로 구분한다. 다른 공식 자료는 계속 표시한다.
마켓을 열어 둔 동안 브리핑, 관심 코인, 채팅의 시세 카드 선택을 공유한다. 채팅에서 지정한 통화와 계정에 저장된 알림 기준이 각각 우선한다. 카드를 눌러도 알림 설정은 저장 버튼을 눌러야 바뀐다.

공유 D1에 `schema/market.sql`을 먼저 적용한다. `market_brief_sources`는 페이지와 예약 작업이 지역에 관계없이 같은 수집 결과와 재시도 횟수를 쓰도록 한다.
외부 시세 조회 주기는 UTC 기준 원화 1분, 달러 5분, 지수 30분, 지수 이력과 BTC·ETH 원화 일봉은 각각 하루다. 일봉은 화면용 브리핑에만 요청하며 알림과 정기 리포트는 요청하지 않는다. 일시적인 실패 시 `Retry-After`를 지키고 다음 조회 요청에서 한 작업만 재시도한다.
하루 추가 요청은 달러와 지수 각 2회, 지수 이력·BTC 일봉·ETH 일봉 각 12회까지다. 이력과 일봉은 1분부터 대기 시간을 두 배씩 늘려 최대 4시간을 기다린다. 이 기능의 CMC 호출은 31일 동안 정상 시 최대 10,447회, 재시도 포함 최대 10,943회다.

#### 마켓 레이더

시장 동향의 **전 종목 비교** 또는 채팅의 “마켓 레이더”로 `#briefing/radar`를 연다. 지원하는 20종의 티커·한글명·영문명을 기기에서 검색한다. 브리핑과 같은 MAPAE 기준가를 사용하고 선물이나 다른 현물 가격을 합산하지 않는다. 원화는 표시 통화다. 시세가 갱신되지 않으면 마지막 관측 시각을 알리고, 환율이 없으면 달러로 표시한다. 서버에서 기준가를 제공하지 않는 경우와 일시적인 수집 실패를 구별한다.

- 기간을 고르면 해당 달러 등락률의 절댓값이 큰 순서로 정렬한다. 같은 값은 티커순이다. 상승·하락과 최소 변동폭은 선택한 기간에 적용된다. 엇갈림은 1시간과 24시간 값이 모두 있고 부호가 반대인 종목이다. 0.00%나 자료 없음은 엇갈림에 포함하지 않는다.
- 시세가 없는 종목도 전체 목록에서 찾을 수 있다. 일부 자료만 있어도 개별 수치를 보여 준다. 종목명을 누르면 해당 Chainlink 피드 주소가 열린다. USDT도 검색할 수 있으나 상승지수와 시장 동향 순위에서는 제외한다.
- 종을 누르면 종목과 기간, 변동폭이 채워진다. 0.1~100% 사이에서 0.1% 단위로 변경할 수 있다. 로그인 후 최종 저장해야 변경된다. 관심 코인은 최대 8개이며 공통 규칙 하나를 쓴다. 활성 규칙이 다르면 종목만 추가할지 조건도 바꿀지 선택한다. 기존 목록의 시세 기준이 다르면 관심 코인 설정으로 안내한다.
- `market_radar_view`는 지연 표시 없이 등락률이 하나 이상 있는 화면을 열 때, `market_radar_review`는 입력이 유효한 상태에서 검토를 요청할 때, `market_radar_saved`는 서버가 알림 저장을 확인한 뒤 보낸다. 기존 마켓 통계의 수집 제외 조건을 따른다. 종목, 방향, 가격, 검색어와 알림 조건은 집계 대상에서 제외한다.

#### 알림과 일일 브리핑

개인 기능은 기존 `MARKET_TASK_KEY`를 유지한다.
`market_brief_profiles`에 암호화한 설정과 기기 구독 정보를 저장하고, 코인과 기준값은 임의 프로필 ID로 `market_brief_rules`에 색인한다.
`market_brief_baseline`은 출처와 종목별로 마지막 비교 기준을 관리한다. 응답에서 빠진 가격은 알림을 만들지 않으며, 다음 유효한 관측과 비교할 때만 30분 이내의 기준값을 쓴다. `market_brief_messages`에는 원문 출처와 당시 공개 수치가 담긴 개인 알림을 30일 보관한다.
설정 전체 삭제 시 프로필에 연결된 규칙과 알림도 삭제한다. `market_brief_vapid`의 발송 키는 첫 푸시 등록 시 생성하고 암호화해 보관한다.

기존 마켓 분당 cron이 수신 시각과 푸시 대기를 확인하고, 급등락 규칙이 있으면 5분마다 시세를 한 번 조회한다.
`MARKET_JOBS`가 결제 작업과 구분된 `brief:` 메시지로 개인 리포트 생성과 기기 푸시를 처리한다. 이 작업에는 결제 권한이나 AI 호출이 없다.
마패 기준가(`MAPAE-`), 업비트 원화 전일 대비(`KRW-`), CMC 달러 변동률은 서로 다른 종목 키로 비교한다. 첫 관측, 기준일 변경, 출처 변경, 30분 넘는 관측 공백 뒤에는 다음 가격부터 비교한다. 설정한 경계에 닿거나 넘어갈 때 한 번 알린다.
브리핑은 지정한 시간대의 날짜별로 한 번만 발행한다. 모든 출처에 장애가 있으면 다음 분에 재시도한다.
사용자가 직접 푸시를 켜면 `/briefing/push.js`를 `/briefing/` 범위에 등록한다. 브라우저 요청을 가로채지 않는다.
브라우저를 교체하거나 푸시를 끄면 예전 기기에는 새 알림을 보내지 않는다. 발송이 실패해도 알림함은 읽을 수 있다.

AI 마켓, 상점 목록(`#browse`), 작업 관리(`#tasks`), 판매자 센터(`#sell`)와 개발자 도구(`#developers`)가 같은 카탈로그를 사용한다.
`bun run dev`의 `/marketplace`, `/ko/marketplace`에서 화면을 확인할 수 있다.
실제 Workers AI를 사용하려면 `bun run dev:marketplace`로 시작해서 `/` 또는 `/ko`를 연다.
이 명령은 Cloudflare에 연결해 모델을 호출하므로 개발 중에도 사용량이 발생한다.
로컬 D1에는 `schema/arcade.sql`과 `schema/market.sql`이 필요하다. API에 게재되는 상품은 테스트 토큰으로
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
| `GET /briefing` | 없음 | 기준가·상승지수·GIWA 상태와 공지·공식 블록체인 소식 |
| `GET /activity` | 없음 | GIWA 탐색기의 최신 거래 최대 50건 중 성공한 테스트 ETH 전송을 집계하고 1분간 캐시 |
| `POST /watch` | 지갑 또는 패스키 | 관심 코인·알림 설정, 푸시 등록 및 해제, 알림함 조회·읽음·전체 삭제 |
| `POST /agent` | 없음 | Workers AI로 검색·번역·요약·할 일·이메일 초안·정보 추출. IP당 분당 6회 실행·하루 60회 호출, 예약 에이전트와 작업 후처리는 각각 소유자당 같은 한도, 전체 UTC 하루 180회 호출 |
| `GET /health` | 없음 | 마지막 예약 점검이 5분 이내에 성공했으면 `{"ok":true}`와 200, 그 외에는 503을 반환한다 |
| `POST /data` | 없음 | GIWA 블록·가스·계정·거래·최근 1만 블록 입출금 조회. IP당 분당 12회 |
| `POST /diagnose` | 없음 | 판매자의 서명 없는 402 응답과 최신 상품·네트워크·중계 서명자를 대조한다. IP당 분당 30회 |
| `POST /quote` | 없음 | 판매자의 최신 공개 상품과 퍼실리테이터의 서명 주소를 조회한다. IP당 분당 30회 |
| `POST /purchase` | x402 | 구매 전 402 조회와 결제 제출 양쪽에서 등록 정보와 주소를 대조한다. IP당 분당 30회 |
| `POST /confirm` | 없음 | 거래 해시로 정산 근거를 다시 읽는다. 응답으로 결제 기록을 노출하지 않는다 |
| `GET /account`, `POST /passkey` | 작업별 | 패스키 등록과 전체 삭제는 지갑 인증이 필요하다. 등록한 패스키로 내역을 읽고 작업을 중지할 수 있다 |
| `POST /tasks` | 세션 | 생성·재개와 취소된 작업의 체인 권한 회수는 지갑 로그인 전용이다. 소유자가 조회·일시정지·취소·전체 취소를 할 수 있다 |
| `POST /orders` | 세션 | 구매자 본인의 목록과 해시 조회, 결과 확인, 기존 티켓 복구, 재전달 요청, 수령 확인 |
| `POST /report`, `PUT /report` | 세션 | 소유 가게의 통계와 주문별 검수 상태 조회. 지갑 인증을 거쳐 외부 상품의 입력값과 결과 조건을 저장한다 |
| `POST /redeliver` | 지갑 세션 | 원래 판매처가 요청된 주문의 결과를 다시 제공한다. 주문 API와 합산해 소유자당 분당 25회 |
| `POST /bootstrap` | 서명된 루트 위임 | 새 지불 계정 생성을 위해 고정된 퍼실리테이터로 전달한다. IP당 분당 3회 |
| `POST /challenge`, `/login`, `/logout`, `GET /session` | SIWE | faucet과 같은 `siwe-session`. 쿠키 `__Host-mapae-market-session`(24시간), 이 출처에 묶인다 |
| `GET /mine`, `POST /shops`, `PUT /shops/:slug`, `PUT /shops/:slug/items/:key` | 세션 | 서비스의 `/marketplace/*`로 전달한다. `Authorization: Bearer`는 Worker 비밀, `X-Mapae-Owner`는 세션의 소유자만 쓴다 |
| `PUT /external/:slug` | 세션 | 본문은 `{origin}` 하나. Worker가 그 서버의 `/.well-known/mapae.json`을 읽고(리디렉션 미추종, 5초, 64KiB, `application/json`), `owner`가 세션의 지갑일 때만 걸러 낸 `{name, origin, endpoints}`를 서비스의 `PUT /marketplace/external/:slug`로 보낸다. 응답은 `{shop, imported, skipped}`. 새 가게 등록과 "서버에서 다시 불러오기"가 같은 경로다 |

`wrangler.jsonc`의 `marketplace` 환경만 `AI` 바인딩을 가진다. 입력은 1,800자까지 받는다.
검색에는 바로 앞 검색 질문에서 최대 400자와 공개 상품 요약 최대 24개를 함께 전달한다.
글쓰기 도구를 직접 선택하면 원문만 보낸다. 모델은 결제 요청을 만들거나 서명할 수 없다.
대화는 D1에 저장하지 않는다. 즉시 구매와 예약 주문의 결과는 암호화해서 보관한다. AI 이용 한도를 넘겨도 카탈로그와 GIWA 조회는 동작한다.

개별 즉시 구매의 방문 예산은 이 페이지에서 확인한 결제만 차감한다. 블록체인 권한은 주문마다 별도로 서명하며,
수취인과 누적 금액을 고정하고 5분 뒤 만료된다. 같은 브라우저의 중복 결제를 막기 위해
서명 제출 직전에 공개 주문 참조를 브라우저에 기록한다. 미확정 주문은 재전송하지 않는다.
정산 확인은 같은 트랜잭션의 위임 사용 이벤트와 토큰 이체를 모두 대조한다.
동일한 일회용 위임으로 웹에서 다시 제출하면 판매자 호출 전에 HTTP 409를 돌려준다.
x402 서명 및 퍼실리테이터 결제 경로는 그대로 사용한다.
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

판매자 서비스와 통신할 때는 `MARKETPLACE_SERVICE_TOKEN`이 필요하다. 없거나 32자 미만이면 판매자 경로만 503 `marketplace_off`로 답하고,
둘러보기와 로그인은 그대로 동작한다.

```bash
cd apps/web
bunx wrangler secret put MARKETPLACE_SERVICE_TOKEN --env marketplace   # apps/delegated-seller/.env와 같은 값
```

#### GIWA 연결

네 웹 Worker(`landing`, `app`, `faucet`, `marketplace`)에 각각 `GIWA_SEPOLIA_RPC_URL` 비밀값을 설정한다. GIWA Sepolia QuickNode의 토큰 포함 HTTPS 주소를 사용한다. 서버가 토큰을 `x-token` 헤더로 옮기며 다른 호스트로의 리디렉션을 따르지 않는다. 설정이 없거나 잘못되면 체인 요청을 중단한다. `VITE_RPC_URL`은 빌드 단계에서 거부한다. 로컬 테스트에는 `.dev.vars`에 루프백 노드를 지정할 수 있다.

- 브라우저의 viem과 wagmi는 같은 출처의 `POST /api/giwa`만 호출한다. 요청당 한 건, 본문 64 KiB, 로그 1만 블록까지다. 네 사이트가 Cloudflare 위치별 한도(네트워크당 분당 120회, 전체 600회)를 공유한다. 제공자 계정의 전역 사용량 한도는 별도다.
- 지갑 서명은 기기에서 한다. 브라우저 키로 서명한 수호신 발행·성장·공개 복구 트랜잭션만 체인·계약·로그인 소유자를 대조한 후 전달한다. x402 결제는 기존 정산 경로를 따른다. 외부 지갑의 네트워크 설정과 내려받은 개인 MCP 클라이언트에는 운영 키를 제공하지 않는다.
- 서버의 데이터 도구, 지급 계정·주문 검증, 예약 결제, 고래 추적과 수호신 이미지 조회도 같은 비밀값을 쓴다. 마켓 상태는 `POST /api/marketplace/data`에서 `{"tool":"network"}`로 점검한다. GIWA 상태 페이지, 탐색기 통계, OP 메인넷의 Chainlink 기준가는 독립된 출처다.
- 배포 시 기존 `MARKET_TASK_KEY`와 서비스 토큰을 유지한다. Worker 버전과 비밀값을 함께 배포할 때는 `wrangler deploy --env <환경> --secrets-file /dev/stdin`에 GIWA 변수 한 개만 담은 비밀 JSON을 파이프로 전달한다. 실제 키를 명령행, 저장소, 빌드 파일, 로그에 기록하지 않는다.

#### 주문 검증과 결과 복구

- 구매자는 **더보기 → 내 주문**, 결제 영수증 또는 **작업 관리 → 실행 내역**에서 확인한다. 목록은 12건씩 표시한다. 판매자가 응답한 트랜잭션이 아직 미확정이면 **정산 다시 확인**으로 본인의 즉시 구매를 한 번에 최대 3건 대조한다. 브라우저에 남은 정보가 없어도 사용할 수 있다. 트랜잭션 해시로 찾을 때는 세션에서 파생한 지급 계정과 이전 주문이 모두 일치해야 한다. 같은 금액이나 시각으로 주문을 연결하지 않는다.
- Worker는 GIWA Sepolia 체인 ID, 안전 블록 높이, 원래 블록 해시, 영수증과 로그의 소속, 위임 관리자와 일회용 위임, mUSDC 지급자·수취인·수량을 대조한다. 결과를 열 때나 상태를 변경할 때마다 다시 확인한다. 조회 장애나 불일치, 복수 이체가 있으면 결과 본문과 변경 동작을 보류한다.
- `market_sales`와 `market_deliveries`를 같은 배치에서 한 번만 만든다. 상품과 판매 경로, 결과 조건, 첫 HTTP 응답 시각과 상태, 수령 시각을 구분한다. 즉시 구매 본문과 재전달본은 지급 계정·위임·용도에, 기존 예약 결과는 소유자·작업·단계에 묶어 암호화한다. `market_delivery_events`에는 처리 순서와 시각, 검수 사유만 남긴다.
- 보관 한도는 UTF-8 원문 64 KiB, 결제 직후 미리보기는 16 KiB다. 잘린 응답이나 서명 노출 위험이 있는 응답은 원문으로 제공하지 않는다. 주문 당시 필수 필드와 선택한 기준 시각을 적용한다. 내용의 정확성은 구매자가 직접 확인한다.
- 호스팅 티켓은 판매자 서비스 `POST /marketplace/ticket`에서 이미 발급된 한 건만 조회한다. 외부 API는 동일한 판매처와 수취인이 지갑으로 인증한 뒤 기존 결과를 제출한다. 두 경로 모두 유료 요청을 재실행하지 않는다. 기존 결과가 전혀 없으면 원본을 만들어낼 수 없다. 주문에 판매처 정보가 없으면 외부 재전달을 허용하지 않는다.
- 판매자용 검수 화면은 정산, 서버 응답, 보관, 조건 검사, 수령 상태와 시각만 반환한다. 구매자 주소, 원문, AI 분석은 전달하지 않는다. 구매자가 확인한 버전은 재전달로 교체할 수 없다.

`ARCADE_DB`에 `apps/web/schema/market.sql`을 먼저 적용한다. 마켓 Worker에서 기존 `MARKET_TASK_KEY`와 판매자 서비스 토큰의 바인딩을 확인한다. 키 형식이 잘못됐거나 D1 바인딩이 없으면 견적과 구매를 중지한다. 웹을 먼저 배포하면 저장된 결과 조회와 주문 검증을 사용할 수 있다. 원장에만 남은 티켓의 재조회는 [운영 Mac mini에서 판매자 서비스를 배포](../../scripts/ops/upgrade-giwa.ko.md)한 뒤 검증한다.

**결제와 결과 보관 운영.** 마켓 전용 [Worker 비밀](https://developers.cloudflare.com/workers/configuration/secrets/) `MARKET_TASK_KEY`를 최초 배포 전에 한 번 등록한다.
다른 환경과 공유하지 않는 무작위 32바이트를 64자리 소문자 16진 문자열로 사용한다. 복구용 원본이 필요하면 운영자가 관리하는 비밀 저장소에만 보관한다.
`wrangler secret list --env marketplace`로 이름을 확인한다. 이미 있으면 배포 때 다시 만들지 않는다.
키를 잃으면 기존 작업 내용, 서명, 결과를 복호화할 수 없다. 키 교체 전에 모든 활성·정지 작업과 결과 보관 기간을 확인한다.
로컬 `.dev.vars`에는 별도 개발 키만 넣는다. `VITE_` 변수, 명령 인자, 로그나 저장소에 운영 키를 남기지 않는다.

```bash
# apps/web에서 최초 설정할 때만 비밀 입력 프롬프트를 사용한다.
bunx wrangler secret put MARKET_TASK_KEY --env marketplace
```

- 지갑으로 등록한 [패스키](https://simplewebauthn.dev/docs/packages/server)는 출처별로 최대 5개다. 전용 세션으로 조회·중지할 수 있다. 패스키를 삭제하면 해당 지갑의 패스키 세션도 종료한다.
- 브라우저가 상품별 임시 키로 정해진 시각, 수취인, 금액에 한정된 결제별 위임을 만든다. Worker는 서명을 재구성해 검증하고 AES-GCM으로 작업, 사용 전 위임, 실행 결과를 각각 암호화한다. 개인키는 받지 않는다.
- 마켓과 오락실은 [Cron 트리거](https://developers.cloudflare.com/workers/configuration/cron-triggers/) 하나를 공유한다. 랜딩의 이전 일일 트리거를 제거하는 배포를 먼저 하고 마켓을 배포한다. 일일 정리는 15:17 UTC에 별도로 실행한다.
- [Cloudflare Queues](https://developers.cloudflare.com/queues/configuration/configure-queues/)의 `mapae-market-jobs`를 처음 배포할 때 `apps/web`에서 `bunx wrangler queues create mapae-market-jobs`로 한 번 만든다. 마켓만 `MARKET_JOBS`를 발행하고 읽는다. 작업 메시지는 ID 하나이며 서명, 요청 본문, 지갑 주소를 포함하지 않는다. 메시지마다 별도 Worker가 실행된다.
- 작업 등록이 끝나면 즉시 실행할 작업 ID를 보낸다. 매분 D1에서 기한이 된 지갑별 첫 작업을 최대 50개까지 찾아 3분짜리 대기 표시를 남기고 발행한다. 표시가 있는 동안에는 다시 보내지 않으며, 전송에 실패했거나 유실된 ID는 표시가 끝난 뒤 다시 발행한다. 일시정지와 취소는 표시를 바로 지운다. facilitator가 한 주소에 동시에 허용하는 결제가 8건이므로 실행도 동시에 최대 8개이고, 미확정 결제는 매분 6건까지 확인한다. 대기열의 자동 재시도는 끄고 D1의 원자적 선점과 단계별 전송 상태로 중복 실행을 막는다. 작업이 몰리면 실행이 늦어질 수 있다.
- 별도의 큐 점검 메시지에는 시각만 담는다. 마지막 성공에서 2분을 넘긴 첫 점검 때 발행하고 수신한 Worker가 `market_scheduler` 한 행에 기록한다. [큐 사용량](https://developers.cloudflare.com/queues/platform/pricing/)은 실제 메시지와 점검 메시지를 함께 확인한다. `bun scripts/ops/check.ts`로 마켓과 오락실 상태를 함께 검증한다. 상태가 5분 넘게 갱신되지 않으면 작업 승인 서명을 막는다.
- [마켓 Cron](https://developers.cloudflare.com/workers/configuration/cron-triggers/)이 매분 만기 작업과 미확정 결제를 확인한다. 실행 창은 15분이며 마지막 1분에는 새 회차를 시작하지 않는다. 시간 단위는 고정 간격이고 최종 만료는 90일 이내다.
- [D1 배치](https://developers.cloudflare.com/d1/worker-api/d1-database/)로 작업과 결제 단계를 함께 만든다. 전송 직전 조건부 쓰기에서 예산을 예약하고 일회용 위임을 삭제한다. 전송 뒤 응답이 유실되면 같은 서명의 사용 이벤트와 이체만 조회한다. 정산 후 보관본이 없다면 내 주문에서 기존 티켓이나 판매자 재전달을 요청한다.
- 지갑별 실행을 직렬화한다. 미확정 정산이 있으면 같은 지갑의 다음 작업은 대기한다. 일시정지해도 시간 창은 연장되지 않는다. 취소는 미사용 위임을 지우고 이미 전송한 거래는 계속 확인한다. 응답은 받았지만 정산을 확인하지 못하면 내용을 암호화해 보관하고, 정산이 확인되면 결과로 연다. 정산 없이 만료되면 지운다.
- 취소한 작업의 체인 권한도 회수하려면 만료 전에 실행 내역에서 상품마다 별도로 서명한다. Worker는 저장된 작업으로 회수 요청을 만들고 새 소유자 서명을 검증한 다음 지정된 대납 서버에 전달한다. 회수에는 원본 결제 서명이 필요 없다.
- 매시 17분에 만료된 위임을 제거하고 만료 후 90일이 지난 작업 및 연관 판매·결과 기록, 생성 후 90일이 지난 즉시 구매와 재전달 기록을 배치로 삭제한다. 판매 기록은 전송 전에, 결제 서명이 위임받은 키의 것인지 확인한 요청만 남긴다. 통계에는 그중 응답을 받았거나 정산이 확인된 건만 포함한다. 거래 해시와 지불 계정은 남기되 원문 결과와 입력값은 통계에 저장하지 않는다.
- 배포 전 루트의 `bun run check:release`로 패스키 등록·해제, 결제 미리보기와 쿼리 조건, SDK를 로컬에서 검사한다. 운영 배포 후 `#developers`에서 서명 없는 진단을 실행하고 Worker의 예약 트리거 상태를 확인한다.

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
