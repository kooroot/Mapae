import {body, error, json, object} from "../lib/siwe-session";
import type {Mine} from "./contract";
import type {MarketDb} from "./passkey-api";
import {parseFields} from "./inputs";
import type {SalesReport} from "./report";

const DAY = 86_400_000;

/** The owner has already been resolved by SIWE or WebAuthn. Take all shop IDs from the seller service. */
export async function sellerReport(request: Request, db: MarketDb, mine: Mine, now: number): Promise<Response> {
    const input = await body(request, 2048);
    if (!object(input)) return error("invalid_request", 400);
    if (request.method === "PUT") {
        const shop = mine.shops.find((s) => s.slug === input.slug);
        const item = shop?.items.find((i) => i.key === input.key);
        const fields = parseFields(input.fields);
        if (
            !shop ||
            shop.kind !== "external" ||
            shop.status === "suspended" ||
            !item?.url ||
            item.state === "suspended" ||
            !fields ||
            item.url !== input.url
        )
            return error("invalid_request", 400);
        if (fields.length) {
            await db
                .prepare(
                    `INSERT INTO market_inputs(slug, item, url, fields) VALUES (?, ?, ?, ?)
                ON CONFLICT(slug, item) DO UPDATE SET url = excluded.url, fields = excluded.fields`,
                )
                .bind(shop.slug, item.key, item.url, JSON.stringify(fields))
                .run();
        } else await db.prepare("DELETE FROM market_inputs WHERE slug = ? AND item = ?").bind(shop.slug, item.key).run();
        return json({ok: true});
    }
    if (input.days !== 7 && input.days !== 30 && input.days !== 90) return error("invalid_request", 400);
    const days = input.days;
    const slugs = mine.shops.filter((s) => !input.slug || s.slug === input.slug).map((s) => s.slug);
    if (!slugs.length) return error("not_found", 404);
    const shops = slugs.map(() => "?").join(",");
    // A row is written before its request is sent. Without a delivery or a settlement it proves nothing.
    const match = `FROM market_sales WHERE slug IN (${shops}) AND created >= ? AND created <= ? AND (delivered = 1 OR confirmed IS NOT NULL)`;
    const query = (select: string, tail = "") =>
        db.prepare(`SELECT ${select} ${match} ${tail}`).bind(...slugs, (Math.floor(now / DAY) - days + 1) * DAY, now);
    const money = "count(confirmed) AS orders, coalesce(sum(CASE WHEN confirmed IS NOT NULL THEN price ELSE 0 END),0) AS amount";
    const [overall, buyers, items, daily, recent, forms] = await Promise.all([
        query(`count(*) AS calls, coalesce(sum(delivered),0) AS delivered, ${money}`).first<
            Pick<SalesReport, "calls" | "delivered" | "orders" | "amount">
        >(),
        db
            .prepare(
                `SELECT count(*) AS buyers, count(CASE WHEN n > 1 THEN 1 END) AS repeat FROM
            (SELECT count(*) n ${match} AND confirmed IS NOT NULL GROUP BY payer)`,
            )
            .bind(...slugs, (Math.floor(now / DAY) - days + 1) * DAY, now)
            .first<{buyers: number; repeat: number}>(),
        query(`slug, item, count(*) AS calls, ${money}`, "GROUP BY slug, item ORDER BY amount DESC, calls DESC LIMIT 100").all<
            SalesReport["items"][number]
        >(),
        query(`CAST(created / ${DAY} AS INTEGER) AS day, ${money}`, "GROUP BY day ORDER BY day").all<SalesReport["daily"][number]>(),
        query("slug, item, price, created, tx, delivered", "ORDER BY created DESC LIMIT 100").all<SalesReport["recent"][number]>(),
        db
            .prepare(`SELECT slug, item, url, fields FROM market_inputs WHERE slug IN (${shops})`)
            .bind(...slugs)
            .all<{slug: string; item: string; url: string; fields: string}>(),
    ]);
    if (!overall || !buyers) return error("unavailable", 503);
    return json({
        ...overall,
        ...buyers,
        items: items.results,
        daily: daily.results,
        recent: recent.results,
        inputs: forms.results.map((row) => ({...row, fields: parseFields(JSON.parse(row.fields)) ?? []})),
    } satisfies SalesReport);
}
