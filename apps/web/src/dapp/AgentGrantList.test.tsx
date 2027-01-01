import {expect, test} from "bun:test";
import {isValidElement, type ReactElement, type ReactNode} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {permissionId} from "@mapae/shared";
import {short} from "../lib/dial";
import {DESKTOP_FIELD_TITLES} from "../lib/desktop-extension";
import type {SessionGrant} from "../lib/grant";
import {LocaleProvider} from "../lib/locale";
import {AgentGrantList, DesktopInstall} from "./AgentGrantList";

const privateKey = `0x${"a7".repeat(32)}` as const;
const permissionContext = `0x${"5c".repeat(40)}` as const;
const base = {
    id: "grant-1",
    name: "Shopper",
    source: "signed",
    artifact: {permissionContext, delegate: "0x00000000000000000000000000000000000000d1"},
} as unknown as SessionGrant;
const withKey = {...base, agentKey: {privateKey, address: "0x00000000000000000000000000000000000000d1"}} as SessionGrant;

const nextContext = `0x${"6d".repeat(40)}` as const;
const sameAgentGrant = {...base, id: "grant-2", artifact: {permissionContext: nextContext, delegate: base.artifact.delegate}} as unknown as SessionGrant;

function card(grant: SessionGrant, locale: "ko" | "en", library: SessionGrant[] = [grant]): string {
    return renderToStaticMarkup(
        <LocaleProvider initial={locale}>
            <AgentGrantList owner="0x00000000000000000000000000000000000000d1" grants={library} selectedContext="" onSelect={() => {}} onCreate={() => {}} onCreateForAgent={() => {}} onForget={() => {}} onRecover={async () => {}} />
        </LocaleProvider>,
    );
}

function buttons(node: ReactNode, found: ReactElement<Record<string, unknown>>[] = []) {
    if (Array.isArray(node)) for (const child of node) buttons(child, found);
    else if (isValidElement<Record<string, unknown>>(node)) {
        if (node.type === "button") found.push(node);
        buttons(node.props.children as ReactNode, found);
    }
    return found;
}

test("the agent card offers the Desktop download and both paste buttons, in ko and en", () => {
    const ko = card(withKey, "ko");
    expect(ko).toContain('href="/mapae.mcpb" download="mapae.mcpb"');
    expect(ko).toContain("Claude Desktop에 설치");
    expect(ko).toContain("① 에이전트 키 복사");
    expect(ko).toContain("② 권한 코드 복사");
    expect(ko).toContain("MCP 연결 번들 복사");
    expect(ko).not.toMatch(/data-copy="agent-key"[^>]*disabled/);
    const en = card(withKey, "en");
    expect(en).toContain("Install in Claude Desktop");
    expect(en).toContain("① Copy agent key");
    expect(en).toContain("② Copy permission code");
    expect(ko).not.toContain(privateKey.slice(2));
});

test("without the agent key the key button is disabled and the download stays", () => {
    const html = card(base, "en");
    expect(html).toContain('href="/mapae.mcpb" download="mapae.mcpb"');
    expect(html).toMatch(/<button[^>]*data-copy="agent-key"[^>]*disabled=""/);
    expect(html).toContain("held only in the tab that created it");
});

test("the two buttons write exactly the key hex and exactly the permission code", async () => {
    const written: string[] = [];
    const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {configurable: true, value: {clipboard: {writeText: async (text: string) => void written.push(text)}}});
    try {
        const copied: string[] = [];
        const tree = DesktopInstall({grant: withKey, reusesAgent: false, locale: "en", copied: undefined, onCopied: (tag) => copied.push(tag), onFault: () => {}});
        const [keyButton, codeButton] = buttons(tree);
        expect(keyButton?.props["data-copy"]).toBe("agent-key");
        expect(codeButton?.props["data-copy"]).toBe("permission-code");
        (keyButton?.props.onClick as () => void)();
        (codeButton?.props.onClick as () => void)();
        await Promise.resolve(); await Promise.resolve();
        expect(written).toEqual([privateKey, permissionContext]);
        expect(copied).toEqual(["desktop-key:grant-1", "desktop-code:grant-1"]);
    } finally {
        if (original) Object.defineProperty(globalThis, "navigator", original);
        else Reflect.deleteProperty(globalThis, "navigator");
    }
});

test("the card shows the permission ID and full agent address that mapae_status reports, in ko and en", () => {
    const id = permissionId(permissionContext);
    expect(id).toMatch(/^#[0-9A-F]{8}$/);
    const ko = card(withKey, "ko");
    expect(ko).toContain(`data-field="permission-id">${id}<`);
    expect(ko).toContain(`data-field="agent-address">${base.artifact.delegate}<`);
    expect(ko).toContain("권한 ID");
    expect(ko).toContain("‘마패 상태 확인해 줘’");
    const en = card(withKey, "en");
    expect(en).toContain("Permission ID");
    expect(en).toContain(`data-field="permission-id">${id}<`);
    expect(en).toContain("Check my Mapae status");
});

test("a new agent's install names the two Desktop dialog fields exactly", async () => {
    const manifest = (await Bun.file(new URL("../../../agent-mcp/mcpb/manifest.json", import.meta.url)).json()) as {
        user_config: Record<string, {title: string}>;
    };
    for (const locale of ["ko", "en"] as const) {
        const html = card(withKey, locale);
        expect(html).toContain('data-mode="install"');
        expect(html).toContain(manifest.user_config.agent_private_key!.title);
        expect(html).toContain(manifest.user_config.permission_context!.title);
    }
});

test("every card offers a new permission for the same agent", () => {
    expect(card(withKey, "ko")).toMatch(/data-action="new-grant-same-agent"[^>]*>.*같은 에이전트로 새 권한 만들기/);
    expect(card(base, "en")).toMatch(/data-action="new-grant-same-agent"[^>]*>.*New permission for this agent/);
});

test("a second permission for an installed agent asks only for the permission code to change", () => {
    const library = [withKey, sameAgentGrant];
    const ko = card(sameAgentGrant, "ko", library);
    expect(ko).toContain('data-mode="swap"');
    expect(ko).toContain("에이전트 키는 그대로");
    expect(ko).toContain("설정 → 확장 프로그램 → Mapae → 구성");
    expect(ko).toContain(`‘${DESKTOP_FIELD_TITLES.permissionContext}’ 칸만`);
    const swap = /data-mode="swap".*?<\/section>/.exec(ko)?.[0] ?? "";
    expect(swap).not.toContain(DESKTOP_FIELD_TITLES.agentKey);
    expect(swap).not.toContain('data-copy="agent-key"');
    expect(swap).not.toContain("mapae.mcpb");
    expect(ko).toContain(`data-field="permission-id">${permissionId(nextContext)}<`);
    // The tab still holds grant-1's key, so its own card keeps the full install.
    expect(ko).toContain('data-mode="install"');
    const en = card(sameAgentGrant, "en", library);
    expect(en).toContain("Keep the agent key as it is");
    expect(en).toContain("Settings → Extensions → Mapae → Configure");
});

test("the swap block copies only the permission code and has no key button", async () => {
    const written: string[] = [];
    const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {configurable: true, value: {clipboard: {writeText: async (text: string) => void written.push(text)}}});
    try {
        const tree = DesktopInstall({grant: sameAgentGrant, reusesAgent: true, locale: "ko", copied: undefined, onCopied: () => {}, onFault: () => {}});
        const found = buttons(tree);
        expect(found.map((button) => button.props["data-copy"])).toEqual(["permission-code"]);
        (found[0]?.props.onClick as () => void)();
        await Promise.resolve(); await Promise.resolve();
        expect(written).toEqual([nextContext]);
    } finally {
        if (original) Object.defineProperty(globalThis, "navigator", original);
        else Reflect.deleteProperty(globalThis, "navigator");
    }
});

test("only an explicitly open grant is labelled unrestricted in either language", () => {
    const recipient = "0x1000000000000000000000000000000000000001";
    for (const [locale, label] of [["ko", "모든 수취인"], ["en", "Any recipient"]] as const) {
        const vendor = card({...base, recipient, artifact: {...base.artifact, role: "vendor-agent"}}, locale);
        expect(vendor).toContain(short(recipient));
        expect(vendor).not.toContain(label);
        expect(card({...base, artifact: {...base.artifact, role: "unknown"}}, locale)).not.toContain(label);
        expect(card({...base, artifact: {...base.artifact, role: "open-agent"}}, locale)).toContain(label);
    }
});
