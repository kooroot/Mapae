/**
 * Build the documentation site that replaced GitBook.
 *
 * The book was hosted on GitBook until 2026-08-10, on the paid tier, because a custom
 * domain is a paid feature there. That custom domain is what makes leaving cheap:
 * `gitbook.mapae.io` is ours, so the paths in bookmarks and in one filed submission form
 * survive a change of renderer. `pages.test.ts` holds that promise to the eighteen paths
 * GitBook actually served; the host itself now forwards to `docs.mapae.io`, which is what
 * `worker.ts` is for.
 *
 * Nothing here is a new source of truth. `docs/SUMMARY.md` decides what is published and
 * in what order; the chapters are still generated from `docs/tech-notes.md` by
 * `gitbook:build` and still gated byte-for-byte by `check:gitbook`. This step turns that
 * markdown into HTML, and republishes each page's markdown beside it (`<url>.md`) with an
 * `llms.txt` index.
 *
 * Static output, no runtime. Every page is a file, so the Worker serves assets and runs
 * no code — the cheapest thing to operate and the hardest to break.
 */
import {cpSync, mkdirSync, readdirSync, rmSync} from "node:fs";
import {dirname, join, relative} from "node:path";
import {isRelativeDocLink, resolveDocLink} from "./links";
import {pages} from "./pages";
import {renderMarkdown} from "./render";
import {renderNotFound, renderPage} from "./shell";

const HERE = new URL(".", import.meta.url).pathname.replace(/\/$/, "");
const REPO = new URL("../../", import.meta.url).pathname.replace(/\/$/, "");
const DOCS = join(REPO, "docs");
const OUT = join(HERE, "dist");

/**
 * Fonts are copied out of `node_modules` rather than committed.
 * The lockfile pins them and `bun install` fetches them. Generated font and
 * diagram assets remain build output.
 */
const VENDORED: ReadonlyArray<{from: string; to: string}> = [
    {
        from: "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css",
        to: "assets/fonts/pretendard.css",
    },
    {
        // The stylesheet above points at `./woff2-dynamic-subset/…`, so the directory has
        // to land beside it under that exact name or every `@font-face` resolves to a 404
        // and the page silently renders in a system font.
        from: "pretendard/dist/web/variable/woff2-dynamic-subset",
        to: "assets/fonts/woff2-dynamic-subset",
    },
    {
        from: "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2",
        to: "assets/fonts/plex-mono-regular.woff2",
    },
];

/** Brand marks and icons, taken from the web app so there is one set of files. */
const FROM_WEB: ReadonlyArray<string> = [
    "brand/emblem.png",
    "favicon.ico",
    "favicon.png",
];

function write(target: string, contents: string | Buffer): void {
    const path = join(OUT, target);
    mkdirSync(dirname(path), {recursive: true});
    Bun.write(path, contents);
}

/**
 * Every markdown file under `docs/`, published or not.
 *
 * A link's third destination depends on this (see `resolveDocLink`): a real but
 * unpublished document goes to GitHub, a path that is neither goes nowhere and stops the
 * build. Reading the directory rather than listing the files by hand is what keeps that
 * distinction honest as documents come and go.
 */
function markdownUnder(root: string): Set<string> {
    const found = new Set<string>();
    const walk = (dir: string): void => {
        for (const entry of readdirSync(dir, {withFileTypes: true})) {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) walk(path);
            else if (entry.name.endsWith(".md")) found.add(relative(root, path));
        }
    };
    walk(root);
    return found;
}

async function main(): Promise<void> {
    rmSync(OUT, {recursive: true, force: true});
    mkdirSync(OUT, {recursive: true});

    const all = pages(await Bun.file(join(DOCS, "SUMMARY.md")).text());
    const repoDocs = markdownUnder(DOCS);

    const searchIndex: {title: string; url: string; text: string; locale: string}[] = [];
    let diagrams = 0;
    for (const page of all) {
        const markdown = await Bun.file(join(DOCS, page.source)).text();
        const {html, hasDiagram} = renderMarkdown(page, markdown, repoDocs);
        if (hasDiagram) diagrams += 1;
        searchIndex.push({title: page.title, url: `/${page.url}`, locale: page.locale, text: markdown.replace(/```[\s\S]*?```/g, " ").replace(/[#*_`|>]/g, " ").replace(/\s+/g, " ").trim()});
        // Directory-style output: `/tech/01-architecture` is a directory holding
        // `index.html`, which is what makes the extensionless URL resolve without a
        // rewrite rule — and what makes the eighteen paths identical to GitBook's.
        write(page.url === "" ? "index.html" : `${page.url}/index.html`,
            renderPage({page, all, body: html, hasDiagram}));
        // The same page as markdown, one `.md` past its URL. An agent reading the HTML has
        // to strip a sidebar and a search box to reach a table; the source has neither.
        write(markdownPath(page.url), publishedMarkdown(page.source, markdown, repoDocs));
    }
    write("llms.txt", llmsIndex(all));

    // `wrangler.jsonc` names this in `not_found_handling`, so it has to exist or an
    // unknown path falls back to a bare Cloudflare error page.
    write("404.html", renderNotFound(all));
    write("assets/search-index.json", JSON.stringify(searchIndex));

    cpSync(join(HERE, "assets"), join(OUT, "assets"), {recursive: true});

    // Bundle the ESM entry and its lazy diagram engines. The IIFE distribution has
    // no default export and cannot be loaded as a module. Splitting also keeps
    // unrelated diagram engines out of a reader's initial download.
    const diagramsBuild = await Bun.build({
        entrypoints: [join(HERE, "assets/diagrams.js")],
        outdir: join(OUT, "assets"),
        target: "browser", format: "esm", splitting: true, minify: true,
        naming: {entry: "[name].js", chunk: "chunks/[name]-[hash].js"},
    });
    if (!diagramsBuild.success) throw new AggregateError(diagramsBuild.logs, "Diagram build failed");

    for (const {from, to} of VENDORED) {
        // `resolveSync` handles the files; a directory is not a module specifier, so it is
        // located from its package root instead.
        const source = from.endsWith("woff2-dynamic-subset")
            ? join(dirname(Bun.resolveSync(`${from.slice(0, from.lastIndexOf("/"))}/pretendardvariable-dynamic-subset.css`, HERE)), "woff2-dynamic-subset")
            : Bun.resolveSync(from, HERE);
        cpSync(source, join(OUT, to), {recursive: true});
    }
    for (const file of FROM_WEB) {
        cpSync(join(REPO, "apps/web/public", file), join(OUT, file));
    }

    write("_headers", HEADERS);
    write("robots.txt", `User-agent: *\nAllow: /\nSitemap: https://docs.mapae.io/sitemap.xml\n`);
    write("sitemap.xml", sitemap(all));

    console.log(
        `[docs] ${all.length} pages, ${diagrams} with diagrams → apps/docs/dist`,
    );
}

/**
 * Cloudflare reads this and sets the headers on every asset response.
 *
 * `script-src 'self'` is why mermaid is vendored rather than pulled from a CDN. Mermaid
 * writes the SVG's styling inline, so `style-src` has to allow that — the same exception
 * the product surfaces make, and the reason `object-src`/`frame-ancestors`/`base-uri` are
 * closed here rather than left to defaults.
 */
const HEADERS = `/*
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  Referrer-Policy: strict-origin-when-cross-origin
  X-Content-Type-Options: nosniff
  Cross-Origin-Opener-Policy: same-origin
  Permissions-Policy: geolocation=(), microphone=(), camera=(), payment=()

/*.md
  Content-Type: text/markdown; charset=utf-8

/llms.txt
  Content-Type: text/plain; charset=utf-8
`;

// The `.md` rule matches the request path, so a markdown path that does not exist gets
// the HTML 404 body under this type. A scriptless Worker cannot tell the two apart, and
// leaving the type to the platform would leave the charset of Korean text unstated.
const SITE = "https://docs.mapae.io";

/** Where a page's markdown is served: its URL plus `.md`, and `index.md` for the root. */
function markdownPath(url: string): string {
    return url === "" ? "index.md" : `${url}.md`;
}

/**
 * A page's source with its repository-relative links pointed at the published markdown.
 *
 * The sources link to each other as files (`../mcp-guide.md`), which resolves in the
 * repository and nowhere else: published, that path is not where the page lives. The
 * links become absolute so the text still works once it has been copied out of the site,
 * which is what an agent does with it. Fenced ``` blocks are left alone — a `](x.md)`
 * inside one is an example, not a link. Inline links resolve through `resolveDocLink`, so
 * a dead one stops the build. Titled, reference-style and HTML links are not rewritten;
 * the sources use none.
 */
function publishedMarkdown(source: string, markdown: string, repoDocs: ReadonlySet<string>): string {
    return markdown
        .split(/(```[\s\S]*?```)/)
        .map((part, index) => index % 2 === 1 ? part : part.replace(/\]\(([^()\s]+)\)/g, (whole, href: string) => {
            if (!isRelativeDocLink(href)) return whole;
            const resolved = resolveDocLink(source, href, repoDocs);
            if (!resolved.startsWith("/")) return `](${resolved})`;
            const [path = "", ...fragment] = resolved.split("#");
            const suffix = fragment.length > 0 ? `#${fragment.join("#")}` : "";
            return `](${SITE}/${markdownPath(path.slice(1))}${suffix})`;
        }))
        .join("");
}

/** The index an agent reads first: every published page, grouped as the sidebar groups them. */
function llmsIndex(all: ReturnType<typeof pages>): string {
    const lines = [
        "# Mapae",
        "",
        "> Agentic payment infrastructure on GIWA Sepolia (testnet). An AI agent pays for a",
        "> gated resource over x402 v2 within a spending limit its owner signed; the limit is",
        "> enforced by on-chain caveats, settlement goes straight to the seller, and the payer",
        "> holds no gas.",
        "",
        "Every page is also served as markdown at its URL plus `.md`; the links below point there.",
    ];
    let section: string | undefined | null = null;
    for (const page of all) {
        if (page.section !== section) {
            section = page.section;
            lines.push("", `## ${section ?? "Overview"}`, "");
        }
        lines.push(`- [${page.title}](${SITE}/${markdownPath(page.url)})`);
    }
    return `${lines.join("\n")}\n`;
}

function sitemap(all: ReturnType<typeof pages>): string {
    const urls = all
        .map((p) => `  <url><loc>https://docs.mapae.io/${p.url}</loc></url>`)
        .join("\n");
    return `<?xml version="1.0" encoding="utf-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

await main();
