import {useInfiniteQuery, useQueryClient} from "@tanstack/react-query";
import {BellRing, Smartphone} from "lucide-react";
import {useEffect, useState} from "react";
import type {Address} from "viem";
import {useLocale} from "../../lib/locale";
import {Account} from "../Account";
import {marketRequest, MarketError} from "../client";
import {ERROR_COPY} from "../copy";
import type {Briefing} from "./api";
import {Inbox} from "./Inbox";
import {showKrw, useMarketChoice} from "./MarketChoice";
import {enablePush, localDevice, pushSupported, removeLocal} from "./push-client";
import type {Inbox as Page, SubscriptionInfo} from "./store";
import {defaults, validZone, viewLink, type Watch} from "./watch";
import {WatchEditor} from "./WatchEditor";

type Props = {section: "watch" | "inbox"; data?: Briefing};

export function Personal({section, data}: Props) {
    const ko = useLocale().locale === "ko";
    const {preferKrw} = useMarketChoice();
    const [draft, setDraft] = useState(() => {
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const watch = defaults(validZone(zone) ? zone : "UTC");
        if (data?.mapae !== undefined) watch.period = "mapae24h";
        else if (showKrw(data, preferKrw)) watch.period = "close";
        return watch;
    });
    const inbox = section === "inbox";
    return (
        <Account
            guestIntro={
                inbox ? (
                    <div className="brief-inbox-intro">
                        <BellRing aria-hidden="true" size={26} />
                        <h2>{ko ? "내 알림 확인" : "Your notifications"}</h2>
                        <p>
                            {ko
                                ? "로그인하면 가격 알림, 매일 브리핑, 도구 실행 결과를 확인할 수 있습니다."
                                : "Sign in for price alerts, daily briefings and agent reports."}
                        </p>
                    </div>
                ) : (
                    <div className="brief-watch-intro">
                        <p>
                            {ko
                                ? "관심 코인과 알림을 먼저 설정해 보세요. 저장하려면 로그인하세요."
                                : "Try your watchlist and alerts before signing in to save."}
                        </p>
                    </div>
                )
            }
            guest={inbox ? undefined : <WatchEditor initial={draft} data={data} preview={setDraft} />}
        >
            {(account, refresh) => (
                <Member
                    key={account.owner}
                    owner={account.owner}
                    section={section}
                    data={data}
                    draft={draft}
                    refreshAccount={refresh}
                />
            )}
        </Account>
    );
}

type MemberProps = Props & {owner: Address; draft: Watch; refreshAccount: () => void};
function Member({section, owner, draft, data, refreshAccount}: MemberProps) {
    const {locale} = useLocale(),
        ko = locale === "ko";
    const client = useQueryClient();
    const queryKey = ["market-watch", owner];
    const [message, setMessage] = useState(""),
        [failure, setFailure] = useState("");
    const [pending, setPending] = useState(false),
        [confirm, setConfirm] = useState(false);
    const post = (body: unknown) => marketRequest("/watch", {method: "POST", owner, body});
    const query = useInfiniteQuery({
        queryKey,
        initialPageParam: undefined as number | undefined,
        queryFn: async ({pageParam}) => (await post({action: "list", before: pageParam})) as Page,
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
        setFailure("");
        setMessage("");
        setConfirm(false);
        try {
            const result = await action();
            const latest = result ?? ((await post({action: "list"})) as Page);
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
    return (
        <WatchEditor
            key={revision ?? "create"}
            initial={profile?.watch ?? draft}
            data={data}
            next={profile?.next}
            pending={pending}
            save={(watch) =>
                void run(
                    async () => (await post({action: "save", revision, watch})) as Page,
                    ko ? "관심 코인과 알림을 저장했습니다." : "Watchlist and alerts saved.",
                )
            }
        >
            {feedback}
            {profile && (
                <>
                    <a className="brief-inbox-link" href={viewLink("inbox")}>
                        <BellRing size={16} />
                        {ko ? "알림함 열기" : "Open inbox"} · {page.unread >= 100 ? "99+" : page.unread} →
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
                <Smartphone size={17} />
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
                        className="mkt-action mkt-action-secondary"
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
