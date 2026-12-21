// Bun's Response lacks the Workers WebSocket upgrade. Use real events and
// expose what was sent and when the caller released the socket.
export function contextFrame(coin: string, values: Record<string, unknown> = {}) {
    return JSON.stringify({
        channel: "activeAssetCtx",
        data: {coin, ctx: {markPx: "101", oraclePx: "100", funding: "-0.0000125", openInterest: "32.25", ...values}},
    });
}

export function subscription(frames: unknown[], end: "close" | "error" | "silent" = "close", date?: string) {
    const sent: unknown[] = [];
    let accepts = 0,
        closes = 0;
    const socket = Object.assign(new EventTarget(), {
        accept() {
            accepts++;
        },
        send(text: string) {
            sent.push(JSON.parse(text));
            if (sent.length !== 2) return;
            queueMicrotask(() => {
                for (const data of frames) socket.dispatchEvent(new MessageEvent("message", {data}));
                if (end !== "silent") socket.dispatchEvent(new Event(end));
            });
        },
        close() {
            closes++;
        },
    });
    const response = {
        status: 101,
        headers: new Headers(date ? {Date: date} : {}),
        webSocket: socket,
    } as unknown as Response;
    return {response, sent, accepts: () => accepts, closes: () => closes};
}
