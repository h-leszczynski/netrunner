/**
 * SignalAnalyzer — turns feature frames into the numbers the visuals use.
 *
 * Everything here is RELATIVE to what the session has sounded like so far, so the
 * result does not depend on how loud the source is:
 *   - `energy` and `levels` are 0..1, where ~0.85 means "as loud as the loud parts
 *     of this set" (90th percentile of the last 90 s);
 *   - kick / clap / hi-hat onsets use thresholds that follow the recent signal;
 *   - `tiltZ` says how bright or dark the sound is compared with this set's norm.
 *
 * Pure logic: no Web Audio, no DOM.
 */
import { FRAME } from './featureExtractor.js';

const SILENCE_DB = -70;            // below this the input counts as "no signal"
const ENERGY_AT_REF = 0.85;        // energy value when the level equals the reference
const ENERGY_PER_DB = 0.035;       // 0 is reached ~24 dB below the reference
const REF_SECONDS = 90;
const REF_SAMPLE_S = 0.25;
const REF_PERCENTILE = 0.9;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const toUnit = (db, ref) => clamp01(ENERGY_AT_REF + ENERGY_PER_DB * (db - ref));

/** "How loud are the loud parts": 90th percentile of a level sampled a few times per second. */
class Reference {
    constructor(capacity) {
        this._buf = new Float32Array(capacity);
        this._tmp = new Float32Array(capacity);
        this._n = 0; this._i = 0;
        this._peak = -120;
        this.value = -120;
    }
    add(db) {
        this._buf[this._i] = db;
        this._i = (this._i + 1) % this._buf.length;
        if (this._n < this._buf.length) this._n++;
        if (db > this._peak) this._peak = db;
    }
    update() {
        if (this._n < 12) { this.value = this._peak; return; }      // first 3 s: just follow the loudest so far
        const tmp = this._tmp.subarray(0, this._n);
        tmp.set(this._buf.subarray(0, this._n));
        tmp.sort();
        this.value = tmp[Math.floor(REF_PERCENTILE * (this._n - 1))];
    }
    get ready() { return this._n > 0; }
    /** True once ~15 s of music have been heard: the reference can be trusted for structural decisions. */
    get mature() { return this._n >= 60; }
}

/**
 * Onset detector for one band.
 *
 * An onset is a fast GROWTH of the band, in linear amplitude, that is large compared with the
 * biggest hits heard in that band recently. Being relative to the band's own recent peak makes it
 * volume independent, and being about absolute growth (not a ratio) keeps small events riding on
 * a quiet background - a bass note, the click of a kick - from counting as a kick or a clap.
 */
class HitDetector {
    /**
     * @param {number} frameRate
     * @param {number} span        frames between the two amplitudes compared (growth window)
     * @param {number} threshold   growth, as a fraction of the reference, that counts as a hit
     * @param {number} refractoryS minimum time between hits
     */
    constructor(frameRate, span, threshold, refractoryS) {
        this._hist = new Float32Array(span);
        this._idx = 0;
        this._threshold = threshold;
        this._refractory = refractoryS;
        this._decayFast = Math.pow(0.5, 1 / (4 * frameRate));       // recent peak halves in 4 s
        this._decaySlow = Math.pow(0.5, 1 / (120 * frameRate));     // long memory: halves in 2 min
        this.reset();
    }
    reset() { this._hist.fill(0); this._peakFast = 1e-9; this._peakSlow = 1e-9; this._last = -10; this._rising = 0; this.growth = 0; }
    /** @returns {number} strength 0..1 of a hit starting in this frame, else 0 */
    push(t, levelDb, active) {
        const amp = Math.pow(10, levelDb / 20);
        const before = this._hist[this._idx];
        this._hist[this._idx] = amp;
        this._idx = (this._idx + 1) % this._hist.length;
        this._peakFast = Math.max(amp, this._peakFast * this._decayFast);
        this._peakSlow = Math.max(amp, this._peakSlow * this._decaySlow);
        const ref = Math.max(this._peakFast, 0.7 * this._peakSlow);
        this.growth = (amp - before) / ref;
        if (this._rising > 0) this._rising--;
        if (!active || this.growth < this._threshold || t - this._last < this._refractory) return 0;
        this._last = t;
        this._rising = 3;                                           // the envelope may keep rising while the hit builds up
        return clamp01(this.growth / 0.85);
    }
    /** Strength of the hit currently building up (0 when none). */
    get rising() { return this._rising > 0 ? clamp01(this.growth / 0.85) : 0; }
}

export class SignalAnalyzer {
    constructor(frameRate) {
        this.frameRate = frameRate;
        this._kick = new HitDetector(frameRate, 4, 0.45, 0.12);
        this._clap = new HitDetector(frameRate, 3, 0.45, 0.09);
        this._hat = new HitDetector(frameRate, 2, 0.3, 0.05);
        this._tilt = new Float32Array(300);          // one sample per second, ~5 min
        this.reset();
    }

    /** Forget everything heard so far (a new capture starts from scratch). */
    reset() {
        const cap = Math.round(REF_SECONDS / REF_SAMPLE_S);
        this._refLoud = new Reference(cap);
        this._refBass = new Reference(cap);
        this._refMid = new Reference(cap);
        this._refHigh = new Reference(cap);
        this._lastT = -1; this._lastSignal = -10; this._nextRefSample = 0; this._nextRefUpdate = 0; this._nextTilt = 0;
        this._pSlow = 0; this._pBass = 0; this._pMid = 0; this._pHigh = 0;
        this._bassFast = -120; this._midFast = -120; this._highFast = -120;
        this._kick.reset(); this._clap.reset(); this._hat.reset();
        this._tiltN = 0; this._tiltI = 0; this._tiltMed = 0; this._tiltSpread = 4;

        this.hasSignal = false;
        this.refMature = false;    // true after ~15 s of music: `ref` is trustworthy
        this.loud = -120;          // fast level, dBFS
        this.loudSlow = -120;      // ~0.4 s average, dBFS
        this.ref = -120;           // level of "the loud parts", dBFS
        this.rel = -120;           // loudSlow - ref, dB
        this.energy = 0;           // fast, 0..1
        this.energySlow = 0;       // 0..1
        this.levels = { bass: 0, mid: 0, treble: 0 };
        this.onsets = { kick: 0, clap: 0, hat: 0 };          // envelopes 0..1: jump on an onset, decay fast
        this.hits = { kick: 0, clap: 0, hat: 0 };            // strength of an onset in THIS frame, else 0
        this.counts = { kick: 0, clap: 0, hat: 0 };          // running totals (the structure detector diffs them)
        this.lastKickTime = -10;
        this.tilt = 0;             // treble level minus bass level, dB (volume independent)
        this.tiltZ = 0;            // tilt compared with this session: >0 brighter than usual, <0 darker
        this.centroid = 0;         // Hz
    }

    push(f) {
        const t = f[FRAME.T];
        const dt = this._lastT >= 0 ? Math.min(0.1, Math.max(0, t - this._lastT)) : 1 / this.frameRate;
        this._lastT = t;

        const loud = f[FRAME.LOUD];
        if (loud > SILENCE_DB) this._lastSignal = t;
        this.hasSignal = t - this._lastSignal < 1.5;

        // --- levels: fast (follows hits, 100 ms release) and slow (0.4 s power average) ---
        const rel100 = 1 - Math.exp(-dt / 0.1), a400 = 1 - Math.exp(-dt / 0.4), a1000 = 1 - Math.exp(-dt / 1.0);
        this.loud = loud > this.loud ? loud : this.loud + (loud - this.loud) * rel100;
        const fast = (cur, v) => (v > cur ? v : cur + (v - cur) * rel100);
        this._bassFast = fast(this._bassFast, f[FRAME.BASS]);
        this._midFast = fast(this._midFast, f[FRAME.MID]);
        this._highFast = fast(this._highFast, f[FRAME.HIGH]);
        const pw = (db) => Math.pow(10, db / 10), db = (p) => 10 * Math.log10(p + 1e-12);
        this._pSlow += (pw(loud) - this._pSlow) * a400;
        this._pBass += (pw(f[FRAME.BASS]) - this._pBass) * a1000;
        this._pMid += (pw(f[FRAME.MID]) - this._pMid) * a1000;
        this._pHigh += (pw(f[FRAME.HIGH]) - this._pHigh) * a1000;
        this.loudSlow = db(this._pSlow);
        const bassSlow = db(this._pBass), midSlow = db(this._pMid), highSlow = db(this._pHigh);

        // --- reference ("how loud are the loud parts of this set") ---
        if (t >= this._nextRefSample) {
            this._nextRefSample = t + REF_SAMPLE_S;
            if (this.hasSignal && this.loudSlow > SILENCE_DB) {
                this._refLoud.add(this.loudSlow); this._refBass.add(bassSlow); this._refMid.add(midSlow); this._refHigh.add(highSlow);
            }
        }
        if (t >= this._nextRefUpdate) {
            this._nextRefUpdate = t + 1;
            this._refLoud.update(); this._refBass.update(); this._refMid.update(); this._refHigh.update();
        }
        // never let the reference sit more than 4 dB under the current level (music just got louder)
        this.ref = Math.max(this._refLoud.value, this.loudSlow - 4);
        this.rel = this.loudSlow - this.ref;
        this.refMature = this._refLoud.mature;
        const live = this.hasSignal && this._refLoud.ready;
        this.energy = live ? toUnit(this.loud, this.ref) : 0;
        this.energySlow = live ? toUnit(this.loudSlow, this.ref) : 0;
        this.levels.bass = live ? toUnit(this._bassFast, Math.max(this._refBass.value, bassSlow - 4)) : 0;
        this.levels.mid = live ? toUnit(this._midFast, Math.max(this._refMid.value, midSlow - 4)) : 0;
        this.levels.treble = live ? toUnit(this._highFast, Math.max(this._refHigh.value, highSlow - 4)) : 0;

        // --- onsets ---
        const decay = (tau) => Math.exp(-dt / tau);
        this.onsets.kick *= decay(0.039);
        this.onsets.clap *= decay(0.075);
        this.onsets.hat *= decay(0.1);
        this.hits.kick = this._kick.push(t, f[FRAME.LOW], this.hasSignal);
        this.hits.clap = this._clap.push(t, f[FRAME.CLAP], this.hasSignal);
        this.hits.hat = this._hat.push(t, f[FRAME.HAT], this.hasSignal);
        this.onsets.kick = Math.max(this.onsets.kick, this._kick.rising);
        this.onsets.clap = Math.max(this.onsets.clap, this._clap.rising);
        if (this.hits.kick) { this.counts.kick++; this.lastKickTime = t; }
        if (this.hits.clap) this.counts.clap++;
        if (this.hits.hat) { this.counts.hat++; this.onsets.hat = Math.min(1, this.onsets.hat + 0.5 * this.hits.hat); }

        // --- timbre ---
        this.centroid += (f[FRAME.CENTROID] - this.centroid) * a400;
        this.tilt = highSlow - bassSlow;
        if (t >= this._nextTilt) {
            this._nextTilt = t + 1;
            if (this.hasSignal && this.energySlow > 0.5) {
                this._tilt[this._tiltI] = this.tilt;
                this._tiltI = (this._tiltI + 1) % this._tilt.length;
                if (this._tiltN < this._tilt.length) this._tiltN++;
                if (this._tiltN >= 30) {
                    const s = Float32Array.from(this._tilt.subarray(0, this._tiltN)).sort();
                    this._tiltMed = s[s.length >> 1];
                    this._tiltSpread = Math.max(2, (s[Math.floor(0.75 * (s.length - 1))] - s[Math.floor(0.25 * (s.length - 1))]) / 1.35);
                }
            }
        }
        this.tiltZ = this._tiltN >= 30 ? (this.tilt - this._tiltMed) / this._tiltSpread : 0;
    }
}
