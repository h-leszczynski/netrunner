/**
 * StructureDetector — where are we in the track, and what does it feel like.
 *
 * Structure is read from the KICK, not from absolute loudness: in electronic music a
 * breakdown is the kick leaving, and the drop is the kick coming back with the full mix.
 * That works at any volume and lands the drop exactly on its first kick.
 *
 *   FLOW     groove with kick
 *   LOCKED   the same groove, steady for a long while (hypnotic stretch)
 *   BREAK    the kick is gone
 *   BUILDUP  still no kick, and the energy is rising
 *   DROP     the 8 beats after the kick comes back with the mix at full level
 *   IDLE     no signal
 *
 * Vibe is a slower label (mood). It only uses volume-independent cues: energy relative
 * to the set, brightness relative to the set, tempo and how busy the percussion is.
 *
 * Pure logic: no Web Audio, no DOM.
 */

export const STRUCTURE = Object.freeze({ IDLE: 'IDLE', FLOW: 'FLOW', LOCKED: 'LOCKED', BREAK: 'BREAK', BUILDUP: 'BUILDUP', DROP: 'DROP' });
export const VIBE = Object.freeze({ CHILL: 'CHILL', GROOVY: 'GROOVY', DARK: 'DARK', EUPHORIC: 'EUPHORIC', AGGRESSIVE: 'AGGRESSIVE', CHAOS: 'CHAOS' });

const HISTORY = 64;               // beats remembered
const MIN_BREAK_FOR_DROP = 8;     // a drop needs at least this many kick-less beats before it
const DROP_LENGTH = 8;            // beats the DROP label stays up
const DROP_SPACING = 16;          // minimum beats between two drops
const DROP_LEVEL_DB = -3;         // the mix must come back to within this of the reference...
const DROP_WINDOW_S = 0.15;       // ...this soon after the kick
const VIBE_VOTES = 8;             // beats a new vibe must hold before it is committed

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class StructureDetector {
    constructor() { this.reset(); }

    reset() {
        this.state = STRUCTURE.IDLE;
        this.since = 0;                 // beats spent in the current state
        this.breakBeats = 0;            // beats since the kick left (0 outside a break)
        this.vibe = VIBE.CHILL;
        this.intensity = 0;             // 0..1: tempo + percussion density
        this._vote = { candidate: VIBE.CHILL, count: 0 };

        this._kick = new Uint8Array(HISTORY);
        this._rel = new Float32Array(HISTORY).fill(-60);
        this._perc = new Float32Array(HISTORY);
        this._n = 0;                    // beats seen
        this._lastCounts = { kick: 0, clap: 0, hat: 0 };
        this._sinceKick = 99;           // beats since the last beat that had a kick
        this._gap = 1;                  // typical distance between kicks, in beats (1 = four on the floor)
        this._gapRun = 0;
        this._silent = 0;
        this._sinceDrop = 99;
        this._pendingDrop = -1;         // time until which a returning kick may still become a drop
        this._pendingKick = 0;
        this._frameLoudPrev = -120;
    }

    get inBreak() { return this.state === STRUCTURE.BREAK || this.state === STRUCTURE.BUILDUP; }

    /**
     * Call for every analysis frame. Returns `{ type: 'drop', time }` at the instant a drop is recognised
     * (time = when its first kick was detected), otherwise null.
     */
    frame(an, t) {
        if (this.inBreak && an.refMature && this.breakBeats >= MIN_BREAK_FOR_DROP && this._sinceDrop >= DROP_SPACING && an.hits.kick >= 0.5) {
            this._pendingDrop = t + DROP_WINDOW_S;
            this._pendingKick = t;
        }
        if (this._pendingDrop >= 0) {
            if (t > this._pendingDrop) this._pendingDrop = -1;
            else if (an.loud >= an.ref + DROP_LEVEL_DB) {
                this._pendingDrop = -1;
                this._enter(STRUCTURE.DROP);
                this._sinceDrop = 0;
                this.breakBeats = 0;
                return { type: 'drop', time: this._pendingKick };
            }
        }
        return null;
    }

    /**
     * Call once per beat of the clock.
     * @param {object} an        the SignalAnalyzer
     * @param {number} bpm       current tempo
     * @param {number} beatTime  audio time of this beat
     * @param {number} hitLatency how late kick hits are reported, in seconds
     * @returns {Array<object>} events: { type: 'break', startedBeatsAgo } and { type: 'structure' | 'vibe', from, to }
     */
    beat(an, bpm, beatTime, hitLatency = 0) {
        const events = [];
        const i = this._n % HISTORY;
        const hadKick = an.counts.kick > this._lastCounts.kick;
        const perc = (an.counts.clap - this._lastCounts.clap) + (an.counts.hat - this._lastCounts.hat);
        this._lastCounts.kick = an.counts.kick; this._lastCounts.clap = an.counts.clap; this._lastCounts.hat = an.counts.hat;
        this._kick[i] = hadKick ? 1 : 0;
        this._rel[i] = an.rel;
        this._perc[i] = perc;
        this._n++;
        this.since++;
        this._sinceDrop++;

        if (hadKick) {
            if (this._sinceKick < 16 && !this.inBreak) {            // learn the usual spacing of kicks (in beats)
                this._gap += (Math.max(1, this._sinceKick + 1) - this._gap) * 0.2;
            }
            this._sinceKick = 0;
        } else this._sinceKick++;

        const prev = this.state;
        const kick2 = this._count(this._kick, 2), kick8 = this._count(this._kick, 8);
        const breakAfter = Math.max(3, Math.round(2.5 * this._gap));

        if (!an.hasSignal) {
            if (++this._silent >= 4) this._enter(STRUCTURE.IDLE);
        } else {
            this._silent = 0;
            if (this.state === STRUCTURE.IDLE) {
                this._enter(kick8 >= 2 ? STRUCTURE.FLOW : STRUCTURE.BREAK);
                if (this.inBreak) this.breakBeats = 0;
            } else if (this.inBreak) {
                this.breakBeats++;
                if (kick2 === 2 || (this._gap > 1.5 && kick8 >= 3)) {            // the kick is back, quietly (no drop impact)
                    this._enter(STRUCTURE.FLOW);
                    this.breakBeats = 0;
                } else {
                    const rise = this._mean(this._rel, 4, 0) - this._mean(this._rel, 4, 4);
                    const roll = this._sum(this._perc, 4, 0), rollBefore = this._sum(this._perc, 4, 4);
                    const building = this.breakBeats >= 8 && (rise >= 1.5 || (roll >= 8 && roll > rollBefore * 1.3));
                    if (building) this._enter(STRUCTURE.BUILDUP);
                    else if (this.state === STRUCTURE.BUILDUP && rise < -2) this._enter(STRUCTURE.BREAK);
                }
            } else if (this._sinceKick >= breakAfter) {                           // the kick left: breakdown
                // The break began on the beat right after the last kick. Work that out from times: hits are
                // reported a little late, so counting beats alone would be off by one.
                const period = 60 / bpm;
                const sinceLastKick = Math.max(1, Math.round((beatTime - (an.lastKickTime - hitLatency)) / period));
                this._enter(STRUCTURE.BREAK);
                this.breakBeats = sinceLastKick;
                events.push({ type: 'break', startedBeatsAgo: sinceLastKick - 1 });
            } else if (this.state === STRUCTURE.DROP) {
                if (this.since >= DROP_LENGTH) this._enter(STRUCTURE.FLOW);
            } else {
                const steady = this._n >= 32 && this._spread(this._rel, 32) < 1.2 && this._count(this._kick, 32) >= 32 / Math.max(1, this._gap) * 0.8;
                if (this.state === STRUCTURE.FLOW && this.since >= 32 && steady) this._enter(STRUCTURE.LOCKED);
                else if (this.state === STRUCTURE.LOCKED && this._spread(this._rel, 16) > 2) this._enter(STRUCTURE.FLOW);
            }
        }
        if (this.state !== prev) events.push({ type: 'structure', from: prev, to: this.state });

        const vibeBefore = this.vibe;
        this._updateVibe(an, bpm);
        if (this.vibe !== vibeBefore) events.push({ type: 'vibe', from: vibeBefore, to: this.vibe });
        return events;
    }

    /** Commit a vibe right away (the autopilot does this on a drop). */
    forceVibe(vibe) {
        this.vibe = vibe;
        this._vote = { candidate: vibe, count: VIBE_VOTES * 2 };
    }

    // ------------------------------------------------------------------ internals

    _enter(state) {
        if (state === this.state) return;
        this.state = state;
        this.since = 0;
    }

    _updateVibe(an, bpm) {
        // Intensity: fast tempo and busy percussion (claps + hats per SECOND, so a half-time lock still counts).
        const perSecond = (this._sum(this._perc, 8, 0) / 8) * (bpm / 60);
        this.intensity = 0.6 * clamp01((bpm - 125) / 25) + 0.4 * clamp01((perSecond - 3.5) / 6);

        const e = an.energySlow, z = an.tiltZ;
        let candidate;
        if (!an.hasSignal || e < 0.4) candidate = VIBE.CHILL;
        else if (e > 0.9 && this.intensity >= 0.95) candidate = VIBE.CHAOS;
        else if (z > 0.7 && e > 0.6) candidate = VIBE.EUPHORIC;
        else if (z < -0.7 && e > 0.5) candidate = VIBE.DARK;
        else if (e > 0.7 && this.intensity >= 0.55) candidate = VIBE.AGGRESSIVE;
        else candidate = VIBE.GROOVY;

        // A vibe must hold for 8 beats in a row before it is committed, so it cannot flicker.
        if (candidate === this._vote.candidate) this._vote.count = Math.min(this._vote.count + 1, VIBE_VOTES * 2);
        else this._vote = { candidate, count: 1 };
        if (this._vote.count >= VIBE_VOTES) this.vibe = candidate;
    }

    _at(arr, back) { return arr[(((this._n - 1 - back) % HISTORY) + HISTORY) % HISTORY]; }
    _count(arr, n) { let c = 0; for (let k = 0; k < Math.min(n, this._n); k++) c += this._at(arr, k) ? 1 : 0; return c; }
    _sum(arr, n, skip) { let s = 0; for (let k = skip; k < Math.min(skip + n, this._n); k++) s += this._at(arr, k); return s; }
    _mean(arr, n, skip) { const m = Math.min(skip + n, this._n) - skip; return m > 0 ? this._sum(arr, n, skip) / m : 0; }
    _spread(arr, n) {
        const m = Math.min(n, this._n); if (m < 2) return 0;
        const mean = this._sum(arr, m, 0) / m; let v = 0;
        for (let k = 0; k < m; k++) { const d = this._at(arr, k) - mean; v += d * d; }
        return Math.sqrt(v / m);
    }
}
