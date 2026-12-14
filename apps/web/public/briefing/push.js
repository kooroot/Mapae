// This worker receives consented push notifications only. It never intercepts page requests.
self.addEventListener("push", (event) => {
    const data = event.data?.json();
    if (!data || !["ko", "en"].includes(data.locale) || !/^[a-f0-9]{24}$/.test(data.tag)) return;
    const ko = data.locale === "ko";
    let title, body;
    if (data.kind === "tools") {
        title = ko ? "마패 · 내 에이전트" : "Mapae · My agents";
        body = ko ? "새 실행 기록을 확인하세요." : "A new run is ready to review.";
    } else if (data.kind === "daily") {
        title = ko ? "마패 · 오늘의 브리핑" : "Mapae · Daily briefing";
        body = ko ? "관심 코인과 기와 소식을 알림함에서 확인하세요." : "Your watchlist and GIWA updates are ready in your inbox.";
    } else if (
        data.kind === "swing" &&
        /^[A-Z0-9]{2,10}$/.test(data.coin) &&
        Number.isFinite(data.change) &&
        ["hour", "day"].includes(data.period)
    ) {
        title = "Mapae · " + data.coin + " " + (data.change > 0 ? "+" : "") + data.change.toFixed(2) + "%";
        const hours = data.period === "hour" ? 1 : 24;
        body = ko ? hours + "시간 변동률이 설정 범위를 넘어섰습니다. · CoinLore" : hours + "h change reached your threshold. · CoinLore";
    } else return;
    event.waitUntil(self.registration.showNotification(title, {body, tag: data.tag, icon: "/favicon.png", data: {ko, tools: data.kind === "tools"}}));
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const path = event.notification.data?.ko ? "/ko" : "/";
    event.waitUntil(self.clients.openWindow(self.location.origin + path + (event.notification.data?.tools ? "#tools/agents" : "#briefing/inbox")));
});
