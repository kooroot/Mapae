import {tightestRemaining, type AgentPermission, type DelegationStatus} from "@mapae/delegation";
import {fromTokenAmount} from "@mapae/shared";
import type {Address} from "viem";

/**
 * `mapae_status`의 `permission` 칸 — 개발자가 아닌 사용자가 "이 확장 프로그램이 지금 어떤
 * 권한을 들고 있나"를 읽는 자리다.
 *
 * Studio에서 새 권한을 만들 때마다 Claude Desktop 설정의 권한 코드를 바꿔 붙여야 하는데,
 * 붙인 값은 긴 hex라 사람이 알아볼 수 없다. 그래서 Studio가 권한 카드에 찍는 것과 같은
 * `id`를 맨 앞에 두고, 나머지는 그 카드의 문장(한도·기간·수취인·남은 한도·상태)으로 옮긴다.
 *
 * 정적인 절반(서명된 caveat)과 체인에서 읽는 절반(잔량·철회)을 갈라 둔다. 체인 읽기가
 * 실패해도 사용자는 적어도 어느 권한이 설정됐는지는 알아야 하므로, 실패는 `null`과 이유로
 * 내고 정적인 칸은 그대로 채운다.
 */
export interface PermissionView {
    id: string;
    agent: Address;
    /** 예: `"1 mUSDC / 1일"`. 기간 상한 caveat이 없으면 null. */
    limit: string | null;
    periodSeconds: number | null;
    startsAt: Moment | null;
    expiresAt: Moment | null;
    /** `"모든 수취인"` 또는 caveat이 고정한 주소. */
    recipient: string;
    /**
     * 지금 결제할 수 있는 금액(mUSDC) — 링크 전부의 기간 잔량과 평생 총액 잔량 중 가장 작은
     * 값. 기간 잔량만 내면 총액이 소진된 권한이 "남은 한도 있음"으로 보인다.
     */
    remainingThisPeriod: string | null;
    state: "active" | "revoked" | "expired" | "not_started" | null;
    /** 체인 읽기가 실패했을 때만 있다. 남은 한도와 상태를 모르는 이유. */
    liveReadError?: string;
}

/** 한 시각을 두 형태로 — 기계가 읽는 ISO와 사용자가 읽는 한국 시간. */
export interface Moment {
    iso: string;
    kst: string;
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

function kstParts(seconds: bigint) {
    // Intl의 시간대 데이터에 기대지 않는다 — 확장 프로그램의 Node가 small-ICU여도 같은 문자열이
    // 나와야 하고, 한국은 서머타임이 없어 +9시간이 언제나 맞다.
    const shifted = new Date(Number(seconds) * 1000 + KST_OFFSET_MS);
    return {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
        time: `${String(shifted.getUTCHours()).padStart(2, "0")}:${String(shifted.getUTCMinutes()).padStart(2, "0")}`,
    };
}

function moment(seconds: bigint): Moment | null {
    if (seconds === 0n) return null;
    const {year, month, day, time} = kstParts(seconds);
    return {
        iso: new Date(Number(seconds) * 1000).toISOString(),
        kst: `${year}년 ${month}월 ${day}일 ${time} KST`,
    };
}

function monthDay(seconds: bigint): string {
    const {month, day} = kstParts(seconds);
    return `${month}월 ${day}일`;
}

/** `fromTokenAmount`는 `"1.0"`을 낸다. 사람에게는 `"1"`이 맞다. */
function musdc(amount: bigint): string {
    return `${fromTokenAmount(amount).replace(/\.0$/, "")} mUSDC`;
}

function periodUnit(seconds: number): string {
    if (seconds % 86_400 === 0) return `${seconds / 86_400}일`;
    if (seconds % 3_600 === 0) return `${seconds / 3_600}시간`;
    if (seconds % 60 === 0) return `${seconds / 60}분`;
    return `${seconds}초`;
}

function stateOf(statuses: DelegationStatus[]): NonNullable<PermissionView["state"]> {
    // `judgePreflight`와 같은 순서다 — 철회된 권한은 만료됐어도 "철회됨"으로 보인다.
    if (statuses.some((status) => status.revoked)) return "revoked";
    if (statuses.some((status) => status.expired)) return "expired";
    if (statuses.some((status) => status.notYetActive)) return "not_started";
    return "active";
}

export function describePermission(
    agent: Address,
    permission: Pick<AgentPermission, "id" | "terms">,
    live: {statuses: DelegationStatus[]} | {error: string},
): {permission: PermissionView; summary: string} {
    const {limit, validity, recipient} = permission.terms;
    const periodSeconds = limit === undefined ? null : Number(limit.periodDuration);
    const remaining = "statuses" in live ? tightestRemaining(live.statuses) : undefined;
    const state = "statuses" in live ? stateOf(live.statuses) : null;

    const view: PermissionView = {
        id: permission.id,
        agent,
        limit: limit === undefined || periodSeconds === null
            ? null
            : `${musdc(limit.periodAmount)} / ${periodUnit(periodSeconds)}`,
        periodSeconds,
        startsAt: validity === undefined ? null : moment(validity.notBefore),
        expiresAt: validity === undefined ? null : moment(validity.notAfter),
        recipient: recipient ?? "모든 수취인",
        remainingThisPeriod: remaining === undefined ? null : musdc(remaining.amount),
        state,
        ...("error" in live ? {liveReadError: live.error} : {}),
    };

    const parts = [`권한 ${permission.id}`];
    if (limit !== undefined && periodSeconds !== null) {
        const every = periodSeconds === 86_400 ? "하루" : `${periodUnit(periodSeconds)}에`;
        parts.push(`${every} ${musdc(limit.periodAmount)}`);
    } else {
        parts.push("기간 한도 없음");
    }
    if (recipient !== undefined) parts.push(`수취인 ${recipient.slice(0, 6)}…${recipient.slice(-4)}`);
    if ("error" in live) parts.push("남은 한도 확인 실패");
    else if (remaining !== undefined) parts.push(`남은 한도 ${musdc(remaining.amount)}`);

    const notAfter = validity?.notAfter ?? 0n;
    const notBefore = validity?.notBefore ?? 0n;
    if (state === "revoked") parts.push("철회됨");
    else if (state === "expired") parts.push(`${monthDay(notAfter)} 만료됨`);
    else if (state === "not_started") parts.push(`${monthDay(notBefore)}부터 사용 가능`);
    else parts.push(notAfter === 0n ? "만료 없음" : `${monthDay(notAfter)} 만료`);

    return {permission: view, summary: parts.join(" · ")};
}
