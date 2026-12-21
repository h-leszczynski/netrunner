/**
 * Shared state of the visualizer, plus the registry of effects.
 *
 * Who writes what:
 *   - Analysis  (js/audio/analysis.js)  : everything under "audio", once per simulation step
 *   - AutoPilot (js/logic/autopilot.js) : the layer faders, the deck, globalSpeed
 *   - Controls  (js/ui/controls.js)     : modes, settings, manual overrides
 * The effects only read.
 */

/**
 * Every effect layer, in one place.
 *   group : role in the autopilot's taxonomy
 *             base       reacts directly to kick / clap / hi-hat
 *             rhythm     cyclic, pattern-based motion
 *             transition bridge between scenes
 *             filler     atmosphere and texture
 *             filter     global modifier (accents, and the glow)
 *   speed : default fader speed (fraction of the remaining distance covered per step)
 */
export const FX = Object.freeze([
    { key: 'shockwave', group: 'base', speed: 0.9 },
    { key: 'crosshair', group: 'base', speed: 0.6 },
    { key: 'sparks', group: 'base', speed: 0.4 },
    { key: 'rain', group: 'rhythm', speed: 0.05 },
    { key: 'traffic', group: 'rhythm', speed: 0.05 },
    { key: 'scan', group: 'rhythm', speed: 0.1 },
    { key: 'glitch', group: 'rhythm', speed: 0.05 },
    { key: 'inverse', group: 'rhythm', speed: 0.2 },
    { key: 'shred', group: 'transition', speed: 0.1 },
    { key: 'noise', group: 'filler', speed: 0.05 },
    { key: 'embers', group: 'filler', speed: 0.01 },
    { key: 'runners', group: 'filler', speed: 0.05 },
    { key: 'bloom', group: 'filler', speed: 0.05 },
    { key: 'sonar', group: 'filler', speed: 0.05 },
    { key: 'warp', group: 'filter', speed: 0.1 },
    { key: 'prism', group: 'filter', speed: 0.1 },
    { key: 'zap', group: 'filter', speed: 0.9 },
    { key: 'glow', group: 'filter', speed: 0.01 }
]);

export const FX_KEYS = Object.freeze(FX.map((fx) => fx.key));
export const fxInGroup = (group) => FX.filter((fx) => fx.group === group).map((fx) => fx.key);

const perLayer = (value) => Object.fromEntries(FX.map((fx) => [fx.key, typeof value === 'function' ? value(fx) : value]));

/** Simulation steps per second. All per-step constants in the effects are tuned for this rate. */
export const STEPS_PER_SECOND = 60;

export const State = {
    // ---- modes ----
    liveMode: false,            // audio is being captured
    autoMode: false,            // the autopilot chooses the effects
    hold: false,                // HOLD is pressed: the scene on screen stays
    warmup: false,              // warm-up mode, for the start of the night: chosen by the operator only
    standby: true,              // idle animation (nothing playing, nothing touched yet)
    uiVisible: true,

    // ---- settings ----
    keyReactivityEnabled: false,   // hue follows the musical key
    vibePalettesEnabled: false,    // palette follows the vibe
    gridResolution: 30,            // cell size in CSS pixels
    autoComplexityMode: true,      // complexity drifts by itself
    autoComplexity: 0.5,           // 0..1: how many layers a scene may stack

    time: 0,                    // simulation clock, seconds

    // ---- audio (all relative to this session, so independent of the source volume) ----
    hasSignal: false,
    energy: 0,                  // 0..1, fast. ~0.85 = as loud as the loud parts of this set
    energySlow: 0,              // 0..1, ~0.4 s average
    levels: { bass: 0, mid: 0, treble: 0 },      // 0..1 each, relative to that band's own loud parts
    onsets: { kick: 0, clap: 0, hat: 0 },        // 0..1 envelopes: jump on a hit, decay fast
    hits: { kick: 0, clap: 0, hat: 0 },          // strength of a hit that landed in THIS step, else 0
    tiltZ: 0,                   // brightness compared with this set (>0 brighter, <0 darker)
    beat: {
        isBeat: false,          // true for exactly one step per beat
        phase: 0,               // 0..1 through the current beat
        pulse: 0,               // 1 on the beat, decays towards the next
        bpm: 120,
        locked: false,          // the clock is following the music (false: free-running)
        confidence: 0,
        count: 0,               // beats since the start
        phraseBeat: 0           // beats since the last phrase start (drop, breakdown, or manual mark)
    },
    currentStructure: 'IDLE',   // IDLE | FLOW | LOCKED | BREAK | BUILDUP | DROP
    currentVibe: 'CHILL',       // CHILL | GROOVY | DARK | EUPHORIC | AGGRESSIVE | CHAOS
    breakBeats: 0,              // beats since the kick left (0 outside a breakdown)
    musicParams: { key: null, scale: null, fifths: -1, keyConfidence: 0 },
    impact: 0,                  // set to 1 by the autopilot at a drop; the renderer consumes it

    // ---- layers ----
    layerTargets: perLayer(0),
    layerCurrent: perLayer(0),
    layerSpeeds: perLayer((fx) => fx.speed),
    layerOverrides: perLayer(0),    // 0 = auto, 1 = forced on, -1 = forced off
    layerHeld: perLayer(false),     // a pad is held down: the layer is on until it is let go
    autoDeck: [],                   // effects the current scene may use
    globalSpeed: 0.4,               // motion speed of the effects (1 = 120 BPM)
    pace: 1,                        // 0.5..1: how busy the drums are; the moving effects run at this pace

    // ---- picture ----
    master: 1,                      // brightness of the whole picture, 0..1
    glowAvailable: false            // the graphics card can draw the glow (WebGL2)
};
