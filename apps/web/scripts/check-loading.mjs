import assert from 'node:assert/strict';

// Run against a production build (`vite preview`) or a deployed surface. A dev
// server injects CSS with JavaScript and cannot catch this SSR regression.
const [origin, surface] = process.argv.slice(2);
const selectors = {faucet: '.fct-workspace', marketplace: '.mkt-workspace', landing: '.home-hero', app: '.studio-shell'};
assert.ok(origin && surface in selectors, 'Usage: node scripts/check-loading.mjs <origin> <landing|app|faucet|marketplace>');
const pages = [['/', selectors[surface]], ['/ko', selectors[surface]]];
if (surface === 'landing') for (const locale of ['', '/ko']) {
    pages.push([`${locale}/arcade`, '.arc-room']);
    for (const section of ['guardians', 'outings', 'ranking', 'journal', 'wallet']) pages.push([`${locale}/arcade/${section}`, '.nft-arcade']);
}
const published = surface === 'landing' ? 'https://mapae.io' : `https://${surface}.mapae.io`;
async function read(path) {
    const response = await fetch(new URL(path, origin), {redirect: 'manual'});
    assert.equal(response.status, 200, path);
    return response.text();
}
assert.ok((await read('/robots.txt')).includes(`Sitemap: ${published}/sitemap.xml`));
const links = [...(await read('/sitemap.xml')).matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
assert.deepEqual(links.sort(), pages.map(([path]) => published + path).sort());
console.log('SEARCH_OK', surface, links.length);
for (const [path, selector] of pages) {
    const url = new URL(path, origin);
    const html = await read(path);
    assert.ok(html.slice(html.indexOf('<body')).includes(selector.slice(1)), `${path}: page content missing from SSR`);
    if (selector === '.home-hero' || selector === '.studio-shell') {
        const market = 'https://marketplace.mapae.io' + path;
        assert.ok(html.includes('href="' + market + '"'), path + ' missing localized marketplace link');
    }
    const head = html.slice(0, html.indexOf('</head>'));
    const links = [...head.matchAll(/<link\b[^>]*>/g)].map(([tag]) => tag).filter(tag => /rel="stylesheet"/.test(tag));
    assert.ok(links.length, `${path}: no stylesheets in the server-rendered head`);
    const css = (await Promise.all(links.map(async tag => {
        const href = tag.match(/href="([^"]+)"/)?.[1];
        assert.ok(href);
        const sheet = await fetch(new URL(href, url));
        assert.equal(sheet.status, 200, href);
        return sheet.text();
    }))).join('\n');
    assert.ok(css.includes(selector), `${path}: page CSS arrives only after JavaScript`);
    assert.match(css, /\.sr-only\s*\{[^}]*clip-path:inset\(50%\)/, `${path}: accessible descriptions must stay visually hidden without landing CSS`);
    assert.ok(!/noto-serif-kr-korean-|nanum-gothic-coding-korean-/.test(css), `${path}: unpartitioned Korean font`);
    if (surface === 'faucet' || surface === 'marketplace' || surface === 'app') assert.ok(!css.includes('noto-serif-kr-'), 'Unused display faces in the critical stylesheet');
    if (surface === 'faucet' || surface === 'marketplace') {
        assert.ok(!css.includes('.studio-shell'), `${surface} includes Studio styles`);
        assert.ok(!css.includes('.home-hero'), `${surface} includes landing styles`);
    }
    console.log(`${url.href}: SSR content and page styles present`);
}
console.log('WEB_LOADING_OK');
