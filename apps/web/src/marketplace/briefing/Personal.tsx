import {useInfiniteQuery, useQueryClient} from "@tanstack/react-query";
import {ArrowRightIcon, PhoneIcon, RingingBellIcon} from "../../brand/icons";
import {useEffect, useState} from "react";
import type {Address} from "viem";
import {useLocale} from "../../lib/locale";
import {Account} from "../Account";
import {marketRequest, MarketError, type AccountInfo} from "../client";
import {ERROR_COPY} from "../copy";
import type {Briefing} from "./api";
import {Inbox} from "./Inbox";
import {InboxOverview} from "./InboxOverview";
import type {Overview} from "./overview";
import {useMarketChoice} from "./MarketChoice";
import {enablePush, localDevice, pushSupported, removeLocal} from "./push-client";
import type {Inbox as Page, SubscriptionInfo} from "./store";
import {trackEngagement} from "../../arcade/engagement/client";
import {newWatch} from "./daily-request";
import {addCoins, viewLink, type Coin, type Watch} from "./watch";
import {WatchEditor} from "./WatchEditor";
import {RadarReview} from "./RadarReview";
import type {AlertRequest} from "./radar";

type Props = {
    section: "watch" | "inbox" | "daily" | "radar";
    radar?: {request: AlertRequest; onPending: (value: boolean) => void};
    data?: Briefing;
    coin?: Coin;
    subscription?: {watch: Watch; picked: boolean; back: () => void};
};

export function Personal({section, data, coin, subscription, radar}: Props) {
    const ko = useLocale().locale === "ko";
    const {preferKrw} = useMarketChoice();
    const [draft, setDraft] = useState(() => {
        const watch = newWatch(data, preferKrw);
        return coin ? {...watch, coins: [coin]} : watch;
    });
    const inbox = section === "inbox";
    const member = (account: AccountInfo, refresh: () => void) => (
        <Member
            key={account.owner}
            owner={account.owner}
            section={section}
            coin={coin}
            subscription={subscription}
            radar={radar}
            data={data}
            draft={draft}
            refreshAccount={refresh}
        />
    );
    if (radar)
        return (
            <Account
                prompt={
                    ko
                        ? "알림을 저장하려면 로그인하세요. 결제는 발생하지 않습니다."
                        : "Sign in to save this alert. There is no charge."
                }
            >
                {member}
            </Account>
        );
    if (subscription)
        return (
            <>
                <Account
                    prompt={
                        ko
                            ? "알림함에 받으려면 로그인하세요. 결제는 발생하지 않아요."
                            : "Sign in to receive reports. There is no payment."
                    }
                >
                    {member}
                </Account>
                <button type="button" className="mkt-text-button" onClick={subscription.back}>
                    {ko ? "시간과 종목 다시 선택" : "Edit time and coins"}
                </button>
            </>
        );
    return (
        <Account
            illustration={inbox ? "daily" : undefined}
            guestIntro={
                inbox ? (
                    <div className="brief-inbox-intro">
                        <h2 className="mkt-panel-title">{ko ? "알림과 실행 기록" : "Alerts and run history"}</h2>
                        <p>
                            {ko
                                ? "로그인하면 가격 알림, 매일 브리핑, 예약한 도구의 실행 결과를 한곳에서 볼 수 있습니다."
                                : "Sign in for price alerts, daily briefings and agent reports."}
                        </p>
                    </div>
                ) : (
                    <div className="brief-watch-intro">
                        <p>
                            {ko
                                ? "관심 코인을 선택한 뒤 로그인하면 알림 설정까지 저장할 수 있습니다."
                                : "Choose your coins and alerts here. Sign in to save your settings."}
                        </p>
                    </div>
                )
            }
            guest={inbox ? undefined : <WatchEditor initial={draft} data={data} preview={setDraft} />}
        >
            {member}
        </Account>
    );
}

type MemberProps = Props & {owner: Address; draft: Watch; refreshAccount: () => void};
function Member({section, owner, draft, data, refreshAccount, coin, subscription, radar}: MemberProps) {
    const {locale} = useLocale(),
        ko = locale === "ko";
    const client = useQueryClient();
    const {preferKrw}=useMarketChoice();
    const queryKey = ["market-watch", owner, section];
    const [message, setMessage] = useState(""),
        [failure, setFailure] = useState("");
    const [pending, setPending] = useState(false),
        [confirm, setConfirm] = useState(false);
    const post = (body: unknown) => marketRequest("/watch", {method: "POST", owner, body});
    const load = async (before?: number) =>
        (await post({
            action: "list",
            before,
            overview: section === "inbox" && before === undefined,
        })) as Page & {overview?: Overview | null};
    const query = useInfiniteQuery({
        queryKey,
        initialPageParam: undefined as number | undefined,
        queryFn: ({pageParam}) => load(pageParam),
        getNextPageParam: (page) => (page.more ? page.messages.at(-1)?.id : undefined),
        refetchInterval: section === "inbox" ? 60_000 : false,
        refetchOnWindowFocus: section === "inbox",
        gcTime: 0,
        retry: false,
    });
    const page = query.data?.pages[0];
    const profile = page?.profile;
    const revision = profile?.revision ?? null;
    const errorText = (e: unknown) => ERROR_COPY[e instanceof MarketError ? e.code : "unavailable"][locale];
    useEffect(() => {
        if (query.error instanceof MarketError && query.error.code === "login_required") refreshAccount();
    }, [query.error, refreshAccount]);
    useEffect(() => {
        setFailure("");
        setMessage("");
        setConfirm(false);
    }, [section]);
    async function run(action: () => Promise<Page | void>, success: string) {
        if (pending) return;
        setPending(true);
        radar?.onPending(true);
        setFailure("");
        setMessage("");
        setConfirm(false);
        try {
            const result = await action();
            const latest = result ?? (await load());
            await client.cancelQueries({queryKey});
            client.setQueryData(queryKey, {pages: [latest], pageParams: [undefined]});
            setMessage(success);
        } catch (e) {
            if (e instanceof MarketError && e.code === "login_required") refreshAccount();
            setFailure(
                e instanceof Error && !(e instanceof MarketError)
                    ? ko
                        ? "푸시를 켜지 못했어요. 브라우저의 알림 허용과 기기 지원 여부를 확인하세요."
                        : "Could not enable push. Check browser permissions and device support."
                    : errorText(e),
            );
        } finally {
            setPending(false);
            radar?.onPending(false);
        }
    }
    if (query.isError && !query.isFetchNextPageError)
        return (
            <div role="alert" className="brief-empty">
                <p>{errorText(query.error)}</p>
                <button className="mk-refresh" type="button" onClick={() => void query.refetch()}>
                    {ko ? "다시 시도" : "Retry"}
                </button>
            </div>
        );
    if (!page) return <p role="status">{ko ? "내 설정을 불러오는 중…" : "Loading your settings…"}</p>;
    const feedback = (
        <>
            {message && (
                <p className="brief-notice" role="status">
                    {message}
                </p>
            )}
            {failure && (
                <div className="mkt-error" role="alert">
                    {failure}{" "}
                    <button
                        className="mk-refresh"
                        type="button"
                        onClick={() => {
                            setFailure("");
                            void query.refetch();
                        }}
                    >
                        {ko ? "다시 불러오기" : "Reload settings"}
                    </button>
                </div>
            )}
        </>
    );
    function save(watch: Watch) {
        void run(
            async () => {
                const latest = (await post({action: "save", revision, watch})) as Page;
                if (radar && latest.profile?.watch.alerts) trackEngagement({event: "market_radar_saved", locale});
                if (!profile?.watch.daily && latest.profile?.watch.daily) trackEngagement({event: "market_daily_saved", locale});
                return section === "inbox" ? undefined : latest;
            },
            ko ? "관심 코인과 알림을 저장했습니다." : "Watchlist and alerts saved.",
        );
    }
    if (radar)
        return (
            <>
                {feedback}
                <RadarReview
                    request={radar.request}
                    draft={draft}
                    existing={profile?.watch}
                    save={save}
                    pending={pending || query.isFetching}
                    saved={!!message}
                />
            </>
        );
    if (subscription) {
        const {watch, picked} = subscription;
        const existing = profile?.watch;
        const combined = existing ? addCoins(existing, picked ? watch.coins : []) : watch;
        const enabled =
            existing?.daily &&
            existing.time === watch.time &&
            existing.zone === watch.zone &&
            combined?.coins.length === existing.coins.length;
        return (
            <>
                {feedback}
                {!combined ? (
                    <p role="alert">
                        {ko
                            ? "현재 관심 목록에 모두 담을 수 없어요. 관심 코인에서 종목과 시세 기준을 확인하세요."
                            : "Check the coin limit and price source in Watchlist."}
                    </p>
                ) : enabled ? (
                    <>
                        <p>
                            {ko ? "수신 중" : "Subscribed"} · {combined.coins.join(" · ")}
                        </p>
                        {profile?.next && (
                            <p>
                                {ko ? "다음 발행" : "Next issue"} ·{" "}
                                {new Date(profile.next).toLocaleString(ko ? "ko-KR" : "en-GB", {
                                    dateStyle: "medium",
                                    timeStyle: "short",
                                    timeZone: combined.zone,
                                })}{" "}
                                ({combined.zone})
                            </p>
                        )}
                        <a href={viewLink("inbox")}>{ko ? "알림함 열기" : "Open inbox"} <ArrowRightIcon size={16} aria-hidden="true" /></a>
                    </>
                ) : (
                    <>
                        {existing && (
                            <p>
                                {ko ? "저장 후 관심 코인" : "Watchlist after saving"} · {combined.coins.join(" · ")}
                            </p>
                        )}
                        {existing?.alerts && combined.coins.length > existing.coins.length && (
                            <p>
                                {ko
                                    ? "추가할 종목에도 기존 가격 알림이 적용됩니다."
                                    : "Existing price alerts will also apply to added coins."}
                            </p>
                        )}
                        {existing?.daily && (
                            <p>
                                {ko ? "기존 수신 시간" : "Current delivery"} · {existing.time} ({existing.zone})
                            </p>
                        )}
                        <button
                            className="mapae-action mapae-action-primary"
                            type="button"
                            disabled={pending}
                            onClick={() => save({...combined, daily: true, time: watch.time, zone: watch.zone})}
                        >
                            {ko ? `매일 ${watch.time}에 받기` : `Deliver daily at ${watch.time}`}
                        </button>
                    </>
                )}
            </>
        );
    }
    if (section === "inbox") {
        const pages = query.data!.pages;
        return (
            <>
                {feedback}
                {query.isFetchNextPageError && (
                    <p role="alert" className="mkt-error">
                        {errorText(query.error)}
                    </p>
                )}
                <InboxOverview key={owner} profile={profile ?? null} overview={page.overview} data={data} draft={newWatch(data,preferKrw)}
                    pending={pending || query.isFetching} save={save} owner={owner} unread={page.unread}
                    refresh={async () => {await query.refetch({throwOnError:true});}} />
                <Inbox
                    page={{...page, messages: pages.flatMap((p) => p.messages), more: !!query.hasNextPage}}
                    pending={pending || query.isFetching}
                    read={(through) =>
                        void run(
                            async () => {
                                await post({action: "read", through});
                            },
                            ko ? "모두 읽음으로 표시했습니다." : "Marked all as read.",
                        )
                    }
                    refresh={() => void query.refetch()}
                    more={() => void query.fetchNextPage()}
                />
            </>
        );
    }
    const chosen = profile && coin ? addCoins(profile.watch, [coin]) : undefined;
    return (
        <WatchEditor
            key={revision ?? "create"}
            initial={chosen ?? profile?.watch ?? draft}
            data={data}
            next={profile?.next}
            pending={pending}
            save={save}
        >
            {chosen === null && (
                <p role="alert">
                    {ko
                        ? `${coin}을 추가하려면 관심 목록이나 시세 기준을 변경하세요.`
                        : `Adjust the coin list or price source to add ${coin}.`}
                </p>
            )}
            {feedback}
            {profile && (
                <>
                    <a className="brief-inbox-link" href={viewLink("inbox")}>
                        <RingingBellIcon size={16} />
                        {ko ? "알림함 열기" : "Open inbox"} · {page.unread >= 100 ? "99+" : page.unread} <ArrowRightIcon size={16} aria-hidden="true" />
                    </a>
                    <PushSettings
                        profile={profile}
                        pending={pending}
                        enable={() =>
                            void run(
                                () => enablePush(owner, profile, locale),
                                ko ? "이 기기로 푸시를 보냅니다." : "Push enabled on this device.",
                            )
                        }
                        disable={(device) =>
                            void run(
                                async () => {
                                    await post({action: "disable-push", revision, device});
                                    await removeLocal(device).catch(() => {});
                                },
                                ko ? "기기 푸시를 껐습니다." : "Device notifications turned off.",
                            )
                        }
                    />
                    {confirm ? (
                        <div className="brief-rule">
                            <p>
                                {ko
                                    ? "관심 코인, 모든 알림과 기기 연결을 삭제할까요?"
                                    : "Delete your watchlist, inbox messages and push connection?"}
                            </p>
                            <div className="mk-buttons">
                                <button
                                    className="mkt-text-button"
                                    type="button"
                                    onClick={() =>
                                        void run(
                                            async () => {
                                                await post({action: "delete", revision});
                                                if (profile.device) await removeLocal(profile.device).catch(() => {});
                                            },
                                            ko ? "관심 코인과 알림 내역을 삭제했습니다." : "Watchlist and inbox deleted.",
                                        )
                                    }
                                >
                                    {ko ? "모두 삭제" : "Delete all"}
                                </button>
                                <button type="button" className="mk-refresh" onClick={() => setConfirm(false)}>
                                    {ko ? "취소" : "Cancel"}
                                </button>
                            </div>
                        </div>
                    ) : (
                        <button type="button" className="mkt-text-button" disabled={pending} onClick={() => setConfirm(true)}>
                            {ko ? "관심 코인과 알림 내역 삭제" : "Delete watchlist and inbox"}
                        </button>
                    )}
                </>
            )}
        </WatchEditor>
    );
}

type PushProps = {profile: SubscriptionInfo; pending: boolean; enable: () => void; disable: (device: string) => void};
function PushSettings({profile, pending, enable, disable}: PushProps) {
    const ko = useLocale().locale === "ko",
        {device} = profile;
    const [local, setLocal] = useState<string | null>();
    useEffect(() => {
        let current = true;
        void localDevice()
            .catch(() => null)
            .then((id) => {
                if (current) setLocal(id);
            });
        return () => {
            current = false;
        };
    }, [device]);
    const supported = pushSupported();
    const here = !!device && local === device && supported && Notification.permission === "granted";
    return (
        <div className="brief-rule">
            <h3>
                <PhoneIcon size={17} />
                {ko ? "브라우저 푸시" : "Browser push"}
            </h3>
            <p className="brief-help">
                {here
                    ? ko
                        ? "이 기기에 연결했습니다."
                        : "Connected to this device."
                    : device
                      ? ko
                          ? "기기 1대에 연결되어 있습니다."
                          : "One device is linked."
                      : ko
                        ? "현재 알림함에서만 받습니다."
                        : "Currently inbox only."}{" "}
                {ko
                    ? "한 번에 한 기기만 연결할 수 있어요. 로그아웃해도 알림이 표시되니 개인 기기에서만 켜세요."
                    : "Link one device at a time. Push stays active after sign-out. Use a private device."}
            </p>
            {!supported && (
                <p className="brief-help">
                    {ko ? "이 브라우저에서는 푸시를 지원하지 않습니다." : "Push is unavailable in this browser."}
                </p>
            )}
            <div className="mk-buttons">
                {supported && !here && (
                    <button
                        type="button"
                        disabled={pending || local === undefined}
                        className="mapae-action mapae-action-secondary"
                        onClick={enable}
                    >
                        {device ? (ko ? "이 기기로 변경" : "Switch to this device") : ko ? "이 기기 푸시 켜기" : "Enable push here"}
                    </button>
                )}
                {device && (
                    <button type="button" className="mkt-text-button" disabled={pending} onClick={() => disable(device)}>
                        {ko ? "푸시 끄기" : "Turn push off"}
                    </button>
                )}
            </div>
        </div>
    );
}
