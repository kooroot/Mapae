/**
 * The first thing that has ever run these guards.
 *
 * They are build-time refusals for values Vite inlines into a bundle Cloudflare serves to
 * every visitor, and until this file existed nothing exercised them: each returns early on
 * an empty value, and the only source of `VITE_` values is the gitignored
 * `apps/web/.env.production`, so on a CI checkout `loadEnv` returns `{}` and all five return
 * immediately. `bun run check` stayed green with a guard call deleted.
 *
 * So the tests are chosen by what a wrong edit would do, not by branch coverage:
 *
 * - a keyed private endpoint must be refused (the failure the guards exist for);
 * - the refusal message must never echo the path, because the path *is* the credential and
 *   the message goes to build logs and CI output;
 * - the config must actually apply the guards — that call being deleted is the mutation
 *   nothing could previously catch, so it is asserted against the real exported config.
 */
import {describe, expect, test} from "bun:test";
import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {
    assertBootstrapEndpoint,
    assertBuildEnv,
    assertLoopbackSubmitter,
    assertPublicSubmitterEndpoint,
    assertNoBrowserRpc,
    assertSiteSurface,
    BUILD_GUARDS,
    PUBLIC_BOOTSTRAP_HOST,
} from "./build-guards";

const KEYED_PATH_SECRET = "kEyThAtMuStNeVeRbEpRiNtEd";
const KEYED_PRIVATE_RPC = `https://giwa-sepolia.private-provider.example/v2/${KEYED_PATH_SECRET}`;

describe("assertNoBrowserRpc", () => {
    test.each([KEYED_PRIVATE_RPC, "https://sepolia-rpc.giwa.io", "http://127.0.0.1:8545", "invalid"])(
        "rejects an explicit browser RPC without echoing it",
        (value) => {
            expect(() => assertNoBrowserRpc(value)).toThrow("VITE_RPC_URL is forbidden");
            try {assertNoBrowserRpc(value);} catch (error) {expect(String(error)).not.toContain(value);}
        },
    );

    test.each([undefined, "", "   "])("allows an unset browser RPC (%p)", (value) => {
        expect(() => assertNoBrowserRpc(value)).not.toThrow();
    });
});

describe("assertLoopbackSubmitter", () => {
    test("refuses a remote submitter", () => {
        // The submitter fronts a funded relayer key and has no application
        // authentication; a published page must never point at one.
        expect(() => assertLoopbackSubmitter(`https://${PUBLIC_BOOTSTRAP_HOST}/revoke`)).toThrow(
            /must be loopback/,
        );
    });

    test("accepts loopback", () => {
        expect(() => assertLoopbackSubmitter("http://127.0.0.1:8082")).not.toThrow();
    });

    test("refuses a value that is not a URL", () => {
        expect(() => assertLoopbackSubmitter("127.0.0.1:8082")).toThrow(/not a valid URL/);
    });
});

describe("assertBootstrapEndpoint", () => {
    test("accepts the chosen public host over https", () => {
        expect(() =>
            assertBootstrapEndpoint(`https://${PUBLIC_BOOTSTRAP_HOST}/bootstrap`),
        ).not.toThrow();
    });

    test("refuses the chosen public host over plain http", () => {
        // The scheme is part of the pin, not decoration: the request carries an owner
        // signature over a permission context.
        expect(() => assertBootstrapEndpoint(`http://${PUBLIC_BOOTSTRAP_HOST}/bootstrap`)).toThrow(
            /must be https/,
        );
    });

    test("accepts loopback", () => {
        expect(() => assertBootstrapEndpoint("http://localhost:8083")).not.toThrow();
    });

    test("refuses another host, without echoing the path", () => {
        let message = "";
        try {
            assertBootstrapEndpoint(KEYED_PRIVATE_RPC);
        } catch (error) {
            message = error instanceof Error ? error.message : String(error);
        }
        expect(message).toContain("must be https://");
        expect(message).not.toContain(KEYED_PATH_SECRET);
    });
});

describe("assertPublicSubmitterEndpoint", () => {
    test("accepts the chosen public host over https", () => {
        expect(() =>
            assertPublicSubmitterEndpoint(`https://${PUBLIC_BOOTSTRAP_HOST}/revoke`),
        ).not.toThrow();
    });

    test("refuses the chosen public host over plain http", () => {
        expect(() =>
            assertPublicSubmitterEndpoint(`http://${PUBLIC_BOOTSTRAP_HOST}/revoke`),
        ).toThrow(/must be https/);
    });

    test("refuses another host, without echoing the path", () => {
        let message = "";
        try {
            assertPublicSubmitterEndpoint(KEYED_PRIVATE_RPC);
        } catch (error) {
            message = error instanceof Error ? error.message : String(error);
        }
        expect(message).toContain("must be https://");
        expect(message).not.toContain(KEYED_PATH_SECRET);
    });

    test("stays a separate variable from the loopback submitter", () => {
        // The two names mean different services. If this guard ever delegated to
        // `assertLoopbackSubmitter`, the sponsored public endpoint Studio ships would stop
        // building; if that one ever delegated to this, a remote submitter would be
        // publishable. One value proves they disagree.
        const publicEndpoint = `https://${PUBLIC_BOOTSTRAP_HOST}/revoke`;
        expect(() => assertPublicSubmitterEndpoint(publicEndpoint)).not.toThrow();
        expect(() => assertLoopbackSubmitter(publicEndpoint)).toThrow();
    });
});

describe("assertSiteSurface", () => {
    test.each(["combined", "landing", "app", "faucet", "marketplace"])("accepts %s", (surface) => {
        expect(() => assertSiteSurface(surface)).not.toThrow();
    });

    test("refuses anything else", () => {
        expect(() => assertSiteSurface("studio")).toThrow(/must be one of/);
    });
});

describe("assertBuildEnv", () => {
    /**
     * One bad value per guarded variable.
     *
     * This is the list that replaced five hand-written calls in the config body. Deleting
     * an entry from `BUILD_GUARDS` now fails here, which is what the old shape could not
     * do — a deleted call left every gate green.
     */
    const REJECTED: ReadonlyArray<readonly [string, string]> = [
        ["VITE_SITE_SURFACE", "studio"],
        ["VITE_RPC_URL", KEYED_PRIVATE_RPC],
        ["VITE_REVOCATION_SUBMITTER_URL", `https://${PUBLIC_BOOTSTRAP_HOST}/revoke`],
        ["VITE_BOOTSTRAP_URL", KEYED_PRIVATE_RPC],
        ["VITE_REVOCATION_SUBMITTER_PUBLIC_URL", KEYED_PRIVATE_RPC],
    ];

    test("every guarded variable is one this function actually rejects", () => {
        expect(REJECTED.map(([name]) => name).sort()).toEqual(
            BUILD_GUARDS.map((guard) => guard.variable).sort(),
        );
    });

    test.each(REJECTED)("rejects a bad %s", (variable, value) => {
        expect(() => assertBuildEnv({[variable]: value}, {})).toThrow();
    });

    test("reads the process environment when the loaded env has no such value", () => {
        // `loadEnv` only sees `.env` files. A credential exported in the shell reaches the
        // bundle by the same route and must fail the same way.
        expect(() => assertBuildEnv({}, {VITE_RPC_URL: KEYED_PRIVATE_RPC})).toThrow(
            /VITE_RPC_URL is forbidden/,
        );
    });

    test("a loaded value wins over the process environment", () => {
        // `.env.production` is what a deploy actually ships, so a clean shell must not be
        // able to mask a bad file.
        expect(() =>
            assertBuildEnv(
                {VITE_RPC_URL: KEYED_PRIVATE_RPC},
                {VITE_RPC_URL: ""},
            ),
        ).toThrow(/VITE_RPC_URL is forbidden/);
    });

    test("deployment surfaces must match and both sponsor origins are required for Studio and Arcade", () => {
        const origin = `https://${PUBLIC_BOOTSTRAP_HOST}`;
        const values = {VITE_BOOTSTRAP_URL: origin, VITE_REVOCATION_SUBMITTER_PUBLIC_URL: origin};
        for (const site of ["app", "landing"]) {
            const env = {CLOUDFLARE_ENV: site, VITE_SITE_SURFACE: site};
            expect(() => assertBuildEnv(values, env)).not.toThrow();
            for (const name of Object.keys(values)) {
                for (const bad of ["", "http://localhost:8080", `${origin}/revoke`]) {
                    expect(() => assertBuildEnv({...values, [name]: bad}, env)).toThrow(name);
                }
            }
        }
        expect(() => assertBuildEnv({}, {CLOUDFLARE_ENV: "app", VITE_SITE_SURFACE: "landing"})).toThrow("must match");
        expect(() => assertBuildEnv({}, {CLOUDFLARE_ENV: "faucet", VITE_SITE_SURFACE: "faucet"})).not.toThrow();
    });

    test("an empty environment passes", () => {
        expect(() => assertBuildEnv({}, {})).not.toThrow();
    });
});

describe("the Vite config applies the guards", () => {
    /**
     * The mutation this exists for: delete the guard call from `defineConfig`'s body.
     *
     * Every test above passes with that edit in place, because they call the functions
     * directly. Only running the real exported config catches it. The config resolves
     * values with `loadEnv(mode, process.cwd(), "VITE_")`, so the test runs from a
     * directory with no `.env` files — otherwise the result would depend on whether this
     * machine happens to have `apps/web/.env.production`, which is the exact
     * one-filesystem dependence this whole file exists to remove.
     */
    test("a keyed private RPC URL fails the config, not just the guard", async () => {
        const cwd = process.cwd();
        const empty = await mkdtemp(join(tmpdir(), "mapae-build-guards-"));
        const previous = process.env["VITE_RPC_URL"];
        process.env["VITE_RPC_URL"] = KEYED_PRIVATE_RPC;
        try {
            process.chdir(empty);
            const config = (await import("./vite.config")).default as (env: {
                command: string;
                mode: string;
            }) => unknown;
            expect(() => config({command: "build", mode: "production"})).toThrow(
                /VITE_RPC_URL is forbidden/,
            );
        } finally {
            process.chdir(cwd);
            if (previous === undefined) delete process.env["VITE_RPC_URL"];
            else process.env["VITE_RPC_URL"] = previous;
        }
    });
});
