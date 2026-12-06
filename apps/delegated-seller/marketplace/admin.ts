import {existsSync} from "node:fs";
import {redactForLog} from "@mapae/shared";
import {IN_MEMORY} from "@mapae/store";
import {readStorePath} from "../env.js";
import {MarketplaceStore} from "./store";

/**
 * The operator's controls, run on the machine that holds the store file. There is no
 * HTTP admin surface to guard: whoever can write the file already owns the shop. The
 * server reads the file on every request, so a change here applies to the next one.
 */

export const USAGE = `usage: bun run marketplace <command>
  status                        settings, counts and shops awaiting review
  registration open|closed      whether new shops may register
  review on|off                 whether a new shop starts pending
  shops                         every registered shop: slug, kind, status, items, orders, owner, origin
  approve <slug>                list a pending shop
  suspend <slug> [itemKey]      hide a listed shop, or one item, from listing and sale
  restore <slug> [itemKey]      lift a suspension; an item returns as its owner left it
  remove <slug>                 delete a registered shop that has no orders, freeing its slug
An external shop (a seller's own server) takes every command a hosted one does.`;

const SEGMENT = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface AdminResult {
    /** False when the command was refused and nothing changed. */
    ok: boolean;
    lines: string[];
}
const done = (...lines: string[]): AdminResult => ({ok: true, lines});
const refused = (message: string): AdminResult => ({ok: false, lines: message.split("\n")});

/** One command against an open store: what to print, and whether it was carried out. */
export function runAdmin(store: MarketplaceStore, args: string[]): AdminResult {
    const [command, first, second, ...rest] = args;
    if (rest.length > 0) return refused(USAGE);
    const settingsLine = () => {
        const {registration, review} = store.settings();
        return `registration ${registration} · review ${review}`;
    };
    if (command === "status" && first === undefined) {
        const {shops, items} = store.counts();
        const pending = store.pending();
        return done(
            settingsLine(),
            `registered shops: ${shops.listed} listed, ${shops.pending} pending, ${shops.suspended} suspended`,
            `hidden items: ${items.delisted} delisted, ${items.suspended} suspended`,
            ...(pending.length === 0 ? ["no shop awaits review"] : pending.map((shop) =>
                // Quoted: a name is a stranger's text on the operator's terminal.
                `pending ${shop.slug} ${shop.kind} ${JSON.stringify(shop.name)} owner ${shop.owner} ${shop.origin === null ? `payTo ${shop.payTo}` : `origin ${shop.origin}`} since ${new Date(shop.createdAt).toISOString()}`)),
        );
    }
    if (command === "shops" && first === undefined) {
        return done(...store.registered().map((shop) => `${shop.slug} ${shop.kind} ${shop.status} items ${shop.items} orders ${shop.orders} owner ${shop.owner}${shop.origin === null ? "" : ` origin ${shop.origin}`}`));
    }
    if (command === "registration" && (first === "open" || first === "closed") && second === undefined) {
        store.set("registration", first);
        return done(settingsLine());
    }
    if (command === "review" && (first === "on" || first === "off") && second === undefined) {
        store.set("review", first);
        return done(settingsLine());
    }
    if ((command !== "approve" && command !== "suspend" && command !== "restore" && command !== "remove") || first === undefined || !SEGMENT.test(first)) return refused(USAGE);
    const slug = first;
    if (second !== undefined) {
        if (command === "approve" || command === "remove" || !SEGMENT.test(second)) return refused(USAGE);
        if (!store.itemExists(slug, second)) return refused(`no item ${slug}/${second}`);
        const state = store.itemState(slug, second);
        if (command === "restore" && state !== "suspended") return refused(`${slug}/${second} is ${state}, not suspended`);
        store.suspendItem(slug, second, command === "suspend");
        return done(`${slug}/${second} ${state} → ${store.itemState(slug, second)}`);
    }
    const status = store.shopStatus(slug);
    // A seeded shop has no status to move; it is the operator's own and is changed by the seed.
    if (status === null) return refused(`${slug} is not a registered shop`);
    if (command === "approve" && status !== "pending") return refused(`${slug} is ${status}, not pending`);
    if (command === "restore" && status !== "suspended") return refused(`${slug} is ${status}, not suspended`);
    // A pending shop is hidden already, and a restore could not tell it from a listed one:
    // suspending it would be a way around the review.
    if (command === "suspend" && status !== "listed") return refused(`${slug} is ${status}, not listed`);
    if (command === "remove") {
        return store.removeShop(slug) ? done(`${slug} removed`) : refused(`${slug} has orders and cannot be removed — suspend it instead`);
    }
    store.setShopStatus(slug, command === "suspend" ? "suspended" : "listed");
    return done(`${slug} ${status} → ${store.shopStatus(slug)}`);
}

if (import.meta.main) {
    const path = readStorePath();
    let result: AdminResult;
    if (path === IN_MEMORY || !existsSync(path)) {
        result = refused(`no store file at STORE_PATH (${path}) — run from the shop's directory, after its first boot or seed`);
    } else {
        try {
            const store = new MarketplaceStore(path);
            try {
                result = runAdmin(store, process.argv.slice(2));
            } finally {
                store.close();
            }
        } catch (error) {
            result = refused(redactForLog(error));
        }
    }
    for (const line of result.lines) (result.ok ? console.log : console.error)(line);
    if (!result.ok) process.exit(1);
}
