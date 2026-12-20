/**
 * AudioBrain — wires the analysis chain together:
 *
 *   feature frames -> SignalAnalyzer (levels, onsets)
 *                  -> TempoTracker   (beat clock)
 *                  -> StructureDetector (break / buildup / drop, vibe)
 *                  -> KeyDetector
 *
 * and keeps the phrase counter: beats since the last point where the music itself
 * told us "this is the one" (a drop, or the start of a breakdown).
 *
 * The app (BeatEngine / Analyzer facades) and the test bench both drive this same class.
 * Pure logic: no Web Audio, no DOM.
 */
import { FRAME } from './featureExtractor.js';
import { SignalAnalyzer } from './signalAnalyzer.js';
import { TempoTracker } from './tempoTracker.js';
import { StructureDetector } from './structureDetector.js';
import { KeyDetector } from './keyDetector.js';

// A hit is reported this long after it really happened (analysis window + growth window).
export const HIT_LATENCY_S = 0.027;
const MAX_PENDING = 256;

export class AudioBrain {
    constructor(frameRate) {
        this.frameRate = frameRate;
        this.analyzer = new SignalAnalyzer(frameRate);
        this.tempo = new TempoTracker(frameRate);
        this.structure = new StructureDetector();
        this.key = new KeyDetector();
        this.phraseOrigin = 0;            // beat count that is "beat 0" of the current phrase
        this.phraseAnchored = false;      // true once the music (or the user) has told us where a phrase starts
        this._events = [];
    }

    reset() {
        this.analyzer.reset(); this.tempo.reset(); this.structure.reset(); this.key.reset();
        this.phraseOrigin = 0; this.phraseAnchored = false; this._events.length = 0;
    }

    get beatCount() { return this.tempo.count; }
    /** Beats since the last phrase start (0 on the downbeat of a phrase). */
    get phraseBeat() { return this.tempo.count - this.phraseOrigin; }

    /** Mark a beat as the start of a phrase. `beat` defaults to the most recent one. */
    anchorPhrase(beat = this.tempo.count) {
        this.phraseOrigin = beat;
        this.phraseAnchored = true;
    }

    /** Feed one feature frame (from the worklet, or from the bench). */
    pushFrame(f) {
        const t = f[FRAME.T], an = this.analyzer;
        an.push(f);
        this.tempo.push(t, f[FRAME.FLUX_LOW], f[FRAME.FLUX_MID], f[FRAME.FLUX_HIGH], f[FRAME.LOW]);
        this.key.push(f, an.energySlow);
        if (this._events.length > MAX_PENDING) this._events.splice(0, this._events.length - MAX_PENDING);   // nobody is ticking (tab hidden): keep only the latest
        if (an.hits.kick) this._events.push({ type: 'kick', strength: an.hits.kick, time: t });
        if (an.hits.clap) this._events.push({ type: 'clap', strength: an.hits.clap, time: t });
        if (an.hits.hat) this._events.push({ type: 'hat', strength: an.hits.hat, time: t });

        const drop = this.structure.frame(an, t);
        if (drop) {
            // The first kick of a drop IS a beat, and the first beat of a phrase: pull the clock onto it.
            const kickTime = drop.time - HIT_LATENCY_S;
            this.tempo.alignTo(kickTime);
            const emitted = Math.abs(this.tempo.lastBeat - kickTime) < 0.25 * this.tempo.period;
            this.anchorPhrase(emitted ? this.tempo.count : this.tempo.count + 1);
            this._events.push({ type: 'drop', time: kickTime });
        }
    }

    /**
     * Advance the beat clock to `now` (audio time) and return everything that happened since the
     * previous call: kick / clap / hat hits, beats, drops, structure and vibe changes.
     */
    tick(now) {
        const beats = this.tempo.tick(now);
        for (let b = 0; b < beats; b++) {
            this._events.push({ type: 'beat', count: this.tempo.count, phraseBeat: this.phraseBeat, time: this.tempo.lastBeat });
            for (const ev of this.structure.beat(this.analyzer, this.tempo.bpm, this.tempo.lastBeat, HIT_LATENCY_S)) {
                if (ev.type === 'break') this.anchorPhrase(this.tempo.count - ev.startedBeatsAgo);   // a breakdown starts on a phrase boundary
                this._events.push(ev);
            }
        }
        if (!this._events.length) return EMPTY;
        const out = this._events;
        this._events = [];
        return out;
    }
}

const EMPTY = Object.freeze([]);
