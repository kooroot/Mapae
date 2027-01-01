import {appUrl, landingUrl} from "./config";

// Only retain a site label in this tab. Never persist the handoff URL, account or signature.
const key = "mapae-faucet-key-arcade";
const sites = {
    app: appUrl.startsWith("https://") ? new URL(appUrl).origin : undefined,
    landing: landingUrl.startsWith("https://") ? new URL(landingUrl).origin : undefined,
};

export function rememberKeyArcade(origin: string | undefined): void {
    if (!origin) return;
    const site = origin === sites.app ? "app" : origin === sites.landing ? "landing" : undefined;
    if (!site) return;
    try {sessionStorage.setItem(key, site);} catch { /* Storage can be disabled. */ }
}

export function rememberedKeyArcade(): string | undefined {
    try {
        const site = sessionStorage.getItem(key);
        return site === "app" || site === "landing" ? sites[site] : undefined;
    } catch {return undefined;}
}
