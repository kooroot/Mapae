/*
 * The brand marks.
 *
 * These are the *supplied* artwork, keyed off its sheet and served from this
 * origin — not a redrawing. An earlier version of this file hand-traced the
 * horse as SVG paths, and the result was visibly cruder than the asset it was
 * imitating: a mark someone drew properly does not survive being approximated
 * from a description of itself.
 *
 * Extraction, for whoever regenerates these: the paper is sampled from each
 * crop's own edge rather than assumed white (the sheet is a JPEG whose ground is
 * not uniform, and keying against #fff leaves a grey rectangle on ivory), alpha
 * is a ramp over distance-from-paper rather than a threshold (a threshold turns
 * every curve into stairs), and pixels are sorted into two inks by saturation so
 * the red keeps its own value instead of dissolving into grey.
 *
 * Crop bounds are FOUND, never typed. The first pass typed a grid by hand and
 * clipped eighteen of the twenty marks — every icon lost an edge, and the
 * wordmark lost its baseline. The regenerator keys the sheet, takes a projection
 * profile to locate the gutters, then crops to each mark's own alpha bounds plus
 * padding. The small `pass-emblem` cell on the supplied sheet still truncates
 * the hanging loop, so product seals use the complete `emblem.png` instead.
 */

// Measured from the extracted files, not estimated: emblem 439×512, wordmark
// 900×154. These exist so width and height are both on the tag — the marks sit
// above the fold, and an <img> that arrives without dimensions reflows the
// headline the visitor is already mid-sentence in. Regenerating the assets means
// re-reading these two numbers off the output.
const EMBLEM_ASPECT = 512 / 439;
const WORDMARK_ASPECT = 900 / 154;

/** The pass itself. */
export function PassEmblem({size = 40, className}: {size?: number; className?: string}) {
    return (
        <img
            src="/brand/emblem.png"
            // The crest stays Korean in every locale — the object is named 마패 — so the
            // alt carries its own language tag instead of inheriting <html lang>.
            alt="마패"
            lang="ko"
            width={size}
            // Not rounded. The attributes are a reflow guard, but they are also the *only*
            // sizing wherever no CSS rule overrides them — the footer lockup at size 34 is
            // one such site, and Math.round(34 × 512/439) = 40 stretches the pass 0.87%
            // vertically. A fractional attribute reserves the same space and keeps the
            // ratio exact.
            height={size * EMBLEM_ASPECT}
            className={className}
            decoding="async"
        />
    );
}

export function Wordmark({height = 24, className}: {height?: number; className?: string}) {
    return (
        <img
            src="/brand/wordmark.png"
            alt="MAPAE"
            height={height}
            width={Math.round(height * WORDMARK_ASPECT)}
            className={className}
            decoding="async"
        />
    );
}

/** Emblem and wordmark, locked to one baseline. */
export function Lockup() {
    return (
        <span className="lockup">
            <PassEmblem size={30} />
            <Wordmark height={17} />
        </span>
    );
}

/**
 * "Pass. Pay. Proceed." set as live text rather than lifted from the sheet as a
 * raster: it is a sentence, so it should be selectable, scalable, and
 * translatable. The rules either side are the sheet's, rebuilt in CSS.
 */
export function Tagline({className}: {className?: string}) {
    return (
        <p className={`tagline ${className ?? ""}`}>
            <span>Pass.</span>
            <span>Pay.</span>
            <span>Proceed.</span>
        </p>
    );
}

