import {join} from 'node:path';
import {parseGuardianFitting} from '@mapae/arcade/guardian-art';
import type {RankedCard, SeasonCard} from '@mapae/arcade/ranking';
import {renderRankedCard, renderSeasonCard, SHARE_LAYER_NAMES, type ShareCardArt} from '@mapae/arcade/share-card';
import {CARD_REVISION} from '@mapae/arcade/share-card/contract';
import {decodePng, encodePng} from '@mapae/arcade/share-card/png';

/** A 320px layer PNG is well under 200KB; a file near this is not one of ours. */
const MAX_LAYER_BYTES = 512 * 1024;

export type ShareCardArtSource = {load(): Promise<ShareCardArt>};
/**
 * The share card's art under `dir` — the asset repository's `arcade/`: `share/*.png` (36 layers) and `wardrobe/fit.json` —
 * read and decoded once, at the first card, and held in memory (about 15MB decoded) for every card after. Concurrent first
 * requests share one read; a failed read is forgotten so the next card tries again after the files are put in place.
 */
export function shareCardArt(dir: string): ShareCardArtSource {
    let held: Promise<ShareCardArt> | undefined;
    return {load() {
        if (held) return held;
        const loading = (async (): Promise<ShareCardArt> => {
            const fitting = parseGuardianFitting(await Bun.file(join(dir, 'wardrobe', 'fit.json')).json());
            const images = new Map(await Promise.all(SHARE_LAYER_NAMES.map(async name => {
                const file = Bun.file(join(dir, 'share', `${name}.png`));
                if (file.size > MAX_LAYER_BYTES) throw new Error(`Share layer ${name} exceeds ${MAX_LAYER_BYTES} bytes`);
                return [name, await decodePng(await file.bytes())] as const;
            })));
            return {fitting, images};
        })();
        held = loading;
        loading.catch(() => {held = undefined;});
        return loading;
    }};
}

/**
 * A past day's card never changes; a season card settles once the hall has sealed (every entrant then wears at least the entrant
 * mark), not at the close, when late settlements may still move it. The Worker keeps a settled card an hour at the edge, a live one a minute.
 */
export const cardSettled = (card: RankedCard | SeasonCard): boolean => 'game' in card ? card.final : card.status.phase === 'closed' && card.marks.length > 0;
/** The tag the Worker stores and echoes: the card's identity and standing, so a changed score is a new card. */
export function cardEtag(card: RankedCard | SeasonCard): string {
    const standing = 'game' in card ? `${card.score}-${card.rank}-${card.entrants}-${card.season?.points ?? '-'}-${card.season?.rank ?? '-'}` : `${card.season.points}-${card.season.rank}-${card.season.entrants}-${card.marks.length}`;
    return `"card-${card.tokenId}-${'game' in card ? `${card.game}-${card.day}` : 'season'}-${standing}-${CARD_REVISION}"`;
}
const renderCardPng = (card: RankedCard | SeasonCard, art: ShareCardArt): Promise<Uint8Array<ArrayBuffer>> =>
    encodePng('game' in card ? renderRankedCard(card, art) : renderSeasonCard(card, art));

/** New cards drawn in one window: about 2s of CPU in ten, whoever asks and from however many addresses. */
export const CARD_DRAWS = 20, CARD_DRAW_WINDOW_MS = 10_000;
/** Finished PNGs kept, about 200KB each. */
export const CARDS_HELD = 32;
export class CardDrawsSpent extends Error {constructor(readonly retryAfterSeconds: number) {super('Share card drawing budget spent');}}
/**
 * The shop's cards, each drawn once: drawing holds this process's event loop for about 90ms, so requests for a card being drawn
 * share it, finished ones are held, and new ones stop at the budget. The key is every fact of the card, not its tag: the picture
 * also says whether its day is over and how long the run is, which the tag leaves out. A failed drawing is forgotten.
 */
export function shareCardPngs(art: ShareCardArtSource, now: () => number = Date.now) {
    const held = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
    let windowEnds = 0, draws = 0;
    return (card: RankedCard | SeasonCard): Promise<Uint8Array<ArrayBuffer>> => {
        const key = JSON.stringify(card), kept = held.get(key), at = now();
        if (kept) return kept;
        if (at >= windowEnds) {windowEnds = at + CARD_DRAW_WINDOW_MS; draws = 0;}
        if (draws === CARD_DRAWS) throw new CardDrawsSpent(Math.ceil((windowEnds - at) / 1000));
        draws++;
        const png = art.load().then(layers => renderCardPng(card, layers));
        held.set(key, png);
        if (held.size > CARDS_HELD) held.delete(held.keys().next().value!);
        png.catch(() => {if (held.get(key) === png) held.delete(key);});
        return png;
    };
}
