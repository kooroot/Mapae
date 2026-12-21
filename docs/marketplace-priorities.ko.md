# MAPAE 마켓플레이스 업데이트

[시장 조사와 이용 검증 계획](./marketplace-field-study.ko.md)에서 정한 네 분야의 구현 범위다. 마켓에서 **공식 에이전트**를 누르면 외부 상점 상품이 없어도 7종을 바로 쓸 수 있다. 첫 결과는 공개 자료로 확인하고, 관심 목록과 예약을 저장할 때 로그인한다.

## 1. 공식 에이전트 7종

| 서비스 | 여는 곳 | 확인할 수 있는 내용 |
|---|---|---|
| 모닝 브리핑 · Morning Brief | `#briefing/daily` | 오늘의 GIWA, 관심 코인, 최근 공식 소식을 확인한다. 시간대와 발행 시각을 정해 알림함에서 받는다. |
| 대규모 이체 추적 · Whale Watch | `#tools/whales` | 지정 주소에서 한 건당 기준액 이상의 mUSDC 입출금을 찾는다. 저장하면 직전에 확인한 블록 다음부터 이어서 검사한다. |
| 마켓 레이더 · Market Radar | `#briefing/radar` | 종목별 1시간·24시간 등락, 현물과 무기한 선물의 가격 차이, 시간당 펀딩비를 살핀다. 가격과 시장 조건은 각각 설정할 수 있다. |
| GIWA 탐색기 · GIWA Explorer | `#briefing/explorer` | 네트워크 지표와 자금 이동, 운영 상태, 공지와 노드 릴리스를 한 곳에서 확인한다. |
| 지갑 분석 · Wallet Analyst | `#tools/wallet` | ETH·mUSDC 잔액과 증감, mUSDC 이체 및 주요 상대 주소를 분석한다. 지갑과 연결된 결제 계정은 구분한다. |
| 릴리스 추적 · Release Watch | `#tools/releases` | GitHub 정식 릴리스와 선택한 프로젝트 공지를 각각 비교한다. 같은 버전의 노트 수정도 감지한다. |
| 출처 비교 리서치 · Research Agent | `#tools/evidence` | 공개 문서 2~5개의 공통 표현, 핵심 숫자와 발췌문을 출처 번호와 원문 링크로 연결한다. |

마켓 채팅에서 서비스 이름이나 요청을 입력해도 같은 화면으로 이동한다. 예시 주소는 MAPAE 오락실의 공개 테스트넷 수령 주소다. 별도 승인이 필요한 결제나 서명은 이 과정에 없다. 입력한 주소를 URL이나 공개 공유 템플릿에 넣지 않는다.

- GIWA 프로젝트는 [공식 노드 가이드](https://docs.giwa.io/giwa-chain/en/node-operators/get-started)와 [giwa-io/node](https://github.com/giwa-io/node/releases)를 기준으로 삼았다. `#tools/releases/giwa`로 가면 저장소와 공지 주소가 입력된다. [GitHub 정식 릴리스 API](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)를 사용하고 초안과 사전 공개 버전은 제외한다. GIWA 탐색기와 릴리스 추적은 같은 지역 캐시에서 최대 한 시간 동안 GIWA 공식 노드의 버전과 확인 시각을 공유한다. 사용자가 지정한 다른 저장소는 공유하지 않는다. 한 출처만 일시적으로 중단되면 나머지 결과를 보여 주고 이전 확인 내용은 보존한다.
- 출처 비교의 기본 결과는 원문에서 추출한다. 같은 표현이 등장했다는 사실만으로 결론이 같다고 판단하지 않는다. 한 도메인에 편중되거나 검색어가 없는 경우를 표시한다. 사용자가 별도 요약 단계를 추가할 수 있다.
- 에이전트는 계정당 최대 12개, 예약은 최대 5개다. 일정은 수동·매시간·매일·매주 중에서 정한다. 예약 알림은 변화가 있을 때 또는 매번 받도록 설정할 수 있다. 모닝 브리핑과 관심 코인 가격 알림은 별도 프로필을 쓴다.

## 2. 시장 데이터와 조건 알림

레이더의 기준가와 등락 순위에는 기존 MAPAE 산식을 적용한다. **출처별 시세와 24시간 등락률**을 열면 원문 링크, 관측 시각과 빠진 출처를 볼 수 있다. 비교 가격은 x402 결제 금액, 지출 집계, 모닝 브리핑의 기준가에 쓰지 않는다.

| 자료 | 사용 범위 |
|---|---|
| [CoinMarketCap](https://coinmarketcap.com/api/documentation/), [CoinGecko](https://docs.coingecko.com/reference/simple-price), [Bitstamp](https://www.bitstamp.net/api/) | USD 가격과 24시간 등락률을 비교한다. 시차가 5분 이내인 달러 출처가 둘 이상일 때만 중앙값과 방향 차이를 계산한다. |
| [Kraken](https://docs.kraken.com/api/docs/rest-api/get-ticker-information/) | BTC·ETH 달러 가격 비교에 사용한다. UTC 자정 시가는 24시간 등락률에서 제외한다. |
| [Binance](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints) | USDT 현물의 24시간 등락률을 별도 열에 표시한다. 달러 출처가 한 곳이면 동시에 확인한 두 시세만 나란히 보여 준다. |
| [Hyperliquid](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/contract-specifications) | BTC·ETH의 무기한 선물 표시 가격, [시간당 펀딩비](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding), 오라클 가격과의 차이 및 미결제약정 추정액을 확인한다. |

조건 알림은 `#tools/signals`에서 설정한다. 가격 차이는 `100 × (선물 표시 가격 − 현물 가격) ÷ 현물 가격`이다. 두 가격은 같은 USDT 단위이고 시각 차이가 5분 이내여야 한다. 초기 설정값은 가격 차이 ±0.5%, 시간당 펀딩비 ±0.01%다. 변화만 받도록 설정하면 첫 기준 도달과 방향 변경, 기준 안으로의 복귀, 관측 중단과 복구를 구분한다.

시세와 예약 검사는 출처별 5분 구간의 D1 관측값을 공유한다. 한도를 초과한 응답은 한도 초과로 표시하고 최소 5분과 공급자가 지정한 대기 시간 중 긴 쪽을 따른다. 실패 응답과 시각이 맞지 않는 자료를 0으로 환산하지 않는다. 24시간 현물 분포와 상승·하락 순위는 19종 가운데 달러 출처에서 공통으로 확인한 종목이 BTC·ETH를 포함해 15종 이상일 때만 표시한다.

## 3. 내 대시보드

상단 알림 아이콘 또는 `#briefing/inbox`에서 관심 코인의 시세와 다음 발행, 등락 알림, 에이전트 일정, 리포트, 안 읽은 알림과 지출을 확인한다.

- 관심 목록을 편집하거나 가격 알림과 모닝 브리핑을 각각 켜고 끈다. 저장할 때 설정 버전을 확인한다.
- 오류가 발생했거나 안 읽은 리포트가 있는 에이전트를 먼저 보여 준다. 일시정지와 재개, 원래 설정 편집, 최근 리포트 열기를 지원한다.
- 세션 소유자 범위에서 최근 30일간 시작한 직접·예약 결제 중 영수증이 확인된 지출을 합산한다. 같은 승인 서명 또는 트랜잭션을 두 번 세지 않는다. 검증용 상점과 미확정 상태는 직접 지출에서 제외한다. 숫자는 테스트넷 mUSDC 기준이다.
- 목록 응답은 입력 원문, 지시문, 비공개 결과 본문을 포함하지 않는다. 개별 리포트를 열 때 소유자를 다시 확인한다. 개인 화면에서 로그아웃하면 이전 계정의 정보와 초안이 사라진다.

## 4. GIWA 온체인 분석

[GIWA Sepolia](https://docs.giwa.io/giwa-chain/en/get-started/connect-to-giwa)와 [공식 탐색기](https://sepolia-explorer.giwa.io/)를 기준으로 한다.

- **네트워크**에서 마감한 UTC 14일을 7일씩 비교한다. 전체 트랜잭션에는 블록에 포함된 시스템 호출과 실패한 호출이 들어간다. 블록 제안 자체는 별도 트랜잭션으로 더하지 않는다. 같은 날짜의 전체 건수와 L1 기록 제외 건수의 차이로 L1 기록을 계산한다. 나머지에도 봇과 실패한 호출이 포함될 수 있다.
- **주소와 결제**에서 활성 주소는 일별 송신 주소 수의 평균으로 비교한다. MAPAE 확인 결제는 영수증을 확인한 테스트넷 결제만 별도로 집계한다. 로컬 D1의 결제 건수는 운영 실적을 나타내지 않는다.
- **자금 이동**에서 최근 트랜잭션 표본의 성공한 주소 간 ETH 전송과 특정 주소의 최근 1만 블록 mUSDC 전송을 분리한다. 입출금의 순변동, 양쪽 5천 블록 구간 비교, 상대 주소별 비중과 원문을 제공한다. 해당 주소를 지갑 분석과 대규모 이체 추적으로 넘길 수 있다.
- **대규모 이체 추적**은 최초 실행 때 안전 블록 기준 최대 1만 블록, 이후 실행 때 최대 64만 블록을 1만 블록 단위로 확인한다. [viem의 HTTP 묶음 요청](https://viem.sh/docs/clients/transports/http)을 사용해 최대 네 구간의 입금·출금 조회 8개를 한 요청에 보낸다. 64만 블록일 때 로그 조회는 재시도를 제외하고 HTTP 요청 16번이다. [Worker 요청 한도](https://developers.cloudflare.com/workers/platform/limits/)를 고려해 이체 추적에서만 사용한다. 한 건이라도 실패하면 확인 위치를 유지한다. 중단된 기간이 길면 남은 블록 수를 알리고 다음 실행에서 계속한다. 한 번에 최대 20건을 자세히 표시하고 전체 건수·금액을 별도로 집계한다.

## 검증과 운영 반영

저장소 루트에서 `bun run check`와 `bun run check:release`를 순서대로 실행한다. 배포 전 검사는 격리된 D1, 가상 패스키와 테스트 응답으로 주요 경로를 확인한다. 예시 입력은 지갑 연결 없이 실행하고, 저장한 계정에서는 개인 설정 변경 후 로그아웃까지 점검한다.

운영 반영 시 [웹 설정](../apps/web/README.md#marketplacemapaeio)을 따른다. 먼저 `apps/web/schema/market.sql`의 계정별 지출 조회 인덱스 `market_sales_payer`와 `market_steps_paid`를 반영하고 마켓 Worker를 배포한다. 새 테이블과 별도 결제 서비스는 필요 없다. [D1 인덱스와 실행 계획](https://developers.cloudflare.com/d1/best-practices/use-indexes/)으로 계정에 해당하는 내역만 읽는지 확인한다.

운영에서 공개 표시와 저장이 허용된 시세 출처만 `MARKET_COMPARISON_SOURCES`에 지정한다. CMC와 CoinGecko는 각각 `CMC_PRO_API_KEY`, `COINGECKO_PRO_API_KEY`가 필요하다. 루프백 개발 서버에 한해 키 없는 공개 호출을 허용한다. 운영 설정 변경, 신규 계약, 실결제와 사용자 모집은 이 구현의 검증 범위에 포함하지 않는다.
