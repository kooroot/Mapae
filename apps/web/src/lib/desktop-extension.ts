import type {Hex} from "viem";
import {user_config as manifestUserConfig} from "../../../agent-mcp/mcpb/manifest.json";
import type {SessionGrant} from "./grant";

/**
 * The Claude Desktop path (ENG-6): one archive to double-click and two values to paste.
 *
 * The archive is `bun run build:mcpb` output (`apps/agent-mcp/mcpb/pack.ts`), copied
 * byte-identical to `apps/web/public/mapae.mcpb` (gitignored) so Vite places it in the
 * app surface's build output; `public/_headers` serves it as an attachment.
 */
export const DESKTOP_EXTENSION_PATH = "/mapae.mcpb";
export const DESKTOP_EXTENSION_FILENAME = "mapae.mcpb";

export type DesktopPasteValues = {
    /** Exactly the 0x-prefixed 32-byte hex — the Desktop dialog's "agent key" field. */
    agentPrivateKey: Hex | undefined;
    /** Exactly the permission code — the Desktop dialog's "permission code" field. */
    permissionContext: Hex;
};

/**
 * The two values the Desktop install dialog asks for. `agentPrivateKey` is undefined when
 * this tab no longer holds the key (imported or recovered grants): it is never stored.
 */
export function desktopPasteValues(grant: Pick<SessionGrant, "agentKey" | "artifact">): DesktopPasteValues {
    const key = grant.agentKey?.privateKey;
    return {
        agentPrivateKey: key && /^0x[0-9a-fA-F]{64}$/.test(key) ? key : undefined,
        permissionContext: grant.artifact.permissionContext,
    };
}

/**
 * The two field titles as Claude Desktop shows them in the extension's install and
 * configure dialog. Desktop prints the manifest's own string whatever the UI language, so
 * Studio's copy names the destination with exactly these words in both locales. Read from
 * the manifest itself rather than copied: a second copy is a field the user is sent to
 * that the dialog no longer has. Only `user_config` is imported, and the manifest ships
 * inside the public `.mcpb` anyway.
 */
export const DESKTOP_FIELD_TITLES = {
    agentKey: manifestUserConfig.agent_private_key.title,
    permissionContext: manifestUserConfig.permission_context.title,
} as const;

/**
 * Whether Claude Desktop most likely already holds this grant's agent key: this tab does
 * not have the key, and another grant in the library names the same agent. Each new
 * permission for one agent then only replaces the permission code in Desktop — the key
 * stays. Derived from the library rather than stored, so it survives a reload without
 * widening the persisted grant shape (`grant-store.ts`).
 */
export function reusesInstalledAgent(
    grant: Pick<SessionGrant, "id" | "agentKey" | "artifact">,
    library: readonly Pick<SessionGrant, "id" | "artifact">[],
): boolean {
    if (desktopPasteValues(grant).agentPrivateKey) return false;
    const agent = grant.artifact.delegate.toLowerCase();
    return library.some((other) => other.id !== grant.id && other.artifact.delegate.toLowerCase() === agent);
}
