import {ArrowUpRightIcon} from "../../brand/icons";
import {DetailsSummary} from "../../components/DetailsSummary";
import {ARCHIVE_BYTES, inspectPayload, usablePayload} from "@mapae/shared/delivery";
import {useState} from "react";
import type {Address} from "viem";
import {explorerTxUrl} from "../../lib/config";
import {useLocale} from "../../lib/locale";
import {MarketError, marketRequest} from "../client";
import {ERROR_COPY} from "../copy";
import type {OpenRequest} from "./model";
import {unsafeReply} from "./reply";
import {Terms} from "./OrderEvidence";
import {reason} from "./copy";
import "./orders.css";

type Props = {owner: Address; request: OpenRequest; name: string; onSent: () => void};

export function Redelivery({owner, request, name, onSent}: Props) {
    const {locale} = useLocale(),
        ko = locale === "ko";
    const [text, edit] = useState("");
    const [busy, wait] = useState(false);
    const [error, fail] = useState("");
    const {tx, required, revision} = request;
    const size = new TextEncoder().encode(text).length;
    const issue =
        size > ARCHIVE_BYTES
            ? ko
                ? "64 KiB를 초과했습니다."
                : "Over 64 KiB."
            : unsafeReply(text, tx)
              ? ko
                  ? "키, 서명, 비공개 정보는 제외해 주세요."
                  : "Remove keys, signatures and sensitive data."
              : !usablePayload(inspectPayload({text}, required))
                ? ERROR_COPY.invalid_result[locale]
                : "";

    async function send() {
        if (busy || issue) return;
        wait(true);
        fail("");
        try {
            await marketRequest("/redeliver", {owner, method: "POST", body: {tx, revision, text}, timeout: 45_000});
            edit("");
            onSent();
        } catch (e) {
            fail(
                e instanceof MarketError && ["order_changed", "login_required", "invalid_result"].includes(e.code)
                    ? ERROR_COPY[e.code][locale]
                    : ko
                      ? "재전달을 확인하지 못했습니다. 판매 분석을 새로고침해 주세요."
                      : "Could not confirm redelivery. Refresh your sales report.",
            );
        } finally {
            wait(false);
        }
    }
    return (
        <details>
            <DetailsSummary>
                <span>
                    <bdi>{name}</bdi> ·{" "}
                    {new Date(request.requested).toLocaleString(ko ? "ko-KR" : "en-GB", {dateStyle: "medium", timeStyle: "short"})}
                </span>
            </DetailsSummary>
            <form
                onSubmit={(event) => {
                    event.preventDefault();
                    void send();
                }}
            >
                <div className="mk-line">
                    <bdi>
                        {request.slug} / {request.key}
                    </bdi>
                    <a target="_blank" rel="noopener noreferrer" href={explorerTxUrl(tx)}>
                        {tx.slice(0, 10)}…{tx.slice(-8)} <ArrowUpRightIcon size={15} aria-hidden="true" />
                    </a>
                </div>
                <p>
                    {ko
                        ? "원래 주문의 결과만 보내 주세요. 유료 API를 다시 실행하거나 결제할 필요가 없습니다."
                        : "Send only the original result. No new API call or charge is needed."}
                </p>
                <p>
                    {ko ? "요청 당시 검수" : "At request"} · {reason[request.reason][ko ? 0 : 1]}
                </p>
                <Terms terms={request} />
                <label>
                    {ko ? "보낼 결과" : "Result"} · {size.toLocaleString()} / 65,536 B
                    <textarea
                        dir="auto"
                        rows={5}
                        autoComplete="off"
                        spellCheck={false}
                        value={text}
                        disabled={busy}
                        maxLength={ARCHIVE_BYTES}
                        onChange={(e) => {
                            edit(e.target.value);
                            fail("");
                        }}
                        aria-invalid={!!text && !!issue}
                    />
                </label>
                {text && issue && (
                    <span className="mkt-error" role="status">
                        {issue}
                    </span>
                )}
                {error && (
                    <span className="mkt-error" role="alert">
                        {error}
                    </span>
                )}
                <button type="submit" className="mapae-action mapae-action-primary" disabled={!!issue || busy}>
                    {busy ? (ko ? "전달 중…" : "Sending…") : ko ? "구매자에게 재전달" : "Send to buyer"}
                </button>
            </form>
        </details>
    );
}
