import {ArrowUpRightIcon, FaucetIcon, OpenExternalIcon} from '../../brand/icons';
import {MOCK_USDC} from '@mapae/shared';
import {explorerAddressUrl} from '../../lib/config';
import {shortAddress} from '../../lib/dial';
import {lazy, Suspense} from 'react';
import type {GuardianDesk} from '../nft/useGuardianDesk';
import {FAUCET_HINT} from '../faucet-hint';
import {FaucetHintLink} from '../FaucetHint';
import {DeskGate, SectionHeading} from './SectionFrame';

const ArcadeRevocations = lazy(() => import("../ArcadeRevocations").then(m => ({default: m.ArcadeRevocations})));

/**
 * Wallet: who is connected, the smart account that pays for outings and every signed permission. Disconnecting
 * lives once, on the account chip in the header (wide) or the menu (narrow).
 */
export function WalletSection({desk, walletWaiting}: {desk: GuardianDesk; walletWaiting: boolean}) {
    return <div className="nft-arcade">
        <SectionHeading section="wallet" desk={desk} />
        <DeskGate section="wallet" desk={desk} walletWaiting={walletWaiting} need="owner"><Wallet desk={desk} /></DeskGate>
    </div>;
}

function Wallet({desk}: {desk: GuardianDesk}) {
    const {ko, locale, giwa, owner} = desk;
    if (!owner) return null;
    const loading = <p role="status">{ko ? "권한 관리 준비 중…" : "Loading permission controls…"}</p>;
    const address = (value: string) => <a className="arc-inline-link arc-wallet-address" href={explorerAddressUrl(value)} target="_blank" rel="noreferrer" title={value}>{shortAddress(value)}<OpenExternalIcon size={14} aria-hidden="true" /></a>;
    return <>
        <section className="arc-queue-panel arc-wallet-account" aria-labelledby="arc-wallet-title">
            <h2 id="arc-wallet-title">{ko ? '연결한 지갑' : 'Connected wallet'}</h2>
            <dl>
                <div><dt>{ko ? '소유자 지갑' : 'Owner wallet'}</dt><dd>{address(owner)}{giwa.walletName && <small>{giwa.walletName}</small>}</dd></div>
                <div><dt>{ko ? '외출 결제용 스마트 계정' : 'Outing smart account'}</dt><dd>{giwa.payer ? address(giwa.payer) : <small>{ko ? '로그인하면 확인할 수 있어요' : 'Shown after you sign in'}</small>}</dd></div>
                <div><dt>{ko ? '스마트 계정 잔액' : 'Smart-account balance'}</dt><dd><strong>{giwa.balance ?? '—'} {MOCK_USDC.symbol}</strong></dd></div>
            </dl>
            <div className="arc-wallet-faucet">
                <FaucetHintLink className="mapae-action mapae-action-secondary" locale={locale} kind="musdc"><FaucetIcon size={18} aria-hidden="true" />{FAUCET_HINT[locale].action}<ArrowUpRightIcon size={17} aria-hidden="true" /></FaucetHintLink>
                <small>{FAUCET_HINT[locale].need} {FAUCET_HINT[locale].unlock}</small>
            </div>
        </section>
        {giwa.grants === "loading" ? loading : giwa.grants === "error"
            ? <p role="alert">{ko ? "승인 기록을 불러오지 못했어요. 새로고침해 주세요." : "Could not load permissions. Reload to retry."}</p>
            : <Suspense fallback={loading}><ArcadeRevocations grants={giwa.grants} ko={ko} onRevoked={giwa.revoked} /></Suspense>}
    </>;
}
