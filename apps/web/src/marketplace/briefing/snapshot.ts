import {boundedText, type Service} from "../service";

type Snapshot<T> = {checked: number; value: T} | null;
type Lifetime<T> = number | ((value: T) => number);

export async function cachedSnapshot<T>(
    url: URL,
    now: number,
    cache: Cache | undefined,
    key: string,
    seconds: Lifetime<T>,
    load: () => Promise<T | null>,
): Promise<Snapshot<T>> {
    const ttl = (value: T) => (typeof seconds === "number" ? seconds : seconds(value));
    const slot = new Request(url.origin + "/api/marketplace/briefing/" + key);
    const hit = await cache?.match(slot).catch(() => undefined);
    if (hit) {
        const saved = await hit.json<Snapshot<T>>().catch(() => undefined);
        if (saved === null || (saved && now >= saved.checked && now - saved.checked < ttl(saved.value) * 1000)) return saved;
    }
    const value = await load().catch(() => null);
    const result = value === null ? null : {checked: now, value};
    await cache
        ?.put(slot, Response.json(result, {headers: {"Cache-Control": "public, max-age=" + (result ? ttl(result.value) : 30)}}))
        .catch(() => undefined);
    return result;
}

// Only fixed publisher URLs. No incoming headers, URLs or wallet details cross to publishers.
export async function snapshot<T>(
    url: URL,
    fetcher: Service["fetcher"],
    now: number,
    cache: Cache | undefined,
    key: string,
    source: string,
    seconds: Lifetime<T>,
    limit: number,
    parse: (body: string) => T | null | Promise<T | null>,
): Promise<Snapshot<T>> {
    return cachedSnapshot(url, now, cache, key, seconds, async () => {
        const response = await fetcher(source, {redirect: "manual", signal: AbortSignal.timeout(5500)});
        if (response.status === 200) return parse(await boundedText(response, limit));
        await response.body?.cancel();
        return null;
    });
}
