import {body, error, json, object} from "../lib/siwe-session";
import {encodeTerms, decodeTerms, outputTerms} from "@mapae/shared/delivery";
import type {Mine} from "./contract";
import type {MarketDb} from "./passkey-api";
import {parseFields} from "./inputs";
import type {SalesReport} from "./report";
import {sellerRequests} from "./orders/store";
import {marketReader, type Service} from "./service";
import {validVaultKey} from "./tasks/vault";
import {isHash} from "viem";

const DAY = 86_400_000;

/** The owner has already been resolved by SIWE or WebAuthn. Take all shop IDs from the seller service. */
export async function sellerReport(request: Request, db: MarketDb, mine: Mine, now: number, service?: Service): Promise<Response> {
    const input = await body(request, 2048);
    if (!object(input)) return error("invalid_request", 400);
    if (request.method === "PUT") {
        const shop = mine.shops.find((s) => s.slug === input.slug);
        const item = shop?.items.find((i) => i.key === input.key);
        const fields = parseFields(input.fields);
        const terms = outputTerms(input);
        if (
            !shop ||
            shop.kind !== "external" ||
            shop.status === "suspended" ||
            !item?.url ||
            item.state === "suspended" ||
            !fields ||
            !terms ||
            item.url !== input.url
        )
            return error("invalid_request", 400);
        await db.batch([
            fields.length || terms.required.length
                ? db
                      .prepare(
                          `INSERT INTO market_inputs(slug,item,url,fields) VALUES (?,?,?,?)
                    ON CONFLICT(slug,item) DO UPDATE SET url=excluded.url, fields=excluded.fields`,
                      )
                      .bind(shop.slug, item.key, item.url, JSON.stringify(fields))
                : db.prepare("DELETE FROM market_inputs WHERE slug=? AND item=?").bind(shop.slug, item.key),
            terms.required.length
                ? db
                      .prepare(
                          `INSERT INTO market_outputs(slug,item,url,terms) VALUES (?,?,?,?)
                    ON CONFLICT(slug,item) DO UPDATE SET url=excluded.url, terms=excluded.terms`,
                      )
                      .bind(shop.slug, item.key, item.url, encodeTerms(terms))
                : db.prepare("DELETE FROM market_outputs WHERE slug=? AND item=?").bind(shop.slug, item.key),
        ]);
        return json({ok: true});
    }
    if (input.action === "inspect") {
        if (Object.keys(input).length !== 2 || typeof input.tx !== "string" || !isHash(input.tx)) return error("invalid_request", 400);
        if (!validVaultKey(service?.taskKey)) return error("unavailable", 503);
        const {inspectSale} = await import("./orders/api");
        return inspectSale(db, mine, service.taskKey, marketReader(service.rpcUrl), input.tx);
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
    const [overall, buyers, items, daily, recent, forms, requests] = await Promise.all([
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
        db
            .prepare(
                `SELECT a.slug, a.item, a.price, a.created, a.tx, a.delivered, d.requested, d.replied, d.received,
                  d.http_status AS http, d.http_at AS respondedAt
             FROM (SELECT leaf, slug, item, price, created, tx, delivered ${match} ORDER BY created DESC LIMIT 100) a
             LEFT JOIN market_deliveries d ON d.leaf=a.leaf ORDER BY a.created DESC`,
            )
            .bind(...slugs, (Math.floor(now / DAY) - days + 1) * DAY, now)
            .all<SalesReport["recent"][number]>(),
        db
            .prepare(
                `SELECT slug, item, url, fields, terms FROM market_inputs
                LEFT JOIN market_outputs USING (slug,item,url) WHERE slug IN (${shops})`,
            )
            .bind(...slugs)
            .all<{slug: string; item: string; url: string; fields: string; terms: string | null}>(),
        sellerRequests(db, mine, typeof input.slug === "string" ? input.slug : undefined),
    ]);
    if (!overall || !buyers) return error("unavailable", 503);
    return json({
        ...overall,
        ...buyers,
        items: items.results,
        daily: daily.results,
        recent: recent.results,
        requests,
        inputs: forms.results.map(({terms, ...row}) => ({
            ...row,
            fields: parseFields(JSON.parse(row.fields)) ?? [],
            ...(terms ? decodeTerms(terms) : {required: []}),
        })),
    } satisfies SalesReport);
}
