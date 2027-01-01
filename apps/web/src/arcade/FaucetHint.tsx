import {FaucetIcon, OpenExternalIcon} from '../brand/icons';
import type {ReactNode} from 'react';
import type {Locale} from '../lib/i18n';
import {FAUCET_HINT, useFaucetHintUrl} from './faucet-hint';

/** One line before the first cost: what the arcade needs, that it is free, and the follow that unlocks it. `compact` keeps only the unlock and the link. */
export function FaucetHint({locale, kind = 'eth', compact = false}: {locale: Locale; kind?: 'eth' | 'musdc'; compact?: boolean}) {
    const hint = FAUCET_HINT[locale], href = useFaucetHintUrl(locale, kind);
    return <div className="arc-faucet-hint">
        <span><FaucetIcon size={14} aria-hidden="true" />{compact ? hint.unlock : `${hint.need} ${hint.unlock}`}</span>
        <a className="arc-inline-link" href={href}>{hint.action}<OpenExternalIcon size={14} aria-hidden="true" /></a>
    </div>;
}

/** A link to the faucet that, for a browser-key player, names this key's address so the tokens land where the Arcade plays. */
export function FaucetHintLink({className, locale, kind = 'eth', children}: {className: string; locale: Locale; kind?: 'eth' | 'musdc'; children: ReactNode}) {
    return <a className={className} href={useFaucetHintUrl(locale, kind)}>{children}</a>;
}
