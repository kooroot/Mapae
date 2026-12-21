import {freshAt, MAPAE_INTERVAL} from "@mapae/shared/briefing";
import {z} from "zod";
import type {Service} from "../service";
import {decimal, majors, price, type Readings} from "./venue-data";

// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions
const update = z.object({
    channel: z.literal("activeAssetCtx"),
    data: z.object({
        coin: z.enum(majors),
        ctx: z.object({
            funding: decimal.pipe(z.number().min(-0.005).max(0.005)),
            openInterest: decimal.pipe(z.number().nonnegative()),
            markPx: price,
            oraclePx: price,
        }),
    }),
});

// One short subscription for both instruments. The server sends an initial context
// per coin. Stop at the first valid pair, even if one symbol updates more often.
export async function readHyperliquid(read: Service["fetcher"], now: number): Promise<Readings | "limited" | null> {
    const signal = AbortSignal.timeout(3500);
    const response = await read("https://api.hyperliquid.xyz/ws", {
        headers: {Upgrade: "websocket"},
        redirect: "manual",
        signal,
    });
    const socket = response.webSocket;
    if (!socket || response.status !== 101) {
        await response.body?.cancel();
        return response.status === 429 ? "limited" : null;
    }

    const coins: Readings = {};
    socket.accept();
    try {
        // The context has no exchange timestamp. Use the handshake time for the whole pair.
        const date = response.headers.get("Date");
        const at = date === null ? now : Date.parse(date);
        if (signal.aborted || !freshAt(at, now, MAPAE_INTERVAL)) return null;
        await new Promise<void>((resolve) => {
            let frames = 0;
            const done = () => {
                signal.removeEventListener("abort", done);
                socket.removeEventListener("close", done);
                socket.removeEventListener("error", done);
                socket.removeEventListener("message", receive);
                resolve();
            };
            function receive({data}: MessageEvent) {
                if (++frames > 16 || typeof data !== "string" || data.length > 4096) return done();
                let frame: unknown;
                try {
                    frame = JSON.parse(data);
                } catch {
                    return done();
                }
                const parsed = update.safeParse(frame);
                if (!parsed.success) return;
                const {coin, ctx} = parsed.data.data;
                const {markPx: mark, openInterest, funding, oraclePx} = ctx;
                coins[coin] ??= {
                    at,
                    perp: {mark, funding: funding * 100, interest: openInterest * mark, basis: 100 * (mark / oraclePx - 1)},
                };
                if (majors.every((name) => coins[name])) done();
            }
            signal.addEventListener("abort", done);
            socket.addEventListener("close", done);
            socket.addEventListener("error", done);
            socket.addEventListener("message", receive);
            try {
                for (const coin of majors) {
                    socket.send(JSON.stringify({method: "subscribe", subscription: {type: "activeAssetCtx", coin}}));
                }
            } catch {
                done();
            }
        });
        return Object.keys(coins).length ? coins : null;
    } finally {
        socket.close(1000);
    }
}
