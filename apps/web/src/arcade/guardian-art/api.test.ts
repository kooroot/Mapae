import {expect, test} from "bun:test";
import {ContractFunctionExecutionError, ContractFunctionRevertedError, HttpRequestError, pad, toHex, type Hex} from "viem";
import {giwaSepolia} from "@mapae/shared";
import {guardianAbi} from "@mapae/arcade/guardian-abi";
import {guardianTraits} from "@mapae/arcade/guardians";
import {siteBudget} from "../../lib/test-rate-limits";
import {ART_REVISION, birthReader, guardianArtApi, guardianArtCacheKey, guardianArtRpcUrl} from "./api";

const url = 'https://mapae.io/api/arcade/guardians/1/image.svg';
const collection = `0x${'11'.repeat(20)}`;
const image = () => new Response(new Uint8Array([82, 73, 70, 70]), {headers: {'Content-Type': 'image/webp'}});
function memoryCache() {
    const entries = new Map<string, Response>();
    const cache = {
        // As the zone serves it: an entry comes back with the Browser Cache TTL in place of the life it was stored with.
        async match(key: Request) {
            const hit = entries.get(key.url)?.clone();
            if (!hit) return undefined;
            const headers = new Headers(hit.headers); headers.set('Cache-Control', 'public, max-age=14400');
            return new Response(hit.body, {status: hit.status, headers});
        },
        async put(key: Request, value: Response) {entries.set(key.url, value);},
    } as unknown as Cache;
    return {entries, cache: Promise.resolve(cache)};
}
const reverted = () => new ContractFunctionExecutionError(new ContractFunctionRevertedError({abi: guardianAbi, functionName: 'birth'}), {abi: guardianAbi, functionName: 'birth', args: [1n], contractAddress: collection as Hex});
test('revealed NFT image embeds fixed assets and preserves sloping hat fit without external URLs', async () => {
    let seed: Hex = pad('0x00');
    for (let i = 0; i < 5000; i++) {const s = pad(toHex(i)); const t = guardianTraits(s); if (t.zodiac === 'dragon' && t.hat === 'satgat') {seed = s; break;}}
    expect(guardianTraits(seed).hat).toBe('satgat');
    const paths: string[] = [];
    const result = await guardianArtApi(new Request(url), {collection, misses: siteBudget('GUARDIAN_ART'), readBirth: async id => {expect(id).toBe(1n); return {seed, revealed: true};}, assets: {fetch: async request => {paths.push(new URL(request.url).pathname); return image();}}});
    expect(result.status).toBe(200);
    const svg = await result.text();
    expect(svg).toContain('<polygon'); expect(svg).toContain('preserveAspectRatio="none"');
    expect(svg).toContain('data:image/webp;base64,');
    expect(svg).not.toContain('href="http'); expect(svg).not.toContain('href="/');
    expect(paths).toContain('/arcade/wardrobe/head-dragon.webp');
    expect(paths.filter(p => p.endsWith('hat-satgat.webp'))).toHaveLength(1);
    expect(result.headers.get('etag')).toContain(seed);
});
test('pending state never pretends a seed is revealed and fails closed without chain/config/art', async () => {
    const deps = {collection, misses: siteBudget('GUARDIAN_ART'), readBirth: async () => ({seed: pad('0x00'), revealed: false}), assets: {fetch: async () => image()}};
    const pending = await guardianArtApi(new Request(url), deps);
    expect(await pending.text()).toContain('Awaiting onchain reveal');
    expect(pending.headers.get('cache-control')).toBe('public, max-age=10');
    expect((await guardianArtApi(new Request(url), {...deps, collection: undefined})).status).toBe(503);
    const down = await guardianArtApi(new Request(url), {...deps, readBirth: async () => {throw new HttpRequestError({url: 'https://rpc.example', status: 403});}});
    expect(down.status).toBe(503); expect(down.headers.get('retry-after')).toBe('5'); expect(down.headers.get('cache-control')).toBe('no-store');
    expect((await guardianArtApi(new Request(url), {...deps, readBirth: async () => ({seed: pad('0x00'), revealed: true}), assets: {fetch: async () => new Response('bad')}})).status).toBe(503);
});
test('public image endpoint bounds IDs and denies arbitrary paths, queries and writes before RPC', async () => {
    const deps = {collection, misses: siteBudget('GUARDIAN_ART'), assets: {fetch: async () => image()}, readBirth: async () => {throw Error('must not reach RPC');}};
    for (const path of ['0', '01', '10001', '-1', '1e2']) expect((await guardianArtApi(new Request(url.replace('/1/', `/${path}/`)), deps)).status).toBe(404);
    expect((await guardianArtApi(new Request(url + '?seed=chosen'), deps)).status).toBe(404);
    expect((await guardianArtApi(new Request(url, {method: 'POST'}), deps)).status).toBe(405);
});
test('a revealed image is drawn once and then served from the edge cache without another RPC read', async () => {
    const {entries, cache} = memoryCache(); let reads = 0, fetches = 0;
    const deps = {collection, cache, misses: siteBudget('GUARDIAN_ART'), readBirth: async () => {reads++; return {seed: pad('0x01'), revealed: true};}, assets: {fetch: async () => {fetches++; return image();}}};
    const first = await guardianArtApi(new Request(url), deps), body = await first.text();
    const second = await guardianArtApi(new Request(url), deps);
    expect(reads).toBe(1); expect(entries.size).toBe(1); const drawn = fetches;
    expect(await second.text()).toBe(body);
    expect(second.headers.get('cache-control')).toBe('public, max-age=86400, immutable');
    expect(second.headers.get('etag')).toBe(first.headers.get('etag'));
    expect(second.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect([...entries.values()][0]!.headers.get('cache-control')).toBe('public, max-age=604800');
    const head = await guardianArtApi(new Request(url, {method: 'HEAD'}), deps);
    expect(head.status).toBe(200); expect(head.body).toBeNull(); expect(reads).toBe(1); expect(fetches).toBe(drawn);
});
test('an unminted id and pending art answer from the edge for a moment, each keeping its own browser life; outages are never stored', async () => {
    for (const [birth, status, life] of [[async () => {throw reverted();}, 404, 'public, max-age=30'], [async () => ({seed: pad('0x00'), revealed: false}), 200, 'public, max-age=10']] as const) {
        const {entries, cache} = memoryCache(); let reads = 0;
        const deps = {collection, cache, misses: siteBudget('GUARDIAN_ART'), readBirth: async () => {reads++; return birth();}, assets: {fetch: async () => image()}};
        const first = await guardianArtApi(new Request(url), deps), again = await guardianArtApi(new Request(url), deps);
        expect(reads).toBe(1); expect([...entries.values()][0]!.headers.get('cache-control')).toBe(life);
        for (const response of [first, again]) {expect(response.status).toBe(status); expect(response.headers.get('cache-control')).toBe(life);}
        expect(await again.text()).toBe(await first.text());
        const head = await guardianArtApi(new Request(url, {method: 'HEAD'}), deps);
        expect(head.status).toBe(status); expect(head.body).toBeNull(); expect(reads).toBe(1);
    }
    const {entries, cache} = memoryCache(), deps = {collection, cache, misses: siteBudget('GUARDIAN_ART'), assets: {fetch: async () => image()}};
    expect((await guardianArtApi(new Request(url), {...deps, readBirth: async () => {throw new Error('socket hang up');}})).status).toBe(503);
    expect((await guardianArtApi(new Request(url), {...deps, readBirth: async () => ({seed: pad('0x00'), revealed: true}), assets: {fetch: async () => new Response('bad')}})).status).toBe(503);
    expect(entries.size).toBe(0);
});
test('walking unminted ids stops at 60 RPC reads a minute from one network and 300 from all; cached art stays free', async () => {
    const {cache} = memoryCache(); let reads = 0;
    const deps = {collection, cache, misses: siteBudget('GUARDIAN_ART'), readBirth: async (id: bigint) => {reads++; if (id === 1n) return {seed: pad('0x01'), revealed: true}; throw reverted();}, assets: {fetch: async () => image()}};
    const art = (id: number, address: string) => guardianArtApi(new Request(url.replace('/1/', `/${id}/`), {headers: {'CF-Connecting-IP': address}}), deps);
    for (let id = 1; id <= 60; id++) expect((await art(id, `2001:db8:1:2::${id}`)).status).toBe(id === 1 ? 200 : 404);
    const limited = await art(61, '2001:db8:1:2:ffff::1');
    expect(limited.status).toBe(429); expect(limited.headers.get('retry-after')).toBe('60'); expect(limited.headers.get('cache-control')).toBe('no-store');
    expect(reads).toBe(60); expect((await art(1, '2001:db8:1:2:ffff::1')).status).toBe(200);
    for (let id = 61; id <= 300; id++) expect((await art(id, `203.0.113.${id % 200}`)).status).toBe(404);
    const full = await art(301, '192.0.2.1');
    expect(full.status).toBe(503); expect(full.headers.get('retry-after')).toBe('60'); expect(full.headers.get('cache-control')).toBe('no-store');
    expect(reads).toBe(300);
});
test('a rate limiter that fails or is missing is an outage before any RPC read', async () => {
    let reads = 0; const broken = {limit: async () => {throw new Error('offline');}};
    for (const misses of [{network: broken, all: broken}, {}]) {
        const result = await guardianArtApi(new Request(url, {headers: {'CF-Connecting-IP': '192.0.2.1'}}), {collection, misses, readBirth: async () => {reads++; return {seed: pad('0x01'), revealed: true};}, assets: {fetch: async () => image()}});
        expect(result.status).toBe(503); expect(result.headers.get('retry-after')).toBe('5'); expect(reads).toBe(0);
    }
});
test('a refused RPC read is asked again once, not twice', async () => {
    let asked = 0;
    const server = Bun.serve({port: 0, fetch: () => {asked++; return new Response(null, {status: 429});}});
    try {await expect(birthReader(collection as Hex, `http://127.0.0.1:${server.port}`)(1n)).rejects.toThrow();} finally {await server.stop(true);}
    expect(asked).toBe(2);
});
test('the cache key pins the collection and the art revision, and the reader prefers the dedicated RPC', () => {
    const key = new URL(guardianArtCacheKey('https://mapae.io', '7', `0x${'AB'.repeat(20)}`).url);
    expect(key.pathname).toBe('/api/arcade/guardians/7/image.svg');
    expect(key.searchParams.get('collection')).toBe(`0x${'ab'.repeat(20)}`);
    expect(key.searchParams.get('art')).toBe(String(ART_REVISION));
    expect(guardianArtRpcUrl('https://giwa.example/v1/key ')).toBe('https://giwa.example/v1/key');
    expect(guardianArtRpcUrl(undefined)).toBe(new URL(giwaSepolia.rpcUrls.default.http[0]).toString());
    expect(guardianArtRpcUrl('  ')).toBe(guardianArtRpcUrl(undefined));
    expect(() => guardianArtRpcUrl('http://giwa.example')).toThrow();
});
test('a misconfigured dedicated RPC fails closed as an outage, not a missing token', async () => {
    const result = await guardianArtApi(new Request(url), {collection, misses: siteBudget('GUARDIAN_ART'), rpcUrl: 'ftp://giwa.example', assets: {fetch: async () => image()}});
    expect(result.status).toBe(503);
});
