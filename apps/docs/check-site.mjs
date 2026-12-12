// Run against the local Workers preview or the released book.
import assert from "node:assert/strict";

const base = process.argv[2];
const published = "https://docs.mapae.io";
async function read(path, type) {
    const response = await fetch(new URL(path, base), {redirect: "manual"});
    assert.equal(response.status, 200, `${path} returned ${response.status}`);
    assert.ok(response.headers.get("content-type")?.includes(type), `${path} expected ${type}`);
    return response.text();
}

const sitemap = await read("/sitemap.xml", "xml");
const index = JSON.parse(await read("/assets/search-index.json", "json"));
const paths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, href]) => {
    const url = new URL(href);
    assert.equal(url.origin, published);
    return url.pathname;
});
assert.equal(paths.length, new Set(paths).size);
assert.deepEqual([...paths].sort(), index.map(page => page.url).sort());
assert.ok(paths.includes("/") && paths.includes("/operations/seller-guide"));
assert.ok((await read("/robots.txt", "text/plain")).includes(`Sitemap: ${published}/sitemap.xml`));
const llms = await read("/llms.txt", "text/plain");
const stylesheets = ["/assets/docs.css", "/assets/fonts/pretendard.css"];
const anchors = new Map(), links = new Set();
for (const path of paths) {
    const html = await read(path, "text/html");
    assert.ok(html.includes(`rel="canonical" href="${published}${path}"`), path);
    anchors.set(path, new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1])));
    for (const [, href] of html.matchAll(/<a\s[^>]*href="([^"]*)"/g)) {
        const url = new URL(href, published + path);
        if (url.origin === published) links.add(url.href);
    }
    const css = [...html.matchAll(/rel="stylesheet" href="([^"]+)"/g)]
        .map(match => new URL(match[1], new URL(path, base)).pathname);
    assert.deepEqual(css, stylesheets, path);
    const markdown = path === "/" ? "/index.md" : `${path}.md`;
    assert.ok(llms.includes(published + markdown), markdown);
    const text = await read(markdown, "text/markdown");
    assert.ok(text.trim(), markdown);
    for (const [, href] of text.replace(/```[\s\S]*?```/g, "").matchAll(/\]\(([^()\s]+)\)/g)) {
        assert.match(href, /^(?:#|[a-z][a-z0-9+.-]*:)/i, `${markdown} links to ${href}`);
    }
}
for (const href of links) {
    const {pathname, hash} = new URL(href);
    assert.ok(anchors.has(pathname), `Unknown local page ${href}`);
    if (hash) assert.ok(anchors.get(pathname).has(decodeURIComponent(hash.slice(1))), `Unknown anchor ${href}`);
}
for (const path of stylesheets) {
    const css = await read(path, "text/css");
    const font = css.match(/url\(["']?([^"')]+\.woff2)/)?.[1];
    assert.ok(font, path);
    const response = await fetch(new URL(font, new URL(path, base)), {redirect: "manual"});
    assert.equal(response.status, 200, font);
    assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 4).toString("ascii"), "wOF2", font);
}
await read("/assets/navigation.js", "javascript");
console.log(`DOCS_OK ${paths.length} canonical pages and Markdown sources, ${links.size} local destinations`);
