import type {ReactNode} from 'react';
import {Link} from '@tanstack/react-router';
import {
    ArcadeIcon,
    ArrowUpRightIcon,
    AttentionIcon,
    GuardianIcon,
    RefreshIcon,
    SpinnerIcon,
    TicketIcon,
} from '../../brand/icons';
import {guardianName} from '@mapae/arcade/guardians';
import {SCENES} from '../../brand/scenes';
import {WalletPicker} from '../../components/WalletPicker';
import {GuardianAvatar} from '../GuardianAvatar';
import {FaucetHint} from '../FaucetHint';
import {FAUCET_HINT} from '../faucet-hint';
import {FaucetHintLink} from '../FaucetHint';
import {SignInCard} from '../SignInCard';
import {TransactionRecovery} from '../nft/TransactionRecovery';
import type {GuardianDesk} from '../nft/useGuardianDesk';
import {arcadeSectionLink, SECTION_COPY, type ArcadeSubsection} from '../sections';
import '../nft/nft.css';

/** A section's page heading: the `h1` the shell focuses on arrival, with the line the menu shows for the same place. */
export function SectionHeading({section, desk, children}: {section: ArcadeSubsection; desk: GuardianDesk; children?: ReactNode}) {
    const {ko, locale} = desk, copy = SECTION_COPY[locale][section];
    return <div className="nft-page-heading"><div><span className="arc-overline">{ko ? 'Mapae 아케이드' : 'MAPAE ARCADE'}</span><h1 id="arc-section-title" tabIndex={-1}>{copy.label}</h1><p>{copy.description}</p></div>{children}</div>;
}

const GUEST_VIEW = {
    guardians: {image: SCENES.courier, ko: '내 지갑에 있는 전령을 불러와요', en: 'Meet the guardians in your wallet', guide: '처음이라면 연결 후 첫 전령을 뽑을 수 있어요.', hint: 'New here? Connect to draw your first guardian.'},
    outings: {image: SCENES.ticket, ko: '외출할 전령을 골라 보세요', en: 'Choose a guardian for the trip', guide: '전령을 뽑은 지갑으로 연결하면 진행 중인 외출도 확인할 수 있어요.', hint: 'Use the wallet you drew your guardian with to check ongoing trips.'},
    journal: {image: SCENES.evidence, ko: '지난 모험을 다시 펼쳐 보세요', en: 'Revisit past adventures', guide: '전령을 뽑은 지갑으로 로그인하면 지난 성적과 성장 기록이 보여요.', hint: 'Sign in with your guardian’s wallet to see scores and progress.'},
    ranking: {image: SCENES.seal, ko: '내 전령의 순위 확인', en: 'See where you stand', guide: '로그인하면 내 전령의 점수와 순위를 함께 볼 수 있어요.', hint: 'Sign in to see your guardians’ scores and standings.'},
    wallet: {image: SCENES.openWallet, ko: '잔액과 승인 내역 확인', en: 'Review balances and permissions', guide: '아케이드에서 사용하는 지갑을 연결하세요. 연결만으로는 지출이 승인되지 않아요.', hint: 'Connect the wallet you use in the arcade. Connecting does not authorize spending.'},
} satisfies Record<ArcadeSubsection, {image: typeof SCENES[keyof typeof SCENES]; ko: string; en: string; guide: string; hint: string}>;

/** The three promises and the wallet picker, wherever a guest is asked to connect; secondary when free play leads the card. */
export function ConnectInvite({ko, walletWaiting, secondary = false}: {ko: boolean; walletWaiting: boolean; secondary?: boolean}) {
    return <>
        <ol className="arc-entry-steps"><li><GuardianIcon size={17} aria-hidden="true" />{ko ? '나만의 전령' : 'Your own guardian'}</li><li><TicketIcon size={17} aria-hidden="true" />{ko ? '한도 있는 용돈' : 'A bounded allowance'}</li><li><ArcadeIcon size={17} aria-hidden="true" />{ko ? '작은 모험 시작' : 'A little adventure'}</li></ol>
        <WalletPicker reconnecting={walletWaiting} variant={secondary ? "secondary" : "primary"} />
        <small>{ko ? '같은 지갑으로 로그인하면 전령과 기록이 이어져요' : 'Sign in with the same wallet to continue with your guardians and records'}</small>
    </>;
}

/**
 * What a section needs before it can show itself: a wallet (`owner`), a signed-in profile (`session`) or a revealed guardian
 * (`guardian`). Anything missing becomes the one next step, so a deep link never lands on a broken page.
 */
export function DeskGate({section, desk, walletWaiting, need, children}: {section: ArcadeSubsection; desk: GuardianDesk; walletWaiting: boolean; need: 'owner' | 'session' | 'guardian'; children: ReactNode}) {
    const {ko, stage, nft, revealed} = desk;
    const entry = GUEST_VIEW[section];
    const loading = (label: string) => <p role="status" className="arc-notice nft-notice is-info"><SpinnerIcon size={16} className="arc-loading-icon" aria-hidden="true" />{label}</p>;
    if (!desk.owner) return walletWaiting ? loading(ko ? '지갑 연결을 확인하고 있어요…' : 'Checking your wallet…')
        : <section className="nft-panel nft-connect">
            <img {...entry.image} alt="" />
            <div>
                <h2>{entry[desk.locale]}</h2>
                <p>{ko ? entry.guide : entry.hint}</p>
                <WalletPicker reconnecting={walletWaiting} />
            </div>
        </section>;
    if (need === 'owner') return children;
    if (stage === 'pending') return loading(ko ? '전령단을 불러오고 있어요…' : 'Loading your guardians…');
    if (stage === 'signin') return <SignInCard owner={desk.owner} session={desk.session} ko={ko} />;
    if (need === 'session') return children;
    const guardians = (label: string) => <Link className="mapae-action mapae-action-primary" {...arcadeSectionLink('guardians', desk.locale)}><GuardianIcon size={18} aria-hidden="true" />{label}</Link>;
    switch (stage) {
    case 'unavailable': return <div className="arc-notice nft-notice" role="alert"><AttentionIcon size={16} aria-hidden="true" /><p>{nft.error}</p><button type="button" className="arc-text-button" disabled={nft.loading} onClick={() => void nft.refresh()}><RefreshIcon size={16} aria-hidden="true" />{ko ? '다시 불러오기' : 'Retry'}</button></div>;
    case 'closed': return <section className="nft-panel"><h2>{ko ? '전령단이 곧 문을 열어요' : 'Guardians are preparing to arrive'}</h2><p>{ko ? '지금은 무료 게임을 즐길 수 있어요. NFT 뽑기는 준비가 끝나면 열립니다.' : 'Play the free games while NFT draws are being prepared.'}</p><Link className="mapae-action mapae-action-primary" {...arcadeSectionLink('lobby', desk.locale)}>{ko ? '무료 게임 하러 가기' : 'Play the free games'}</Link></section>;
    case 'empty': return <section className="nft-panel"><h2>{ko ? '아직 함께할 전령이 없어요' : 'No guardian yet'}</h2><p>{ko ? '첫 전령을 뽑으면 외출을 보내고 모험 기록을 쌓을 수 있어요.' : 'Draw your first guardian to send outings and build a journal.'}</p>{guardians(ko ? '첫 전령 뽑기' : 'Draw my first guardian')}<FaucetHint locale={desk.locale} /></section>;
    case 'waiting': return <section className="nft-panel"><h2>{ko ? '전령의 탄생을 기다리고 있어요' : 'Your guardian is on the way'}</h2><p>{revealed.length ? ko ? '탄생을 확인하거나, 이미 함께하는 다른 전령으로 바꿔 보세요.' : 'Check the reveal, or switch to a guardian who is already here.' : ko ? '탄생이 끝나면 이곳에서 함께할 수 있어요.' : 'Once revealed, your guardian joins you here.'}</p><div className="nft-panel-actions">{guardians(ko ? '탄생 확인하러 가기' : 'Check the reveal')}{revealed[0] && <button type="button" className="arc-text-button" onClick={() => void nft.select(revealed[0]!.tokenId)}>{ko ? '다른 전령으로 바꾸기' : 'Switch to another guardian'}</button>}</div></section>;
    default: return children;
    }
}

/** Who is in play right now, as portraits to switch between; shown only when more than one guardian has been revealed. */
export function GuardianSwitcher({desk}: {desk: GuardianDesk}) {
    const {ko, locale, nft, token, revealed, crew} = desk;
    if (revealed.length < 2) return null;
    return <div className="arc-dock-switcher" role="group" aria-label={ko ? '함께할 전령 바꾸기' : 'Switch guardian'}>
        {revealed.map((t, index) => <button key={t.tokenId} type="button" aria-pressed={t.tokenId === token?.tokenId} aria-label={guardianName(t.tokenId, locale)} title={guardianName(t.tokenId, locale)} onClick={() => void nft.select(t.tokenId)}><GuardianAvatar appearance={crew[index]?.appearance} color={crew[index]?.color} portrait /></button>)}
    </div>;
}

/** The roster's own progress: load errors, a running transaction and a transaction to recover. `phase={false}` when the page shows progress in place. */
export function NftStatus({desk, phase = true}: {desk: GuardianDesk; phase?: boolean}) {
    const {ko, locale, nft} = desk;
    return <>
        {nft.error && <div className="arc-notice nft-notice" role="alert"><AttentionIcon size={16} aria-hidden="true" /><p>{nft.error}</p>{nft.gasShort && <FaucetHintLink className="mapae-action mapae-action-secondary" locale={locale} kind="eth">{FAUCET_HINT[locale].action}<ArrowUpRightIcon size={16} aria-hidden="true" /></FaucetHintLink>}<button type="button" className="arc-text-button" disabled={nft.loading || nft.busy} onClick={() => void nft.refresh()}><RefreshIcon size={16} className={nft.loading ? 'arc-loading-icon' : undefined} aria-hidden="true" />{nft.loading ? (ko ? '불러오는 중…' : 'Refreshing…') : (ko ? '다시 불러오기' : 'Retry')}</button></div>}
        {phase && nft.busy && <p role="status" className="arc-notice nft-notice is-info"><SpinnerIcon size={16} className="arc-loading-icon" aria-hidden="true" />{nft.phase}</p>}
        {nft.transaction && <TransactionRecovery transaction={nft.transaction} busy={nft.busy} ko={ko} onCheck={nft.checkTransaction} />}
    </>;
}
