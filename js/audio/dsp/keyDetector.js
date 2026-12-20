/**
 * KeyDetector — slow, stable estimate of the musical key.
 *
 * Pitch-class energy (chroma) is averaged over ~20 s and compared with the 24
 * Krumhansl-Kessler key profiles every 2 s. A new key is only committed after it
 * has won several evaluations in a row, so the colours do not jump around.
 *
 * Pure logic: no Web Audio, no DOM.
 */
import { FRAME } from './featureExtractor.js';

const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const AVERAGE_S = 30;
const EVALUATE_S = 2;
const COMMIT_AFTER = 4;        // evaluations in a row (8 s) a new key must win...
const COMMIT_MARGIN = 0.04;    // ...and by this much correlation over the current key
// Position of each major key on the circle of fifths (C=0, G=1, D=2 ...). Neighbours share 6 of 7 notes.
const FIFTHS = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5];

function correlation(chroma, profile, shift) {
    let mx = 0, my = 0;
    for (let i = 0; i < 12; i++) { mx += chroma[(i + shift) % 12]; my += profile[i]; }
    mx /= 12; my /= 12;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < 12; i++) {
        const dx = chroma[(i + shift) % 12] - mx, dy = profile[i] - my;
        sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
    }
    return sxx > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
}

export class KeyDetector {
    constructor() { this.reset(); }

    reset() {
        this.key = null;               // 'C' .. 'B', or null while unknown
        this.scale = null;             // 'major' | 'minor'
        this.confidence = 0;           // 0..1: margin over the runner-up
        /**
         * Circle-of-fifths position (0..11) of the key's pitch set, or -1 while unknown. A minor key
         * reports the position of its relative major (A minor = C major = 0), so flipping between
         * relatives - which estimators do all the time - does not change this value.
         */
        this.fifths = -1;
        this._profile = new Float64Array(12);
        this._weight = 0;
        this._lastT = -1;
        this._nextEval = 0;
        this._candidate = null;
        this._streak = 0;
        this._tonic = -1;
    }

    /** Feed every analysis frame; only frames carrying fresh chroma do any work. */
    push(f, energy) {
        if (!f[FRAME.CHROMA_FRESH]) return;
        const t = f[FRAME.T];
        const dt = this._lastT >= 0 ? Math.min(1, Math.max(0, t - this._lastT)) : 0.05;
        this._lastT = t;
        if (energy > 0.3) {                                   // ignore silence and very quiet passages
            const keep = Math.exp(-dt / AVERAGE_S);
            for (let i = 0; i < 12; i++) this._profile[i] = this._profile[i] * keep + f[FRAME.CHROMA + i] * (1 - keep);
            this._weight = this._weight * keep + (1 - keep);
        }
        if (t >= this._nextEval) { this._nextEval = t + EVALUATE_S; this._evaluate(); }
    }

    _evaluate() {
        if (this._weight < 0.15) return;                      // fewer than ~5 s of usable audio so far
        let best = -2, second = -2, bestKey = 0, bestScale = 'major';
        for (let k = 0; k < 12; k++) {
            for (const [scale, profile] of [['major', MAJOR], ['minor', MINOR]]) {
                const c = correlation(this._profile, profile, k);
                if (c > best) { second = best; best = c; bestKey = k; bestScale = scale; }
                else if (c > second) second = c;
            }
        }
        const confidence = Math.max(0, Math.min(1, (best - second) * 4));
        const label = NOTES[bestKey] + ' ' + bestScale;
        if (this.key === null) {
            if (label === this._candidate) this._streak++; else { this._candidate = label; this._streak = 1; }
            if (this._streak >= 2) this._commit(bestKey, bestScale, confidence);
            return;
        }
        if (label === this.key + ' ' + this.scale) { this.confidence = confidence; this._candidate = null; this._streak = 0; return; }
        // A different key is ahead: it has to beat the current one clearly, several times in a row.
        const current = correlation(this._profile, this.scale === 'major' ? MAJOR : MINOR, this._tonic);
        if (best - current < COMMIT_MARGIN) { this._candidate = null; this._streak = 0; return; }
        if (label === this._candidate) this._streak++; else { this._candidate = label; this._streak = 1; }
        if (this._streak >= COMMIT_AFTER) this._commit(bestKey, bestScale, confidence);
    }

    _commit(tonic, scale, confidence) {
        this._tonic = tonic;
        this.key = NOTES[tonic];
        this.scale = scale;
        this.confidence = confidence;
        this.fifths = FIFTHS[scale === 'minor' ? (tonic + 3) % 12 : tonic];
        this._candidate = null;
        this._streak = 0;
    }
}
