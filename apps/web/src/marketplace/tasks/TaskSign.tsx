import {MOCK_USDC} from "@mapae/shared";
import {LoaderCircle, ShieldCheck} from "lucide-react";
import {useEffect, useRef, useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {useAccount, useConfig} from "wagmi";
import {getAddress} from "viem";
import {giwaWalletError} from "../../arcade/giwa-wallet";
import {arcadeToFaucetFragment} from "../../lib/faucet-handoff";
import {faucetUrl} from "../../lib/config";
import {localizeUrl} from "../../lib/i18n";
import {useLocale} from "../../lib/locale";
import {parseBudget, units} from "../agent";
import {PAY_COPY} from "../checkout-copy";
import {marketRequest, type AccountInfo} from "../client";
import {buyerBalance, PaymentError, type PaymentPhase} from "../payment";
import {lastOrder} from "../purchase-store";
import {approveTask} from "./approve";
import {eachCost, type Plan} from "./plan";

export function TaskSign({
    user,
    plan,
    saved,
    setBusy,
}: {
    user: AccountInfo;
    plan: Plan;
    saved: (id: string) => void;
    setBusy: (v: boolean) => void;
}) {
    const {locale} = useLocale(),
        ko = locale === "ko",
        t = PAY_COPY[locale];
    const {address, connector} = useAccount(),
        config = useConfig();
    const [phase, tell] = useState<PaymentPhase>();
    const [index, at] = useState(0);
    const [error, show] = useState("");
    const [accepted, set] = useState(false);
    const running = useRef<AbortController | null>(null);
    const done = useRef(setBusy);
    done.current = setBusy;
    useEffect(
        () => () => {
            if (running.current) {
                running.current.abort();
                done.current(false);
            }
        },
        [],
    );
    const funds = useQuery({
        queryKey: ["market-funds", address],
        enabled: !!address && user.wallet,
        queryFn: () => buyerBalance(address!),
        retry: false,
        gcTime: 0,
        refetchOnWindowFocus: false,
    });
    const scheduled = plan.runs > 1 || plan.start > Date.now();
    const scheduler = useQuery({
        queryKey: ["market-scheduler"],
        enabled: scheduled && user.wallet,
        queryFn: () => marketRequest("/health"),
        retry: false,
        gcTime: 0,
        refetchInterval: 60_000,
    });
    if (!address || !connector || !user.wallet || user.owner !== getAddress(address)) return null;
    const insufficient = !!funds.data && funds.data.balance < eachCost(plan.items) + parseBudget(plan.keep)!;
    const faucet =
        localizeUrl(faucetUrl, locale) +
        (connector.id === "browser-key" ? arcadeToFaucetFragment("musdc", address, location.origin) : "#tab=musdc");
    async function sign() {
        if (!accepted || running.current || !address || !connector) return;
        const ctrl = new AbortController();
        running.current = ctrl;
        setBusy(true);
        show("");
        at(0);
        tell("chain");
        try {
            if (lastOrder(address)?.state === "pending") throw new PaymentError("pending");
            await approveTask(plan, {owner: address, config, connector, phase: tell, signal: ctrl.signal, locale}, at);
            if (!ctrl.signal.aborted) saved(plan.id);
        } catch (e) {
            const failure = giwaWalletError(e);
            show(
                e instanceof PaymentError
                    ? t.errors[e.code]
                    : failure?.code === "rejected"
                      ? t.errors.cancelled
                      : ko
                        ? "등록 여부를 확인하지 못했어요. 다시 서명하기 전에 실행 내역에서 먼저 확인하세요."
                        : "Couldn’t confirm registration. Check Activity before signing again.",
            );
            set(false);
        } finally {
            running.current = null;
            if (!ctrl.signal.aborted) {
                setBusy(false);
                tell(undefined);
            }
        }
    }
    return (
        <div className="mk-approval">
            {funds.data && (
                <p className="mkt-quiet">
                    {t.balance} ·{" "}
                    <b>
                        {units(funds.data.balance)} {MOCK_USDC.symbol}
                    </b>
                </p>
            )}
            {scheduled && scheduler.isError && <p role="alert" className="mk-warning">
                {ko ? "예약 실행 상태를 확인할 수 없습니다. 서명하기 전에 다시 확인해 주세요." : "Could not verify scheduled execution. Recheck before signing."}
                <button type="button" className="mk-retry" onClick={() => void scheduler.refetch()}>{t.retry}</button>
            </p>}
            {(insufficient || funds.isError) && (
                <p className="mk-warning">
                    {insufficient ? t.errors.funds : t.errors.network}{" "}
                    <a href={faucet} target="_blank" rel="noopener noreferrer">
                        {t.fund} ↗
                    </a>
                    <button type="button" className="mk-retry" onClick={() => void funds.refetch()}>
                        {t.retry}
                    </button>
                </p>
            )}
            <label>
                <input type="checkbox" disabled={!!phase} checked={accepted} onChange={(e) => set(e.target.checked)} />
                {ko
                    ? "표시된 수취인과 일정에 따라 자동 결제를 승인합니다."
                    : "I authorize automatic payments to these recipients on this schedule."}
            </label>
            {error && (
                <p role="alert" className="mkt-error">
                    {error}
                </p>
            )}
            <button
                className="mkt-action mkt-action-primary"
                type="button"
                disabled={!!phase || !accepted || (scheduled && !scheduler.isSuccess) || !funds.data || funds.isError || (insufficient && plan.start <= Date.now())}
                onClick={() => void sign()}
            >
                {phase ? (
                    <>
                        <LoaderCircle size={16} className="mapae-spinner" />
                        {t.phases[phase]} ({index + 1}/{plan.items.length})
                    </>
                ) : (
                    <>
                        <ShieldCheck size={17} />
                        {ko ? "지갑으로 작업 승인" : "Authorize with wallet"}
                    </>
                )}
            </button>
        </div>
    );
}
