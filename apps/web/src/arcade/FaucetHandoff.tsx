import {useEffect, useState} from 'react';
import {useConfig, useConnectors} from 'wagmi';
import {FAUCET_HANDOFF_COPY, faucetConnectedUrl, parseArcadeFaucetRequest, runArcadeHandoff, type ArcadeFaucetRequest} from '../lib/faucet-handoff';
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
    const config = useConfig(), connectors = useConnectors();
    const [request, setRequest] = useState<ArcadeFaucetRequest>();
    const [back, setBack] = useState<string>();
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
        // runArcadeHandoff reuses the key when Web3Providers has already reconnected it (or waits for that).
        runArcadeHandoff(config, browserKey, request, {locale, arcade: location.origin})
            .then(next => {if (active) location.assign(next);})
            .catch((error: unknown) => {
                if (!active) return;
                // A declined signature leaves the wallet connected. Reuse only
                // the live key's public address and ask for a fresh challenge.
                const declined = request.kind === 'sign' && error instanceof Error && 'code' in error && error.code === 4001;
                const owner = declined && config.state.connections.get(browserKey.uid)?.accounts[0];
                setBack(owner ? faucetConnectedUrl(owner, request.tab, locale, location.origin)
                    : `${localizeUrl(faucetUrl, locale)}#tab=${request.tab}`);
            });
        return () => {active = false;};
    }, [request, browserKey, config, locale]);
    if (!request) return null;
    return <div className="arc-notice arc-faucet-handoff" role="status">
        <div>
            <strong>{request.kind === 'sign' ? t.signingTitle : t.connectingTitle}</strong>
            <p>{back ? t.refused : request.kind === 'sign' ? t.signingBody : t.connectingBody}</p>
            {back && <a className="mapae-action mapae-action-secondary" href={back}>{t.back}</a>}
        </div>
    </div>;
}
