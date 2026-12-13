import type {Address} from "viem";
import {marketRequest} from "../client";
import type {SubscriptionInfo} from "./store";

const scope = "/briefing/";

export function pushSupported() {
    return window.isSecureContext && "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
}

async function deviceId(endpoint: string) {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
    return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
}

async function localSubscription() {
    if (!pushSupported()) return null;
    const registration = await navigator.serviceWorker.getRegistration(scope);
    if (registration?.scope !== new URL(scope, location.href).href) return null;
    return registration.pushManager.getSubscription();
}

export async function localDevice() {
    const subscription = await localSubscription();
    return subscription ? deviceId(subscription.endpoint) : null;
}

export async function removeLocal(device: string) {
    const subscription = await localSubscription();
    if (subscription && (await deviceId(subscription.endpoint)) === device) await subscription.unsubscribe();
}

/** This scope deliberately excludes the marketplace page, so serviceWorker.ready cannot be used. */
async function install() {
    const registration = await navigator.serviceWorker.register(scope + "push.js", {scope});
    if (!registration.active) {
        const worker = registration.installing ?? registration.waiting;
        if (!worker) throw Error("push_unavailable");
        await new Promise<void>((resolve, reject) => {
            const timeout = window.setTimeout(() => finish(false), 15_000);
            function finish(ok: boolean) {
                window.clearTimeout(timeout);
                worker!.removeEventListener("statechange", check);
                if (ok) resolve();
                else reject(Error("push_unavailable"));
            }
            function check() {
                if (worker!.state === "activated") finish(true);
                if (worker!.state === "redundant") finish(false);
            }
            worker.addEventListener("statechange", check);
            check();
        });
    }
    return registration;
}

export async function enablePush(owner: Address, profile: SubscriptionInfo, locale: "en" | "ko") {
    if (!pushSupported() || (await Notification.requestPermission()) !== "granted") throw Error("push_unavailable");
    const revision = profile.revision;
    const [registration, result] = await Promise.all([
        install(),
        marketRequest("/watch", {method: "POST", owner, body: {action: "push-key", revision}}),
    ]);
    const {publicKey} = result as {publicKey: string};
    const applicationServerKey = Uint8Array.from(atob(publicKey.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
    const subscription = await registration.pushManager.subscribe({userVisibleOnly: true, applicationServerKey});
    await marketRequest("/watch", {
        method: "POST",
        owner,
        body: {action: "enable-push", revision, publicKey, locale, subscription: subscription.toJSON()},
    });
}
