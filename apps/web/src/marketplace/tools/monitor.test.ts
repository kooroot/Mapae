import {expect, test} from "bun:test";
import {marketTestDb} from "../market-test-db";
import {compareSamples, monitor} from "./monitor";
import {publicReader} from "./public-web";
import {planSchema, publicUrl, type Plan} from "./model";

const url = "https://store.example.org/sale";
const plan: Plan = {name: "Tracker", tool: "changes", inputs: [url], instruction: "", steps: [], locale: "ko", focus: "", target: "en"};
const fetchData = (html: string) => async (path: string) => {
    if (path.includes("dns-query?")) return Response.json({Status: 0, Answer: [{type: 1, data: "93.184.216.34"}]});
    if (path.endsWith("robots.txt")) return new Response("User-agent: *\nDisallow: /admin");
    return new Response(html, {headers: {"Content-Type": "text/html; charset=utf-8"}});
};
const fixture = (n = 20) =>
    '<title>Alpha &amp; Co</title><nav>Hidden links</nav><script type="application/ld+json">' +
    JSON.stringify({offers: {price: n, priceCurrency: "USD", availability: "https://schema.org/InStock"}}) +
    "</script><main><h1>New phone</h1><p>New price $" +
    n +
    '</p><p>Available</p><a href="/post">Service notice</a><a href="/jobs/js">JS Developer</a><a href="javascript:alert(1)">Ignore</a></main>';
test("only public, unsigned HTTPS destinations and validated input shapes", () => {
    expect(planSchema.safeParse(plan).success).toBeTrue();
    for (const bad of [
        "http://shop.com",
        "https://127.1",
        "https://localhost",
        "https://foo.internal",
        "https://user:pass@shop.com",
        "https://shop.com:8080",
        "https://only.localhost",
        "https://a.nip.io",
        "https://shop.com/?token=bad",
        "https://shop.com?url=http://bad.example",
        "https://shop.com/#fragment",
        "https://shop.com\\admin",
        "https://[::1]/",
        "https://0x7f000001/",
    ])
        expect(publicUrl(bad)).toBeNull();
    for (const patch of [
        {headers: {}},
        {tool: "unknown"},
        {inputs: [url, url]},
        {steps: ["run"]},
        {inputs: [""]},
        {inputs: [url], tool: "products"},
        {inputs: [url + "?key=abc"]},
    ])
        expect(planSchema.safeParse({...plan, ...patch}).success).toBeFalse();
});
test("public reader refuses non-public DNS, disallowed paths, redirects, oversized and unparseable responses", async () => {
    using db = marketTestDb();
    let pages = 0;
    const reader = (answer: Response, dns?: string) =>
        publicReader(
            {
                repo: db.repo,
                fetcher: async (path, init) => {
                    expect(init?.redirect).toBe("manual");
                    if (path.includes("dns-query?") && dns)
                        return Response.json({
                            Status: 0,
                            Answer: [
                                {type: 1, data: dns},
                                {type: 1, data: "8.8.8.8"},
                            ],
                        });
                    if (!path.startsWith("https://store.example.org/") || path.endsWith("/robots.txt")) return fetchData("")(path);
                    pages++;
                    return answer;
                },
            },
            Date.now(),
        );
    for (const ip of ["127.0.0.1", "10.0.0.5", "::1", "169.254.169.254", "fd00::1"])
        await expect(reader(new Response(), ip)(url)).rejects.toThrow("blocked");
    await expect(reader(new Response())("https://store.example.org/admin")).rejects.toThrow("blocked");
    expect(pages).toBe(0);
    await expect(reader(Response.redirect("https://example.org"))(url)).rejects.toThrow("redirect");
    await expect(reader(new Response("a", {headers: {"content-length": "123456789", "content-type": "text/plain"}}))(url)).rejects.toThrow(
        "size",
    );
    await expect(reader(new Response("x", {headers: {"content-type": "image/png"}}))(url)).rejects.toThrow("unsupported");
});
test("five page monitors extract structured facts, readable text and safe listing links", async () => {
    using db = marketTestDb();
    const read = publicReader({repo: db.repo, fetcher: fetchData(fixture())}, Date.now());
    const run = async (tool: Plan["tool"]) => (await monitor({...plan, tool}, read))[0]!;
    expect((await run("price")).lines).toEqual(["USD 20"]);
    expect((await run("stock")).lines).toEqual(["구매 가능"]);
    expect((await run("jobs")).lines).toEqual(["JS Developer — https://store.example.org/jobs/js"]);
    expect((await run("notices")).output.links?.map((x) => x.url)).toEqual([
        url,
        "https://store.example.org/post",
        "https://store.example.org/jobs/js",
    ]);
    const sample = await run("changes");
    expect(sample.output.title).toBe("Alpha & Co");
    expect(sample.output.text).toContain("$20");
    expect(sample.output.text).not.toContain("Hidden");
    expect(sample.output.text).not.toContain("schema.org");
});
test("a price change is a diff, not time-dependent, and missing data is never zero", async () => {
    using db = marketTestDb();
    const run = (html: string) => monitor({...plan, tool: "price"}, publicReader({repo: db.repo, fetcher: fetchData(html)}, Date.now()));
    const first = await compareSamples(await run(fixture(10)), [], true);
    expect(first.change).toEqual("initial");
    expect((await compareSamples(await run(fixture(10)), first.snapshots, true)).change).toBe("same");
    const second = await run(fixture(25));
    expect((await compareSamples(second, first.snapshots, true)).change).toBe("changed");
    expect(second[0]?.output.text).toContain("− USD 10");
    expect(second[0]?.output.text).toContain("+ USD 25");
    await expect(run("<div>Loading…</div>")).rejects.toThrow("no_price");
});
