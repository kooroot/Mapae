지금은 시험 운영입니다. 들어오는 잔액은 실제 돈이 아니고, 바꿀 수 없습니다. 실제 결제가 열리면 다시 안내드립니다.

# 셀러 가이드 — 10분 안에 GIWA에서 x402 받기

서버가 있는 빌더가 자기 API 경로 하나를 에이전트에게 유료로 여는 절차다.
필요한 것은 Hono 앱, 받을 주소 하나, 그리고 `@mapae/seller` 한 줄이다.
검증·정산·가스는 마패가 운영하는 공개 facilitator가 들고, 결제 자산은
GIWA Sepolia의 테스트넷 자산 tUSDC다 — 실제 돈이 아니다.

에이전트 쪽(사는 쪽)의 절차는 [MCP 연결 가이드](mcp-guide.md)에 있다.
이 문서는 파는 쪽만 다룬다. 서버 없이 파는 방법은 §4-1의 호스팅 가게다.

---

## 1. 설치

```bash
npm i @mapae/seller hono@4 viem@2        # 또는 bun add @mapae/seller hono@4 viem@2
```

이 문서의 결제 메서드 제한과 미확정 요청 보존 정책은 `@mapae/seller` 0.3.0 기준이다.
설치 후 `npm ls @mapae/seller hono viem`으로 실제 버전을 확인한다. npm에 0.3.0이
공개되기 전에는 저장소 루트에서 `bun install --frozen-lockfile`과 `bun run build:seller`를
실행한 뒤 `packages/seller`에서 `npm pack`으로 설치 파일을 만들 수 있다. 판매자 앱에서
`npm i /절대경로/mapae-seller-0.3.0.tgz hono@4 viem@2`로 설치한다.

peer 의존성은 `hono ^4.13.5`와 `viem ^2.55`뿐이다. Node 20 이상 또는 Bun에서 돈다.
ESM 전용이라 프로젝트의 `package.json`에 `"type": "module"`이 있거나 `.mjs`/`.mts` 파일에서
import해야 한다.

## 2. 한 줄

```ts
import {Hono} from "hono";
import {MAPAE_MANIFEST_PATH, mapaeManifest, mapaePaywall} from "@mapae/seller";

const PAY_TO = process.env.PAY_TO!; // 받을 주소. 개인키가 아니다.
const app = new Hono();

app.get(
    "/api/report",
    mapaePaywall({payTo: PAY_TO, price: "0.01", description: "일일 리포트"}),
    (c) => c.json({report: "…"}),
);
// 매니페스트는 손으로 적지 않는다 — 앱에 올린 페이월에서 나온다(§4).
app.get(MAPAE_MANIFEST_PATH, mapaeManifest({name: "내 리포트 API", app}));

export default {fetch: app.fetch, port: 3000, idleTimeout: 45}; // Bun
```

Node라면 마지막 줄 대신 `@hono/node-server`의 `serve({fetch: app.fetch, port: 3000})`를
쓴다. Bun의 `idleTimeout`은 반드시 45 이상으로 둔다 — 기본값 10초는 정산 호출(최대
35초)보다 짧아서, 서버가 자기 정산을 기다리다 먼저 끊는다.

받을 주소를 환경변수로 주고 띄운다 — `PAY_TO=0x… bun run server.ts`. Node에서 `.ts`를
바로 돌리려면 `npx tsx server.ts`를 쓴다.

이것으로 페이월은 완성이다. 결제는 핸들러보다 먼저 정산되고, 같은 결제를 다시 제시하면
두 번 정산하지 않고 답하며, 체인에서 다시 만든 헤더로는 자원을 받지 못한다(§6-1). 따로
켤 것은 없다.

옵션은 셋이 필수다.

| 옵션 | 뜻 |
|---|---|
| `payTo` | tUSDC를 받을 GIWA 주소. 정산은 이 주소로 **직접** 간다 — 마패는 자금을 거치지 않는다 |
| `price` | tUSDC 십진 문자열. 0보다 크고 소수점 아래 6자리까지. `"0.01"`, `"1.00"` |
| `description` | 에이전트가 402 오퍼와 매니페스트에서 읽는 한 줄 설명 |

`facilitator`(기본 `https://facilitator.mapae.io`), `onSettled`(정산 콜백, §6),
`extensions`(402 본문의 `extensions` 칸 — 확장 이름 → `{info, schema}` 맵이며 `info`가
확장이 선언하는 내용, `schema`는 클라이언트가 에코할 형태를 기술하는 JSON Schema다.
헤더에도 같이 실리니 작게), `paymentIdentifiers`(결제 식별자 바인딩을 둘 곳, §6-1),
`baseUrl`(§2-1)은 선택이다.

### 2-1. 경로가 여럿이면 — `createMapae`

페이월마다 facilitator 클라이언트를 따로 만들 이유가 없다. `createMapae`는
`/supported` 캐시 하나를 모든 페이월이 나눠 쓰게 하고, 같은 facilitator에 묶인
매니페스트를 낸다.

```ts
import {MAPAE_MANIFEST_PATH, createMapae} from "@mapae/seller";

const mapae = createMapae({baseUrl: process.env.BASE_URL}); // 예: https://shop.example
app.get("/reports/daily", mapae.paywall({payTo: PAY_TO, price: "0.01", description: "일일 리포트"}), daily);
app.get("/reports/:id", mapae.paywall({payTo: PAY_TO, price: "1.00", description: "리포트 한 건"}), one);
app.get(MAPAE_MANIFEST_PATH, mapae.manifest({name: "내 리포트 API", app}));
```

`baseUrl`은 손님이 실제로 닿는 주소다 — 스킴과 호스트(포트)만, 경로·쿼리·끝 슬래시
없이. 두면 402의 `resource.url`이 요청이 들어온 URL 대신 `baseUrl + 경로`가 된다.
cloudflared·ngrok 같은 터널이나 리버스 프록시 뒤에서 돌 때 `http://127.0.0.1:3000/…`이
아니라 공개 주소를 내보내는 방법이다. `mapaePaywall(options)`는
`createMapae(options).paywall(options)`와 같다 — 세 옵션을 그대로 받는다.

## 3. `curl`로 402 확인

```bash
curl -si http://127.0.0.1:3000/api/report
```

```
HTTP/1.1 402 Payment Required
Payment-Required: eyJ4NDAyVmVyc2lvbiI6Miwi…
{"x402Version":2,"resource":{"url":"http://127.0.0.1:3000/api/report","description":"일일 리포트"},
 "accepts":[{"scheme":"exact","network":"eip155:91342","amount":"10000",
   "payTo":"0x…","asset":"0xcfeb694719A09caeb80798e2011298F29CDa4e92",
   "extra":{"assetTransferMethod":"erc7710","paymentFlow":"upfront",
     "facilitatorAddresses":["0x…"],"delegationManager":"0x…"},
   "maxTimeoutSeconds":60}],
 "extensions":{"payment-identifier":{"info":{"required":false},"schema":{…}}}}
```

사람과 `curl`에게 402는 정상이다. `network`는 GIWA Sepolia(`eip155:91342`),
`amount`는 최소 단위(tUSDC는 6자리라 `0.01` = `10000`), `asset`은 tUSDC 컨트랙트다.
`facilitatorAddresses`와 `delegationManager`는 미들웨어가 facilitator의 `/supported`에서
읽어 그대로 복사한다 — 로컬 배포 파일이 필요 없는 이유다. `paymentFlow`는 이 레일이
**정산 후 제공**임을 선언한다 — 마패는 `/verify`와 `/settle`이 모두 성공한 뒤에
핸들러를 부른다. x402 v2 §6.1은 기본값 `authorization`(선제공·후정산)이 아닌 흐름을
반드시 선언하게 하며, 미들웨어가 알아서 싣는다. `resource.url`은 요청이
들어온 URL이고, `baseUrl`을 두었다면 그 주소 + 경로다.

### 3-1. 한 번 직접 결제해 보기

402가 나오면 결제 한 건을 끝까지 통과시켜 본다. 손님 역할은 저장소의
`apps/delegated-agent`가 한다. [MCP 연결 가이드](mcp-guide.md) §2–3대로 권한을 서명하고
`.env`를 채운 뒤, `SELLER_URL`만 자기 서버로 바꿔 경로를 넘긴다.

```bash
cd apps/delegated-agent
SELLER_URL=http://127.0.0.1:3000 FACILITATOR_URL=https://facilitator.mapae.io bun run index.ts /api/report
```

```
delegated agent 0x…
target          http://127.0.0.1:3000/api/report
limit           …
402 → …
OK
transaction     0x…
```

넷째 줄은 `402 → 0.01 mUSDC to 0x…`처럼 금액과 받는 주소를 적는다. `mUSDC`는 이 문서가 tUSDC라고 부르는 테스트 토큰의 온체인 심볼이다.

`transaction`의 해시를 [탐색기](https://sepolia-explorer.giwa.io)에서 열면 지불 계정에서
`payTo`로 간 이전 한 건이 보인다. `AGENT_ALLOWED_PAY_TO`를 설정해 두었다면 자기 `payTo`가
그 목록에 있어야 에이전트가 서명한다. 실패 코드는 MCP 연결 가이드의 표와 이 문서 §9에서
찾는다.

## 4. 매니페스트 — `/.well-known/mapae.json`

`mapaeManifest`가 내는 문서다. 에이전트와 마패 마켓플레이스(§4-1)가 "이 서버에서
무엇을 얼마에 파는가"를 읽는 자리다.

```json
{"version":1,"name":"내 리포트 API","owner":"0x…","chain":"eip155:91342",
 "asset":"0xcfeb694719A09caeb80798e2011298F29CDa4e92",
 "facilitator":"https://facilitator.mapae.io",
 "endpoints":[
   {"method":"GET","path":"/reports/:id","price":"1.00","description":"리포트 한 건","payTo":"0x…"},
   {"method":"GET","path":"/reports/daily","price":"0.01","description":"일일 리포트","payTo":"0x…"}]}
```

`endpoints`에는 유료 `GET` 경로가 경로순으로 실린다. `app.basePath()`나
`app.route()`로 붙인 앱도 포함한다. `app.use("/api/*", …)`는 그 패턴의 `GET`으로
표시한다. 경로마다 `payTo`가 다를 수 있다. `HEAD`는 가격만 조회한다.
본문에 따라 주문이 달라지는 `POST` 등은 과금 전에 `405`로 거부하므로 별도 경로에서 처리한다.
문서는 매니페스트에 첫 요청이
왔을 때 한 번 읽어 두고 그대로 낸다 — Hono는 첫 요청이 매칭된 뒤로는 라우트 추가를
거부하므로, 그때 본 것이 서버가 가진 전부다. `price`·`payTo`·`description`은
페이월을 만드는 시점에 검사한다 — 틀린 값은 손님이 아니라 프로세스를 멈춘다.

매니페스트의 옵션은 다음과 같다.

| 옵션 | 뜻 |
|---|---|
| `name` | 필수. 서버의 이름. 비어 있으면 부팅이 멈춘다 |
| `app` | 필수. 페이월을 올린 Hono 앱. `endpoints`를 여기서 읽는다 |
| `owner` | 선택. 이 서버를 운영하는 지갑의 공개 주소. 주면 체크섬 형태로 `owner` 칸에 실리고, 주지 않으면 칸이 없다. 마켓플레이스 등록에 필요하다(§4-1). `@mapae/seller` 0.2.0에 있는 옵션이다 |
| `facilitator` | 선택, `mapaeManifest`에만 있다. 기본 `https://facilitator.mapae.io`. `mapae.manifest`는 `createMapae`의 facilitator를 쓴다 |

`owner`는 주소이고 키가 아니다. 영(0) 주소나 주소가 아닌 값 — 개인키 포함 — 은 부팅을
멈추고, 오류 문장은 그 값을 되풀이하지 않는다.

### 4-1. 마켓플레이스에 올리기 — `marketplace.mapae.io`

[판매자 센터](https://marketplace.mapae.io/ko#sell)에서 지갑으로 로그인해 가게를 연다.
로그인 서명(SIWE)은 소유자를 확인하는 용도다. 상품은 [상점 목록](https://marketplace.mapae.io/ko#browse)과
[AI 마켓](https://marketplace.mapae.io/ko)에 노출된다. 가격은 GIWA Sepolia의 테스트 토큰
tUSDC 기준이다. 체인과 구매 화면의 심볼은 `mUSDC`다.

구매자는 웹에서 예산을 정하고 상품을 찾을 수 있다. **구매 확인** 화면은 최신 가격과
수취 주소를 보여 준다. 웹 에이전트는 등록한 가격과 수취 주소가 결제 제안과 정확히
일치해야 지갑 서명을 요청한다. 상품을 변경하면 구매자는 새 조건을 확인해야 한다.
판매자 응답은 최대 16 KiB까지 텍스트로 표시한다. 실행할 코드나 추가 서명 요청을 넣지 않는다.

파는 방법은 둘이다.

| | 호스팅 가게 | 내 서버 연결 |
|---|---|---|
| 필요한 것 | 지갑과 받을 주소 | `@mapae/seller`로 페이월을 올린 공개 HTTPS 서버 |
| 상품이 있는 곳 | `https://seller.mapae.io/s/<가게 주소>/<상품 경로>` | 내 서버의 유료 `GET` 경로 |
| 구매자가 받는 것 | 주문 코드가 담긴 티켓 | 내 핸들러의 응답 |
| 결제가 가는 곳 | 가게에 적은 받는 주소 | 내 서버가 402로 요구한 `payTo` — 요청도 내 서버로 바로 간다 |
| 상품을 고치는 곳 | 마켓플레이스 화면 | 내 서버. 고친 뒤 **서버에서 다시 불러오기** |

**호스팅 가게 — 서버 없이.** 가게 주소, 가게 이름, 받는 주소를 적어 가게를 열고, 상품마다
경로·이름·설명·가격을 적는다. 받는 주소 칸에는 주소만 넣는다 — 개인키는 주소 모양이 아니라
거절되고, 저장되거나 되돌아오지 않는다. 상품은 판매 중과 내림 사이를 오갈 수 있고, 판매
중인 상품이 하나 이상 있는 가게가 둘러보기에 나온다. 결제가 정산되면 구매자의 에이전트는
마패가 운영하는 호스팅 상점과 같은 티켓을 받는다.

**내 서버 연결.** 순서는 넷이다.

1. 서버에 `@mapae/seller`를 설치하고 팔 경로마다 페이월을 올린다(§2).
2. `mapae.manifest()`의 `owner`에 마켓플레이스에 로그인한 지갑 주소를 적는다.

   ```ts
   app.get(MAPAE_MANIFEST_PATH, mapae.manifest({name: "내 리포트 API", app, owner: "0x…"}));
   ```

3. 서버를 공개 `https://` 주소에 배포한다.
4. 판매자 센터의 **내 서버 연결**에 가게 주소와 서버 주소를 적는다. 서버 주소는
   `https://`와 도메인 이름뿐이다 — 경로, 포트, IP 주소는 받지 않는다.

마켓플레이스는 그 서버의 `/.well-known/mapae.json`을 직접 읽는다. 리디렉션을 따라가지
않고, 5초 안에 `application/json`으로 온 64KiB 이하의 답만 읽는다. 등록되는 조건은 셋이다.

- 매니페스트의 `owner`가 로그인한 지갑이다. `owner`는 서버 코드를 고칠 수 있는 사람만 넣을
  수 있으므로, 이 일치가 등록하는 사람이 그 서버를 운영한다는 증명이다. `owner`가 없으면
  `owner_missing`, 다른 지갑이면 `owner_mismatch`다.
- `facilitator`가 `https://facilitator.mapae.io`이고, `chain`과 `asset`이 GIWA Sepolia의
  tUSDC다. 다른 facilitator는 `facilitator_unsupported`다.
- 올릴 수 있는 경로가 하나 이상 있다. 없으면 `no_listable_endpoints`다.

`endpoints` 가운데 목록에 오르는 것은 아래를 모두 만족하는 항목이고, 앞에서부터 30개까지다.

| | |
|---|---|
| 메서드 | 구체적인 경로의 `GET`만 등록한다 |
| 경로 | 고정된 경로. `:param`과 `*`가 없고, 슬래시 사이에 영문·숫자와 `. _ ~ -`만 있으며 200자 이하 |
| 가격 | `0.01`부터 `10.00`까지 |
| 설명 | 보이는 글자 1~200자의 한 줄. 줄바꿈·탭·폭 없는 문자·방향 제어 문자가 없고, 글자나 숫자가 하나 이상 있다 |

서버 이름(`name`)은 같은 규칙의 한 줄이고 2~60자다. 조건에 맞지 않는 경로는 목록에서
빠지고, 화면이 빠진 개수를 알려 준다. 빠진 경로도 페이월로는 그대로 동작한다. 목록에서
상품의 이름은 경로의 `description`이고, 상품마다 그 경로의 전체 URL과 `payTo`가 함께
기록된다. 가게 이름과 상품 이름에는 마패·GIWA·"공식" 같은 운영자 낱말을 쓸 수 없다.
서버 하나는 가게 하나로만 등록된다 — 이미 등록된 서버 주소는 `origin_taken`이다.

**서버에서 다시 불러오기**는 매니페스트를 다시 읽어 목록을 그 내용으로 바꾼다. 이때도
`owner`를 다시 확인한다. 서버에서 가격이나 `payTo`를 바꿨다면 다시 불러와야 한다 — 목록에
적힌 값과 서버가 요구하는 값이 다르면 구매자의 에이전트가 결제하지 않는다(아래). 매니페스트에서
사라진 경로는 내려가고, 다시 실리면 다시 오른다.

한도는 다음과 같다.

| | |
|---|---|
| 지갑 하나의 가게 | 3곳. 호스팅 가게와 연결한 서버를 합쳐 세고, 정지된 가게도 센다 |
| 호스팅 가게의 상품 | 30개. 내린 상품도 센다 |
| 연결한 서버의 경로 | 30개 |
| 가격 | `0.01` ~ `10.00`, 소수점 아래 6자리까지 |
| 가게 주소 | 영문 소문자·숫자·하이픈 3~40자. 나중에 바꿀 수 없고, 일부 주소는 예약되어 있다 |
| 이름 · 설명 | 가게 이름과 호스팅 상품 이름 2~60자, 호스팅 상품 설명 200자까지 |

**Claude Desktop에서 구매할 때.** 마패 확장은 다른 서버의 URL을 받으면 먼저
마켓플레이스에 그 URL이 등록된 상품인지 묻는다. 등록되지 않은 URL에는 요청을 보내지 않는다
(`NOT_LISTED`). 등록된 URL이면 서버가 낸 402 오퍼를 목록과 맞춰 본다 — `payTo`가 목록의
주소와 같고 금액이 목록의 가격 이하일 때만 서명한다. 어긋나면 서명하지 않는다
(`OFFER_MISMATCH`). 서버의 응답은 앞 16KiB까지만 에이전트에게 전달되고, 판매자가 쓴
콘텐츠라는 표시가 붙는다. 구매자 쪽 절차는 [MCP 연결 가이드](mcp-guide.md) §1.1에 있다.

**운영자의 보류와 정지.** 운영자는 새 가게 등록을 닫거나, 새 가게가 검토를 거친 뒤에
목록에 오르게 할 수 있다. 검토 대기 중인 가게는 승인되기 전까지 구매자에게 보이지 않는다.
운영자는 가게 하나나 상품 하나를 정지할 수도 있다. 정지된 가게와 상품은 목록에서 빠지고,
호스팅 상품은 팔리지 않으며, 연결한 서버의 URL은 등록되지 않은 URL로 답해진다. 정지된
가게는 주인이 고칠 수 없다. 이미 정산된 주문의 티켓은 가게가 내려간 뒤에도 그 코드로
조회된다.

### 4-2. 입력값이 있는 API 판매하기

지역별 가격 API를 예로 들자. 매니페스트에는 고정 경로 `/prices`를 공개한다.
[판매자 센터](https://marketplace.mapae.io/ko#sell)에서 해당 외부 상품의 **입력값과 결과 검수**을 열고
`region`과 `id`를 선택해 저장한다. 구매자가 두 값을 입력하면 서명 전 402 조회와
서명 후 요청이 모두 `GET /prices?region=Brisbane&id=42`로 간다. 호스팅 티켓에는 입력을 붙일 수 없다.

- `q`, `region`, `id`, `date`, `lang`, `symbol`, `category`, `city`, `page` 중 최대 4개를 고른다. 고른 항목은 모두 필수이며 각각 최대 80자다.
- 날짜는 `2026-12-13` 형식, 언어는 `ko`나 `en-AU` 형식, 페이지는 1부터 9999까지다. URL·개인정보·지갑 키를 넣지 않는다. 쿼리 값은 판매자 서버에 전달된다.
- 결제 미들웨어 앞에서 입력을 검증한다. 지원하지 않는 지역이나 상품이면 결제를 받기 전에 거절한다. 응답이 달라지는 값은 모두 쿼리에 포함하고 `paymentIdentifiers`로 중복 청구를 관리한다.
- 모든 입력에 같은 등록 가격과 수취 주소를 적용한다. 서로 다른 가격은 경로와 상품을 나눠 등록한다. 저장한 필드나 가격이 바뀌면 기존 조건으로 새 결제를 보낼 수 없다.

**결과 조건**은 외부 상품별로 정한다. 예를 들어 `{"report":{"city":"서울","price":0,"asOf":"2026-12-27T09:00:00+09:00"}}`를 제공한다면 필수 항목에 `report.city, report.price, report.asOf`를 입력한다.
영문으로 시작하는 키를 점으로 이어 4단계까지 지정할 수 있다. 항목은 최대 6개다. 숫자 0과 불리언 false는 값으로 인정한다. 경로가 없거나 값이 비어 있으면 미충족으로 표시한다. 비워 둔 상품의 내용은 구매자가 직접 확인한다.

시점이 중요한 보고서는 **보고서 기준 시각 검사**를 켜고 `report.asOf`를 선택한다. 예를 들어 허용 차이가 15분이면 정산 블록 시각 전후 15분 안의 값만 인정한다.
초와 시간대를 포함한 ISO 8601을 사용한다. 재전달 시에도 처음 정산한 시각을 기준으로 검사한다. 새로 저장한 조건은 새 주문부터 적용된다.

**가격 변동 시 추가 구매**를 제공하려면 응답에 `{"data":{"price":12.50}}`처럼 숫자 필드를 넣는다.
구매자가 [작업 관리](https://marketplace.mapae.io/ko#tasks)에서 첫 상품으로 가격 API를, 두 번째로 분석 상품을 추가한다.
**첫 API의 값이 바뀌었을 때만**을 선택하고 `data.price`와 기준값 `12.50`을 입력한다.
실행 조건을 통과한 회차마다 첫 API가 결제된다. 첫 회에는 기준값, 이후에는 바로 전 회차와 비교한다.
같은 값이거나 비교할 수 없으면 후속 결제와 AI 처리는 건너뛴다. 숫자는 0 이상, 정수부 최대 12자리, 소수부 최대 6자리다.
첫 API의 값은 다음 상품에 전달되지 않는다. 각 상품의 요청 입력은 승인할 때 확정한다.

### 4-3. 판매 통계 읽기

판매자 센터에서 가게와 기간(7일·30일·90일)을 선택한다. 날짜는 UTC 기준이다.
호출은 마켓을 거친 서로 다른 결제 서명 중 HTTP 2xx 응답을 받았거나 정산이 확인된 건수다. 두 기록이 모두 없는 제출, 402 확인과 개발자 진단은 제외한다.
판매자 서버가 정상 응답한 건과 체인에서 정산이 확인된 건은 따로 표시한다.
같은 거래에서 위임 사용과 지정 토큰의 수취인·금액까지 확인한 주문만 정산 합계에 넣는다.
선택한 기간에 두 번 이상 정산한 지불 계정을 재구매자로 센다. 최근 100건은 CSV로 내려받을 수 있다.
집계 시작 전 주문과 판매자 서버로 직접 들어온 호출은 포함하지 않는다.

최근 주문의 **응답·결과 검수**에서 정산, 첫 HTTP 응답, 보관, 내용 검사, 수령 기록을 각각 확인한다. 판매자 화면과 CSV에는 구매자의 결과 본문과 AI 분석을 싣지 않는다. HTTP 200이어도 빈 본문이나 오류, 잘린 응답, 필수 항목 누락은 별도로 표시한다.

**재전달 요청**은 통계 기간과 별도로 오래된 순서로 최대 100건을 표시한다. 판매자 지갑으로 로그인한 뒤 원래 상점·상품·수취인·URL과 주문의 트랜잭션을 확인한다.
기존 결과가 있으면 주문 당시의 검수 조건에 맞는 텍스트나 JSON을 64 KiB 이내로 전달한다. 결제 헤더, 서명, 비밀 키, 고객 정보는 제외한다. 원본이 없다면 판매자에게 요청이 남아 있는 상태에서 구매자와 처리 방법을 협의한다.
유료 API는 다시 호출하지 않는다. 같은 요청에 중복 답변을 보낼 수 없고, 구매자가 수령한 결과는 교체할 수 없다. 호스팅 티켓은 구매자가 [내 주문](https://marketplace.mapae.io/ko#orders)에서 기존 발급 기록을 다시 받을 수 있다.

처음에는 지갑으로 로그인한다. **패스키 추가**를 마치면 다음부터 패스키만으로 내 통계와 작업 결과를 읽고
남은 결제를 중지할 수 있다. 상점 수정, 작업 등록·재개와 패스키 관리는 지갑 인증이 필요하다.

### 4-4. 서명 없이 연동 확인하기

[개발자 도구](https://marketplace.mapae.io/ko#developers)에서 공개 상품을 선택하고 필수 입력값을 채운 뒤 진단을 실행한다.
마켓이 최신 등록 상태와 결제 중계 서명자를 조회해 판매자의 HTTP 402 제안과 대조한다.
진단은 실제 GET 요청을 보내지만 결제 서명을 보내지 않는다. 매니페스트 검사란에 붙여 넣은 문서는 브라우저에서 검사한다.

[Python 모듈](https://marketplace.mapae.io/sdk/mapae.py)을 예제 옆에 저장하고 Python 3.10 이상에서 실행한다.
예제의 두 이름은 자신의 공개 가게 주소와 상품 경로로 바꾼다. 실제 선택한 상품으로 만든 코드도 개발자 도구에서 복사할 수 있다.

```python
import mapae

item = mapae.quote("my-shop", "prices")["listing"]
print(mapae.diagnose(item, {"region": "Brisbane", "id": "42"}))
print(mapae.checkout_url("my-shop", "prices", "ko"))
```

[JavaScript 모듈](https://marketplace.mapae.io/sdk/mapae.mjs)은 Node.js 20 이상이나 Bun에서 실행한다.

```js
import {quote, diagnose, checkoutUrl} from "./mapae.mjs";

const {listing} = await quote("my-shop", "prices");
console.log(await diagnose(listing, {region: "Brisbane", id: "42"}));
console.log(checkoutUrl("my-shop", "prices", "ko"));
```

결제 링크에는 상품 식별자만 넣는다. 구매자가 페이지를 열어 입력값, 최신 가격과 수취인을 확인한 뒤 지갑으로 승인한다.
두 모듈에서 `shops()`, `shelf(slug)`, `data("network")`도 실행할 수 있다.
`text("summarize", 문장, "ko")`는 Workers AI를 사용한다. 429 응답이면 `Retry-After`만큼 기다린다.

## 5. 에이전트가 보는 것

1. 에이전트가 경로를 부르면 402와 오퍼를 받는다.
2. 오퍼의 `facilitatorAddresses`가 자기가 신뢰하는 목록과 겹치는지 보고, 소유자가
   서명해 둔 기간 한도 안에서 이 결제 하나짜리 leaf 위임을 서명한다.
3. 같은 경로를 `Payment-Signature` 헤더와 함께 다시 부른다.
4. 미들웨어가 facilitator에 `/verify`(시뮬레이션) → `/settle`(브로드캐스트)을 차례로
   묻고, 정산이 확인된 뒤에야 핸들러를 실행한다 — **settle-before-serve**.
5. 응답에는 핸들러의 본문과 `Payment-Response` 헤더(정산 tx 해시, facilitator가
   해시를 주지 않았으면 스펙대로 `""`)가 같이 실린다.

에이전트는 호출마다 서명하지 않아도 되는 손님이다 — 소유자가 정한 기간 한도 안에서
반복 결제한다. 그 손님을 만드는 쪽의 절차가 [MCP 연결 가이드](mcp-guide.md)다.

## 6. 첫 정산 — `onSettled`

```ts
mapaePaywall({
    payTo: PAY_TO,
    price: "0.01",
    description: "일일 리포트",
    onSettled: async (receipt) => {
        // receipt.intent      이 결제의 고유 키(facilitator의 재생 캐시와 같은 값)
        // receipt.payer       낸 쪽의 루트 위임자 주소
        // receipt.amount      "0.01"  (tUSDC)
        // receipt.transaction GIWA tx 해시 — https://sepolia-explorer.giwa.io/tx/<해시>
        // receipt.replayed    이 호출이 정산한 게 아니다 — facilitator가 자기 기록으로
        //                     답했거나, 결제 식별자 바인딩이 이미 남긴 결제로 답했다
        // intent당 한 행 — 같은 결제를 다시 제시해 받아 갈 때도 불린다
        await ledger.insert(receipt);
    },
});
```

`onSettled`는 핸들러보다 **먼저** 돈다. 잔액은 이미 움직였으므로 콜백이 던져도 손님은
받는다 — 던진 오류는 로그로만 남는다. 장부는 여기서 쓴다. 같은 영수증은 핸들러 안에서
`c.get("mapaeReceipt")`로도 읽을 수 있다.

`receipt.replayed`는 **배송 게이트가 아니다.** 첫 시도가 `settlement_pending`으로 끝나고
나중 호출이 청구를 마무리하면 성공한 답이 전부 `replayed`다 — 그것으로 배송을 막으면
받은 돈의 판매를 거절한다. 중복 배송은 `receipt.intent` 한 건당 한 행으로 막고, 이 값은
"다른 호출이 이 일을 했다"로만 읽는다.

정산 트랜잭션에는 위임 전체가 실려 있어서, 체인을 읽는 누구나 이미 정산된 결제의 헤더를
다시 만들 수 있다. 페이월이 이것을 막는다: 한 결제는 그 결제에 **가장 먼저 묶인**
`payment-identifier`로만 더 나아간다. 이미 묶인 결제를 다른 이름으로 낸 요청은
facilitator에 묻기 전에 `409 payment_identifier_settled`
(`detail: payment_bound_to_earlier_identifier`)이고, 묶인 적 없는 결제를 facilitator가
`replayed`로 답하면 `409 payment_identifier_settled`다. 식별자는 체인에 오르지 않고
구매자의 것이 먼저 묶이기 때문이다. 식별자 없이 온 결제에는 페이월이 아무에게도 알리지
않는 이름을 대신 묶으므로, 그 구매자는 첫 답만 받고 재시도는 받지 못한다.

**결제 한 건은 요청 하나를 산다.** 오퍼에는 경로가 들어 있지 않아 같은 가격·같은
`payTo`의 경로 둘은 오퍼가 같지만, 페이월이 결제를 요청 URL에 묶으므로 한 경로에서 낸
결제로 다른 경로를 열지 못한다.

핸들러가 정산 뒤에 던지면 손님은 그 오류와 함께 성공 영수증을 받는다 — 돈은 움직였고
자원은 나가지 않았다. 같은 헤더를 같은 식별자로 다시 제시하면 정산 없이 핸들러가 다시
돈다. `HEAD` 요청은 결제 헤더가 실려 있어도 정산하지 않고 오퍼로 답한다.

### 6-1. 결제 식별자 바인딩 — `paymentIdentifiers`

`receipt.intent`는 **서명된 리프 하나**의 이름이다. 손님의 에이전트가 답을 못 받고 다시
낼 때는 새 리프로 서명하므로 intent가 달라지고, 그러면 장부의 한 행도 facilitator의
기록도 두 시도를 같은 결제로 보지 못한다. 두 시도를 잇는 이름이 x402의
`payment-identifier`다. 모든 페이월이 402에 이 확장을 광고하고, 실려 온 id를 읽어 그
요청(지문)과 그 결제(intent)에 묶는다.

**기본값은 메모리다.** 아무것도 주지 않으면 프로세스에 하나인 메모리 바인딩을 모든
페이월이 함께 쓴다(최근 10만 건). 베낀 헤더는 이것으로 막힌다 — 재시작 뒤에도 그렇다. 처음 보는
프로세스에 정산된 결제가 오면 facilitator가 그것을 재생으로 답하고, 방금 묶인 이름으로
온 재생은 거절된다.

메모리가 지키지 못하는 것은 둘이다. 첫 답을 못 받은 손님이 재시작 뒤에 같은 헤더를 다시
내면, 낸 돈의 자원을 받지 못한다. 그리고 그 결제의 행을 잃은 프로세스에 지어낸 식별자로
온 복사본은, 첫 제시가 우연히 미결(`/settle` 응답 유실)로 끝났다면 두 번째 제시에서 자원을
받는다 — 프로세스는 그것을 손님의 미결 시도와 구별하지 못한다. 손님의 행을 가진 영속
바인딩은 그 복사본을 facilitator에 묻기 전에 거절한다. 둘 다 지키려면 바인딩을 디스크나
DB에 둔다.

```ts
import type {PaymentIdentifierBinding} from "@mapae/seller";

const paymentIdentifiers: PaymentIdentifierBinding = {
    // id를 이 요청(지문)과 이 결제(intent)에 묶는다. 정산보다 먼저 불린다.
    //   {kind: "new", created}  — 그대로 정산한다. created는 이 호출이 행을 만들었을 때만
    //                             true다. 같은 요청·같은 리프의 기존 행이면 false
    //   {kind: "full"}          — 새 id를 받을 수 없어 검증 전에 503을 반환한다.
    //   {kind: "conflict"}      — 같은 id에 다른 요청이나 다른 리프 → 409.
    //                             그 id로 이미 정산된 결제가 있으면 `settled`에 실어 준다
    //   {kind: "settled"}       — 이미 낸 결제 → 다시 정산하지 않고 그 결과로 답한다
    bind: (payment) => bindings.bind(payment),
    // 아무도 청구되지 않고 끝난 시도의 행을 지운다. 페이월이 방금 만든, 정산되지 않은
    // 행에만 불린다 — 같은 id의 요청이 모두 끝난 뒤에
    release: (id) => bindings.release(id),
    // 이 결제(intent)에 가장 먼저 묶인 id. 없으면 null. 묶인 순서로 답한다
    first: (paymentIntentId) => bindings.first(paymentIntentId),
    // 정산이 성공한 뒤에만 불린다. 지불자와 해시를 남긴다
    record: (settlement) => bindings.record(settlement),
};

mapaePaywall({payTo: PAY_TO, price: "0.01", description: "일일 리포트", paymentIdentifiers});
```

`bindings`는 판매자의 저장소다. id마다 한 행이고, 칸은 지문·intent·묶인 순서, 그리고
정산된 뒤의 지불자와 해시다. 네 메서드가 모두 필수이고, 값을 바로 돌려줘도 Promise로
돌려줘도 된다 — SQLite든 Postgres든 Redis든 같은 포트다. 다섯째
`delivered(paymentIntentId)`는 선택이다 — 그 결제로 산 것을 이미 내보냈다는 판매자 자신의
기록이 있을 때 구현하면, 내보낸 결제는 정산된 행으로만 답한다.

지문은 scheme·network·asset·금액·`payTo`·**자원 URL**·메서드를 sha256으로 접은 값이다.
자원 URL은 오리진과 쿼리까지 포함한다 — 같은 경로라도 쿼리가 다르면 다른 요청이고,
한 번 낸 값으로 다른 답을 받아 가지 못하게 하려면 그래야 한다.

`bind`는 서명 검증보다 먼저 실행한다. 청구되지 않았다고 확인된 시도의 새 행만
`release`로 해제한다. 미확정 건은 청구되지 않았다고 볼 근거가 아니므로 행을 남긴다. 호스팅
상점과 메모리 저장소는 최근 10분 안에 묶인 미확정 건이 5,000개면 새 식별자에만
`503 payment_queue_full`을 반환한다. 더 오래된 건은 새로 정산될 수 없어 이 수에 들지
않는다. 메모리 저장소는 그런 건을 최근 100,000개까지만 보관한다. 기존 식별자의 재조회와
지연 정산은 계속 처리한다. 운영에서는 미확정 수와 가장 오래된 건의 시각을 확인하고 원래
거래의 원장과 영수증을 대조한다.

id는 **서명되지 않는다.** 중간에 누가 바꿔 칠 수 있으므로 멱등성 힌트일 뿐 인증이 아니고,
"이 손님이 맞는가"는 언제나 `receipt.intent`와 `receipt.payer`로 판단한다.

바인딩은 **선착순**이다. 막는 것은 정산이 끝난 뒤 체인에서 다시 만든 헤더다 — 거기에는
id가 없다. 정산되기 전에 헤더를 손에 넣은 쪽이 자기 id로 먼저 제시하면 그쪽이 먼저 묶이고,
바인딩은 그것을 가려내지 못한다. 그 창은 leaf의 만료로 닫힌다 — 오퍼의
`maxTimeoutSeconds`이고, `@mapae/seller`의 오퍼는 60초다(프로토콜 상한 300초).

헤더를 **통째로**(id까지) 손에 넣은 쪽은 다르다. 구매자와 구별되지 않고, 정산 뒤에도
저장된 결과로 자원을 받는다 — 만료가 이것을 닫지 않는다. 그래서 결제 헤더를 로그에
남기거나 다른 origin으로 넘기지 않는 것은 판매자와 손님의 몫이고, 한 번만 내보낼 자원은
`receipt.intent`로 중복 배송을 막는다.

**운영 데이터 보존**  호스팅 상점과 정산 서비스는 스키마 7을 사용한다. 다른 버전의
기존 DB는 기동 시 거부한다. 빈 DB 생성과 시드 재실행은 폐기 가능한 개발 환경에서만 한다.
운영에서는 쓰기를 중단하고 원본 DB와 WAL·SHM을 보존한다. [운영 절차](https://github.com/kooroot/Mapae/blob/main/scripts/ops/README.txt)에
따라 별도 저장소의 암호화 백업을 새 경로로 복원하고 무결성 및 외래 키를 검사한다.
주문·티켓·정산 원장·식별자·가스 예산과 체인 영수증 및 nonce를 대조한다.
복원 검증이 실패하거나 미확정 건에 대한 근거가 부족하면 배포를 중단한다. 일치하는
코드와 검증된 데이터가 준비될 때까지 새 결제를 받지 않는다.

## 7. 공개 facilitator — `https://facilitator.mapae.io`

| 경로 | 인증 | 역할 |
|---|---|---|
| `GET /supported` | 없음 | 어떤 체인·방식을 정산하는지. `eip155:91342`와 signer 주소가 돌아오면 정상 |
| `GET /health` | 없음 | 지금 결제를 받을 수 있는지. 받을 수 있으면 200, 아니면 503 |
| `POST /verify` | 없음 | 위임 시뮬레이션. 아무것도 청구하지 않는다 |
| `POST /settle` | 없음 | 위임 실행(redeem)과 tUSDC 이전 브로드캐스트 |

`/verify`와 `/settle`은 같은 본문을 받는다. `paymentPayload`는 손님이 보낸 결제 헤더를
디코드한 값이고, `paymentRequirements`는 판매자가 낸 오퍼의 `accepts` 항목이다.
`@mapae/seller`가 이 호출을 대신 하므로 직접 부를 일은 미들웨어 없이 붙일 때뿐이다.

```json
{"x402Version": 2, "paymentPayload": {"…": "…"}, "paymentRequirements": {"…": "…"}}
```

| 경로 | 성공 | 거절 |
|---|---|---|
| `/verify` | `{"isValid": true, "payer": "0x…"}` | `{"isValid": false, "invalidReason": "delegation_rejected"}` |
| `/settle` | `{"success": true, "transaction": "0x…", "network": "eip155:91342", "payer": "0x…"}` | `{"success": false, "transaction": "", "network": "eip155:91342", "errorReason": "delegation_rejected"}` |

거절도 HTTP 200이다. 이유는 `invalidReason`·`errorReason`의 낱말 하나로 오고, 낱말마다
할 일은 [기술자료 §3 에러 모델](tech/03-error-model.md)의 표에 있다. 실패 답 가운데
`transaction`에 해시를 싣는 것은 `settlement_pending`과 채굴된 결과 둘
(`settlement_reverted`, `vendor_not_credited`)이고, 이 둘에는 `payer`도 실린다. 앞선 호출이
이미 처리한 결제에 대한 성공 답에는 `"replayed": true`가 더 붙는다.

200의 예외는 하나다. 판정을 내리지 못한 `/verify` — 준비 검사 실패, 시뮬레이션 중 RPC
무응답이나 노드 자신의 오류, 동시 준비 한도 초과 — 는 503 `facilitator_not_ready`로 답한다. `/settle`은 같은 경우에도 200에
`errorReason: "facilitator_not_ready"`다.

- 인증이 없다. 어느 서버든 지금 바로 부를 수 있고, 등록도 키도 필요 없다.
- 정산 tx의 가스는 마패의 relayer가 낸다. 판매자도 손님도 ETH가 필요 없다.
- 건당 상한은 `MAX_SETTLEMENT_AMOUNT` 기본 **10.00 tUSDC**다. 그보다 비싼 `price`는
  `/verify`에서 거절된다(아래 402 오퍼 재발행).
- 수취는 `payTo`로 직접 간다. 마패는 자금을 보관하지도, 환전하지도 않는다.
- `/verify`와 `/settle`은 호출자 주소별로 요청을 제한한다. `facilitator`가 루프백에
  있으면 — 자기 주소를 볼 수 없는 유일한 호출자 — 페이월이 손님의 `CF-Connecting-IP`를
  `X-Mapae-Client-IP`로 두 호출에 실어 보내 서버가 아니라 손님으로 센다. 원격
  facilitator(`facilitator.mapae.io` 포함)에는 손님에 대해 아무것도 알리지 않는다.

```bash
curl -s https://facilitator.mapae.io/supported
```

## 8. 실제 돈이 아니다

들어오는 것은 GIWA Sepolia의 테스트넷 잔액(tUSDC)이다. 바꿀 수 없고, 원화 환전·정산
일정·세금계산서를 약속하지 않는다. "돈을 받았다"고 말하지 않는다 — "테스트넷 잔액이
들어왔다", "결제 n건"이 정확한 말이다.

## 9. 문제가 생기면

| 응답 | 뜻 | 할 일 |
|---|---|---|
| `402` (헤더 없음) | 결제 헤더가 없다 | 정상. 에이전트가 낼 차례다 |
| `400 malformed_payment` | 헤더가 ERC-7710 결제가 아니거나, `payment-identifier`가 `[A-Za-z0-9_-]` 16–128자가 아니다. 영수증은 `invalid_payload`를 대고, 헤더 자체가 읽힌 경우에만 지불자를 댄다 | 에이전트 쪽 문제. `detail`이 사람이 읽을 이유를 말한다 |
| `409 payment_identifier_conflict` | 이 `payment-identifier`가 이미 다른 요청에 묶여 있거나, 아직 정산되지 않은 결제에 묶여 있다(`detail`이 어느 쪽인지 말한다). **이 요청으로** 청구된 것은 없고 오퍼도 다시 싣지 않는다 | 에이전트는 새 id로 낸다. 같은 id로는 무엇을 내도 같은 답이다 |
| `409 payment_identifier_settled` | 같은 요청인데 리프가 다르고, 그 id로는 이미 정산이 끝났다. 또는 이미 정산된 결제를 처음 낸 id 없이 다시 제시했다(`detail`이 `payment_bound_to_earlier_identifier`, `payment_already_delivered`, `replayed_without_identifier` 또는 `replayed_under_new_identifier`). 리프가 다른 경우의 영수증은 저장된 지불자와 해시를, `replayed_*`는 facilitator가 알려 준 해시를 대고, 나머지는 해시 없이 이 요청이 주장한 지불자를 댄다 | 다시 내지 않는다. 그 결제로 자원을 받으려면 **처음 낸 헤더 그대로**, 처음의 식별자로 다시 제시한다. 같은 식별자의 요청이 겹쳐도 `replayed_under_new_identifier`가 올 수 있다 — 앞선 요청이 답한 뒤 다시 제시한다 |
| `503 facilitator_unavailable` | `/supported` 또는 `/verify`에 닿지 못했거나, facilitator가 결제를 보지 않았다 — 요청 제한, 또는 실패한 준비 검사 — `/verify`든 `/settle`이든. 청구된 것은 없다 | `curl -s https://facilitator.mapae.io/supported`로 확인하고 같은 결제로 다시 시도 |
| `402` (오퍼 재발행) | facilitator가 위임을 거절했거나(만료, 한도 초과, 상한 10.00 초과, 오퍼 불일치), 아무도 청구되지 않은 정산 실패다. 새 leaf로 다시 낼 수 있으므로 오퍼를 다시 싣는다 | 손님의 위임을 확인. 가격이 상한 안인지 확인 |
| `504 settlement_unknown` | 결과가 확정되지 않았다 — 응답 유실, `settlement_pending`, `unexpected_settle_error`, 또는 채굴 실패 낱말이 아닌 사유로 해시를 댄 실패. **청구됐을 수 있다** | 영수증 헤더의 tx를 탐색기에서 확인한다. 손님이 **처음 낸 헤더 그대로**(같은 `payment-identifier`로) 다시 제시하는 것은 안전하다 — facilitator가 같은 결제로 알아보고 두 번 정산하지 않는다. 헤더에 `payment-identifier`가 실려 있었다면 그 결제의 결과로 답하고, id 없이 낸 결제였거나 그 사이 판매자 서버가 메모리 바인딩을 잃었다면(재시작) `409 payment_identifier_settled`로 답한다. 어느 쪽도 다시 청구하지 않는다. 에이전트에게 새로 서명시키지는 않는다 |
| `502 settlement_misdirected` | 정산이 채굴됐지만 `payTo`가 아닌 곳을 채웠다. **청구됐을 수 있다** | 영수증 헤더의 tx를 탐색기에서 확인. 오퍼를 다시 주지 않는다 |
| `404` | 페이월 뒤에 핸들러가 없다 | 미들웨어는 아무도 안 받는 경로에 값을 매기지 않는다. 라우트를 확인 |

결제를 **읽은** 뒤 거절하는 응답은 모두 x402 v2 `SettleResponse`를
`Payment-Response` 헤더(base64 UTF-8 JSON)에 함께 싣는다 — `success: false`와 §9 낱말
하나(`invalid_payload`, `settlement_pending`, `rate_limited`, `delegation_rejected` …).
성공 영수증과 실패 영수증은 모양이 다르다: `payer`는 성공에 항상 있고(움직인 돈이 누가
냈는지 모를 수는 없다) 실패에서는 없을 수 있다 — 헤더가 읽히지 않은 400은 지불자의
이름도 그 글자 안에 있었기 때문이다. `errorReason`은 그 거울상으로 실패에 항상 있고
성공에는 없다. 칸은 상태로 읽고 낱말로 읽지 않는다: `invalid_payload`는 400의 낱말이면서
facilitator가 오퍼와 어긋나는 `accepted`에 답하는 낱말이기도 해서, 지불자를 실은 402로
돌아오기도 한다.

영수증이 아예 없는 응답은 둘이다: 결제 헤더를 보내지 않은 요청(영수증이 될 결제가 없다),
그리고 `404` — 헤더를 읽기 전에 떠나므로 결제를 실은 요청도 여기서는 영수증을 받지 못한다.
어차피 그 결제를 받아 줄 핸들러가 없었기 때문이다. 모든 응답에 — 404까지 —
`Cache-Control: no-store`와 `Vary: Payment-Signature`도 붙어, 캐시가 결제한 본문을
미결제 요청에 주는 일이 없다.

해시를 댄 실패에는 오퍼를 다시 싣지 않는다. `vendor_not_credited`는 502, 그 밖은 504다 —
402 칸에 닿을 수 있는 낱말은 모두 "브로드캐스트 전에 거절됐다"고 주장하는데 해시는 그래도
무언가 나갔다고 말하기 때문이다. 예외는 `settlement_reverted` 하나로, 채굴된 revert라
자산이 움직이지 않았다.

`503`이 계속되면 서버 로그를 본다 — facilitator가 답하지 않았는지, GIWA를 정산하지 않는
facilitator인지 `[mapae] facilitator …` 한 줄로 남는다. 공개 facilitator는 `/verify`와
`/settle`을 호출한 서버 주소당 시간당 600건(결제 한 건이 두 번 부르므로 약 300건의 결제)으로
제한하므로, 원격 판매자가 넘기는 결제는
손님이 몇 명이든 판매자 서버 주소 하나로 세어진다.

부팅이 `payTo must be…`, `price must be…`, `description must not be empty`,
`facilitator must use HTTPS…`, `baseUrl must be an origin…`으로 멈추면 옵션 값의
문제다. facilitator URL은 루프백이 아닌 한 HTTPS여야 하고, `baseUrl`은 경로·쿼리 없는
origin이어야 한다.

## 10. 참고

- 참조 구현: `apps/delegated-seller` — 이 패키지 위에서 도는 두 상품짜리 셀러.
- 배포 주소: [배포 컨트랙트](deployed-contracts.md). tUSDC와 DelegationManager가 있다.
- 흐름의 근거: [기술자료 §2 결제 흐름](tech/02-payment-flows.md).
