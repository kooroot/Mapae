# MAPAE가 아침마다 열어 볼 만한 서비스가 되려면

조사일 2026년 12월 21일 · 한국어 시장과 GIWA Sepolia · 제품 결정 기록

[후속 개발 범위와 검증 방법](./marketplace-priorities.ko.md)에 공식 에이전트 7종, 시세 비교, 내 대시보드, GIWA 분석의 구현 결과를 정리했다.

첫 실험은 **오늘의 GIWA**다. 마켓에서 바로 들어가서 전날의 전체 트랜잭션과 L1 기록, 활성 주소, MAPAE 결제의 주간 변화, 네트워크 상태와 관심 코인을 확인한다. 계속 보고 싶은 사람만 알림함에서 받을 시간을 정한다. 첫 화면에서 가격을 매기거나 지갑 연결을 요구할 이유가 없다.

## 무엇을 확인했나

| 질문 | 관측한 사실 | MAPAE에 미치는 영향 |
|---|---|---|
| 한국 이용자는 어떤 단위로 시장을 볼까? | [금융정보분석원 2026년 상반기 조사](https://www.fsc.go.kr/po010101/87835)에서 거래 가능 계정은 1,117.5만 개로 전기 대비 0.4% 증가했다. 일평균 거래 규모는 5.4조 원에서 3.1조 원으로 44% 줄었다. 원화마켓은 일평균 3.1조 원, 코인마켓은 3.8억 원이다. 계정은 중복될 수 있다. | 원화 보기를 유지한다. 계정 수로 유료 고객 수를 추산하지 않는다. 환산 가격과 거래소 체결가, 달러 기준 등락률을 구별한다. |
| GIWA에서 실제로 관찰할 수 있는 활동은? | [GIWA Sepolia 탐색기 통계](https://sepolia-explorer.giwa.io/stats)를 11:38 UTC에 읽었다. 12월 14~20일 전체 트랜잭션은 19,111,911건으로 7~13일 18,042,768건보다 5.93% 늘었다. 같은 기간 일평균 활성 주소는 217,196.6개에서 207,775.7개로 4.34% 줄었다. | 총량과 활성 주소가 반대 방향으로 움직였다. 두 지표와 L1 기록, MAPAE 결제를 구분해 제시한다. |
| GIWA 쪽 검증 기준은? | [GASOK](https://giwa.io/gasok)은 제품화 단계에 테스트넷 사용자 지표를 명시한다. [GIWA 문서](https://docs.giwa.io/get-started/connect-to-giwa)는 테스트넷과 메인넷을 구분한다. | 반복해서 리포트를 확인하는지 먼저 검증한다. 공개 프로그램 목표를 MAPAE의 계약상 목표로 대입하지 않는다. |
| 에이전트가 실제로 결제하는가? | [Visa·Artemis 연구](https://www.visa.com/en-us/thought-leadership/innovation/agentic-payments-from-the-ground-up)의 4월 21일 기준 누적 x402 조정치는 약 1억 960만 건, 1,500만 달러다. 식별된 테스트와 가장거래를 제외한 여러 체인의 합산치다. | 요청마다 가격과 결과 예시를 보이는 API는 검토할 만하다. 이 숫자로 GIWA 결제 수요나 MAPAE 단가를 정할 수 없다. |
| 가격 데이터를 실제로 얼마에 샀을까? | [C Research의 12월 2~15일 Base 분석](https://cresearch.jp/en/research/world-003-x402-payments-2026-12)은 전체 370만여 건 중 상금 행사 한 곳이 55.3%를 차지했다고 보고했다. 연구진이 정한 5개 조건으로 표본을 거른 뒤, 가상자산·주가 정보 판매자로 분류한 주소의 결제는 74,158건, 합계 323달러였다. | 단순 평균은 약 0.44센트다. 상위 판매자의 자기소개를 수기로 분류한 값이며 자동화 비중, 실제 구매자 수, 단일 API 가격과 GIWA 수요는 알 수 없다. 시세만 파는 모델은 보류하고 주간 재열람을 확인한다. |
| 왜 알림을 신뢰하지 못할까? | [Coinbase 사용자 사례](https://www.reddit.com/r/Coinbase/comments/1kux0gf/coinbase_custom_price_alerts_are_useless/)에는 늦거나 오지 않는 알림 경험이 있다. 표본 1건으로 발생 빈도는 알 수 없다. | 수집 시각, 다음 발행 시간, 알림함 도착과 기기 푸시를 구분한다. 사용자 인터뷰에서 재확인할 가설이다. |

### GIWA 트랜잭션 수에 포함되는 항목

기준일은 UTC로 마지막으로 마감된 날이다. [GIWA 통계 서비스](https://sepolia-explorer.giwa.io/stats-service/api/v1/lines)에서 같은 기간의 일별 수치 세 가지를 받는다. 2026년 12월 20일을 예로 들면 다음과 같다.

| 화면 | 산출 기준과 범위 | 12월 20일 UTC |
|---|---|---:|
| 일일 트랜잭션 | [newTxns](https://sepolia-explorer.giwa.io/stats-service/api/v1/lines/newTxns?from=2026-12-07&to=2026-12-20&resolution=DAY)는 정식 체인에 포함된 전체 건수다. [집계 코드](https://github.com/blockscout/blockscout-rs/blob/main/stats/stats/src/charts/lines/blockscout_instance/transactions/new_txns/mod.rs)에서 실행 실패와 시스템 호출도 포함한다. | 2,638,091건 |
| 시스템 · L1 기록 | 전체에서 [opStackNewOperationalTxns](https://sepolia-explorer.giwa.io/stats-service/api/v1/lines/opStackNewOperationalTxns?from=2026-12-07&to=2026-12-20&resolution=DAY) 2,551,700건을 뺀 차이다. [Blockscout의 필터](https://github.com/blockscout/blockscout-rs/blob/main/stats/stats/src/charts/lines/blockscout_instance/transactions/new_txns/op_stack_operational.rs)는 L1 정보 기록의 발신·수신 주소 쌍을 사용한다. 다른 자동화 호출은 이 항목에 넣지 않는다. | 86,391건 |
| 활성 주소 | [activeAccounts](https://sepolia-explorer.giwa.io/stats-service/api/v1/lines/activeAccounts?from=2026-12-07&to=2026-12-20&resolution=DAY)는 [일별 발신 주소 중복을 제거](https://github.com/blockscout/blockscout-rs/blob/main/stats/stats/src/charts/lines/blockscout_instance/accounts/active_accounts.rs)한다. 봇, 시스템과 여러 주소를 쓰는 이용자가 포함될 수 있다. 7일 비교에는 일평균을 쓴다. | 173,611개 |
| MAPAE 결제 | 마켓의 바로 구매와 예약 구매 중 영수증이 확인된 테스트넷 x402 결제만 UTC 주문일로 집계한다. `market_sales`에 고유한 트랜잭션 해시와 확인 시각이 함께 있어야 한다. 데모 상점은 포함하고 배포 검증 상점과 미확인 요청은 제외한다. 외부 서비스 전체의 사용량이나 실매출로 해석하지 않는다. | 운영 DB 미조회 |

[탐색기 v2 차트](https://sepolia-explorer.giwa.io/api/v2/stats/charts/transactions)의 같은 날 값은 2,637,800건이었다. 291건의 차이가 있어 두 출처의 숫자를 섞지 않는다. 주간 비교에는 같은 지표의 정확한 14일만 쓴다. 날짜가 빠졌거나 잠정치가 섞이면 해당 지표는 미확인으로 표시한다. 결제 기록을 읽지 못한 경우에도 0건을 채우지 않는다.

- 블록을 제안했다는 이유만으로 한 건을 더하지 않는다. [OP Stack의 상태 제안](https://specs.optimism.io/protocol/proposals.html)은 L1에 제출하는 별도 동작이다.
- [GIWA의 기반인 OP Stack](https://docs.giwa.io/giwa-chain/en/network-information/diffs-ethereum-giwa)은 [각 L2 블록의 첫 트랜잭션](https://specs.optimism.io/protocol/deposits.html#l1-attributes-deposited-transaction)으로 L1 정보를 기록한다. 예를 들어 [44,507,371번 블록](https://sepolia-explorer.giwa.io/block/44507371)은 탐색기와 공개 RPC 모두 13건이었다. 그중 [첫 트랜잭션](https://sepolia-explorer.giwa.io/tx/0xd86ee2009ec15f9c1de5b9bc05ea4468a16d5a09b89da41f7ed488ec9c5067a3)은 `setL1BlockValuesJovian` 호출이었다.
- 자동화 호출과 실행이 되돌려진 트랜잭션도 집계에 포함될 수 있다. 블록 수를 일괄 차감해도 남은 수를 사용자 활동으로 해석할 수 없다. 12월 20일 [블록 수](https://sepolia-explorer.giwa.io/stats-service/api/v1/lines/newBlocks?from=2026-12-07&to=2026-12-20&resolution=DAY)는 86,400개다. 탐색기에서 확인한 L1 기록 차이보다 9개 많았고, 차이의 원인은 확인되지 않았다.

### 직접 겹치는 경쟁 서비스

| 서비스와 관찰 범위 | 이미 제공하는 기능과 공개 가격 | 결정 |
|---|---|---|
| [업비트 마켓 인사이트](https://support.upbit.com/hc/ko/articles/41262014786713) · [데이터랩](https://datalab.upbit.com/insight/upbit-trade-volume) | 거래대금 순위, 종목별 국내외 시세 차이, 지표별 갱신 시각 | 순위표를 늘리는 비용보다 종목을 누른 뒤 바로 관심 설정으로 이동하는 편의가 우선이다. |
| [CoinGecko](https://www.coingecko.com/learn/coingecko-crypto-price-alerts-portfolio) · [CoinMarketCap](https://coinmarketcap.com/academy/article/coinmarketcap-features-track-research-and-build-with-crypto-data) | 코인 추적, 알림, 포트폴리오와 조사 기능 | 단순 가격 알림에 별도 요금을 붙일 근거가 부족하다. |
| [TradingView](https://www.tradingview.com/pricing/) | 확인 화면의 Essential 연간 결제 환산 월 12.95달러에 가격 알림 20개 포함 | 유료 고객은 여러 기능을 묶어서 산다. 알림 하나의 지불 의사는 별도 검증한다. |
| [Arkham](https://info.arkm.com/announcements/arkham-alerts-2-0-is-live) · [Nansen](https://academy.nansen.ai/help/articles/9412804-nansen-pro) | 전송 조건 알림과 주소 목록, 전문 요금제의 라벨과 분석 | 일부 거래 표본으로 고래를 분류하지 않는다. 전체 기간 집계와 사용자가 지정한 주소 분석을 분리한다. |
| [GIWA.eco](https://giwa.eco/en/network) · [공식 탐색기](https://sepolia-explorer.giwa.io/) | 이미 네트워크 상태와 차트를 볼 수 있다. | 한국어로 읽을 변화 요약, 관심 자산, 매일 받는 방식에 차이가 있는지 검증한다. |
| [Coinbase Agentic.Market](https://www.coinbase.com/en-sg/developer-platform/discover/launches/agentic-market) · [Kronos 상품 목록](https://agentic.market/services/kronossignals-com) | 요청별 입력과 비용을 공개한다. 관찰한 호가는 파생시장 스냅샷 0.02달러, 종합 브리핑 0.10달러였다. 판매 건수와 재구매율은 확인하지 못했다. | 먼저 무료로 결과를 보여 준다. 후속 유료 후보는 계산 근거가 있는 GIWA 변경 보고서다. 판매가 확정, 새 결제 규격 도입, 거래 실행은 범위 밖이다. |

공개 자료 조사와 익명 집계로 확인한 범위다. 실제 고객 인터뷰, 경쟁사의 유료 전환율, 검색량, MAPAE의 지불 의사는 아직 확인되지 않았다. 웹 공개 호가는 지역·기간·세금·할인 조건에 따라 달라질 수 있다.

## 어디에 돈을 쓰고 어디에서 멈출지

기존 MAPAE 지수는 Chainlink 관측값을 쓴다. 원화는 ECB 환율을 적용한 표시값이다. [Hyperliquid의 시간당 펀딩](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding)과 미결제약정은 파생시장이다. 독립적인 현물 시세가 하나도 없을 때 일치도를 만들 수 없다. 외부 시세를 추가해도 지수와 기존 알림 기준은 유지한다.

| 후보 | 확인한 조건 | 실행 판단 |
|---|---|---|
| [CoinGecko 요금표](https://www.coingecko.com/en/api/pricing) · [표시 및 재배포 범위](https://support.coingecko.com/articles/1043089972-what-are-the-differences-between-commercial-and-custom-licenses) | Basic 월 10만 크레딧, 페이지에 월 35달러부터 안내. 유료 등급의 출처 표시 조건과 재배포 조건이 다르다. | 상업 표시용 첫 후보. 화면, 저장, 에이전트 응답, 리포트 전달 범위를 개별 확인한다. 키를 설정하기 전에는 활성화하지 않는다. |
| [CMC 요금표](https://coinmarketcap.com/api/pricing/) · [상업용 약관](https://coinmarketcap.com/legal/pro-api-terms-commercial/) | Startup 연간 결제 환산 월 79달러, 월 45만 크레딧. 제품에 포함한 표시와 원본 데이터 단독 제공의 범위가 다르다. | 두 번째 현물 데이터의 추가 가치와 약관을 확인할 때까지 구매 보류. |
| [업비트 공개 조회](https://docs.upbit.com/kr/docs/api-setup) · [12월 10일자 개정 안내](https://docs.upbit.com/kr/v1.7.1/changelog/open-api-terms-revision-20261210) | 시세 읽기는 인증 키가 필요 없다. MAPAE가 공개 표시·저장·발송에 필요한 범위를 확보했는지는 미확인이다. | GASOK 참가만으로 활성화하지 않는다. 거래소별로 사용 범위를 확인한다. |

월 31일, 한 출처당 5분마다 한 번의 묶음 조회를 가정하면 8,928회다. 실제 호출 주기, 조회 단위별 크레딧과 재시도는 별도다. 구매 결정을 내릴 때에는 기존 가격 대비 **비교 가능한 종목 수, 서로 다른 현물 출처 2개 이상이 있는 시간 비율, 장애 시간, 월 비용**을 함께 본다. 화면에 출처 수만 늘어나는 경우에는 중단한다.

## 출시 순서와 완료 조건

| 순서 | 사용자에게 생기는 변화 | 검증 기준 |
|---|---|---|
| 1. 관찰 | 마켓 첫 방문부터 리포트 확인, 저장과 재열람을 구별한다. | 중복과 순서가 뒤집힌 이벤트를 분리한다. 지갑 주소, 질문, 코인, 결제 내역을 전송하지 않는다. 실적 보고는 운영자 전용이다. |
| 2. 오늘의 GIWA | 마켓에서 무료로 첫 결과를 읽는다. 트랜잭션, L1 정보 기록, 활성 주소, 확인된 결제 추이를 전환한다. 네트워크 상태와 관심 종목도 확인한다. | UTC 경계, 날짜 공백과 중복, 0건, 장애를 검증한다. 출처와 기준일을 보인다. 부분 장애가 전체 시황과 알림을 막지 않는다. |
| 3. 다시 받기 | 리포트와 종목에서 설정으로 연결한다. “매일 오전 8시에 BTC, ETH 브리핑”을 입력하고 시간과 종목을 확인한 뒤 저장한다. | 사용자가 저장하기 전에는 변경하지 않는다. 기존 설정, 시간대, 계정 전환, 로그인 도중 입력을 보호한다. 미리보기와 알림함에서 같은 기간을 사용한다. |
| 4. 돌아오기 | 기존 알림함에서 다음 발행과 예약 에이전트 상태에 접근한다. 작업 작성 중 다른 화면을 살펴볼 수 있다. | 기존 관리 화면을 재사용한다. 브라우저에 거래 서명, 결제 권한, API 입력값이나 지갑별 비공개 결과를 새로 저장하지 않는다. |
| 5. 운영 점검 | 오래된 수치나 수집 실패를 정상값으로 보이지 않게 한다. | 페이지 응답과 별도로 시세와 탐색기 자료의 기준 시각, 데이터 누락, 정기 발행 지연을 확인한다. |
| 6. 확장 여부 결정 | 검증된 사용처에 한해 추가 에이전트와 현물 실험을 연다. | 4주 관찰 후 판단한다. 운영 배포, 유료 API 계약, 실결제와 본인 동의 없는 자동 실행은 이 계획에 포함하지 않는다. |

### 후보 7개를 같은 기준으로 비교

| 후보 | 오늘 쓸 수 있는 자료 | 반복 사용을 확인할 행동 | 순서 |
|---|---|---|---|
| Morning Brief + GIWA Explorer | 공개 탐색기, 상태, 기존 지수와 소식 | 내 시간에 구독 후 발행된 리포트 열기 | 두 기능을 하나로 먼저 검증 |
| Market Radar | MAPAE 기준가. Hyperliquid 선물은 시장 동향에 별도 표시 | 종목 비교 후 알림 저장, 이후 받은 알림 확인 | 기존 브리핑에 연결해 로컬 검증. 여러 현물 출처를 결합하는 신호는 보류 |
| Wallet Analyst | 기존 사용자 지정 주소 흐름·비용 도구 | 지갑 보고서 재실행 | 기존 도구를 활용. 계정 범위와 자산별 자료 한계 검증 |
| Release Watch | 공개 공지와 GitHub 추적 도구 | 변경을 받은 뒤 원문 열기 | 기존 템플릿 활용. 프로젝트별 수요 확인 후 확대 |
| Research Agent | 문서·리서치 도구 | 출처를 열거나 같은 분석 반복 | 요약의 정확도와 비용 실측 전 유료화 보류 |
| Whale Watch | 최근 일부 전송 표본 | 조건별 신뢰할 수 있는 알림 | 누락 없는 이력, 적절한 자산 범위, 라벨 근거가 확보될 때까지 보류 |

### 마켓 레이더에서 확인할 가설

[TradingView의 Crypto Coins Screener](https://www.tradingview.com/support/solutions/43000718742-crypto-coins-screener-discover-hidden-gems/)는 코인을 정렬하고 여러 조건을 적용해 탐색 범위를 좁힌다. MAPAE에서는 “오늘 내렸는데 최근 한 시간은 오른 종목이 있나?”를 출발점으로 삼았다. **엇갈림**으로 양쪽 부호가 다른 종목을 추리고 24시간 하락과 1시간 상승을 확인할 수 있다. 두 기간의 값만으로 추세가 바뀐 시점을 판단할 수는 없다.

기존 브리핑의 20종을 비교한다. 검색과 필터는 기기 안에서 처리한다. 결과를 읽는 데 계정이 필요하지 않다. 한 종목을 추가하는 과정에서 기존 알림이나 매일 브리핑까지 의도치 않게 바뀌면 실패로 본다. 먼저 로컬에서 확인하며, 실제 재방문과 유료 수요는 아래 관찰 기간에 따로 검증한다.

## 4주 검증 설계

실험 기준은 내부 제안이다. 업계 평균이나 매출 전망으로 해석하지 않는다.

1. **첫 주**에 운영 점검·개발 계정과 구분한 참여자를 모집한다. GIWA 개발자, 기와 테스트넷 이용자, 일반 관심 코인 사용자를 나눠 최소 5명에게 최근 실제 확인한 화면과 수작업을 묻는다. 힌트 없이 오늘 결과 찾기, 내일 발행 예약, 해제하기를 관찰한다.
2. **둘째 주**에 리포트를 열고 결과를 본 서로 다른 브라우저가 30개 미만이면 유입 경로부터 확인한다. 저장률을 확정하지 않는다. 30개 이상이면 그중 6개 이상이 일일 설정을 저장하는지 살핀다. 설정을 연 뒤 중단한 사람에게는 시간대, 로그인, 결과 가치 중 어디가 걸렸는지 묻는다.
3. **셋째 주**에 첫 저장 후 7일을 온전히 관찰한 브라우저가 10개 이상이고 3개 이상이 이후 1~7일에 발행본을 열면 다음 후보를 소규모로 실험한다. 첫날 본 미리보기, 푸시 요청 성공, 알림함 진입만으로 열람을 세지 않는다. 표본이 작을 때는 건수와 분모를 함께 제시한다.
4. **넷째 주**에 반복 이용자에게 이전에 직접 수행한 작업의 소요 시간과 무료 기능으로 해결되지 않는 한 가지를 묻는다. 같은 유료 결과에 최소 세 팀이 독립적으로 요청할 때만 출력 예시와 1회 비용을 제시하는 테스트넷 실험을 설계한다. 실제 판매는 별도 결정한다.

모든 기간은 운영 관찰을 시작한 날부터 센다. 유입이 없으면 배포 링크와 노출 위치를 우선 고친다. 열람 후 저장이 적으면 결과 예시와 저장 경로를, 저장 후 열람이 적으면 전달 지연과 정보 중복을 점검한다. 기기 변경과 쿠키 차단으로 브라우저 기준 관측에는 누락이 생길 수 있다.

### 첫 주 인터뷰와 사용 관찰

기능을 소개하기 전에 “가장 최근에 기와 상태나 코인 동향을 확인한 날을 떠올려 주세요. 어떤 화면을 어떤 순서로 봤나요?”라고 묻는다. 마지막으로 놓쳤던 공지, 알림을 꺼 버린 이유, 실제 유료 서비스가 있었다면 어떤 일을 대신했는지를 이어서 묻는다. “이 기능이 있으면 쓸 건가요?” 같은 가상 구매 의향을 수요로 집계하지 않는다.

| 참여자에게 제시할 일 | 관찰자가 적을 내용 |
|---|---|
| 지갑을 연결하지 않고 지난 일주일 동안 GIWA에서 무엇이 변했는지 설명해 보세요. | 첫 결과까지 걸린 시간, 첫 클릭, 데이터 기준일, 트랜잭션 수와 이용자 수를 구분했는지 |
| 내일 아침 8시에 관심 종목 두 개가 든 요약을 받도록 해 보세요. | 선택한 시간대, 사용자가 저장으로 인식한 시점, 로그인·푸시·결제에 대한 예상 |
| 하루와 한 시간 동안 반대 방향으로 움직인 종목을 찾아 기존 알림 조건을 유지하며 추가해 보세요. | 두 기간을 구분했는지, 변동폭과 표시 통화의 관계를 이해했는지, 저장 전에 적용 종목과 공통 규칙을 설명할 수 있는지 |
| 다음 날 리포트를 찾아 읽고, 기존 가격 알림을 유지한 채 일일 수신을 꺼 보세요. | 실제 재방문 여부와 경로, 원문 확인, 해제 성공 여부, 막혔던 지점 |

관찰은 동의를 받은 테스트 계정으로 진행한다. 참가자 이름, 지갑, 종목 목록, 채팅 원문을 표에 적을 필요가 없다. 결과는 코호트별 성공 인원과 관찰 인원을 함께 기록하고, 인터뷰 참가자의 행동과 전체 방문 통계를 분리한다.

## 배포와 관찰 방법

1. `apps/web/schema/market.sql`로 개인 지출 조회 인덱스 두 개를 만든 뒤 마켓 Worker에 화면과 집계를 반영한다. 실제 응답을 확인한 뒤 운영 감시 Worker를 반영한다. 원시 이벤트 정리는 마켓의 기존 분 단위 Cron이 매일 15시 17분 UTC에 실행한다. 랜딩은 정리 상태를 읽는다. 아케이드 통계 집계는 업데이트한 CLI로 실행한다. 일일 브리핑은 기존 D1 테이블과 Cron을 사용한다. 조사 당시 운영 기본값은 MAPAE와 Hyperliquid였다. CMC와 CoinGecko 시세 비교를 운영에서 활성화하려면 해당 공급자 키와 표시·저장 권한이 필요하다. 시세 구성이 달라지면 감시 항목도 같이 검토한다.
2. 마켓에서 `/ko#briefing/daily`와 `/#briefing/daily`를 열고 탐색기와 UTC 날짜를 대조한다. 로그인 전 결과를 읽고 종목을 바꿀 수 있어야 한다. 기존 알림을 켜 둔 테스트 계정에서는 저장 전후 종목, 가격 기준, 알림 임계값, 기기 권한, 다음 발행을 비교한다. 사용자 승인 없이 결제나 자동 거래를 실행하지 않는다.
3. `market-briefing`은 한 번 받은 응답에서 기준가와 각 출처를 따로 검사한다. API 오류가 발생하거나, 기준가 집계가 만료되거나, BTC와 ETH 기준가가 모두 빠지면 `FAIL`을 보낸다. 한 종목 누락, 집계 지연, 시장 지수 누락, 거래소 제한, GIWA 상태 및 14일 통계 오류는 항목별 `WARN`으로 표시한다. UTC 자정 후 한 시간 동안은 탐색기 마감을 기다린다. 각 항목이 정상으로 돌아오면 `RECOVERED`를 한 번 보낸다. [판정 기준과 운영 절차](../apps/ops-monitor/README.md#marketplace-briefing)를 참고한다.
4. `market-scheduler`는 최근 5분 내 실행과 발행·푸시·예약 에이전트가 15분 이상 밀렸는지 검사한다. 상태 응답에는 정상 여부만 있다. 실패하면 기존 Queue의 처리 상태와 마지막 성공 시각을 확인한다.
5. 관찰 기간에는 아래 집계 쿼리로 일자가 끝난 최근 28일을 한국 시간 기준으로 읽는다. 쿼리는 읽기 전용이며 개별 식별자를 출력하지 않는다. 운영자 권한이 있는 환경에서만 실행한다.

```sh
cd apps/web
./node_modules/.bin/wrangler d1 execute ARCADE_DB --env marketplace --remote \
  --command="$(cat ../../scripts/ops/marketplace-usage.sql)"
```

| 열 | 의미 |
|---|---|
| `arrivals` | 관찰 기간에 마켓을 연 브라우저 수. 새 방문자만 집계한 수치는 아니다. |
| `daily_preview` → `daily_setup` → `daily_saved` | 유효한 14일 자료 확인, 수신 설정 확인, 일일 수신을 새로 켠 순서로 도달한 브라우저 수. 기존 구독의 시간만 바꾸면 저장 건수가 늘지 않는다. |
| `eligible_7d` → `opened_days_1_to_7` | 저장 다음 날부터 7일을 온전히 관찰한 브라우저 중 해당 기간에 알림함에서 발행본을 직접 펼친 수. 발송 성공률과 구분한다. |
| `radar_view` → `radar_review` → `radar_saved` | 비교 가능한 시세를 보고, 알림 조건을 검토한 뒤 저장까지 마친 브라우저 수. 수신이나 열람 여부는 이 수치로 알 수 없다. |
| `tool_preview` → `tool_saved` | 도구 미리보기 후 에이전트 저장까지 도달한 브라우저 수. 서로 다른 도구일 수 있다. |

관찰은 선택한 이벤트 이름과 언어, 유입 분류, 중복 방지용 임의 식별자만 클라이언트가 전송한다. 브라우저 구분에는 이 마켓 도메인 전용 90일 쿠키를 쓰고 원시 이벤트는 기존 35일 보관 정책을 적용한다. 지갑 주소, 질문, 종목, 가격 규칙과 리포트 내용은 지표에 넣지 않는다. 자동화 브라우저 표시, DNT 또는 GPC가 켜져 있으면 마켓 지표 전송을 생략한다. 클라이언트 보고이므로 수동 점검, 일부 봇과 여러 기기 사용에 따른 오차가 남는다. 운영 점검은 실험용 브라우저와 분리한다.
