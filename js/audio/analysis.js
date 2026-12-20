/**
 * Analysis — the app-facing side of the audio analysis.
 *
 * Feature frames arrive from the worklet at their own pace and go straight into the
 * AudioBrain, so the analysis keeps up even while the tab is hidden and nothing is being
 * drawn. Once per simulation step `update()` advances the beat clock and publishes the
 * result in State. The events of that step (beats, hits, drops, structure and vibe
 * changes) are returned so the autopilot can react to them.
 */
import { State } from '../state.js';
import { AudioBrain } from './dsp/audioBrain.js';
import { FeatureExtractor } from './dsp/featureExtractor.js';

const NO_EVENTS = Object.freeze([]);
const PULSE_SHARPNESS = 8;      // pulse = exp(-phase * 8): 1 on the beat, ~0.02 half a beat later

export const Analysis = {
    brain: null,

    /** (Re)create the analysis chain for a given sample rate. Called when capture starts. */
    configure(sampleRate) {
        const frameRate = sampleRate / FeatureExtractor.hopFor(sampleRate);
        if (!this.brain || this.brain.frameRate !== frameRate) this.brain = new AudioBrain(frameRate);
        else this.brain.reset();
    },

    /** Called by AudioInput for every feature frame. */
    ingest(frame) {
        if (this.brain && State.liveMode) this.brain.pushFrame(frame);
    },

    /**
     * Advance to `now` (audio clock, seconds) and publish State.
     * @returns {ReadonlyArray<object>} events of this step
     */
    update(now) {
        const beat = State.beat;
        beat.isBeat = false;
        State.hits.kick = State.hits.clap = State.hits.hat = 0;
        if (!this.brain || !State.liveMode) {
            this._idle();
            return NO_EVENTS;
        }
        const brain = this.brain;
        const events = brain.tick(now);
        for (let i = 0; i < events.length; i++) {
            const ev = events[i];
            if (ev.type === 'beat') beat.isBeat = true;
            else if (ev.type === 'kick' || ev.type === 'clap' || ev.type === 'hat') {
                if (ev.strength > State.hits[ev.type]) State.hits[ev.type] = ev.strength;
            }
        }

        const an = brain.analyzer, tempo = brain.tempo, structure = brain.structure, key = brain.key;
        State.hasSignal = an.hasSignal;
        State.energy = an.energy;
        State.energySlow = an.energySlow;
        State.levels.bass = an.levels.bass; State.levels.mid = an.levels.mid; State.levels.treble = an.levels.treble;
        State.onsets.kick = an.onsets.kick; State.onsets.clap = an.onsets.clap; State.onsets.hat = an.onsets.hat;
        State.tiltZ = an.tiltZ;

        beat.phase = tempo.phase;
        beat.pulse = Math.exp(-tempo.phase * PULSE_SHARPNESS);
        beat.bpm = tempo.bpm;
        beat.locked = tempo.locked;
        beat.confidence = tempo.confidence;
        beat.count = tempo.count;
        beat.phraseBeat = brain.phraseBeat;

        State.currentStructure = structure.state;
        State.currentVibe = structure.vibe;
        State.breakBeats = structure.breakBeats;
        State.musicParams.key = key.key;
        State.musicParams.scale = key.scale;
        State.musicParams.fifths = key.fifths;
        State.musicParams.keyConfidence = key.confidence;
        return events;
    },

    /** The operator says: the beat that just played was the first of a phrase. */
    markDownbeat() {
        if (!this.brain) return;
        const tempo = this.brain.tempo;
        this.brain.anchorPhrase(tempo.phase > 0.5 ? tempo.count + 1 : tempo.count);   // nearest beat
    },

    /** Commit a vibe immediately, bypassing the 8-beat vote (used at a drop). */
    forceVibe(vibe) {
        if (this.brain) this.brain.structure.forceVibe(vibe);
        State.currentVibe = vibe;
    },

    _idle() {
        State.hasSignal = false;
        State.energy = State.energySlow = 0;
        State.levels.bass = State.levels.mid = State.levels.treble = 0;
        State.onsets.kick = State.onsets.clap = State.onsets.hat = 0;
        State.tiltZ = 0;
        State.beat.phase = 0; State.beat.pulse = 0; State.beat.locked = false; State.beat.confidence = 0;
        State.currentStructure = 'IDLE';
        State.breakBeats = 0;
    }
};

