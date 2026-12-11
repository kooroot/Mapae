import {useEffect, useState} from 'react';
import {useConnect} from 'wagmi';
import type {Address} from 'viem';
import {faucetConnectedUrl, FAUCET_HANDOFF_COPY, parseArcadeFaucetRequest, signFaucetLogin, type ArcadeFaucetRequest} from '../lib/faucet-handoff';
import {faucetUrl} from '../lib/config';
import {localizeUrl} from '../lib/i18n';
import {useLocale} from '../lib/locale';

/**
 * The Arcade's half of the faucet handoff (`lib/faucet-handoff.ts`): the faucet sent the visitor here to
 * connect (or make) the browser key on this origin, or to sign the faucet's sign-in message with it. The
 * key never leaves: only its address, or one signature after the in-page confirm, goes back in a fragment.
 */
export function FaucetHandoff() {
    const {locale} = useLocale(), t = FAUCET_HANDOFF_COPY[locale];
    const {connectors, connectAsync} = useConnect();
    const [request, setRequest] = useState<ArcadeFaucetRequest>();
    const [refused, setRefused] = useState(false);
    useEffect(() => {
        const asked = parseArcadeFaucetRequest(location.hash);
        if (!asked) return;
        history.replaceState(null, '', `${location.pathname}${location.search}`);
        setRequest(asked);
    }, []);
    const browserKey = connectors.find(c => c.id === 'browser-key');
    useEffect(() => {
        if (!request || !browserKey) return;
        let active = true;
        void (async () => {
            const [owner] = (await connectAsync({connector: browserKey})).accounts as readonly Address[];
            if (!owner) throw new Error('no_browser_key');
            const next = request.kind === 'connect'
                ? faucetConnectedUrl(owner, request.tab, locale, location.origin)
                : await signFaucetLogin(await browserKey.getProvider() as Parameters<typeof signFaucetLogin>[0], {message: request.message, tab: request.tab, locale, arcade: location.origin});
            if (active) location.assign(next);
        })().catch(() => {if (active) setRefused(true);});
        return () => {active = false;};
    }, [request, browserKey]);
    if (!request) return null;
    return <div className="arc-notice arc-faucet-handoff" role="status">
        <div>
            <strong>{request.kind === 'sign' ? t.signingTitle : t.connectingTitle}</strong>
            <p>{refused ? t.refused : request.kind === 'sign' ? t.signingBody : t.connectingBody}</p>
            {refused && <a className="arc-button arc-button-paper" href={localizeUrl(faucetUrl, locale)}>{t.back}</a>}
        </div>
    </div>;
}
