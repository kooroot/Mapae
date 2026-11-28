/**
 * Delegated-agent runtime: env + files + on-chain verification, loaded once.
 *
 * Runs under plain Node as well as Bun — no Bun-only API is used, because the MCP server
 * that loads this is bundled to a single Node file for the Claude Desktop extension.
 * Bun's automatic `.env` load does not happen under Node; the host passes env itself.
 *
 * The parent permission context comes from one of two places:
 * - `PARENT_PERMISSION_CONTEXT` — inline, either the hex `permissionContext` itself
 *   (`0x…`) or the same JSON the file holds (`{"permissionContext":"0x…"}`). Wins when set.
 * - `PARENT_PERMISSION_CONTEXT_PATH` — a file holding that JSON (default
 *   `./open-agent.permission.json`).
 */
import {readFile} from "node:fs/promises";
import {createPublicClient, getAddress, isAddress, zeroAddress} from "viem";
import type {Account, Address, Hex} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {
    GIWA_SEPOLIA_CAIP2,
    MOCK_USDC,
    giwaSepolia,
    isLoopbackHost,
    parseNodeRpcUrl,
    permissionId,
    toTokenAmount,
    type Erc7710PaymentRequirements,
} from "@mapae/shared";
import {isPermissionContext, parseActiveDeploymentArtifactJson} from "./config.js";
import {parseFrameworkDeploymentManifestJson} from "./deployment-record.js";
import {verifyActiveFrameworkDeployment} from "./live-verifier.js";
import {decodeDelegations} from "@metamask/smart-accounts-kit/utils";
import {readDelegationStatus, summarizePermissionTerms} from "./delegation-status.js";
import type {DelegationStatus, PermissionTerms} from "./delegation-status.js";
import type {DelegatedLeafProvider, PreflightVerdict} from "./payment-client.js";
import {throttledHttp} from "./rpc.js";
import {createMapaeDelegationProvider} from "./x402.js";

const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Everything an autonomous delegated-payment agent needs, loaded once. Shared by
 * the CLI agent and the D5 MCP server so the env/file/verify glue exists in exactly
 * one place — two copies of it would drift the same way two copies of the domain do.
 */
export interface DelegatedAgentRuntime {
    account: Account;
    provider: DelegatedLeafProvider;
    /**
     * 서명 전 판정. 운영자가 env로 정한 런타임 지출 정책을 먼저 보고, 그것을 통과하면
     * enforcer의 남은 기간 잔량을 읽는다.
     *
     * 금액 하나가 아니라 요구사항 전체를 받는다 — 수취처 허용목록은 `payTo`를 봐야
     * 판정할 수 있고, 금액만 넘기는 시그니처로는 그 판정이 서명 뒤로 밀린다.
     *
     * 지출 정책에 대해서는 이것이 **선판정**이다. 실제 강제는 `provider`가 서명 직전에
     * 하므로(`AgentSpendGate.wrap`), 이 함수를 넘기지 않는 호출자도 한도를 벗어나지
     * 못한다.
     */
    preflight: (requirements: Erc7710PaymentRequirements) => Promise<PreflightVerdict>;
    /**
     * env에서 읽은 런타임 지출 한도. 보고용이다 — 강제는 `provider`가 서명 직전에 하고,
     * `preflight`가 그 거절을 읽을 수 있는 코드로 미리 돌려준다.
     */
    spendPolicy: AgentSpendPolicy;
    /**
     * 이 런타임이 든 부모 권한을 사람이 알아볼 수 있게 한 것. 키도 permission context
     * 원문도 담지 않는다 — `id`는 Studio가 같은 권한 카드에 찍는 값이다.
     */
    permission: AgentPermission;
    delegationManager: Address;
    trustedFacilitators: Address[];
    sellerUrl: URL;
    facilitatorUrl: URL;
    frameworkAdmin: Address;
    rpcUrl: string;
}

export interface AgentPermission {
    /** `permissionId(permissionContext)` — 예: `#A1B2C3D4`. */
    id: string;
    terms: PermissionTerms;
    /** 링크 전부의 온체인 상태(잔량·철회·유효 기간). 읽기만 하고, 실패하면 throw한다. */
    readStatus: () => Promise<DelegationStatus[]>;
}

export interface LoadDelegatedAgentRuntimeOptions {
    /** Defaults to process.env. */
    env?: Record<string, string | undefined>;
    /** Reads a file's UTF-8 text; defaults to node:fs/promises. Injectable for tests. */
    readTextFile?: (path: string) => Promise<string>;
    /**
     * The Framework verification step; defaults to `verifyActiveFrameworkDeployment`.
     * Code-level only — no env value reaches it — so a test can stand in for the pinned
     * runtime bytecode it cannot serve offline. Production callers never pass it.
     */
    verifyDeployment?: typeof verifyActiveFrameworkDeployment;
    /** Defaults to the global fetch (used only for the facilitator /supported call). */
    fetchImpl?: typeof fetch;
}

function readHttpUrl(
    env: Record<string, string | undefined>,
    name: string,
    fallback: string,
): URL {
    const value = env[name]?.trim() || fallback;
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new Error(`${name} must be an absolute HTTP(S) URL without credentials`);
    }
    const loopback = isLoopbackHost(url.hostname);
    if (url.protocol !== "https:" && !loopback) {
        throw new Error(`${name} must use HTTPS unless it is loopback`);
    }
    return url;
}

function readRpcUrl(env: Record<string, string | undefined>): string {
    return parseNodeRpcUrl(
        env.GIWA_SEPOLIA_RPC_URL?.trim() || giwaSepolia.rpcUrls.default.http[0],
    );
}

function readAddress(env: Record<string, string | undefined>, name: string): Address {
    const value = env[name]?.trim() ?? "";
    if (!isAddress(value)) throw new Error(`${name} must be an address`);
    const address = getAddress(value);
    if (address === zeroAddress) throw new Error(`${name} must not be zero`);
    return address;
}

function readAgentKey(env: Record<string, string | undefined>): Hex {
    const value = env.AGENT_PRIVATE_KEY?.trim() ?? "";
    if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
        throw new Error("AGENT_PRIVATE_KEY must be a 32-byte session key");
    }
    return value as Hex;
}

/* ------------------------------------------------------------------ *
 * 런타임 지출 정책
 * ------------------------------------------------------------------ */

/**
 * 운영자가 env로 정한 이 런타임의 지출 한도. 금액은 토큰 base unit이다.
 *
 * 온체인 caveat은 **속도**(기간 상한)와 **예산**(평생 총액)을 정하지만 어느 쪽도 한 세션의
 * 폭을 정하지 않는다 — 기간 상한 한 칸은 며칠치 예산을 담을 수 있고, 총액은 위임이 사는
 * 동안 전부 한 번에 나가도 막지 않는다. 잘못 든 자원 경로 하나가 그 예산을 한 세션에 쓰는
 * 것을 체인은 막지 않는다: 각 결제가 개별적으로는 전부 합법이기 때문이다. 세 한도는 그 폭을
 * 좁히는 운영자 쪽 장치이고, **최종 한도는 여전히 체인이다.**
 *
 * 미설정 칸은 `undefined`이며 그 한도는 없는 것으로 한다. 기본 숫자를 두지 않는 것은
 * 의도다 — 운영자가 정한 적 없는 예산을 코드가 정하면, 거절의 원인이 운영자가 읽을 수
 * 있는 어디에도 적혀 있지 않게 된다.
 */
export interface AgentSpendPolicy {
    /** 호출당 상한. 이 금액을 넘는 오퍼는 서명하지 않는다. */
    maxPerPaymentBase?: bigint;
    /**
     * 이 런타임 인스턴스가 서명할 수 있는 누적 총액.
     *
     * 세션 = 런타임 인스턴스의 수명 = MCP 서버 프로세스의 수명이다. 프로세스를 다시
     * 띄우면 누적은 0에서 다시 시작한다. 이 한도는 한 세션 안에서 잘못된 루프가 기간
     * 예산을 태우는 폭을 좁히는 장치이고 영속 예산 관리가 아니다 — 재시작을 넘겨 남는
     * 예산은 `apps/payment-scheduler`가 `maxTotalBase`로 DB에 들고 있다.
     */
    maxSessionTotalBase?: bigint;
    /** 서명을 허용할 수취처(체크섬). 미설정이면 판매자가 고른 `payTo`를 제한하지 않는다. */
    allowedPayTo?: readonly Address[];
}

/**
 * 금액 한도 하나를 읽는다. 미설정은 `undefined`, 잘못된 값은 예외다.
 *
 * 부팅에서 실패하는 쪽을 고른 이유: 오타 하나를 무시하고 넘어가면 런타임은 조용히
 * 무제한으로 돈다. 그 상태는 관측되지 않는다 — 한도가 걸리지 않는 것과 한도가 없는 것이
 * 밖에서 똑같이 보이기 때문이다. `FUND_AMOUNT_MUSDC`가 같은 방식으로 실패한다.
 */
function readSpendCap(
    env: Record<string, string | undefined>,
    name: string,
): bigint | undefined {
    const raw = env[name]?.trim();
    if (!raw) return undefined;
    let base: bigint;
    try {
        base = toTokenAmount(raw);
    } catch {
        throw new Error(
            `${name} must be a decimal ${MOCK_USDC.symbol} amount with at most ` +
                `${MOCK_USDC.decimals} fractional digits`,
        );
    }
    // `toTokenAmount`는 음수와 과다 소수를 이미 거절하지만 `"0"`은 통과시킨다. 0은 모든
    // 결제를 거절하는 한도이고, 그것을 원한다면 에이전트를 띄우지 않는 것이 맞다. 여기서
    // 받아 주면 "한도를 끄려면 변수를 비운다"는 규칙과 값 하나가 겹쳐 모호해진다.
    if (base <= 0n) {
        throw new Error(`${name} must be positive — unset the variable to remove the limit`);
    }
    return base;
}

/**
 * 수취처 허용목록. 쉼표로 구분한 주소 목록이고, 미설정은 `undefined`(제한 없음)다.
 *
 * 값이 있는데 주소가 하나도 남지 않는 경우(`","`)는 미설정으로 접지 않고 거절한다. 목록을
 * 적으려다 실패한 것이므로, 제한이 사라진 채 도는 것보다 부팅에서 멈추는 쪽이 맞다.
 */
function readPayToAllowlist(
    env: Record<string, string | undefined>,
    name: string,
): readonly Address[] | undefined {
    const raw = env[name]?.trim();
    if (!raw) return undefined;
    const entries = raw
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
    if (entries.length === 0) {
        throw new Error(`${name} is set but lists no address — unset it to allow any payTo`);
    }
    return entries.map((entry) => {
        if (!isAddress(entry)) throw new Error(`${name} entry is not an address: ${entry}`);
        const address = getAddress(entry);
        // 판매자 오퍼는 `assertErc7710Offer`가 이미 0 주소를 거절한다. 허용목록에 0을
        // 적는 것은 어떤 오퍼와도 맞을 수 없는 항목이므로 오타로 보고 거절한다.
        if (address === zeroAddress) throw new Error(`${name} must not list the zero address`);
        return address;
    });
}

/** 세 한도를 env에서 읽는다. 잘못된 값은 여기서 예외가 되어 부팅을 세운다. */
export function parseAgentSpendPolicy(
    env: Record<string, string | undefined>,
): AgentSpendPolicy {
    return {
        maxPerPaymentBase: readSpendCap(env, "AGENT_MAX_PAYMENT_MUSDC"),
        maxSessionTotalBase: readSpendCap(env, "AGENT_SESSION_BUDGET_MUSDC"),
        allowedPayTo: readPayToAllowlist(env, "AGENT_ALLOWED_PAY_TO"),
    };
}

/**
 * 한 런타임 인스턴스의 지출 정책 상태.
 *
 * **강제 지점은 `wrap`이 감싼 provider 하나다.** 그 안에서 판정과 예약이 같은 동기
 * 블록에 있다 — inner provider를 `await`하기 전에 판정하고, 통과한 금액을 그 자리에서
 * 누적에 더한다. 그 사이에 await가 없으므로 동시 호출이 끼어들 틈이 없다. 판정과 누적을
 * 두 호출로 나누면 그 틈이 생기고, 그때 세션 한도는 동시 호출 수에 비례해 무력해진다:
 * 예산 1.0에 5개 호출을 동시에 넣으면 다섯 건 모두 판정을 통과한 뒤 다섯 건 모두
 * 서명된다(측정값 5.0 tUSDC). MCP 서버는 tool 호출을 직렬화하지 않고, 서명된 leaf는
 * bearer 권한이라 사후에 회수할 수 없다.
 *
 * `judge`는 그 강제의 복사본이 아니라 **선판정**이다. 결제 루프가 서명 전에 물어보고
 * 거절을 `SPEND_POLICY_REFUSED`라는 읽을 수 있는 코드로 돌려주기 위한 것이고, 상태를
 * 바꾸지 않는다. 동시 호출에서 선판정을 통과한 뒤 서명 시점에 예산이 없어진 결제는
 * provider가 던지므로 `SIGNING_FAILED`로 나타나고, 그 `detail`이 어느 한도였는지
 * 이름으로 말한다. 강제가 늦는 것이 아니라 보고가 한 단계 거친 것이다.
 *
 * 예약을 `judge`에서 하지 않는 이유는 `judge`→서명이 한 쌍이라는 보장이 없기
 * 때문이다. `apps/payment-scheduler/scheduler.ts`의 `paymentExecutor`는 자기 provider
 * 안에서 `runtime.provider`를 부르는데, 그 앞의 스케줄 조건에 걸리면(`schedule
 * condition refused`) 서명까지 가지 않는다. `judge`가 예약했다면 그 거절마다 예산이 한
 * 조각씩 영구히 사라진다. 반대로 `preflight`를 넘기지 않는 호출자에게는 `judge`가 아예
 * 불리지 않으므로, 강제가 선판정에만 있으면 그 경로는 무제한이 된다. 서명 직전은 두 경우 모두가 반드시
 * 지나는 유일한 지점이다.
 *
 * 세는 단위가 **서명**이지 청구가 아닌 것도 의도다. 서명된 leaf는 bearer 권한이고,
 * 판매자가 자원을 주지 못했더라도 facilitator는 그것을 청구할 수 있다. 정산 성공만 세면
 * 실패한 왕복마다 예산이 되살아나 한도가 한도가 아니게 된다. 되돌리는 경우는 하나뿐이다
 * — 서명 자체가 던진 경우. 존재하지 않는 leaf는 청구될 수 없다.
 */
export interface AgentSpendGate {
    /**
     * 서명 전 선판정. 상태를 바꾸지 않으므로 몇 번 불러도 같은 답이다.
     *
     * 거절을 결제 루프가 읽을 수 있는 코드로 만드는 쪽이고, 한도를 강제하는 쪽이 아니다.
     * 강제는 `wrap`이 한다 — 이 판정을 부르지 않는 호출자에게도 한도가 걸려야 한다.
     */
    judge: (requirements: Pick<Erc7710PaymentRequirements, "amount" | "payTo">) => PreflightVerdict;
    /**
     * 정책을 강제하는 지점. leaf provider를 감싸, 서명 직전에 판정하고 통과한 금액을
     * 즉시 예약한다. inner provider가 던지면 예약을 되돌린다.
     *
     * provider를 감싸는 형태인 것은 강제 지점을 잊을 수 없게 하려는 것이다 — 판정을
     * 부르는 별도 메서드라면, 새 호출 경로가 그것을 부르지 않아도 컴파일된다.
     */
    wrap: (provider: DelegatedLeafProvider) => DelegatedLeafProvider;
}

/**
 * 정책 판정자를 만든다. 반환된 게이트는 **이 인스턴스의** 세션 누적을 들고 있다.
 *
 * 전제: `judge`와 감싼 provider에 넘기는 `requirements`는 `assertErc7710Offer`를 통과한
 * 오퍼다(`amount`는 양의 정수 문자열, `payTo`는 0이 아닌 주소). 검증되지 않은 판매자 JSON을
 * 직접 넣으면 안 된다 — `payForDelegatedResource`가 그 순서를 지킨다.
 */
export function createAgentSpendGate(policy: AgentSpendPolicy): AgentSpendGate {
    let signedBase = 0n;

    const judge = (
        requirements: Pick<Erc7710PaymentRequirements, "amount" | "payTo">,
    ): PreflightVerdict => {
        const amount = BigInt(requirements.amount);
        const payTo = getAddress(requirements.payTo);

        // 허용목록이 먼저다. 낯선 수취처로 가는 결제를 금액 초과로 보고하면 운영자는
        // 한도를 올리러 가고, 정작 봐야 할 것(에이전트가 왜 그 판매자를 골랐는가)을
        // 보지 않는다. 금액과 무관하게 거절되는 조건이므로 순서가 결과를 바꾼다.
        if (policy.allowedPayTo && !policy.allowedPayTo.includes(payTo)) {
            return {
                ok: false,
                code: "SPEND_POLICY_REFUSED",
                detail: `payTo ${payTo} is not in AGENT_ALLOWED_PAY_TO`,
            };
        }
        if (policy.maxPerPaymentBase !== undefined && amount > policy.maxPerPaymentBase) {
            return {
                ok: false,
                code: "SPEND_POLICY_REFUSED",
                detail:
                    `payment of ${amount} exceeds the AGENT_MAX_PAYMENT_MUSDC cap of ` +
                    `${policy.maxPerPaymentBase}`,
            };
        }
        // `>`이지 `>=`가 아니다 — 예산과 정확히 같은 총액까지는 예산 안이다. 마지막
        // 한 단위를 쓸 수 없게 만들면 설정한 숫자와 실제 한도가 달라진다.
        if (
            policy.maxSessionTotalBase !== undefined &&
            signedBase + amount > policy.maxSessionTotalBase
        ) {
            return {
                ok: false,
                code: "SPEND_POLICY_REFUSED",
                detail:
                    `payment of ${amount} would take this session to ` +
                    `${signedBase + amount}, over the AGENT_SESSION_BUDGET_MUSDC of ` +
                    `${policy.maxSessionTotalBase}`,
            };
        }
        return {ok: true};
    };

    return {
        judge,
        wrap: (provider) => async (requirements) => {
            // 이 블록에는 `await`가 없다. 판정과 예약이 한 turn 안에서 끝나므로 두 번째
            // 호출은 첫 번째가 이미 예약한 총액을 보고, 세션 한도가 동시 호출 수만큼
            // 늘어나지 않는다. 여기서 `await`를 하나 끼우면 그것이 정확히 무력해진다.
            const verdict = judge(requirements);
            // 던지는 것은 이 자리에서 반환할 채널이 없기 때문이다. 결제 루프는 이
            // throw를 `SIGNING_FAILED`로 보고하고 `detail`에 사유를 그대로 싣는다 —
            // 서명이 일어나지 않았다는 사실은 그 코드로도 정확하다. 선판정을 거친
            // 정상 경로는 `SPEND_POLICY_REFUSED`로 오므로, 여기 걸리는 것은 선판정
            // 이후에 예산이 없어진 동시 호출뿐이다.
            if (!verdict.ok) throw new Error(`spend policy refused: ${verdict.detail}`);
            const amount = BigInt(requirements.amount);
            signedBase += amount;
            try {
                return await provider(requirements);
            } catch (error) {
                // 존재하지 않는 leaf는 청구될 수 없으므로 예약을 되돌린다. 정산 실패는
                // 여기 오지 않는다 — 그때는 leaf가 이미 서명되어 있고, 그 금액은 예산을
                // 쓴 것이 맞다.
                signedBase -= amount;
                throw error;
            }
        },
    };
}

async function readText(
    readTextFile: (path: string) => Promise<string>,
    path: string,
    label: string,
): Promise<string> {
    try {
        return await readTextFile(path);
    } catch {
        throw new Error(`${label} not found or unreadable: ${path}`);
    }
}

function parsePermissionJson(text: string, label: string): Hex {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new Error(`${label} is not JSON`);
    }
    const value = (parsed as {permissionContext?: unknown} | null)?.permissionContext;
    if (!isPermissionContext(value)) {
        throw new Error("parent permissionContext is missing, malformed, or too large");
    }
    return value;
}

/**
 * `PARENT_PERMISSION_CONTEXT`: hex, or the permission file's JSON. Anything else is
 * refused by name — the value is a bearer credential, so the error never echoes it.
 */
export function parseInlinePermissionContext(value: string): Hex {
    const trimmed = value.trim();
    if (trimmed.startsWith("{")) {
        return parsePermissionJson(trimmed, "PARENT_PERMISSION_CONTEXT");
    }
    if (isPermissionContext(trimmed)) return trimmed;
    throw new Error(
        "PARENT_PERMISSION_CONTEXT must be a 0x-hex permission context or the permission file's JSON",
    );
}

async function readTrustedFacilitators(
    facilitatorUrl: URL,
    fetchImpl: typeof fetch,
): Promise<Address[]> {
    const response = await fetchImpl(new URL("/supported", facilitatorUrl), {
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`facilitator /supported returned ${response.status}`);
    const body = (await response.json()) as {signers?: Record<string, unknown>};
    const values = body.signers?.[GIWA_SEPOLIA_CAIP2];
    if (!Array.isArray(values) || values.length === 0) {
        throw new Error("facilitator advertised no GIWA signer");
    }
    return values.map((value) => {
        if (typeof value !== "string" || !isAddress(value)) {
            throw new Error("facilitator advertised an invalid signer");
        }
        return getAddress(value);
    });
}

/**
 * Load env + on-chain deployment, verify the Framework is the exact audited
 * composition, and build the payment-specific leaf provider. Read-only against the
 * chain (never broadcasts). Throws on any misconfiguration so a caller never starts
 * with a half-built runtime.
 */
export async function loadDelegatedAgentRuntime(
    options: LoadDelegatedAgentRuntimeOptions = {},
): Promise<DelegatedAgentRuntime> {
    const env = options.env ?? (process.env as Record<string, string | undefined>);
    const readTextFile = options.readTextFile ?? ((path: string) => readFile(path, "utf8"));
    const verifyDeployment = options.verifyDeployment ?? verifyActiveFrameworkDeployment;
    const fetchImpl = options.fetchImpl ?? fetch;

    const account = privateKeyToAccount(readAgentKey(env));
    const sellerUrl = readHttpUrl(env, "SELLER_URL", "http://127.0.0.1:3001");
    const facilitatorUrl = readHttpUrl(env, "FACILITATOR_URL", "http://127.0.0.1:8081");
    const rpcUrl = readRpcUrl(env);
    const frameworkAdmin = readAddress(env, "FRAMEWORK_ADMIN_ADDRESS");
    // 파일도 네트워크도 건드리기 전에 읽는다. 잘못된 한도는 부팅 실패이고, 그 실패가
    // RPC 왕복 뒤에 나오면 운영자는 자기 오타를 네트워크 문제로 먼저 의심한다.
    const spendPolicy = parseAgentSpendPolicy(env);

    const deploymentPath =
        env.DELEGATION_DEPLOYMENT_PATH ?? "../../deployments/giwa-sepolia.framework.json";
    const manifestPath =
        env.DELEGATION_MANIFEST_PATH ??
        "../../deployments/giwa-sepolia.framework-manifest.json";
    // 인라인 값이 있으면 파일은 읽지도 않는다. 둘 다 읽고 하나를 고르면, 쓰지 않을 파일이
    // 없다는 이유로 부팅이 실패한다.
    const inlineParent = env.PARENT_PERMISSION_CONTEXT?.trim() || undefined;
    const parentPath = env.PARENT_PERMISSION_CONTEXT_PATH ?? "./open-agent.permission.json";

    const [deployment, manifest, parentText, trustedFacilitators] = await Promise.all([
        readText(readTextFile, deploymentPath, "deployment artifact").then(
            parseActiveDeploymentArtifactJson,
        ),
        readText(readTextFile, manifestPath, "Framework manifest").then(
            parseFrameworkDeploymentManifestJson,
        ),
        inlineParent === undefined
            ? readText(readTextFile, parentPath, "parent permission file")
            : Promise.resolve(inlineParent),
        readTrustedFacilitators(facilitatorUrl, fetchImpl),
    ]);

    const parent = {
        permissionContext:
            inlineParent === undefined
                ? parsePermissionJson(parentText, "parent permission file")
                : parseInlinePermissionContext(inlineParent),
    };

    const publicClient = createPublicClient({
        chain: giwaSepolia,
        // 공개 RPC 기본 간격(400 ms)을 쓰지 않는다. 그 간격은 동시 요청 폭주를 막으려는 것인데
        // 이 큐는 이미 한 번에 하나씩 보내고, 레이트 리밋 응답은 아래 재시도가 받는다. 간격을
        // 두면 시작 시 배포 검증이 44초, 두지 않으면 12초였다(공개 RPC, 2026-11-28, 3/3).
        transport: throttledHttp(rpcUrl, {paceMs: 0}),
    });
    await verifyDeployment({
        publicClient,
        deployment,
        manifest,
        expectedFrameworkAdmin: frameworkAdmin,
    });

    const spendGate = createAgentSpendGate(spendPolicy);
    const provider = spendGate.wrap(
        createMapaeDelegationProvider({
            account,
            environment: deployment.environment,
            parentPermissionContext: parent.permissionContext,
            facilitatorAddresses: trustedFacilitators,
        }),
    );

    // The caps live on the permissions the owner and any intermediate manager
    // signed, not on the leaf the agent mints per payment. Every link carries its
    // own caveats and the DelegationManager enforces all of them, so pre-flight
    // reads the whole chain: checking only the root would clear a payment that a
    // re-delegated child's tighter cap refuses on-chain.
    const chain = decodeDelegations(parent.permissionContext);
    // `isPermissionContext` above checks shape and length, not content, so a well-formed
    // encoding of an empty `Delegation[]` reaches here. An agent whose permission holds no
    // links has nothing to spend under; failing at bootstrap says so once rather than
    // once per payment. `judgePreflight` guards the same state for callers that build
    // their own status list.
    if (chain.length === 0) {
        throw new Error("parent permissionContext decodes to no delegations");
    }

    const readStatus = (): Promise<DelegationStatus[]> =>
        Promise.all(
            chain.map((delegation) =>
                readDelegationStatus({
                    publicClient,
                    environment: deployment.environment,
                    delegation,
                }),
            ),
        );

    /**
     * 두 판정을 합성한다. **운영자 정책이 먼저다.**
     *
     * 여기서 정책은 선판정이다 — 한도를 강제하는 것은 서명 직전의 `spendGate.wrap`이고,
     * 이 순서는 거절을 어느 코드로 보고할지와 RPC를 아낄지를 정한다.
     *
     * 근거는 두 가지다. 첫째, 정책 판정은 체인을 읽지 않고 답할 수 있으므로 거절할 결제에
     * RPC 왕복을 쓰지 않는다. 둘째, 두 거절은 운영자를 다른 곳으로 보낸다 — 정책 거절은
     * `.env`에서 고칠 수 있는 것이고, 온체인 거절은 새 서명이나 다음 기간을 기다리는 것이다.
     * 정책이 이미 거절한 결제를 체인 상태로 설명하면, 고칠 수 있는 원인이 고칠 수 없는
     * 원인 뒤에 가려진다.
     */
    const preflight = async (
        requirements: Erc7710PaymentRequirements,
    ): Promise<PreflightVerdict> => {
        const policyVerdict = spendGate.judge(requirements);
        if (!policyVerdict.ok) return policyVerdict;
        return judgePreflight(await readStatus(), BigInt(requirements.amount));
    };

    return {
        account,
        provider,
        preflight,
        spendPolicy,
        permission: {
            id: permissionId(parent.permissionContext),
            terms: summarizePermissionTerms(chain, deployment.environment),
            readStatus,
        },
        delegationManager: getAddress(deployment.environment.DelegationManager),
        trustedFacilitators,
        sellerUrl,
        facilitatorUrl,
        frameworkAdmin,
        rpcUrl,
    };
}

/** 한 링크가 지금 더 허용하는 금액과, 그 답을 낸 caveat. */
export interface RemainingAllowance {
    amount: bigint;
    /**
     * 기간 상한이 답을 냈는지, 평생 총액이 냈는지.
     *
     * 거절의 처방이 갈린다: 기간은 기다리면 다시 열리고, 총액은 기다려도 열리지 않아
     * 새 grant를 서명해야 한다. 같은 `LIMIT_EXCEEDED`를 내면서 "다음 기간을 기다려라"라고만
     * 적으면, 총액이 소진된 운영자는 영원히 오지 않는 기간을 기다린다.
     */
    source: "period" | "lifetime";
}

/**
 * The smallest remaining allowance across a chain, or `undefined` when no link carries a
 * spending caveat at all.
 *
 * Shared because two callers computed it with the same six lines and then drew opposite
 * conclusions from `undefined` — one of them wrongly. Keeping the computation in one place
 * makes the disagreement visible as a disagreement rather than as a copy that fell behind.
 *
 * 한 링크가 두 지출 caveat(기간 상한·평생 총액)을 함께 들면 **둘 다 후보다**. 하나의
 * 상환에 둘이 함께 걸리므로 답은 작은 쪽이고, 기간 잔량만 세면 기간이 갱신된 직후마다
 * 체인이 `ERC20TransferAmountEnforcer:allowance-exceeded`로 되돌릴 결제를 통과시킨다.
 *
 * `undefined` means "there is no cap to compare against", never "the payment fits".
 * Every caller has to say which of those it wants.
 */
export function tightestRemaining(statuses: DelegationStatus[]): RemainingAllowance | undefined {
    let tightest: RemainingAllowance | undefined;
    const consider = (candidate: RemainingAllowance): void => {
        if (tightest === undefined || candidate.amount < tightest.amount) {
            tightest = candidate;
            return;
        }
        // 금액이 같으면 총액이 이긴다. 두 caveat 모두 같은 금액에서 거절하지만, 기다림이
        // 해결하지 못한다는 사실을 말해 주는 쪽이 운영자에게 더 정확하다.
        if (candidate.amount === tightest.amount && candidate.source === "lifetime") {
            tightest = candidate;
        }
    };
    for (const status of statuses) {
        if (status.remaining !== undefined) {
            consider({amount: status.remaining, source: "period"});
        }
        if (status.lifetimeRemaining !== undefined) {
            consider({amount: status.lifetimeRemaining, source: "lifetime"});
        }
    }
    return tightest;
}

/**
 * Decide whether a payment may be signed, given every link's on-chain status.
 *
 * Split from the chain reads on purpose, the same way `revoke-state.ts` splits the
 * console's revoke gate from its component: this is the decision that stands between an
 * agent and a signature, and a decision reachable only through a bootstrap that wants
 * env vars, files and an RPC is a decision nobody tests.
 *
 * Two orderings here are deliberate rather than incidental.
 *
 * **Inactive before over-cap.** A revoked or expired permission is refused even when the
 * amount fits. Reporting `LIMIT_EXCEEDED` for a permission that is not usable at any
 * amount would send the operator to raise a cap that was never the problem.
 *
 * **Tightest link, not the root.** Every link's caveats are enforced by the
 * DelegationManager, so a re-delegated child's smaller cap binds even when the root has
 * room. Checking only the root would clear a payment the chain then refuses — the agent
 * would sign, the settlement would revert, and the failure would surface as a facilitator
 * error rather than as the limit doing its job.
 */
export function judgePreflight(statuses: DelegationStatus[], amount: bigint): PreflightVerdict {
    // An empty chain must not read as "no limits apply".
    //
    // Everything below is a loop, so with no statuses each one falls through and the
    // function clears the payment — measured at 999 mUSDC against a chain it had read
    // nothing from. That state is reachable: `isPermissionContext` is a shape-and-length
    // guard on hex, and a well-formed ABI encoding of an empty `Delegation[]` is 130
    // characters that passes it and decodes to `[]`.
    //
    // The settlement would still be refused on-chain, so this was never a route to funds.
    // What it defeated is the reason this function exists — reporting a cause from the
    // chain's own accounting instead of walking into the seller and relaying a status
    // code. "We read nothing" is not "we read no limits".
    if (statuses.length === 0) {
        return {
            ok: false,
            code: "PERMISSION_EMPTY",
            detail: "permission context decodes to no delegations — nothing to spend under",
        };
    }
    for (const status of statuses) {
        if (status.revoked) {
            return {ok: false, code: "PERMISSION_INACTIVE", detail: "permission was revoked"};
        }
        if (status.expired) {
            return {ok: false, code: "PERMISSION_INACTIVE", detail: "permission has expired"};
        }
        if (status.notYetActive) {
            return {ok: false, code: "PERMISSION_INACTIVE", detail: "permission is not active yet"};
        }
    }

    const tightest = tightestRemaining(statuses);
    // A chain with links but no spending caveat anywhere leaves this undefined, and this
    // function deliberately clears the payment then: its question is "will the chain refuse
    // this?", and with no cap the answer is no. That is *not* the same judgement the
    // broadcast gate in `apps/delegation-lab/giwa-preflight.ts` makes — a human reading
    // "GO — every condition met" before an irreversible settlement must not be shown a
    // missing cap as a satisfied one. The two callers share the computation above and
    // disagree on purpose; do not "fix" the inconsistency by copying one into the other.
    //
    // The empty-chain case above is different in kind and does refuse: "we read nothing" is
    // not "we read a policy with no cap".
    if (tightest !== undefined && amount > tightest.amount) {
        return {
            ok: false,
            code: "LIMIT_EXCEEDED",
            detail:
                tightest.source === "period"
                    ? `payment of ${amount} exceeds ${tightest.amount} left in this period`
                    : `payment of ${amount} exceeds ${tightest.amount} left in this permission's lifetime total — the total does not refresh with the period, so a new grant has to be signed`,
        };
    }
    return {ok: true};
}

/**
 * Resolve a caller-supplied resource path against the seller origin, rejecting
 * anything that could escape it (protocol-relative, backslash, cross-origin).
 */
export function resolveResourceTarget(sellerUrl: URL, resourcePath: string): URL {
    if (
        !resourcePath.startsWith("/") ||
        resourcePath.startsWith("//") ||
        resourcePath.includes("\\")
    ) {
        throw new Error("resource must be an absolute path on the seller origin");
    }
    const target = new URL(resourcePath, sellerUrl);
    if (target.origin !== sellerUrl.origin) {
        throw new Error("resource escaped the seller origin");
    }
    return target;
}
