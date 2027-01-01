import type {DelegationStatus} from "@mapae/delegation/delegation-status";
import {redactUrls} from "@mapae/shared";
import {BaseError} from "viem";
import type {Locale} from "../lib/i18n";

/** Studio grant and settlement timestamps use the same explicit zone, even during SSR. */
export function formatTimestamp(seconds: bigint, locale: Locale): string {
    if (seconds <= 0n || seconds > 8_640_000_000_000n) return "—";
    const ko = locale === "ko";
    const stamp = new Intl.DateTimeFormat(ko ? "ko-KR" : "en-US", {
        year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
        hourCycle: "h23", timeZone: ko ? "Asia/Seoul" : "UTC",
    }).format(Number(seconds) * 1000);
    return stamp + (ko ? " KST" : " UTC");
}

/** Keep private endpoints out of displayed errors. Use provider codes, never match localized messages. */
export function requestMessage(error: unknown, locale: Locale, fallback: string): string {
    const ko = locale === "ko";
    const recognized = (e: unknown): e is {code: 4001 | -32002} => !!e && typeof e === "object" && "code" in e && (e.code === 4001 || e.code === -32002);
    const cause = error instanceof BaseError ? error.walk(recognized) : error;
    if (recognized(cause)) {
        if (cause.code === 4001) return ko ? "지갑에서 요청을 취소했습니다." : "You cancelled the request in your wallet.";
        return ko ? "지갑에 대기 중인 요청을 먼저 확인해 주세요." : "Check the pending request in your wallet first.";
    }
    if (error instanceof BaseError) return fallback;
    return error instanceof Error && error.message ? redactUrls(error.message) : fallback;
}

export function grantState(status: Pick<DelegationStatus, "revoked" | "expired" | "notYetActive" | "currentPeriod">, locale: Locale) {
    const ko = locale === "ko";
    if (status.revoked) return ko ? "회수됨" : "Revoked";
    if (status.expired) return ko ? "만료" : "Expired";
    if (status.notYetActive || status.currentPeriod === 0n) return ko ? "예정" : "Upcoming";
    return ko ? "활성" : "Active";
}
