# facilitator-erc7710

ERC-7710 위임 결제의 검증·정산 서비스. 판매자가 `/verify`로 넘긴 결제를 시뮬레이션하고,
`/settle`에서 `redeemDelegations`를 대신 브로드캐스트해 가스를 낸다. 정산 결과는
`@mapae/store` 파일에 원장으로 남고, 그날 쓴 가스도 같은 파일에 남는다.

## 환경 변수

| 변수 | 기본값 | 뜻 |
| --- | --- | --- |
| `STORE_PATH` | `./data/facilitator.sqlite` | 정산 원장과 그날 쓴 가스를 남기는 `@mapae/store` 파일. `:memory:`는 드라이런용 — 재시작하면 아무것도 남지 않는다 |
| `METRICS_TOKEN` | (없음) | 없으면 `GET /metrics`는 `503 metrics_disabled`. 16자 이상으로 두면 `Authorization: Bearer <token>`에 답한다 |
| `RELAYER_DAILY_WEI` | `500000000000000` (0.0005 ETH) | 정산 서명자가 하루(UTC)에 쓸 수 있는 가스 상한, wei |
| `RELAYER_PAYER_DAILY_WEI` | `RELAYER_DAILY_WEI / 10` | payer 한 명이 하루에 쓰게 하는 가스 몫, wei. `RELAYER_DAILY_WEI`보다 크면 기동을 거부하고, `RELAYER_DAILY_WEI`가 10 wei 미만이면 기본값이 없으므로 직접 정해야 한다 |
| `RELAYER_IP_DAILY_WEI` | `RELAYER_DAILY_WEI / 2` | IP 하나(IPv6는 /64)가 하루에 쓰게 하는 가스 몫, wei. 원격 판매자의 서버는 구매자 전부가 주소 하나로 보이므로 기본값이 절반이다. 메모리에만 있고 재시작하면 0부터 센다. `RELAYER_DAILY_WEI`보다 크면 기동을 거부한다 |
| `RELAYER_RESERVED_SELLERS` | (없음) | 가스를 남겨 둘 판매자의 `payTo` 주소, 쉼표로 구분. **터널이 아니라 루프백으로 부르는 판매자만** 남겨 둔 몫을 쓴다(아래 "일일 가스 예산"). 주소가 아닌 값이 하나라도 있으면 기동을 거부한다. 없으면 하루 예산을 나누지 않고, 기동 로그가 그렇다고 적는다 |
| `RELAYER_OPEN_DAILY_WEI` | `RELAYER_DAILY_WEI / 2` | 목록에 없는 판매자의 결제와 터널로 들어온 결제 **전부가 함께** 하루에 쓰는 가스 몫, wei. 목록 없이 이것만 두거나 `RELAYER_DAILY_WEI`보다 크면 기동을 거부한다 |
| `FACILITATOR_RATE_PER_HOUR` | `600` | 한 IP가 한 시간에 `/verify`와 `/settle`을 합쳐 부를 수 있는 횟수 |
| `MAX_SETTLEMENT_AMOUNT` | `10.00` | 한 번에 정산하는 결제 금액 상한(tUSDC). 온체인 caveat이 본 통제고, 이것은 백스톱이다 |

나머지 변수(서명자 키·주소, RPC, 바인드, 가스 상한, 영수증 타임아웃)는
`.env.example`에 있다. `GIWA_SEPOLIA_RPC_URL`의 노드는 `eth_simulateV1`을 지원해야 한다 —
기동 때 한 번 불러 보고, 답하지 못하면 그 이유를 적고 뜨지 않는다.

## 일일 가스 예산

온체인 caveat은 payer의 돈을 묶지만 서명자의 가스는 묶지 못한다 — 유효한 위임을 든
payer는 위임이 허락하는 만큼 정산을 요구할 수 있다. 그래서 `/settle`은 가스 견적 뒤,
브로드캐스트 전에 `가스 × maxFeePerGas`를 예산에서 먼저 잡는다.

총액(`RELAYER_DAILY_WEI`)과 payer별 몫(`RELAYER_PAYER_DAILY_WEI`), 공용
몫(`RELAYER_OPEN_DAILY_WEI`, `RELAYER_RESERVED_SELLERS`가 있을 때만)을 검사하고,
결제 기록·nonce·예약을 하나의 SQLite 트랜잭션으로 저장한다. 어느 한도가 부족하거나
쓰기 하나가 실패하면 전부 롤백하고 전송하지 않는다. 재시작해도 미확정 예약이 남는다.

목록을 두면 하루에서 공용 몫을 뺀 나머지는 **목록에 있는 판매자가 루프백으로 부른 결제**에만
쓰인다. 같은 머신의 호스티드 상점이 그렇게 부른다. 나머지 결제는 모두 공용 몫에서 나간다 —
목록에 없는 판매자의 결제도, `CF-Connecting-IP`가 붙어 터널로 들어온 결제도 `payTo`와
상관없이 그렇다. `payTo`는 누구나 적을 수 있고 1 base unit만 보내도 진짜 결제라서, 그것만
보고 남겨 둔 몫을 내주면 아무나 그 몫을 쓴다. 그래서 목록에 있어도 다른 머신에서 터널로
부르는 판매자는 남겨 둔 몫을 쓰지 못한다. 어느 쪽에서 나갔는지는 예약할 때 저널에 적고,
정산하거나 해제할 때 그 기록을 따른다 — 그사이에 목록이 바뀌어도 같다.

호스티드 상점을 facilitator와 다른 머신이나 별도 서비스로 띄워 공개 주소로 부르게 하면 상점의
구매자 전부가 상점 서버의 IP 하나로 세어진다. 하루 가스의 `RELAYER_IP_DAILY_WEI`, 시간당
`FACILITATOR_RATE_PER_HOUR`, 동시 준비 8건을 모두 함께 쓴다. 그 배치에서는 목록을 두지 않는다 —
상점도 터널로 들어오므로 공용 몫만 쓰게 될 뿐이다. 대신 `RELAYER_IP_DAILY_WEI`와
`FACILITATOR_RATE_PER_HOUR`를 상점의 거래량에 맞춰 올린다.

IP별 몫(`RELAYER_IP_DAILY_WEI`)만 저널 밖, 프로세스 메모리에 있다. IP는 개인정보라 DB에도
로그에도 남기지 않기 때문이다. 저널에 적기 직전에 잡고, 저널의 예약이 정산·해제될 때 같은
금액으로 정산한다. 날이 바뀌면 전날 것을 통째로 버린다. 키는 요청 제한과 같은 헤더에서
읽고, 헤더가 없는 우리 서비스의 요청은 세지 않는다.

기본 하루 예산은 0.001 gwei에서 정상 결제(333,523 가스) 약 1,500건이고, payer 한 명의
몫은 약 150건이다.

### 가스를 쓰기 전에 확인하는 것

`/verify`와 `/settle`은 redeem을 `eth_simulateV1`로 먼저 돌린다(`redemption.ts`).
`/settle`은 그 뒤에 가스를 견적한다. 둘 다 `gas`에 `MAX_REDEMPTION_GAS`를 넣는다 — 위임은
자기 enforcer를 지정하므로 시뮬레이션이 돌리는 코드는 호출자가 고른 것이고, 상한이 없으면
노드의 최대치까지 돈다. 상한을 넘거나 다 쓰면 판정이지 "준비 안 됨"이 아니다.

성공만으로는 통과시키지 않는다. 시뮬레이션 로그에 정산 자산의
`Transfer(payer → payTo, 정확히 그 금액)`이 하나 있어야 한다. 돈을 옮기지 않고 성공하는
redeem은 가스만 태우므로 채굴하기 전에 거절한다.

`/verify`가 동시에 돌리거나 기다리게 할 수 있는 시뮬레이션은 전체 24건, IP당 8건이다.
넘치면 기다리게 하지 않고 바로 `facilitator_not_ready`(503)로 답한다. `/verify`는 RPC
대기열도 따로 써서, 밀려 있어도 `/settle`이 그 뒤에 서지 않는다.

`/settle`은 결제를 한 줄로 세워 하나씩 준비한다(nonce·시뮬레이션·견적·저널 기록). 한 IP가 이
줄에 세울 수 있는 것은 8건, 전체는 64건이고, 넘치면 역시 `facilitator_not_ready`다 — 거절될
결제 수백 건을 한 번에 보내 다른 판매자의 정산을 그 뒤에 세우지 못한다. 거절로 끝나는 준비는
RPC 왕복 세 번이라, 왕복이 180 ms쯤까지면 64건이 판매자의 대기 한도 35초 안에 끝난다.
영수증을 기다리는 동안은 세지 않고, 저널에 이미 있는 결제는 줄에 서지 않고 바로 답한다.

### 막지 못하는 것

이 몫들은 누가 하루를 말리는 속도와 범위를 줄일 뿐, 진짜 구매자와 흉내를 구별하지 못한다.

- 테스트넷 mUSDC는 공짜다. **호스티드 상점에서 목록에 있는 판매자의 상품을 실제로 사는 payer가
  충분히 많고 IP도 여럿이면 남겨 둔 몫까지 하루를 다 쓸 수 있다.** payer 몫은 계정 하나를
  묶지 사람 하나를 묶지 않는다.
- 목록(`RELAYER_RESERVED_SELLERS`)이 없으면 하루를 나누지 않는다. 자기 자신에게 결제하는 계정
  열 개와 IP 두 개로 하루가 끝난다. 목록이 있으면 그런 결제는 공용 몫까지만 쓴다.
- 공용 몫은 먼저 온 쪽이 쓴다. 다 쓰이면 목록에 없는 판매자와 터널로 부르는 판매자는 모두
  UTC 자정까지 `budget_exhausted`를 받는다.
- `/settle` 줄은 IP 여덟 개면 찬다. 그동안 다른 판매자의 새 결제는 청구 없이
  `facilitator_not_ready`를 받고, 자리가 나면 같은 결제로 다시 시도할 수 있다.
- 시뮬레이션과 채굴을 구별해 다르게 움직이는 코드는 시뮬레이션을 통과할 수 있다. 그런 거래는
  `settlement_reverted`나 `vendor_not_credited`로 끝나고 가스는 쓴다. 잃는 양은 위의 몫이 묶는다.
- IP 몫은 재시작하면 0부터 다시 센다. 그때도 총액·payer 몫·공용 몫은 DB에서 이어진다.

| 상황 | 예산 처리 | 응답 |
| --- | --- | --- |
| 브로드캐스트 전 단계(nonce·시뮬레이션·가스와 수수료 견적·서명)에서 RPC가 답하지 않거나 노드 자신의 오류로 답함 | 예약 전, 브로드캐스트 없음 | `200 {success: false, errorReason: "facilitator_not_ready"}`, 원장에 행 없음 — 판정이 없었다 |
| 시뮬레이션이 revert하거나, 가스 상한에 들지 않거나, 판매자에게 정확한 금액을 보내지 않음 | 예약 전, 브로드캐스트 없음 | `200 {success: false, errorReason: "delegation_rejected"}`, 원장에 `rejected` |
| payer 몫 또는 IP 몫이 모자람 | 아무것도 잡지 않음, 브로드캐스트 없음 | `200 {success: false, errorReason: "payer_budget_exhausted"}`, 원장에 `rejected` |
| 그날 총액 또는 공용 몫이 모자람 | 예약과 결제 기록 모두 저장하지 않고 브로드캐스트 없음 | `200 {success: false, errorReason: "budget_exhausted"}`, 원장에 `rejected` |
| 영수증 도착 | 영수증의 실제 비용(L1 데이터 수수료 포함)을 예약했던 모든 예산에 같이 정산 | 정상 흐름 |
| RPC 전송 응답을 잃음 | 전송 전에 로컬에서 계산한 해시와 예약 전액을 보존 | 해시를 포함한 `settlement_pending`, 복구 기록을 미확정으로 유지 |
| 해시는 있는데 영수증이 없음 | 예약 전액을 예약했던 모든 예산에 그대로 청구 | 해시를 포함한 `settlement_pending`, 복구 기록을 미확정으로 유지 |
| 채굴된 거래가 revert | 실제 가스 비용 정산 | `settlement_reverted`, 해시·가스를 포함한 `error` 원장 |
| 채굴됐는데 영수증에 판매자 앞 `Transfer`가 없음 | 영수증의 실제 비용을 청구 | `vendor_not_credited`, 원장에 `error` |

거절은 다른 정산 실패와 같은 모양(200 + `success: false`)으로 나간다. 판매자
클라이언트는 2xx가 아닌 응답을 "답을 잃었다"로 읽고 구매자에게 결제 상태를 *unknown*으로
알리는데, 아무것도 브로드캐스트하지 않은 거절은 그렇게 불려선 안 된다.

`transaction`은 모든 `/settle` 응답에 있다 — 브로드캐스트한 거래의 해시, 아무것도
브로드캐스트하지 않았으면 `""`(x402 v2가 요구하는 모양). `settlement_pending`은
언제나 해시와 함께 나간다: 저널이 브로드캐스트 전에 해시를 적으므로 해시 없는 미확정은
존재하지 않는다.

`replayed: true`는 "이 호출이 그 답을 만든 호출이 아니다"라는 뜻이다. 호출이 시작될 때
이미 그 결제의 저널 행이 있었거나(재개된 청구는 그 행이 이미 이름 댄 바이트를 다시 보내므로
해시가 같다 — 새 거래가 아니다), 같은 결제로 몰린 동시 호출이 하나의 작업으로 합쳐져 그
작업의 답을 받았거나다. 표시가 없으면 이 호출이 정산한 것이거나 브로드캐스트 전에 실패한
것이다. 그래서 한 결제에 표시 없는 답은 많아야 하나다.

이 표시만으로 배송을 막을 수는 없다: 첫 시도가 `settlement_pending`으로 끝나고 나중 호출이
그 청구를 마무리하면 성공한 답은 *전부* `replayed`다. 한 판매를 한 번만 배송하려는 판매자는
결제 intent id를 자기 쪽에 기록해 중복을 막고, 이 표시는 말 그대로 "다른 호출이 한 일"로만
읽는다.

## 거절 낱말

브로드캐스트 전에 형성된 거절은 한 분류(`describeFailure`)에서 나온다. `/verify`의
`invalidReason`, `/settle`의 `errorReason`, `/settle`이 원장에 남기는 `rejected` 행의
`errorCode`가 그 한 값이라, 구매자가 받은 이유와 운영자가 세는 코드가 어긋날 수 없다.
예외는 하나다. 위임 자신의 한도가 막은 거절은 wire에는 `delegation_rejected`로 나가고
원장에는 어느 한도였는지가 남는다 (아래 "한도 거절").
낱말은 `delegation_rejected` 하나를 빼면 모두 x402 v2 §9 어휘다. 채굴된 뒤에 실패한
결과(`settlement_reverted`, `vendor_not_credited`)는 이 분류를 거치지 않는다 — 영수증을
읽은 저널이 terminal 행에 적고 `/settle`이 그 행을 그대로 싣는다. 사유의 *문장*은 운영자
로그에만 남는다: 위임이 왜 거절됐는지 배운 호출자는 그 위임의 caveat 경계를 배운다.

| 낱말 | 무엇이 내는가 |
| --- | --- |
| `invalid_x402_version` | 요청 또는 payload의 `x402Version`이 2가 아니다 |
| `invalid_payload` | 요청이 스스로에 대해 하는 말이 틀렸다 — 객체가 아님, 본문을 읽을 수 없음(content-type·크기·`JSON.parse`), `paymentPayload`·`paymentRequirements`·`accepted`·`payload` 누락, `accepted`가 판매자 오퍼와 정확히 같지 않음, `delegationManager` 비허용, `delegator`·`permissionContext` 형식·디코드·루트 위임자, 주장한 delegator와 서명된 루트 payer 불일치 |
| `invalid_payment_requirements` | 오퍼 자신의 조건 — 자산, `payTo`, `maxTimeoutSeconds`(1–300), `amount`, `MAX_SETTLEMENT_AMOUNT` 안전 상한, 이 facilitator가 redeemer로 광고되지 않음 |
| `unsupported_scheme` | `scheme`이 `exact`가 아니거나 `extra.assetTransferMethod`가 `erc7710`이 아니다 |
| `invalid_network` | GIWA Sepolia가 아닌 체인 |
| `invalid_transaction_state` | `/verify`만 낸다 — 이 결제의 정산이 이미 온체인에서 실패로 끝났다(채굴된 revert, 판매자 앞 `Transfer` 없는 영수증). 재시뮬레이션이 유효하게 만들 수 없다 |
| `settlement_pending` | `/settle`만 낸다 — 원래 거래는 있고 결과를 모른다. 언제나 비어 있지 않은 `transaction`과 함께 |
| `unexpected_verify_error` / `unexpected_settle_error` | 위 어디에도 속하지 않는 예외 — 우리 쪽 결함이다. 브로드캐스트 전에 던졌으므로 청구된 것은 없지만 위임에 대한 판정도 아니다 |
| `delegation_rejected` | 거절 판정 중 §9 밖의 유일한 낱말 — 아래 |
| `rate_limited` / `facilitator_not_ready` | 거절이 아니라 "요청을 보지 않았다" — 위 "요청 제한", 아래 "`/health`" |
| `budget_exhausted` / `payer_budget_exhausted` | 거절이지만 §9 밖이다 — 위임이 아니라 그날 가스 예산이 거절했다(위 "일일 가스 예산"). 앞의 것은 총액이나 공용 몫, 뒤의 것은 payer 몫이나 IP 몫이다. 어느 몫이었는지는 운영자 로그에만 `(open pool)`·`(address share)`로 남는다 |
| `settlement_reverted` / `vendor_not_credited` | 거절이 아니라 채굴된 terminal 결과 — `describeFailure`가 아니라 영수증을 읽은 저널이 내고, 가스는 이미 썼다(위 표) |

`delegation_rejected`는 §9 밖에 있으므로 정의가 좁다: facilitator가 라이브 상태로 위임을
검사했고 redeem이 되지 않거나 판매자에게 돈을 보내지 않는다 — 시뮬레이션 revert, 시뮬레이션이나
견적이 `MAX_REDEMPTION_GAS`에 들지 않음, 성공하지만 판매자 앞 정확한 `Transfer`가 없음.
"노드 오류면 전부"가 아니다: 노드가 답하지 않았거나 자기 오류로 답한 것(아직 못 본 블록,
한도 초과, 없는 메서드, 호출 결과가 빠진 답)은 `facilitator_not_ready`이고, 우리 인코딩 실수
같은 다른 오류는 `unexpected_*_error`다 — facilitator는 체인이 본 적 없는 위임을 거절됐다고
말하지 않는다.
구매자를 재서명으로 보내는 마지막 판단은 판매자 사다리의 몫이고, 그쪽의
`decideVerification`은 `/verify`의 `invalidReason`을 세 갈래로 읽는다:
`rate_limited`·`facilitator_not_ready`·`unexpected_verify_error`는 판정이 아니라 "판정이
없다"라서 503, 나머지는 402 + 오퍼 재발행(403이 아니다 — 구매자는 새 leaf로 다시 낼 수
있다), 그때 실리는 낱말은 허용집합에 있을 때만 우리 것이고 밖의 문자열은
`delegation_rejected`로 접힌다. `/settle`의 `unexpected_settle_error`는 거절이 아니라
"모른다"로 읽혀 504가 된다 — 어느 시점의 실패인지 그 낱말이 말하지 않는다.
낱말이 하나인 것도 의도다 — 어느 caveat이 걸렸는지는 revert 문장이 말하고, 그것은
호출자가 탐색할 경계다.

그날 쓴 총액은 `STORE_PATH`에 남아 재시작해도 이어진다. 죽였다 살린 뒤 `/metrics`가
같은 값을 내는지는 `restart.test.ts`가 파일 스토어를 닫고 다시 열어 확인한다.

## 재시작 후 정산 복구

`settlement_intents`에 거래 해시와 서명하지 않은 거래 필드(nonce, gas, 수수료,
chain, signer)를 전송 전에 저장한다. 서명 원문·permission context·개인키는 저장하지 않는다.
동일 결제가 다시 제시되면 먼저 원래 영수증을 조회한다. 없으면 제시된 결제와 저장한 필드로
재서명하고, **해시가 원래 값과 정확히 같을 때만** 동일 거래를 재전송한다. 기록 후 전송 전
프로세스가 죽어도 이 경로로 복구한다. 재시작 시 노드가 모르는 예약 nonce도 재사용하지 않는다.

다시 제시되지 않는 결제는 30초마다 도는 정리가 맡는다. 90초 넘게 미확정인 기록은 영수증이
있으면 그것으로 마감한다. 영수증이 없고 노드의 pending nonce가 그 기록의 nonce에 멈춰
있으면 노드에 그 거래가 없다는 뜻이다. 저널은 calldata를 저장하지 않아 원래 거래를 다시
보낼 수 없으므로, 그 nonce에 0 ETH 자기 전송(필러)을 보낸다. 필러를 보냈다고 기록을
해제하지는 않는다. 해제는 **필러 자신의 영수증**을 본 뒤에만 한다(`broadcast_lost`) — 한
nonce에는 한 거래만 들어가므로 필러가 채굴됐으면 원래 거래는 영영 채굴될 수 없다. 영수증이
안 보인다는 것은 뒤처진 RPC 복제본에서도 나오는 답이라 해제의 근거로 쓰지 않는다. 필러의
수수료는 기록의 수수료 두 배로 고정이라 해시를 매번 기록에서 다시 계산할 수 있고, 그래서
재시작 뒤에도 앞서 보낸 필러를 알아본다. 해제된 결제는 청구되지 않았고 같은 헤더로 다시
정산할 수 있다.

**이 호출이 만든** 기록의 첫 전송을 노드가 거절하면(릴레이어 잔액 부족, base fee 미만
수수료, `nonce too low`) 기록을 바로 해제하고 `facilitator_not_ready`로 답한다
(`broadcast_refused`). 앞선 시도가 이미 보냈을 수 있는 기록은 거절을 받아도 해제하지 않고
영수증과 위 정리에 맡긴다. 잔액 부족은 예약 전에도 확인한다. nonce는 노드의 pending nonce 이상에서 비어 있는 가장 낮은 값을 배정하므로,
해제된 자리는 다음 결제가 채운다. 이 정리가 없던 때에는 유실된 전송 하나가 그 nonce를
영구히 쥐고 이후 정산이 전부 노드의 대기열에 쌓였다.

재요청의 `/verify`는 기록된 결제를 재시뮬레이션하지 않는다 — 단, 그 행이 이미 온체인에서
실패로 끝났으면(채굴된 revert, 판매자 앞 `Transfer` 없는 영수증) 그것이 판정이므로
`invalid_transaction_state`로 거절한다. 성공한 행과 아직 미확정인 행은 `/settle`이 복구할
몫으로 남긴다. `/settle`은 영수증 상태와
판매자 앞 정확한 `Transfer`를 확인한다. 성공·채굴 revert·미입금 결과 모두 원장에 한 번만
기록하고, 실제 비용(L1 수수료 포함)을 **최초 예약한 UTC 날짜**의 예산들에 원자적으로
반영한다. 자정이나 재시작 뒤에도 같다. 원장 쓰기 실패는 미확정 기록을 남겨 재시도한다.

영수증·재구성 해시를 확인할 수 없으면 해시를 실은 `settlement_pending`이고, 판매자는
504 `settlement_unknown`으로 전달한다. 새 leaf로 재결제하지 않는다. 저장소를 읽지 못한
경우는 다르다 — 해시는 브로드캐스트 전에 저널에 적으므로 저장소를 못 읽은 요청은
아무것도 검토·청구하지 않았고, 두 경로 모두 `facilitator_not_ready`(`/verify` 503,
`/settle` 200)로 답한다. 그래서 `/verify`가 pending을 내는 경로는 없다.
미확정 상태는 terminal 원장을 늘리지 않는다. 복구는 같은 결제를 다시 제시해야 실행되며,
원문을 저장하지 않으므로 입력 없이 백그라운드에서 재전송하지 않는다. 결제 기록은 만료되지
않고, 같은 signer는 한 facilitator 프로세스에서만 사용한다. 다른 서비스와 키를 공유하지 않는다.

## 저장소와 배포

현재 저장소는 **스키마 7**이다. 이전 파일을 자동 변환하거나 초기화하지 않으며,
다른 사용자 버전의 DB를 지정하면 기동을 거부한다. 빈 DB만 초기화한다. 운영 DB 교체는 기존 원장·주문·예산 보존과
미확정 정산 처리를 먼저 결정해야 한다. 기존 파일을 삭제하면 과거 티켓 조회와
가스 예산, 재결제 방지 근거를 잃으므로 배포 명령에 삭제를 넣지 않는다.
새 인스턴스의 `STORE_PATH`는 처음부터 스키마 7로 생성된다.

환경변수는 `FACILITATOR_SIGNER_ADDRESS`와 `FACILITATOR_SIGNER_PRIVATE_KEY`만
사용한다. `RELAYER_ADDRESS`·`RELAYER_PRIVATE_KEY`가 남아 있으면 기동을 거부한다.

## 요청 제한

`POST /verify`와 `POST /settle`은 본문을 읽기 전, 프레임워크 검증보다 먼저 IP별 고정
창(한 시간, `FACILITATOR_RATE_PER_HOUR`회)을 센다. 키는 `CF-Connecting-IP` 헤더 —
터널이 유일한 공개 경로고 cloudflared가 늘 붙이므로, 헤더 없는 요청은 루프백에서 온
것이다. 루프백에서 공개 인터넷을 대신 부르는 호출자(같은 머신의 호스티드 상점)는
구매자의 `CF-Connecting-IP`를 `X-Mapae-Client-IP`에 실어 보내고 그 구매자로 센다.
`CF-Connecting-IP`가 있으면 그 헤더는 무시하므로 터널을 거친 요청이 남을 사칭할 수는
없다. 아무도 이름 대지 않은 루프백 요청은 우리 서비스라 세지 않는다. IPv6 주소는 /64
단위로 센다 — 회선 하나가 받는 최소 할당이 /64라, 그 안에서 주소를 돌리면 매 요청이
새 키가 되어 한도에 닿지 않는다. 결제 하나는 `/verify` 한 번과 `/settle`
한 번이라 기본값 600회는 IP당 시간 결제 300건이다. 이 한도는 가스를 묶지 못한다 — 시간당
300건이면 다섯 시간쯤에 하루 예산이 끝난다. 가스는 위의 몫들이 묶는다.

넘친 요청은 RPC 큐에 아무것도 넣지 않고 원장에도 남지 않으며, 다른 거절처럼 200으로 답한다.

| 경로 | 응답 |
| --- | --- |
| `/verify` | `200 {isValid: false, invalidReason: "rate_limited"}` |
| `/settle` | `200 {success: false, network, errorReason: "rate_limited"}` |

본문 크기는 두 번 잰다. Bun의 `maxRequestBodySize`(200,000바이트)는 Content-Length가
상한을 넘으면 핸들러 전에 빈 `413`을 내고, Content-Length 없는 청크 본문은 상한에서 읽기를
끊어(`c.req.text()`가 거부) 역시 `413`을 낸다 — 버퍼링을 없애는 게 아니라 200 KB로 묶는
것이고, 없으면 Bun 기본값 128 MB까지 쌓인다. 읽은 뒤의 150,000자 검사는 `JSON.parse`에
넘길 문자열을 재고 200 본문으로 거절한다.
결제 본문은 ASCII라 문자 상한 아래면 바이트 상한 아래이므로, 413은 이 서비스의 어떤
클라이언트도 만들지 않는 본문에만 나간다.

## 한도 거절

시뮬레이션 revert가 위임 자신의 한도였으면 원장의 `errorCode`는 `delegation_rejected`
대신 아래 넷 중 하나다 (`limitRejection`, 집합은 `packages/shared/src/ops-ingest.ts`의
`LIMIT_REJECTIONS`). wire의 낱말은 바뀌지 않는다.

| 원장 코드 | revert |
|---|---|
| `limit_period_cap` | `ERC20PeriodTransferEnforcer:transfer-amount-exceeded` |
| `limit_allowance` | `ERC20TransferAmountEnforcer:allowance-exceeded`. 총액 한도 소진과 같은 leaf의 재사용이 같은 문장을 낸다 |
| `limit_expired` | `TimestampEnforcer:expired-delegation` |
| `limit_revoked` | `CannotUseADisabledDelegation()` |

판매자는 `/settle` 전에 `/verify`를 부르므로 한도에 걸린 결제는 `/verify`에서 멈춘다.
그래서 이 넷에 한해 `/verify`도 `kind = 'verify'`인 `rejected` 행을 남긴다. `/verify`의
다른 거절은 기록하지 않는다. `verify` 행은 `/metrics`의 `total`·`failed`에 들지 않는다.
자기 한도에 걸린 구매자가 정산 실패율을 올리면 안 되기 때문이다.

이 수는 관측된 시도 수다. 같은 요청을 다시 보내면 다시 세고, 위임은 자기 enforcer를
지정하므로 같은 문장을 내는 계약으로도 만들 수 있다. 원장에 들어가는 것은 닫힌 집합의
낱말뿐이고 revert 문장은 들어가지 않는다.

## 원장 보존

보존 기간이 7일이 아니라 9일인 것은 지표 수집기 때문이다. 수집기는 KST 자정에 끝난 7일
창을 그 자정 뒤에 읽으므로, 7일이면 주간 수치의 가장 오래된 몇 시간이 읽기 전에 이미
지워진다. 남는 이틀은 수집이 이틀까지 늦어도 창 전체가 남아 있게 한다.

`/settle`이 거절한 서명된 결제와 `/verify`의 한도 거절은 원장에 `rejected` 행으로 남는다. 요청 제한은 그 행이
쌓이는 속도를 묶지 개수를 묶지 않아, 느긋한 공격자는 sqlite 파일을 끝없이 키울 수 있었다.
그래서 `rejected` 행은 9일(`REJECTED_SETTLEMENT_RETENTION_MS`)만 두고, 그 안에서도 최신
50,000건(`REJECTED_SETTLEMENTS_KEPT`)까지만 둔다. 개수는 요청 제한의 최악에서 잰 것이다 —
IP 하나(IPv6는 /64 하나)가 하루에 600회/시 × 24시간 = 14,400행, 행당 약 200 B로 3 MB쯤이니
50,000건은 그런 IP-일 셋 반, 약 10 MB이고, 지속되는 홍수 아래서는 9일이 아니라 개수가
먼저 묶는다. 제한의 키는 payer가 아니라 IP라 개수 상한이 필요한 것이다 — 주소 많은 payer
하나는 창 여럿이다. `settled`와 `error` 행은 절대 지우지 않는다 — 돈이 움직였거나 움직였을 수 있고,
원장이 그 유일한 기록이다.

기동 때 한 번, 그 뒤 매시간(`unref`된 타이머라 프로세스를 붙들지 않는다)
`rejectedRetention(now)`(`metrics.ts`)이 계산한 컷오프와 상한으로 `Ledger.prune`을
부르고, 지운 행이 있을 때만 `[ledger] pruned N rejected settlement events`를 남긴다.
지우기가 실패해도(파일 잠김, 디스크 가득) 서비스는 내려가지 않고 로그만 남는다 —
못 쓴 원장 행과 같은 취급이다.

## `/metrics`

`METRICS_TOKEN`으로 잠긴 운영자 엔드포인트. 모든 수는 십진 문자열이다.

```json
{
  "last24h": {"total": 12, "succeeded": 11, "failed": 1, "volumeByPayTo": {"0x…": "1100000"}, "uniquePayers": 3},
  "allTime": {"total": 240, "succeeded": 231, "failed": 9, "volumeByPayTo": {"0x…": "23100000"}, "uniquePayers": 17},
  "budget": {"day": "2026-09-01", "limitWei": "500000000000000", "spentWei": "12345000000000", "remainingWei": "487655000000000"}
}
```

- `last24h` / `allTime` — 원장 요약. `volumeByPayTo`는 정산된 금액(base 단위)을 수취인별로 합한 것.
  `succeeded`·`volumeByPayTo`·`uniquePayers`는 두 창 모두 빠짐없이 세지만, `failed`와
  `total`은 `rejected` 행을 보존 범위(위 "원장 보존": 9일, 최대 50,000건) 안에서만 센다 —
  두 창 다 그렇다. 9일보다 오래된 거절은 `allTime`에서 빠지고, 지속되는 홍수 아래서는
  개수가 먼저 묶인다: 600회/시 한도의 IP 넷이면 하루에 57,600행이라 매시간 지우기가
  하루도 안 된 행을 잘라 `last24h`도 실제보다 적게 센다.
- `budget.day` — 수치가 속한 UTC 날짜. `spentWei`는 실제 비용과 미확정 예약의 합이다. `remainingWei`는
  `max(0, limit - spent)`로 계산한다. 마지막
  영수증이 예약보다 비싸면 `spentWei`가 `limitWei`를 넘고 `remainingWei`는 `"0"`이다.
  셋 다 하루 총액의 수치다. payer 몫·IP 몫·공용 몫은 나오지 않으므로,
  `remainingWei`가 남아 있어도 `budget_exhausted`가 나갈 수 있다.

## `/health`

터널을 통해 공개된 엔드포인트. 프레임워크 검증 실패 이유는 닫힌 집합으로만 나가고,
가린 원문은 운영자 로그(`[readiness]`)에 남는다 — 자유 문장이던 동안 RPC 호스트명과
viem 버전 문구가 그대로 새어 나갔다.

| `frameworkError` | 뜻 |
| --- | --- |
| `null` | 검증 통과 |
| `rpc_unreachable` | RPC가 답하지 않았다(전송 실패, 타임아웃, 재시도를 넘긴 rate limit) |
| `owner_mismatch` | 배포 아티팩트의 관리자가 `FRAMEWORK_ADMIN_ADDRESS`와 다르거나, 라이브 owner가 그와 다르거나, 소유권 이전이 걸려 있다(pending owner) |
| `framework_paused` | DelegationManager가 멈춰 있다 |
| `verification_failed` | 그 밖의 모든 것 — 체인 ID, 런타임 코드, NAME/VERSION |

`frameworkPaused`는 이 분류에서 끌어낸다 — 검증은 멈춘 관리자에서 던지므로 통과했으면
`false`, `frameworkError`가 `framework_paused`면 `true`, 그 밖의 실패는 멈춤에 대해
아무 말도 못 하므로 `null`. 검증이 던진 뒤에는 읽을 플래그가 없어서, 전에는 운영자가
일부러 당긴 멈춤이 이 필드에서만 `null`이었다.

프레임워크 검증과 서명자 잔고는 각각 5초 창에 한 번만 읽고, 진행 중인 읽기는 그때 온
호출자들이 함께 쓴다. 잔고 읽기는 실패도 값처럼 캐시한다 — 공개 경로에 요청 제한이 없는
대신 창당 프로브 하나가 RPC 큐에 들어가는 전부다. 프레임워크 검증의 실패는 그 프로브를
함께 기다린 호출자에게만 가고 다음 호출자는 다시 읽는다: 열 번의 읽기 중 하나가 타임아웃난
것이 5초 동안 모든 판매자를 거절하는 일이 되어선 안 된다.

프로브가 실패한 호출자는 판정 없이 돌려보낸다 — 위임을 본 적이 없으니
`delegation_rejected`라 부르지 않는다. 판매자 사다리는 둘 다 503 `facilitator_unavailable`
(청구된 것 없음, 나중에 같은 결제로 재시도)로 읽는다.

| 경로 | 응답 |
| --- | --- |
| `/verify` | `503 {isValid: false, invalidReason: "facilitator_not_ready"}` — 2xx가 아니면 판매자는 unavailable로 읽는다 |
| `/settle` | `200 {success: false, network, errorReason: "facilitator_not_ready"}` — 2xx가 아니면 "답을 잃었다"가 되므로 본문으로 말한다 |

프로브를 통과한 뒤 브로드캐스트 전에 RPC가 죽거나 노드가 자기 오류로 답해도 같은 답이다
(`beforeBroadcast`가 그 단계에서 revert와 가스 상한이 아닌 실패를 모두
`RpcUnreachableBeforeBroadcast`로 올린다).
브로드캐스트 전이라 청구된 것이 없고 판정도 없으므로 두 경로 모두 위 표대로 답하고,
`/settle`은 원장에 아무 행도 남기지 않는다 — 준비 프로브가 막은 요청과 똑같이. 전에는
`/settle`이 이것을 `delegation_rejected`와 `rejected` 행으로 답해, 아무도 거절하지 않은
위임을 구매자가 다시 서명하러 갔다. `sendRawTransaction`부터는 다르다: 노드가 트랜잭션을
받았을 수 있으므로, 답을 잃으면 같은 바이트를 약 1초 동안 세 번까지 더 보내고(`postSigned`)
영수증이 결정한다.
영수증도 오지 않으면 해시를 실은 `settlement_pending`으로 남는다.
동시 준비 한도(`/verify` 전체 24건·IP당 8건, `/settle` 전체 64건·IP당 8건)를 넘었을 때도 위임을 보지
않았으므로 위 표대로 답한다.

예산은 내보내지 않는다 — "오늘 얼마나 남았나"는 하루를 말리는 게 남는 장사인지 재는
숫자라 `/metrics` 토큰 뒤에 둔다.

## 기동

```bash
cp .env.example .env   # 서명자 키·주소, METRICS_TOKEN
bun run dev
```

## 검증

```bash
bun test apps/facilitator-erc7710   # 요청 제한·동시 준비 한도·가스 몫들·시뮬레이션 판정·§9 거절 낱말·재생 표시·/health 분류 + /metrics 순수 함수·원장 보존 + 재시작 증명
```

실제 프로세스 장애 검증은 저장소 루트에서 `bun run test:e2e:recovery`로 실행한다.
Anvil의 공개 테스트 키와 루프백 RPC만 사용하며 HTTP 라우트·복구·가스 회계를 검사한다.
이 fixture의 송금은 native ETH다. 위임/토큰 권한 검증 자체는 delegation-lab의
`bun run test:negative`가 별도로 검증한다. 둘 다 CI에서 실행한다.
