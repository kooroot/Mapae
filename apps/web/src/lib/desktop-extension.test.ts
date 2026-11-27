import {expect, test} from "bun:test";
import {DESKTOP_EXTENSION_PATH, DESKTOP_FIELD_TITLES, desktopPasteValues, reusesInstalledAgent} from "./desktop-extension";

const permissionContext = "0xabcdef0123" as const;
const privateKey = `0x${"1f".repeat(32)}` as const;

test("a grant holding its agent key yields the bare key hex and the permission code", () => {
    const values = desktopPasteValues({artifact: {permissionContext} as never, agentKey: {privateKey, address: "0x0000000000000000000000000000000000000001"}});
    expect(values.agentPrivateKey).toBe(privateKey);
    expect(values.agentPrivateKey).toMatch(/^0x[0-9a-f]{64}$/);
    expect(values.agentPrivateKey).not.toContain("\n");
    expect(values.agentPrivateKey).not.toContain("=");
    expect(values.permissionContext).toBe(permissionContext);
});

test("a grant without an agent key marks the key unavailable and keeps the permission code", () => {
    const values = desktopPasteValues({artifact: {permissionContext} as never});
    expect(values.agentPrivateKey).toBeUndefined();
    expect(values.permissionContext).toBe(permissionContext);
});

test("the download path is the fixed public path", () => {
    expect(DESKTOP_EXTENSION_PATH).toBe("/mapae.mcpb");
});

test("_headers serves the download path as an attachment zip", async () => {
    const headers = await Bun.file(new URL("../../public/_headers", import.meta.url)).text();
    const block = headers.split(/\n(?=\/)/).find((entry) => entry.startsWith(`${DESKTOP_EXTENSION_PATH}\n`));
    expect(block).toBeDefined();
    expect(block).toMatch(/Content-Type: application\/(zip|octet-stream)/);
    expect(block).toContain("Content-Disposition: attachment");
});

test("the two Desktop field titles name the fields the server reads the key and the code from", async () => {
    const manifest = (await Bun.file(new URL("../../../agent-mcp/mcpb/manifest.json", import.meta.url)).json()) as {
        server: {mcp_config: {env: Record<string, string>}};
        user_config: Record<string, {title: string}>;
    };
    // The titles are only right if they belong to the fields wired to these two env vars.
    const fieldOf = (env: string) => /^\$\{user_config\.(\w+)\}$/.exec(manifest.server.mcp_config.env[env] ?? "")?.[1];
    expect(manifest.user_config[fieldOf("AGENT_PRIVATE_KEY")!]?.title).toBe(DESKTOP_FIELD_TITLES.agentKey);
    expect(manifest.user_config[fieldOf("PARENT_PERMISSION_CONTEXT")!]?.title).toBe(DESKTOP_FIELD_TITLES.permissionContext);
    expect(DESKTOP_FIELD_TITLES.agentKey).not.toBe("");
    expect(DESKTOP_FIELD_TITLES.permissionContext).not.toBe("");
});

const agent = "0x00000000000000000000000000000000000000D1" as const;
const other = "0x00000000000000000000000000000000000000e2" as const;
const grant = (id: string, delegate: string, withKey = false) =>
    ({
        id,
        artifact: {permissionContext, delegate} as never,
        ...(withKey ? {agentKey: {privateKey, address: delegate}} : {}),
    }) as never;

test("a keyless grant whose agent another grant already names reuses the installed agent", () => {
    const first = grant("a", agent, true);
    const second = grant("b", agent.toLowerCase());
    expect(reusesInstalledAgent(second, [first, second])).toBe(true);
    // The tab still holds the first grant's key: that card keeps the full install.
    expect(reusesInstalledAgent(first, [first, second])).toBe(false);
});

test("a lone grant, or one for a different agent, is not a reuse", () => {
    const lone = grant("a", agent);
    expect(reusesInstalledAgent(lone, [lone])).toBe(false);
    expect(reusesInstalledAgent(lone, [lone, grant("b", other)])).toBe(false);
});
