/**
 * AutoPilot — chooses and mixes the effect layers, the way a VJ would.
 *
 * Vocabulary:
 *   deck   the effects the current stretch of music may use (reshuffled every 32 beats)
 *   scene  the few effects of the deck that are actually on (changed on phrase boundaries)
 *   fader  every layer has a target, a current value and a speed; `current` chases `target`
 *
 * It only reads State (written by the Analysis) and reacts to the events of each step.
 */
import { State, FX_KEYS, fxInGroup, STEPS_PER_SECOND } from '../state.js';
import { Analysis } from '../audio/analysis.js';

const RHYTHM = fxInGroup('rhythm');
const TRANSITION = fxInGroup('transition');
const FILLER = fxInGroup('filler');
const FILTER = fxInGroup('filter');
/** Layers with a rule of their own: a scene change leaves them alone. */
export const SELF_DRIVEN = ['glow', 'prism'];
/** The filters a short accent may fire. */
const ACCENT_FILTERS = ['warp', 'zap'];

/** Pairs that must not run together. (Exported, with the other rules below, for tools/bench/test-autopilot.mjs.) */
export const BLACKLIST = [
    ['scan', 'sonar'], ['scan', 'runners'], ['scan', 'glitch'],
    ['rain', 'sonar'],
    ['sonar', 'runners'], ['sonar', 'shred'],
    ['bloom', 'embers'],     // both diffuse glow: brightness without contrast
    ['prism', 'warp'],       // double distortion: no visual anchor
    ['traffic', 'runners'],  // competing linear motion
    ['glitch', 'inverse']    // both corrupt the grid: noise without narrative
];
export const HEAVY = ['shred', 'noise', 'embers'];      // at most one of these per deck
const FALLBACK_DECK = ['rain', 'bloom', 'sonar'];
/** Colour family each effect mostly paints in; shred is only allowed next to at most two of them. */
const COLOR_FAMILY = { traffic: 'red', embers: 'red', crosshair: 'red', rain: 'blue', scan: 'blue', sonar: 'blue', bloom: 'blue', inverse: 'blue', noise: 'white' };

const RHYTHM_BY_VIBE = {
    CHILL: ['rain', 'scan'],
    AGGRESSIVE: ['glitch', 'scan', 'traffic', 'inverse'],
    CHAOS: ['glitch', 'scan', 'traffic', 'inverse'],
    DARK: ['scan', 'glitch', 'inverse', 'traffic'],
    GROOVY: ['traffic', 'inverse', 'scan', 'rain'],
    EUPHORIC: ['traffic', 'inverse', 'scan', 'rain']
};
const FILLERS_BY_VIBE = {
    CHILL: ['embers', 'noise', 'bloom', 'sonar'],
    CHAOS: ['noise', 'runners'],
    DARK: ['noise', 'sonar', 'runners'],      // sonar breathes with the beat: good on heavy kick tracks
    GROOVY: ['runners', 'bloom', 'sonar'],
    EUPHORIC: ['runners', 'bloom', 'sonar'],
    AGGRESSIVE: ['runners', 'bloom', 'sonar']
};
/** How long a scene is held, in beats (slow moods hold their look longer). */
const HOLD_BY_VIBE = { CHAOS: 32, AGGRESSIVE: 32, GROOVY: 64, EUPHORIC: 64, CHILL: 96, DARK: 96 };

const DECK_BEATS = 32;            // the deck is reshuffled this often
export const SCENE_GRID = 8;      // scenes change on multiples of this many beats of the phrase
const WARMUP_BEATS = 128;         // early in a set, never change faster than every 64 beats
export const DROP_COOLDOWN = 64;  // beats before another drop may trigger the full impact
const ACCENT_BEATS = 1;           // a reactive accent stays on for this long...
const ACCENT_REST_BEATS = 3;      // ...and the next one waits at least this long (longer when the pace is slow)
const ACCENT_CHANCE = 0.5;        // chance of an accent on a beat of a loud passage (0.7 when aggressive)
const STANDBY_SWAP_S = 8;

// Warm-up: the start of the night, chosen by the operator (never by the autopilot). Few effects, gentle ones,
// slower and a little dimmer; no impact at a drop, no heavy or corrupting effects.
export const WARMUP_ALLOWED = ['rain', 'scan', 'traffic', 'embers', 'bloom', 'sonar', 'runners', 'warp'];
const WARMUP_RHYTHM = ['rain', 'scan', 'traffic'];
const WARMUP_LIMIT = 2;           // effects in a scene (filters aside)
const WARMUP_HOLD = 96;           // beats a scene is held, at least
const WARMUP_COMPLEXITY = 0.3;    // automatic complexity stays under this (no hi-hat sparks)
const WARMUP_PACE = 0.75;         // the moving effects run at most at this pace
const WARMUP_GLOW = 0.5;          // the glow goes at most this high
const WARMUP_MASTER = 0.8;        // brightness of the whole picture

// Pads played live (held by hand). They come in within a fraction of a beat and go out as the autopilot
// takes them out.
export const PAD_KEYS = ['warp', 'prism', 'zap', 'glow', 'noise', 'embers', 'runners', 'bloom', 'sonar'];
const PAD_IN_BEATS = { filter: 0.25, filler: 0.5 };
const GLOW_PAD_OUT = 0.03;        // the glow's own fade-out (GLOW_OUT) takes ~15 s: too long after a pad, ~3 s here

// The pace: how busy the drums are, beat for beat. A half-time section, a slow track the clock reads at
// double tempo, a sparse groove or a breakdown have fewer hits per beat than a four-on-the-floor groove,
// and the effects slow down with them.
const PACE_BEATS = 8;             // hits are counted over this many beats
const PACE_SPARSE = 0.35;         // kicks per beat (a clap counts half) at or below which the pace is slowest...
const PACE_FULL = 0.95;           // ...and at or above which it is full
const PACE_MIN = 0.5;
const PACE_QUIET = 0.3;           // under this slow energy the pace is the slowest, whatever the drums do

// The glow: light bleeding around the cells, for the moments when the music opens up.
const GLOW_BY_VIBE = { EUPHORIC: 1, GROOVY: 0.7 };   // how much, when the music is up (energy over GLOW_ENERGY)
const GLOW_ENERGY = { EUPHORIC: 0.5, GROOVY: 0.65 };
const GLOW_AFTER_DROP = 16;       // beats of full glow after a drop
const GLOW_BUILDUP_BEATS = 16;    // a build-up brings the glow up over this many beats...
const GLOW_BUILDUP_MAX = 0.8;     // ...to this much
const GLOW_IN = 0.012, GLOW_OUT = 0.006, GLOW_DROP_IN = 0.08;   // fader speeds: it comes and goes slowly

// The prism: a short sparkle on the bright, high moments of the music.
const PRISM_BEATS = 2;            // it shines for this long...
const PRISM_REST_BEATS = 8;       // ...and the next one waits at least this long (4 in the last part of a build-up)
const PRISM_IN = 0.25, PRISM_OUT = 0.06;
const CRASH_LEVEL = 0.75;         // treble this high...
const CRASH_JUMP = 0.3;           // ...and this far above its recent average: a cymbal crash, a riser's peak
const BRIGHT_TILT = 1.2;          // the sound this much brighter than usual for the set (tiltZ)
const HAT_BURST = 3;              // hi-hats in one beat: a roll
// Over SCAN's trail the prism's band draws falling diagonal lines: a look to keep, but not every time.
const PRISM_SCAN_CHANCE = 0.35;   // with SCAN lit, a sparkle only goes ahead this often...
const PRISM_SCAN_RETRY = 4;       // ...if not, the prism waits this many beats before trying again...
const PRISM_SCAN_REST = 16;       // ...and after one it rests this long (build-up included)

function shuffle(list) {
    for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = list[i]; list[i] = list[j]; list[j] = t;
    }
    return list;
}
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const isBreak = (structure) => structure === 'BREAK' || structure === 'BUILDUP';

export const AutoPilot = {
    setAge: 0,                 // beats since the autopilot was switched on
    beatsSinceChange: 0,
    pendingSceneChange: false,
    dropCooldown: 0,
    _nextShuffle: 0,
    scene: [],                 // effects the current scene switched on (a subset of the deck)
    _glowUntil: -1,            // beat count until which a drop keeps the glow full
    _buildupFrom: -1,          // beat count when the current build-up began
    _prismOff: 0,              // State.time when the current sparkle ends (0: none)
    _prismReady: 0,
    _trebleAverage: 0,
    _hats: 0,                  // hi-hats heard since the last beat
    _accent: null,             // effect currently fired as a short accent
    _accentOff: 0,
    _accentReady: 0,
    _released: {},             // pads let go whose layer is still on its way back
    _hits: 0,                  // kicks (and half the claps) since the last beat
    _hitLog: new Float32Array(PACE_BEATS),
    _hitIndex: 0,
    _beatPeak: 0,
    _peakAverage: 0.8,         // how high the energy normally peaks within a beat

    /** Called when the autopilot is switched on: start with a scene instead of an empty screen. */
    start() {
        this.setAge = 0;
        this.dropCooldown = 0;
        this._glowUntil = this._buildupFrom = -1;
        this._prismOff = this._prismReady = 0;
        this.shuffleDeck();
        this.applyScene();
    },

    /**
     * Run once per simulation step.
     * @param {ReadonlyArray<object>} events  what the Analysis saw in this step
     */
    update(events) {
        let onBeat = false;
        for (let i = 0; i < events.length; i++) {
            const ev = events[i];
            if (ev.type === 'beat') { onBeat = true; if (State.autoMode) this._onBeat(ev); }
            else if (ev.type === 'drop') { if (State.autoMode) this._onDrop(); }
            else if (ev.type === 'structure') { if (State.autoMode) this._onStructure(ev); }
        }
        this._pace(onBeat);
        State.master += ((State.warmup ? WARMUP_MASTER : 1) - State.master) * 0.01;
        this._standby();
        this._basePresence();
        this._accents(onBeat);
        this._prism(onBeat);
        if (onBeat) this._glow();
        this._faders();
    },

    /** Warm-up on or off (the operator's choice). The autopilot moves to a scene that fits, with its usual fades. */
    setWarmup(on) {
        State.warmup = on;
        if (State.autoMode) {
            this.shuffleDeck();
            this.applyScene();
        }
    },

    // ------------------------------------------------------------------ deck

    shuffleDeck() {
        const vibe = State.currentVibe, structure = State.currentStructure, complexity = State.autoComplexity;
        this._nextShuffle = DECK_BEATS;
        let deck = [];

        // 1. Rhythm (motion): two, by vibe
        deck.push(...shuffle([...(RHYTHM_BY_VIBE[vibe] || RHYTHM_BY_VIBE.GROOVY)]).slice(0, 2));

        // 2. Transition: only now and then
        if (Math.random() < 0.3) deck.push('shred');

        // 3. Fillers (scene): one to three, by complexity. The heavy ones are skipped half of the time.
        const fillers = shuffle([...(FILLERS_BY_VIBE[vibe] || FILLERS_BY_VIBE.GROOVY)]);
        const fillerCount = 1 + Math.floor(complexity * 2);
        for (let i = 0; i < fillerCount && i < fillers.length; i++) {
            const fx = fillers[i];
            if ((fx === 'noise' || fx === 'embers') && Math.random() < 0.5) continue;
            if (!deck.includes(fx)) deck.push(fx);
        }

        // 4. A sustained filter, one deck in four
        if (Math.random() < 0.25) deck.push('warp');

        // Density: at most one heavy effect (a transition wins over a filler)
        const heavy = deck.filter((fx) => HEAVY.includes(fx));
        if (heavy.length > 1) {
            const keep = heavy.find((fx) => TRANSITION.includes(fx)) || heavy[0];
            deck = deck.filter((fx) => !HEAVY.includes(fx) || fx === keep);
        }

        if (isBreak(structure)) {
            // Breakdown: minimal, and it grows as the break develops so the drop has something to burst from.
            const building = structure === 'BUILDUP';
            const allowed = [...FILLER, 'rain', 'scan'];
            const max = State.breakBeats >= 32 || building ? 3 : 2;
            deck = deck.filter((fx) => allowed.includes(fx)).slice(0, max);
            if (deck.length < 1) deck.push('rain');
            if (deck.length < 2 && !deck.includes('noise')) deck.push('noise');
            if ((State.breakBeats >= 48 || building) && !deck.includes('sonar') && deck.length < max) deck.push('sonar');   // tension before the drop
        } else if (structure === 'LOCKED') {
            // Hypnotic stretch: one rhythm, one filler, keep the filters
            const rhythm = deck.find((fx) => RHYTHM.includes(fx));
            const filler = deck.find((fx) => FILLER.includes(fx));
            deck = [rhythm, filler, ...deck.filter((fx) => FILTER.includes(fx))].filter(Boolean);
        } else if (structure === 'FLOW') {
            // Organic variation: sometimes drop the transition, sometimes thin out
            const t = deck.findIndex((fx) => TRANSITION.includes(fx));
            if (t > -1 && Math.random() < 0.2) deck.splice(t, 1);
            if (deck.filter((fx) => !FILTER.includes(fx)).length > 3 && Math.random() < 0.2) deck.pop();
        }

        // Shred paints in its own colour: keep it out when the deck already spans three colour families
        if (deck.includes('shred')) {
            const families = new Set(deck.filter((fx) => fx !== 'shred' && COLOR_FAMILY[fx]).map((fx) => COLOR_FAMILY[fx]));
            if (families.size > 2) deck.splice(deck.indexOf('shred'), 1);
        }

        const warmup = State.warmup;
        if (warmup) deck = deck.filter((fx) => WARMUP_ALLOWED.includes(fx));

        // Safety net: outside a break there is always a rhythm, and never fewer than two effects
        if (!isBreak(structure) && !deck.some((fx) => RHYTHM.includes(fx))) deck.push(pick(warmup ? WARMUP_RHYTHM : RHYTHM_BY_VIBE[vibe] || RHYTHM_BY_VIBE.GROOVY));
        if (deck.length < 2) {
            const extra = (warmup ? ['bloom', 'rain'] : ['noise', 'rain']).find((fx) => !deck.includes(fx));
            if (extra) deck.push(extra);
        }
        State.autoDeck = deck;
    },

    isCompatible(candidate, active) {
        return !active.some((fx) => BLACKLIST.some(([a, b]) => (a === candidate && b === fx) || (a === fx && b === candidate)));
    },

    // ------------------------------------------------------------------ scene

    applyScene() {
        // HOLD: the scene on screen stays. The deck keeps being chosen; the change waits for the next phrase
        // boundary after the release.
        if (State.hold) { this.pendingSceneChange = true; return; }
        const deck = State.autoDeck.length ? State.autoDeck : FALLBACK_DECK;
        // How many non-filter effects may run at once
        const limit = State.warmup ? WARMUP_LIMIT : State.autoComplexity < 0.35 ? 2 : State.autoComplexity < 0.75 ? 3 : 4;
        const active = [];
        let count = 0;
        for (const fx of shuffle([...deck])) {
            const filter = FILTER.includes(fx);
            if (!filter && count >= limit) continue;
            if (!this.isCompatible(fx, active)) continue;
            active.push(fx);
            if (!filter) count++;
        }
        for (const key of FX_KEYS) if (!SELF_DRIVEN.includes(key)) this._setTarget(key, active.includes(key) ? 1 : 0);
        this.scene = active;
        this.beatsSinceChange = 0;
        this.pendingSceneChange = false;
    },

    _setTarget(key, target) {
        if (State.layerTargets[key] === target) return;
        State.layerTargets[key] = target;
        // Fade in gently (filters snap in), fade out slowly
        State.layerSpeeds[key] = target > 0 ? (FILTER.includes(key) ? 0.5 : 0.05) : 0.02;
    },

    // ------------------------------------------------------------------ events

    _onBeat(ev) {
        this.setAge++;
        this.beatsSinceChange++;
        if (this.dropCooldown > 0) this.dropCooldown--;
        if (--this._nextShuffle <= 0) this.shuffleDeck();
        this._updateSpeed();
        this._driftComplexity();

        // A long breakdown evolves once it outlasts 32, and then 48, beats. (One beat past the mark: if the
        // drop lands exactly on it, the drop wins and this never runs.)
        if (isBreak(State.currentStructure) && (State.breakBeats === 33 || State.breakBeats === 49)) {
            this.shuffleDeck();
            this.applyScene();
            return;
        }

        let hold = HOLD_BY_VIBE[State.currentVibe] || 64;
        if (State.autoComplexity > 0.7) hold = Math.floor(hold * 0.75);
        if (this.setAge < WARMUP_BEATS) hold = Math.max(hold, 64);
        if (State.warmup) hold = Math.max(Math.floor(hold * 1.5), WARMUP_HOLD);
        if (this.beatsSinceChange >= hold) this.pendingSceneChange = true;
        // Phrase aware: wait for the next boundary of the phrase the music is actually in
        if (this.pendingSceneChange && ev.phraseBeat % SCENE_GRID === 0) this.applyScene();
    },

    /** The kick came back with the full mix: the one moment that deserves an impact. */
    _onDrop() {
        if (this.dropCooldown > 0) return;
        this.dropCooldown = DROP_COOLDOWN;
        if (State.warmup) {                                   // warm-up: a new scene, and nothing more
            this.shuffleDeck();
            this.applyScene();
            return;
        }
        Analysis.forceVibe('AGGRESSIVE');
        this.shuffleDeck();
        this.applyScene();
        // Instant accents on top of the new scene. They are set on `current`, so they fade out by themselves.
        State.impact = 1;
        this._glowUntil = State.beat.count + GLOW_AFTER_DROP;
        for (const key of ['zap', 'warp']) {
            if (State.layerOverrides[key] === -1) continue;
            State.layerCurrent[key] = Math.max(State.layerCurrent[key], 0.8);
            if (State.layerTargets[key] === 0) State.layerSpeeds[key] = 0.05;
        }
    },

    _onStructure(ev) {
        if (ev.to === 'BUILDUP') this._buildupFrom = State.beat.count;
        const intoBreak = ev.to === 'BREAK' && ev.from !== 'BUILDUP' && ev.from !== 'IDLE';
        const building = ev.to === 'BUILDUP';
        const kickBack = ev.to === 'FLOW' && isBreak(ev.from);
        // The kick left: clean up at once. The energy starts rising: load the scene for the drop.
        // The kick returned quietly: new scene, no impact.
        if (intoBreak || building || kickBack) {
            this.shuffleDeck();
            this.applyScene();
        }
    },

    /**
     * How busy the drums are: kicks per beat over the last 8 beats (a clap counts half), from 0.5 when they
     * are sparse or gone to 1 with a kick on every beat. The renderer runs the moving effects at this pace,
     * and the accents come less often. Off the air (no live sound) it is 1.
     */
    _pace(onBeat) {
        if (State.hits.kick > 0) this._hits += 1;
        if (State.hits.clap > 0) this._hits += 0.5;
        if (!onBeat) return;
        this._hitLog[this._hitIndex] = Math.min(2, this._hits);
        this._hitIndex = (this._hitIndex + 1) % PACE_BEATS;
        this._hits = 0;
        if (!State.liveMode) { State.pace = 1; return; }
        let density = 0;
        for (let i = 0; i < PACE_BEATS; i++) density += this._hitLog[i];
        density /= PACE_BEATS;
        let target = PACE_MIN + (1 - PACE_MIN) * Math.min(1, Math.max(0, (density - PACE_SPARSE) / (PACE_FULL - PACE_SPARSE)));
        if (State.energySlow < PACE_QUIET) target = PACE_MIN;
        if (State.warmup) target = Math.min(target, WARMUP_PACE);
        State.pace += (target - State.pace) * 0.15;
    },

    /** Motion speed follows the tempo, the mood and how much is going on. */
    _updateSpeed() {
        const bpm = State.beat.bpm;
        let target = bpm / 120;
        if (bpm < 90) target *= 0.8;
        if (bpm < 70) target *= 0.7;
        if (State.currentVibe === 'CHILL') target *= 0.8;
        else if (State.currentVibe === 'AGGRESSIVE') target *= 1.1;
        if (State.energySlow < 0.1) target = 0.1;
        else if (State.energySlow < 0.3) target *= 0.5;
        State.globalSpeed += (target - State.globalSpeed) * 0.05;
    },

    /** With automatic complexity on, it drifts slowly between sparse and dense. */
    _driftComplexity() {
        if (!State.autoComplexityMode) return;
        let target = 0.2 + 0.7 * ((Math.sin(State.time * 0.2) + 1) / 2);
        if (State.energySlow > 0.8) target += 0.1;
        if (State.warmup) target = Math.min(target, WARMUP_COMPLEXITY);
        State.autoComplexity += (Math.min(1, target) - State.autoComplexity) * 0.1;
    },

    // ------------------------------------------------------------------ per step

    /** Idle screen: nothing live, autopilot off, nothing forced by hand. */
    _standby() {
        State.standby = !State.liveMode && !State.autoMode && FX_KEYS.every((key) => State.layerOverrides[key] === 0);
        if (!State.standby) return;
        const swap = Math.floor(State.time / STANDBY_SWAP_S) % 2 === 0;
        for (const key of FX_KEYS) {
            const on = key === 'scan' || key === (swap ? 'rain' : 'traffic');
            if (State.layerTargets[key] !== (on ? 1 : 0)) {
                State.layerTargets[key] = on ? 1 : 0;
                State.layerSpeeds[key] = 0.05;
            }
        }
    },

    /** Kick, clap and hi-hat drive their layers directly, hit by hit. */
    _basePresence() {
        if (!State.autoMode) return;
        const o = State.onsets;
        State.layerTargets.shockwave = o.kick > 0.2 ? o.kick : 0;
        State.layerTargets.crosshair = o.clap > 0.25 ? o.clap : 0;
        State.layerTargets.sparks = State.autoComplexity > 0.3 && o.hat > 0.15 ? o.hat : 0;
        State.layerSpeeds.shockwave = 0.9; State.layerSpeeds.crosshair = 0.6; State.layerSpeeds.sparks = 0.4;
    },

    /**
     * Short accents with the filters (warp, zap): on a real accent of the music (louder than a
     * normal beat peaks), on a burst of hi-hats, and now and then on a beat of a loud passage.
     */
    _accents(onBeat) {
        const t = State.time;
        if (State.energy > this._beatPeak) this._beatPeak = State.energy;
        const typical = this._peakAverage;
        if (onBeat) {
            this._peakAverage += (this._beatPeak - this._peakAverage) * 0.2;
            this._beatPeak = 0;
        }
        if (this._accent && t >= this._accentOff) {
            // A flash: out as fast as it came in, unless the scene itself uses that effect. (The deck is not
            // the test: it holds more effects than the scene, and it is reshuffled between scene changes.)
            if (!this.scene.includes(this._accent)) {
                State.layerTargets[this._accent] = 0;
                State.layerSpeeds[this._accent] = 0.3;
            }
            this._accent = null;
        }
        if (!State.autoMode || t < this._accentReady) return;

        const hot = State.currentVibe === 'AGGRESSIVE' || State.currentVibe === 'CHAOS';
        const accent = State.energy > 0.5 && State.energy > typical + 0.08;
        const electric = State.onsets.hat > 0.9;
        let fire;
        if (accent || electric) fire = Math.random() < 0.65;
        else fire = onBeat && State.energySlow > 0.7 && Math.random() < (hot ? 0.7 : ACCENT_CHANCE) * State.pace;
        if (!fire) return;

        const candidates = State.warmup ? ['warp'] : [...ACCENT_FILTERS];       // warm-up: only the gentle one
        if (electric && !State.warmup) candidates.push('zap', 'zap', 'zap');
        if (hot && !State.warmup) {
            candidates.push('glitch');
            const families = new Set(FX_KEYS.filter((fx) => State.layerCurrent[fx] > 0.1 && COLOR_FAMILY[fx]).map((fx) => COLOR_FAMILY[fx]));
            if (families.size <= 2) candidates.push('shred');
        }
        const winner = pick(candidates);
        if (State.layerOverrides[winner] === -1) return;
        if (winner === 'warp' && State.layerCurrent.prism > 0.1) return;          // blacklisted together
        State.layerTargets[winner] = 1;
        State.layerSpeeds[winner] = 0.3;
        const beat = 60 / State.beat.bpm;
        this._accent = winner;
        this._accentOff = t + ACCENT_BEATS * beat;
        this._accentReady = t + (ACCENT_REST_BEATS / State.pace) * beat;
    },

    /**
     * The glow follows how open the music is: up in euphoric and groovy stretches with the energy up, rising
     * through a build-up, full for a while after a drop; out in breakdowns and in dark stretches.
     */
    _glow() {
        if (!State.autoMode) return;
        const beat = State.beat.count, structure = State.currentStructure, vibe = State.currentVibe;
        let target = 0;
        if (beat < this._glowUntil) target = 1;
        else if (structure === 'BUILDUP') target = GLOW_BUILDUP_MAX * Math.min(1, (beat - this._buildupFrom) / GLOW_BUILDUP_BEATS);
        else if (structure !== 'BREAK' && GLOW_BY_VIBE[vibe] && State.energySlow > GLOW_ENERGY[vibe]) target = GLOW_BY_VIBE[vibe];
        if (State.warmup) target = Math.min(target, WARMUP_GLOW);
        const now = State.layerTargets.glow;
        if (Math.abs(target - now) < 0.02) return;
        State.layerTargets.glow = target;
        State.layerSpeeds.glow = beat < this._glowUntil ? GLOW_DROP_IN : target > now ? GLOW_IN : GLOW_OUT;
    },

    /**
     * The prism sparkles on what is bright and high in the music: a cymbal crash or the peak of a riser (the
     * treble jumps), a roll of hi-hats, a stretch much brighter than usual, and the last part of a build-up.
     */
    _prism(onBeat) {
        const t = State.time, treble = State.levels.treble;
        const jump = treble > CRASH_LEVEL && treble > this._trebleAverage + CRASH_JUMP;
        this._trebleAverage += (treble - this._trebleAverage) * 0.02;
        if (State.hits.hat > 0) this._hats++;
        const hats = this._hats;
        if (onBeat) this._hats = 0;

        if (this._prismOff && t >= this._prismOff) {
            this._prismOff = 0;
            State.layerTargets.prism = 0;
            State.layerSpeeds.prism = PRISM_OUT;
        }
        if (!State.autoMode || this._prismOff || t < this._prismReady || State.layerOverrides.prism === -1) return;
        if (State.layerTargets.warp > 0 || State.layerCurrent.warp > 0.1) return;       // blacklisted together

        const lateBuildup = State.currentStructure === 'BUILDUP' && State.beat.count - this._buildupFrom >= 8;
        let fire = jump;
        if (!fire && onBeat) {
            if (lateBuildup) fire = true;
            else if (hats >= HAT_BURST) fire = Math.random() < 0.4;
            else if (State.tiltZ > BRIGHT_TILT && State.energySlow > 0.5) fire = Math.random() < 0.3;
        }
        if (!fire) return;
        const beat = 60 / State.beat.bpm;
        const overScan = State.layerCurrent.scan > 0.1;
        if (overScan && Math.random() >= PRISM_SCAN_CHANCE) { this._prismReady = t + PRISM_SCAN_RETRY * beat; return; }
        State.layerTargets.prism = 1;
        State.layerSpeeds.prism = PRISM_IN;
        this._prismOff = t + PRISM_BEATS * beat;
        this._prismReady = t + (overScan ? PRISM_SCAN_REST : lateBuildup ? 4 : PRISM_REST_BEATS) * beat;
    },

    /** How fast a pad's layer comes in: to 95% within a fraction of a beat. */
    _padIn(key) {
        const beats = FILTER.includes(key) ? PAD_IN_BEATS.filter : PAD_IN_BEATS.filler;
        const steps = Math.max(1, beats * (60 / State.beat.bpm) * STEPS_PER_SECOND);
        return 1 - Math.pow(0.05, 1 / steps);
    },

    /** How fast a pad's layer goes out once released: the autopilot's own speed for that layer. */
    _padOut(key) {
        if (key === 'glow') return GLOW_PAD_OUT;
        if (key === 'prism') return PRISM_OUT;
        if (FILTER.includes(key)) return 0.3;                 // as an accent ends
        return 0.02;                                          // as a scene lets a layer go
    },

    _faders() {
        const manual = !State.autoMode && !State.standby;
        for (const key of FX_KEYS) {
            const override = State.layerOverrides[key];
            let target = State.layerTargets[key], speed = State.layerSpeeds[key];
            if (State.layerHeld[key]) {                       // a pad held by hand wins over everything
                target = 1; speed = this._padIn(key);
                this._released[key] = true;
            } else if (this._released[key]) {
                speed = this._padOut(key);
                if (override === 1) target = 1;
                else if (override === -1 || manual) target = 0;
                if (State.layerCurrent[key] === target) this._released[key] = false;
            } else if (override === 1) { target = 1; speed = Math.max(0.1, speed); }
            else if (override === -1) { target = 0; speed = Math.max(0.1, speed); }
            else if (manual) target = 0;                      // manual mode: only what is switched on by hand
            const current = State.layerCurrent[key];
            const next = current + (target - current) * speed;
            State.layerCurrent[key] = Math.abs(target - next) < 0.005 ? target : next;
        }
    }
};
