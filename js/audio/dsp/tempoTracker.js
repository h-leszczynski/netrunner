/**
 * TempoTracker — real-time tempo and beat-phase tracking.
 *
 * Input : one onset-strength sample per analysis frame (see FeatureExtractor).
 * Output: a beat clock (period, next beat time, beat counter) that keeps running
 *         through breakdowns and is steered whenever the music gives evidence.
 *
 * Method, twice per second:
 *   1. autocorrelation of the last 14 s of onset strength (recent seconds weigh more);
 *   2. a comb over that autocorrelation scores every tempo from 70 to 190 BPM. Half bar,
 *      bar and two bars count most, and a mild prior for dance tempos breaks ties
 *      between a tempo and its half / double;
 *   3. a second comb, in the time domain, fits the exact period and the phase on the
 *      kick (growth of the low band) plus claps;
 *   4. the clock is nudged towards that measurement (like a PLL) instead of jumping,
 *      so one odd bar cannot throw it off. Without a periodic kick it free-wheels.
 *
 * Checked against 38 real electronic tracks with known tempo: 31 exact, 5 at half or
 * double tempo, and it usually locks 4.5 s after the music starts (tools/bench).
 *
 * Pure logic: no Web Audio, no DOM, time is whatever the caller passes in.
 */

export const BPM_MIN = 70;
export const BPM_MAX = 190;
const BPM_STEP = 0.25;
const PREFERRED_BPM = 125;        // centre of the tempo prior
const PRIOR_OCTAVES = 1.0;        // width of the prior, in octaves. Mild on purpose: it only breaks ties between a
                                  // tempo and its half / double. A stronger or lower-centred prior was tried on 38 real
                                  // tracks and traded harmless octave picks for 2:3 and 4:3 errors, which are not harmless.
const FLUX_CLIP = 12;             // dB per bin: onsets count roughly equally, however hard they hit
const CLAP_WEIGHT = 0.45;         // how much a clap / snare counts next to a kick when looking for the beat phase
const KICK_EVIDENCE = 0.04;       // average kick-band growth on the beats needed before the phase may jump
// Weights for lags P, 2P ... 8P. Half bar, bar and two bars (2P, 4P, 8P) weigh most: in 4/4 the bar is the
// strongest periodicity, and that is what rules out 3:2 and 4:3 tempo errors on syncopated riffs.
const HARMONIC_WEIGHTS = [0.8, 1.0, 0.5, 1.0, 0, 0, 0, 0.8];
const TEMPO_WINDOW_S = 14;        // long enough to see two bars at the slowest tempo
const TEMPO_TAPER_S = 8;          // ...but recent seconds weigh more, so a new tempo is noticed quickly
const BUFFER_S = 16;
const MIN_DATA_S = 4;

const CONF_LOCK = 0.3;            // confidence needed to (re)acquire
const CONF_TRACK = 0.16;          // confidence needed to keep steering an existing lock
const SWITCH_AFTER = 6;           // analyses (3 s) a different tempo must win before we switch
const SETTLE_S = 20;              // a fresh lock is easier to overturn than a mature one
// Flux peaks roughly this long after the onset really happened (window + hop).
export const ONSET_LATENCY_S = 0.023;

export class TempoTracker {
    constructor(frameRate) {
        this.frameRate = frameRate;
        this.len = Math.ceil(BUFFER_S * frameRate);
        this._odf = new Float32Array(this.len);
        this._low = new Float32Array(this.len);      // phase stream: kick growth + claps
        this._kick = new Float32Array(this.len);     // kick growth alone
        this._head = 0;
        this._filled = 0;
        this._lastT = -1;
        this._prevAmp = 0;
        this._peakAmp = 1e-9;
        this._peakDecay = Math.pow(0.5, 1 / (4 * frameRate));     // running peak of the low band halves in 4 s
        this._sinceAnalysis = 0;
        this._analysisEvery = Math.max(1, Math.round(frameRate / 2));

        this._maxLag = Math.ceil(HARMONIC_WEIGHTS.length * (60 / BPM_MIN) * frameRate) + 2;
        this._acf = new Float32Array(this._maxLag + 2);
        this._x = new Float32Array(this.len);
        this._y = new Float32Array(this.len);
        this._z = new Float32Array(this.len);

        this._grid = [];
        for (let bpm = BPM_MIN; bpm <= BPM_MAX + 1e-9; bpm += BPM_STEP) {
            const oct = Math.log2(bpm / PREFERRED_BPM) / PRIOR_OCTAVES;
            this._grid.push({ bpm, lag: (60 / bpm) * frameRate, prior: Math.exp(-0.5 * oct * oct) });
        }
        this.reset();
    }

    reset() {
        this.period = 0.5;              // seconds per beat (120 BPM until we know better)
        this.confidence = 0;
        this.state = 'SEARCH';          // SEARCH -> LOCK (tracking) <-> HOLD (free-wheeling on the last tempo)
        this.nextBeat = null;
        this.lastBeat = -Infinity;
        this.count = 0;
        this.phase = 0;
        this._challenger = null;
        this._badPhase = 0;
        this._lockVotes = 0;
        this._lastGood = -Infinity;
        this._lockedAt = -Infinity;
        this._lastT = -1;
        this._prevAmp = 0;
        this._peakAmp = 1e-9;
        this._clearBuffer();
    }

    get bpm() { return 60 / this.period; }
    get locked() { return this.state !== 'SEARCH'; }

    _clearBuffer() {
        this._odf.fill(0); this._low.fill(0); this._kick.fill(0);
        this._head = 0; this._filled = 0; this._sinceAnalysis = 0;
    }

    /**
     * Feed one analysis frame.
     * @param {number} t        audio time of the frame
     * @param {number} fluxLow  onset strength, kick band
     * @param {number} fluxMid  onset strength, clap / snare band
     * @param {number} fluxHigh onset strength, hi-hat band
     * @param {number} lowDb    level of the kick band, dBFS
     */
    push(t, fluxLow, fluxMid, fluxHigh, lowDb) {
        if (this._lastT >= 0 && (t < this._lastT || t - this._lastT > 4 / this.frameRate)) this._clearBuffer();   // stream restarted
        this._lastT = t;
        const lo = fluxLow < FLUX_CLIP ? fluxLow : FLUX_CLIP;
        const mi = fluxMid < FLUX_CLIP ? fluxMid : FLUX_CLIP;
        const hi = fluxHigh < FLUX_CLIP ? fluxHigh : FLUX_CLIP;
        // Tempo stream: every onset counts the same (volume blind) -> robust periodicity.
        this._odf[this._head] = lo + 0.25 * mi + 0.25 * hi;
        // Phase stream: growth of the kick band in LINEAR amplitude, relative to its recent peak, so the
        // loudest low event (the kick) outweighs an off-beat bass note; claps on 2 and 4 help as well.
        const amp = Math.pow(10, lowDb / 20);
        this._peakAmp = Math.max(amp, this._peakAmp * this._peakDecay);
        const grow = amp > this._prevAmp ? (amp - this._prevAmp) / this._peakAmp : 0;
        this._prevAmp = amp;
        const clap = mi / FLUX_CLIP;                     // squared: a real clap counts, a hi-hat leaking into the band barely
        this._kick[this._head] = grow;
        this._low[this._head] = grow + CLAP_WEIGHT * clap * clap;
        this._head = (this._head + 1) % this.len;
        if (this._filled < this.len) this._filled++;
        if (++this._sinceAnalysis >= this._analysisEvery && this._filled >= MIN_DATA_S * this.frameRate) {
            this._sinceAnalysis = 0;
            this._analyze();
        }
    }

    /**
     * Advance the clock to `now` (audio time). Returns how many beats were crossed
     * since the previous call (0 or 1 in normal operation).
     */
    tick(now) {
        if (this.nextBeat === null) this.nextBeat = now + this.period;
        if (now - this.nextBeat > 4 * this.period) {
            // Nobody ticked for a while (the tab was hidden). The analysis kept steering the grid, so jump
            // ahead in whole beats: the phase and the beat count stay true, and the missed beats are not replayed.
            const missed = Math.floor((now - this.nextBeat) / this.period);
            this.nextBeat += missed * this.period;
            this.count += missed;
        }
        let beats = 0;
        while (now >= this.nextBeat) {
            this.lastBeat = this.nextBeat;
            this.nextBeat += this.period;
            this.count++;
            beats++;
        }
        const p = (now - this.lastBeat) / this.period;
        this.phase = p < 0 ? 0 : p > 1 ? 1 : p;
        if (this.state === 'LOCK' && now - this._lastGood > 6) this.state = 'HOLD';
        return beats;
    }

    /** Force a beat to happen at `time` (used when a drop tells us exactly where "one" is). */
    alignTo(time) {
        if (this.nextBeat === null) return;
        const p = this.period;
        let e = (time - this.nextBeat) % p;
        if (e > p / 2) e -= p; else if (e < -p / 2) e += p;
        this.nextBeat += e;
        if (this.nextBeat - this.lastBeat < 0.5 * p) this.nextBeat += p;
    }

    // ------------------------------------------------------------------ analysis

    _linearize(src, count, dst) {
        let idx = (this._head - count + this.len) % this.len;
        for (let i = 0; i < count; i++) { dst[i] = src[idx]; idx = idx + 1 === this.len ? 0 : idx + 1; }
    }

    _analyze() {
        const fr = this.frameRate;
        const n = Math.min(this._filled, Math.round(TEMPO_WINDOW_S * fr));
        const x = this._x, acf = this._acf;
        this._linearize(this._odf, n, x);
        let mean = 0;
        for (let i = 0; i < n; i++) mean += x[i];
        mean /= n;
        let e0 = 0;
        const taper = TEMPO_TAPER_S * fr * 2;
        for (let i = 0; i < n; i++) {
            x[i] = (x[i] - mean) * Math.exp(-(n - 1 - i) / taper);
            e0 += x[i] * x[i];
        }
        e0 /= n;
        if (e0 < 1e-4) { this.confidence = 0; return; }           // silence / steady tone: nothing to measure

        const maxLag = Math.min(this._maxLag, (n >> 1) - 1);
        for (let lag = 0; lag <= maxLag + 1; lag++) {
            let s = 0;
            for (let i = lag; i < n; i++) s += x[i] * x[i - lag];
            acf[lag] = s / ((n - lag) * e0);
        }
        const at = (lag) => { const i = Math.floor(lag), f = lag - i; return acf[i] + (acf[i + 1] - acf[i]) * f; };
        const comb = (lag) => {
            let s = 0, w = 0;
            for (let h = 0; h < HARMONIC_WEIGHTS.length; h++) {
                if (HARMONIC_WEIGHTS[h] === 0) continue;
                const l = lag * (h + 1);
                if (l > maxLag) break;
                s += HARMONIC_WEIGHTS[h] * at(l); w += HARMONIC_WEIGHTS[h];
            }
            return w > 0 ? s / w : 0;
        };

        let best = null, near = null;
        const cur = this.bpm, tracking = this.state !== 'SEARCH';
        for (const g of this._grid) {
            const score = comb(g.lag);
            const weighted = score * g.prior;
            if (!best || weighted > best.weighted) best = { bpm: g.bpm, score, weighted };
            if (tracking && Math.abs(g.bpm / cur - 1) < 0.06 && (!near || weighted > near.weighted)) near = { bpm: g.bpm, score, weighted };
        }

        let chosen = best;
        if (tracking && near) {
            const stay = this._lastT - this._lockedAt < SETTLE_S ? 0.95 : 0.8;
            if (near.weighted >= stay * best.weighted || Math.abs(best.bpm / near.bpm - 1) < 0.06) {
                chosen = near; this._challenger = null;                      // nothing clearly better: stay
            } else if (best.score >= CONF_LOCK) {
                const c = this._challenger;
                if (c && Math.abs(c.bpm / best.bpm - 1) < 0.03) { c.votes++; c.bpm = best.bpm; }
                else this._challenger = { bpm: best.bpm, votes: 1 };
                if (this._challenger.votes >= SWITCH_AFTER) { this._challenger = null; this.state = 'SEARCH'; this._lockVotes = 1; }
                else chosen = near;                                          // keep the current tempo while the challenger proves itself
            } else chosen = near;
        }
        this.confidence = Math.max(0, chosen.score);

        const searching = this.state === 'SEARCH';
        if (searching) {
            if (chosen.score < CONF_LOCK) { this._lockVotes = 0; return; }
            if (++this._lockVotes < 2) return;                               // ask for two agreeing analyses before the first lock
        } else if (chosen.score < CONF_TRACK) return;                        // weak evidence (breakdown): free-wheel

        const fit = this._fitPhase((60 / chosen.bpm) * fr, searching);
        if (!fit) return;
        this._applyMeasurement(fit.period / fr, this._lastT - fit.offset / fr - ONSET_LATENCY_S, searching, fit.kick >= KICK_EVIDENCE);
    }

    /**
     * Time-domain comb: find the period (within +-1.2 % of `lag0`) and the phase whose
     * teeth collect the most onset energy. Returns { period (frames), offset (frames back from the newest sample) }.
     */
    _fitPhase(lag0, allowFallback) {
        const n = this._filled;
        let y = this._y;
        this._linearize(this._low, n, y);
        const tau = 8 * this.frameRate;
        const evalComb = (period, offset) => {
            let s = 0, w = 0;
            for (let pos = n - 1 - offset, j = 0; pos >= 1; pos -= period, j++) {
                const i = Math.floor(pos), f = pos - i;
                const g = Math.exp((-j * period) / tau);
                s += g * (y[i] + (y[i + 1 < n ? i + 1 : i] - y[i]) * f); w += g;
            }
            return w > 0 ? s / w : 0;
        };
        const search = () => {
            let bestS = -1, bestP = lag0, bestO = 0, sum = 0, cnt = 0;
            for (let k = -12; k <= 12; k++) {
                const period = lag0 * (1 + k * 0.001);
                for (let offset = 0; offset < period; offset += 0.5) {
                    const s = evalComb(period, offset);
                    if (k === 0) { sum += s; cnt++; }
                    if (s > bestS) { bestS = s; bestP = period; bestO = offset; }
                }
            }
            return { score: bestS, period: bestP, offset: bestO, peakiness: bestS / (sum / cnt + 1e-9) };
        };
        let fit = search();
        if (fit.peakiness >= 2 && fit.score >= 0.03) {
            const z = this._z;                          // how much of that is actual kick?
            this._linearize(this._kick, n, z);
            y = z;
            fit.kick = evalComb(fit.period, fit.offset);
            return fit;
        }
        // No periodic kick. While tracking we simply free-wheel (a breakdown with off-beat hats must not
        // drag the phase); before the first lock any pulse is better than none.
        if (!allowFallback) return null;
        this._linearize(this._odf, n, y);
        fit = search();
        fit.kick = 0;
        return fit.peakiness >= 1.3 ? fit : null;
    }

    _applyMeasurement(period, beatTime, adopt, hasKick) {
        this._lastGood = this._lastT;
        if (adopt || this.nextBeat === null) {
            this.period = period;
            const ref = this.nextBeat === null ? beatTime : this.nextBeat;
            let next = beatTime + Math.ceil((ref - beatTime) / period) * period;      // first beat of the new grid at/after the old "next"
            if (next - this.lastBeat < 0.5 * period) next += period;
            this.nextBeat = next;
            this.state = 'LOCK';
            this._lockedAt = this._lastT;
            this._badPhase = 0;
            return;
        }
        this.state = 'LOCK';
        this.period += 0.25 * (period - this.period);
        const p = this.period;
        let e = (beatTime - this.nextBeat) % p;
        if (e > p / 2) e -= p; else if (e < -p / 2) e += p;
        if (Math.abs(e) < 0.2 * p) {
            this.nextBeat += 0.3 * e;
            this._badPhase = 0;
        } else if (!hasKick) {
            this._badPhase = 0;                    // claps / hats alone never move the phase by a large step
        } else if (++this._badPhase >= 4) {        // the kick has disagreed for 2 s: believe it
            this.nextBeat += e;
            if (this.nextBeat - this.lastBeat < 0.5 * p) this.nextBeat += p;
            this._badPhase = 0;
        }
    }
}
