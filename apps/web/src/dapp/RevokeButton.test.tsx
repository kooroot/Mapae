import {expect, test} from "bun:test";
import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import type {Delegation} from "@metamask/smart-accounts-kit";
import {encodeDelegations, hashDelegation} from "@metamask/smart-accounts-kit/utils";
import {renderToStaticMarkup} from "react-dom/server";
import {WagmiProvider} from "wagmi";
import {chain} from "../lib/config";
import {LocaleProvider} from "../lib/locale";
import {wagmiConfig} from "../lib/wagmi";
import {RevokeButton} from "./RevokeButton";

test("a remounted control can only recheck the submitted root, without carrying the signature into its cache key", () => {
    const client = new QueryClient();
    const root: Delegation = {
        delegator: `0x${"11".repeat(20)}`,
        delegate: `0x${"22".repeat(20)}`,
        authority: `0x${"ff".repeat(32)}`,
        caveats: [],
        salt: `0x${"00".repeat(32)}`,
        signature: `0x${"bb".repeat(65)}`,
    };
    const transaction = `0x${"ab".repeat(32)}`;
    const key = ["revocation-progress", chain.id, hashDelegation(root)];
    const render = (delegation: Delegation, locale: "ko" | "en") => renderToStaticMarkup(
        <LocaleProvider initial={locale}>
            <QueryClientProvider client={client}>
                <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
                    <RevokeButton delegation={delegation} permissionContext={encodeDelegations([delegation])}
                        revoked={false} onRevoked={() => {}} />
                </WagmiProvider>
            </QueryClientProvider>
        </LocaleProvider>,
    );
    try {
        client.setQueryData(key, {phase: "pending", transaction});
        expect(render(root, "en")).toContain("Check status again");
        expect(render({...root, salt: `0x${"33".repeat(32)}`}, "en")).not.toContain(transaction);
        const ko = render(root, "ko");
        expect(ko).toContain("상태 다시 확인");
        expect(ko).toContain(transaction);
        expect(ko).not.toContain("권한 회수 서명");
        const keys = client.getQueryCache().getAll().map(query => query.queryKey);
        expect(JSON.stringify(keys)).not.toContain(root.signature.slice(2));
    } finally {
        client.clear();
    }
});
