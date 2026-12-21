/**
 * Rule checks for the autopilot (run: node tools/bench/test-autopilot.mjs).
 *
 * The autopilot is driven by a scripted set (grooves, breakdowns, build-ups, drops) that emits the
 * same events the AudioBrain emits, at the same 60 steps per second as the app. Its random choices
 * come from a seeded generator, so every run is identical. Each scenario runs with several seeds
 * and in every vibe, and the rules below are checked on every step.
 */
import { State, FX_KEYS, fxInGroup, STEPS_PER_SECOND } from '../../js/state.js';
import { AutoPilot, BLACKLIST, HEAVY, SCENE_GRID, DROP_COOLDOWN, SELF_DRIVEN, WARMUP_ALLOWED } from '../../js/logic/autopilot.js';

const BASE = fxInGroup('base');
const FILLER = fxInGroup('filler');
const BREAK_ALLOWED = [...FILLER, 'rain', 'scan'];
const VIBES = ['CHILL', 'GROOVY', 'DARK', 'EUPHORIC', 'AGGRESSIVE', 'CHAOS'];
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const isBreak = (s) => s === 'BREAK' || s === 'BUILDUP';

function seeded(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6D2B79F5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// ------------------------------------------------------------------ results

const failures = {};
let failed = 0;
function fail(rule, detail) {
    failed++;
    const list = (failures[rule] = failures[rule] || []);
    if (list.length < 3 && !list.includes(detail)) list.push(detail);
}
const results = [];
function check(name, fn) {
    const before = failed;
    fn();
    const ok = failed === before;
    results.push(ok);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
    if (!ok) for (const [rule, list] of Object.entries(failures)) { for (const d of list) console.log(`       ${rule}: ${d}`); delete failures[rule]; }
}

// ------------------------------------------------------------------ the scripted set

function resetState() {
    for (const key of FX_KEYS) {
        State.layerTargets[key] = 0; State.layerCurrent[key] = 0; State.layerOverrides[key] = 0;
    }
    State.autoDeck = [];
    State.time = 0;
    State.liveMode = true; State.autoMode = true; State.standby = false;
    State.autoComplexityMode = true; State.autoComplexity = 0.5;
    State.energy = 0; State.energySlow = 0; State.globalSpeed = 0.4;
    State.levels.bass = State.levels.mid = State.levels.treble = 0;
    State.onsets.kick = State.onsets.clap = State.onsets.hat = 0;
    State.hits.kick = State.hits.clap = State.hits.hat = 0;
    State.beat.bpm = 128; State.beat.isBeat = false; State.beat.phase = 0; State.beat.pulse = 0; State.beat.count = 0; State.beat.phraseBeat = 0;
    State.currentStructure = 'FLOW'; State.currentVibe = 'GROOVY'; State.breakBeats = 0; State.impact = 0;
    AutoPilot.setAge = 0; AutoPilot.beatsSinceChange = 0; AutoPilot.pendingSceneChange = false; AutoPilot.dropCooldown = 0;
    AutoPilot._nextShuffle = 0; AutoPilot.scene = []; AutoPilot._accent = null; AutoPilot._accentOff = 0; AutoPilot._accentReady = 0;
    AutoPilot._beatPeak = 0; AutoPilot._peakAverage = 0.8;
    AutoPilot._glowUntil = -1; AutoPilot._buildupFrom = -1;
    AutoPilot._prismOff = 0; AutoPilot._prismReady = 0; AutoPilot._trebleAverage = 0; AutoPilot._hats = 0;
    State.tiltZ = 0; State.pace = 1; State.master = 1; State.warmup = false; State.hold = false;
    for (const key of FX_KEYS) State.layerHeld[key] = false;
    AutoPilot._released = {};
    AutoPilot._hits = 0; AutoPilot._hitLog.fill(0); AutoPilot._hitIndex = 0;
}

/** A typical club track: groove, breakdown with a build-up, drop, short break, second drop. */
const CLUB_TRACK = (vibe) => [
    { beats: 32, structure: 'FLOW', energy: 0.6, vibe },
    { beats: 64, structure: 'FLOW', energy: 0.85, vibe },
    { beats: 24, structure: 'BREAK', energy: 0.35, vibe: 'CHILL' },
    { beats: 16, structure: 'BUILDUP', energy: 0.55, vibe: 'CHILL' },
    { beats: 64, structure: 'FLOW', energy: 0.92, vibe, drop: true },
    { beats: 16, structure: 'BREAK', energy: 0.4, vibe: 'CHILL' },
    { beats: 64, structure: 'FLOW', energy: 0.92, vibe, drop: true },
    { beats: 128, structure: 'FLOW', energy: 0.85, vibe }
];

/**
 * Drive the autopilot through `sections` and call `observe` after every step.
 * Mimics the AudioBrain: a breakdown is reported 3 beats after the kick left, with the phrase anchored at
 * its start; a drop anchors the phrase on its first kick and shows DROP for 8 beats.
 */
function simulate({ sections, bpm = 128, seed = 1, overrides = {}, warmup = false, observe = () => {}, onScene = () => {} }) {
    Math.random = seeded(seed);
    resetState();
    State.warmup = warmup;
    State.beat.bpm = bpm;
    Object.assign(State.layerOverrides, overrides);
    State.currentVibe = sections[0].vibe;
    State.currentStructure = sections[0].structure;

    const ctx = { beatEvent: null, beat: 0, section: sections[0], sectionBeat: 0, phraseOrigin: 0 };
    const applyScene = AutoPilot.applyScene;
    const onBeat = AutoPilot._onBeat;
    AutoPilot.applyScene = function () { applyScene.call(this); onScene(ctx); };
    AutoPilot._onBeat = function (ev) { ctx.beatEvent = ev; try { onBeat.call(this, ev); } finally { ctx.beatEvent = null; } };
    try {
        AutoPilot.start();
        const period = 60 / bpm;
        const starts = [];
        let total = 0;
        for (const s of sections) { starts.push(total); total += s.beats; }
        let dropLeft = 0;
        for (let step = 1; step / STEPS_PER_SECOND < total * period; step++) {
            State.time = step / STEPS_PER_SECOND;
            State.impact = 0;                                        // the renderer consumes it every step
            const events = [];
            const beatNow = Math.floor(State.time / period);
            if (beatNow > ctx.beat) {
                ctx.beat = beatNow;
                const si = starts.findLastIndex((b) => b <= beatNow);
                const sec = sections[si];
                const fresh = starts[si] === beatNow;
                ctx.sectionBeat = beatNow - starts[si];
                const prevStructure = State.currentStructure;
                if (fresh) {
                    ctx.section = sec;
                    State.currentVibe = sec.vibe;
                    if (sec.drop) {
                        ctx.phraseOrigin = beatNow;
                        events.push({ type: 'drop', time: State.time });
                        State.currentStructure = 'DROP';
                        State.breakBeats = 0;
                        dropLeft = 8;
                    } else if (sec.structure === 'BREAK') {
                        ctx.phraseOrigin = beatNow;                    // the break began on this beat...
                    } else if (sec.structure === 'BUILDUP') {
                        State.currentStructure = 'BUILDUP';
                    } else if (sec.structure === 'FLOW' && isBreak(prevStructure)) {
                        State.currentStructure = 'FLOW';
                        State.breakBeats = 0;
                    }
                }
                const recognised = sec.structure === 'BREAK' && ctx.sectionBeat === 3 && !isBreak(prevStructure);
                if (recognised) {
                    State.currentStructure = 'BREAK';                  // ...and is recognised 3 beats later
                    State.breakBeats = 3;
                } else if (isBreak(State.currentStructure)) State.breakBeats++;
                if (State.currentStructure === 'DROP' && --dropLeft <= 0) State.currentStructure = 'FLOW';
                State.beat.count = beatNow;
                State.beat.phraseBeat = beatNow - ctx.phraseOrigin;
                events.push({ type: 'beat', count: beatNow, phraseBeat: beatNow - ctx.phraseOrigin });
                if (State.currentStructure !== prevStructure && State.currentStructure !== 'DROP') {
                    events.push({ type: 'structure', from: prevStructure, to: State.currentStructure });
                }
                State.beat.isBeat = true;
            } else State.beat.isBeat = false;

            const phase = State.time / period - Math.floor(State.time / period);
            State.beat.phase = phase;
            State.beat.pulse = Math.exp(-phase * 8);
            const level = ctx.section.energy;
            State.energySlow += (level - State.energySlow) * 0.05;
            State.energy = Math.min(1, State.energySlow * 0.85 + 0.15 * State.beat.pulse);
            // The kick: on every beat of a groove (or every `kickEvery` beats), none in a breakdown.
            const kickEvery = ctx.section.kickEvery ?? (isBreak(ctx.section.structure) ? 0 : 1);
            State.hits.kick = State.beat.isBeat && kickEvery && ctx.beat % kickEvery === 0 ? 1 : 0;
            AutoPilot.update(events);
            observe(ctx, events);
        }
    } finally {
        AutoPilot.applyScene = applyScene;
        AutoPilot._onBeat = onBeat;
    }
}

const forEachRun = (fn) => { for (const vibe of VIBES) for (const seed of SEEDS) fn(vibe, seed); };

// ------------------------------------------------------------------ checks

check('a scene never combines a blacklisted pair', () => {
    forEachRun((vibe, seed) => simulate({
        sections: CLUB_TRACK(vibe), seed,
        onScene: (ctx) => {
            for (const [a, b] of BLACKLIST) {
                if (AutoPilot.scene.includes(a) && AutoPilot.scene.includes(b)) fail('blacklist', `${vibe} seed ${seed}, beat ${ctx.beat}: ${a} + ${b}`);
            }
        }
    }));
});

check('a deck never holds more than one heavy effect', () => {
    forEachRun((vibe, seed) => simulate({
        sections: CLUB_TRACK(vibe), seed,
        observe: (ctx, events) => {
            if (!events.length) return;
            const heavy = State.autoDeck.filter((fx) => HEAVY.includes(fx));
            if (heavy.length > 1) fail('heavy', `${vibe} seed ${seed}, beat ${ctx.beat}: ${heavy.join(' + ')}`);
        }
    }));
});

check('a breakdown scene is minimal: at most 3 effects, only fillers, rain and scan', () => {
    forEachRun((vibe, seed) => simulate({
        sections: CLUB_TRACK(vibe), seed,
        onScene: (ctx) => {
            if (!isBreak(State.currentStructure)) return;
            const extra = AutoPilot.scene.filter((fx) => !BREAK_ALLOWED.includes(fx));
            if (extra.length) fail('break-allowed', `${vibe} seed ${seed}, beat ${ctx.beat}: ${extra.join(', ')}`);
            if (AutoPilot.scene.length > 3) fail('break-size', `${vibe} seed ${seed}, beat ${ctx.beat}: ${AutoPilot.scene.join(', ')}`);
        }
    }));
});

check('a scene held by the timer only changes on a phrase boundary (multiple of 8 beats)', () => {
    forEachRun((vibe, seed) => simulate({
        sections: CLUB_TRACK(vibe), seed,
        onScene: (ctx) => {
            const ev = ctx.beatEvent;
            if (!ev || isBreak(State.currentStructure)) return;      // structure changes and drops cut in at once
            if (ev.phraseBeat % SCENE_GRID !== 0) fail('phrase', `${vibe} seed ${seed}: scene changed on phrase beat ${ev.phraseBeat}`);
        }
    }));
});

check('an effect outside the scene is only on while it is the current accent', () => {
    forEachRun((vibe, seed) => simulate({
        sections: CLUB_TRACK(vibe), seed,
        observe: (ctx) => {
            for (const key of FX_KEYS) {
                if (BASE.includes(key) || SELF_DRIVEN.includes(key) || State.layerTargets[key] !== 1) continue;
                if (!AutoPilot.scene.includes(key) && AutoPilot._accent !== key) fail('stuck', `${vibe} seed ${seed}, beat ${ctx.beat}: ${key} left on`);
            }
        }
    }));
});

check('a layer forced off never lights, not even on a drop or as an accent', () => {
    const forced = { zap: -1, warp: -1, glitch: -1, sonar: -1, glow: -1 };
    forEachRun((vibe, seed) => simulate({
        sections: CLUB_TRACK(vibe), seed, overrides: forced,
        observe: (ctx) => {
            for (const key of Object.keys(forced)) if (State.layerCurrent[key] > 0) fail('forced-off', `${vibe} seed ${seed}, beat ${ctx.beat}: ${key} at ${State.layerCurrent[key].toFixed(2)}`);
        }
    }));
});

check(`the drop impact fires once, then waits ${DROP_COOLDOWN} beats`, () => {
    for (const seed of SEEDS) {
        const impacts = [];
        simulate({
            seed,
            sections: [
                { beats: 64, structure: 'FLOW', energy: 0.85, vibe: 'GROOVY' },
                { beats: 16, structure: 'BREAK', energy: 0.35, vibe: 'CHILL' },
                { beats: 16, structure: 'FLOW', energy: 0.9, vibe: 'GROOVY', drop: true },   // drop 1, beat 80
                { beats: 12, structure: 'BREAK', energy: 0.35, vibe: 'CHILL' },
                { beats: 64, structure: 'FLOW', energy: 0.9, vibe: 'GROOVY', drop: true },   // drop 2, beat 108: too soon
                { beats: 16, structure: 'BREAK', energy: 0.35, vibe: 'CHILL' },
                { beats: 32, structure: 'FLOW', energy: 0.9, vibe: 'GROOVY', drop: true }    // drop 3, beat 188: due
            ],
            observe: (ctx) => { if (State.impact > 0) impacts.push(ctx.beat); }
        });
        if (impacts.join() !== '80,188') fail('impact', `seed ${seed}: impacts on beats ${impacts.join(', ') || 'none'}, expected 80 and 188`);
    }
});

check('the glow is out in breakdowns and dark stretches, and full right after a drop', () => {
    forEachRun((vibe, seed) => {
        let dropAt = -1, peak = 0;
        simulate({
            sections: CLUB_TRACK(vibe), seed,
            observe: (ctx, events) => {
                if (events.some((ev) => ev.type === 'drop') && dropAt < 0) dropAt = ctx.beat;
                const afterDrop = dropAt >= 0 && ctx.beat - dropAt < 16;
                if (afterDrop) peak = Math.max(peak, State.layerCurrent.glow);
                if (afterDrop || !events.some((ev) => ev.type === 'beat')) return;
                const dark = State.currentVibe === 'DARK', inBreak = State.currentStructure === 'BREAK';
                if ((dark || inBreak) && State.layerTargets.glow > 0) fail('glow-out', `${vibe} seed ${seed}, beat ${ctx.beat}: glow aimed at ${State.layerTargets.glow} in ${inBreak ? 'a breakdown' : 'DARK'}`);
            }
        });
        if (peak < 0.9) fail('glow-drop', `${vibe} seed ${seed}: glow only reached ${peak.toFixed(2)} after the drop`);
    });
});

check('the glow comes up in loud euphoric stretches and through a build-up', () => {
    for (const seed of SEEDS) {
        let loud = 0, rising = 0;
        simulate({
            seed,
            sections: [
                { beats: 64, structure: 'FLOW', energy: 0.85, vibe: 'EUPHORIC' },
                { beats: 16, structure: 'BREAK', energy: 0.35, vibe: 'CHILL' },
                { beats: 16, structure: 'BUILDUP', energy: 0.55, vibe: 'CHILL' }
            ],
            observe: (ctx) => {
                if (ctx.beat === 63) loud = State.layerCurrent.glow;
                if (ctx.beat === 95) rising = State.layerCurrent.glow;
            }
        });
        if (loud < 0.8) fail('glow-euphoric', `seed ${seed}: glow ${loud.toFixed(2)} after 64 loud euphoric beats`);
        if (rising < 0.4) fail('glow-buildup', `seed ${seed}: glow ${rising.toFixed(2)} at the end of a 16-beat build-up`);
    }
});

check('the prism sparkles in the last part of a build-up, briefly, and never with warp', () => {
    forEachRun((vibe, seed) => {
        let onFor = 0, longest = 0, inBuildup = 0, scanInBuildup = false;
        simulate({
            sections: CLUB_TRACK(vibe), seed,
            observe: (ctx) => {
                const on = State.layerTargets.prism > 0;
                onFor = on ? onFor + 1 : 0;
                longest = Math.max(longest, onFor);
                if (on && State.currentStructure === 'BUILDUP') inBuildup++;
                if (State.currentStructure === 'BUILDUP' && State.layerCurrent.scan > 0.1) scanInBuildup = true;   // over SCAN it may skip
                if (State.layerCurrent.prism > 0.1 && State.layerCurrent.warp > 0.1) fail('prism-warp', `${vibe} seed ${seed}, beat ${ctx.beat}: prism with warp`);
            }
        });
        const beatSteps = STEPS_PER_SECOND * 60 / 128;
        if (longest > 2.2 * beatSteps) fail('prism-long', `${vibe} seed ${seed}: prism held for ${(longest / beatSteps).toFixed(1)} beats`);
        if (!inBuildup && !scanInBuildup) fail('prism-buildup', `${vibe} seed ${seed}: no sparkle in the build-up`);
    });
});

check('the pace follows the drums: full on a four-on-the-floor, slow in half time and in breakdowns', () => {
    for (const seed of SEEDS) {
        const at = {};
        simulate({
            seed,
            sections: [
                { beats: 32, structure: 'FLOW', energy: 0.8, vibe: 'GROOVY' },
                { beats: 32, structure: 'FLOW', energy: 0.8, vibe: 'GROOVY', kickEvery: 2 },
                { beats: 32, structure: 'BREAK', energy: 0.35, vibe: 'CHILL' },
                { beats: 32, structure: 'FLOW', energy: 0.8, vibe: 'GROOVY' }
            ],
            observe: (ctx) => { at[ctx.beat] = State.pace; }
        });
        const expect = (beat, lo, hi, what) => { if (!(at[beat] >= lo && at[beat] <= hi)) fail('pace', `seed ${seed}: pace ${at[beat].toFixed(2)} ${what}, expected ${lo}..${hi}`); };
        expect(31, 0.95, 1, 'after 32 beats of four-on-the-floor');
        expect(63, 0.5, 0.65, 'after 32 beats of half time');
        expect(95, 0.5, 0.55, 'at the end of a breakdown');
        expect(127, 0.95, 1, 'once the groove is back');
    }
});

check('warm-up: gentle effects only, two at a time, no impact at a drop, a soft glow', () => {
    const FILTER = fxInGroup('filter');
    forEachRun((vibe, seed) => {
        simulate({
            sections: CLUB_TRACK(vibe), seed, warmup: true,
            onScene: (ctx) => {
                const extra = AutoPilot.scene.filter((fx) => !WARMUP_ALLOWED.includes(fx));
                if (extra.length) fail('warmup-allowed', `${vibe} seed ${seed}, beat ${ctx.beat}: ${extra.join(', ')}`);
                const count = AutoPilot.scene.filter((fx) => !FILTER.includes(fx)).length;
                if (count > 2) fail('warmup-size', `${vibe} seed ${seed}, beat ${ctx.beat}: ${AutoPilot.scene.join(', ')}`);
            },
            observe: (ctx) => {
                if (State.impact > 0) fail('warmup-impact', `${vibe} seed ${seed}, beat ${ctx.beat}`);
                for (const key of ['zap', 'glitch', 'shred', 'noise', 'inverse']) {
                    if (State.layerCurrent[key] > 0.01) fail('warmup-heavy', `${vibe} seed ${seed}, beat ${ctx.beat}: ${key} at ${State.layerCurrent[key].toFixed(2)}`);
                }
                if (State.layerCurrent.glow > 0.51) fail('warmup-glow', `${vibe} seed ${seed}, beat ${ctx.beat}: glow ${State.layerCurrent.glow.toFixed(2)}`);
                if (ctx.beat >= 16 && State.pace > 0.76) fail('warmup-pace', `${vibe} seed ${seed}, beat ${ctx.beat}: pace ${State.pace.toFixed(2)}`);
            }
        });
    });
});

check('HOLD keeps the scene through a breakdown and a drop; it changes on the next phrase after the release', () => {
    forEachRun((vibe, seed) => {
        let held = null, releasedAt = -1, changedAt = -1, changedOn = -1;
        simulate({
            sections: CLUB_TRACK(vibe), seed,
            // A scene applied after the release (it may draw the same effects again: what counts is that it is applied)
            onScene: (ctx) => { if (releasedAt > 0 && changedAt < 0 && !State.hold) { changedAt = ctx.beat; changedOn = State.beat.phraseBeat; } },
            observe: (ctx, events) => {
                if (!events.some((ev) => ev.type === 'beat')) return;
                if (ctx.beat === 90) { State.hold = true; held = [...AutoPilot.scene]; }
                if (ctx.beat > 90 && State.hold && AutoPilot.scene.join() !== held.join()) fail('hold', `${vibe} seed ${seed}, beat ${ctx.beat}: scene changed while held`);
                if (ctx.beat === 150) { State.hold = false; releasedAt = 150; }
            }
        });
        if (changedAt < 0) fail('hold-release', `${vibe} seed ${seed}: no new scene after the release`);
        else if (changedAt - releasedAt > SCENE_GRID || changedOn % SCENE_GRID !== 0) fail('hold-release', `${vibe} seed ${seed}: new scene on beat ${changedAt} (phrase beat ${changedOn})`);
    });
});

check('a pad held by hand comes in within a fraction of a beat, even forced off, and goes back when let go', () => {
    const beatSteps = STEPS_PER_SECOND * 60 / 128;
    for (const key of ['warp', 'glow', 'noise', 'sonar']) {
        let up = -1, down = -1, pressed = -1, letGo = -1;
        simulate({
            sections: [{ beats: 32, structure: 'FLOW', energy: 0.8, vibe: 'DARK' }],
            overrides: { [key]: -1 },
            observe: (ctx) => {
                const step = Math.round(State.time * STEPS_PER_SECOND);
                if (ctx.beat === 8 && pressed < 0) { pressed = step; State.layerHeld[key] = true; }
                if (pressed > 0 && up < 0 && State.layerCurrent[key] >= 0.95) up = step;
                if (ctx.beat === 16 && letGo < 0) { letGo = step; State.layerHeld[key] = false; }
                if (letGo > 0 && down < 0 && State.layerCurrent[key] === 0) down = step;
            }
        });
        const limit = (key === 'warp' || key === 'glow' ? 0.25 : 0.5) * beatSteps + 2;
        if (up < 0 || up - pressed > limit) fail('pad-in', `${key}: ${up < 0 ? 'never' : ((up - pressed) / beatSteps).toFixed(2) + ' beats'} to come in`);
        if (down < 0) fail('pad-out', `${key}: never went back out`);
    }
});

check('the prism sparkles over SCAN far less often than elsewhere', () => {
    const count = (scan) => {
        let n = 0;
        for (const seed of SEEDS) {
            let was = false;
            simulate({
                seed, overrides: { scan },
                sections: [
                    { beats: 64, structure: 'FLOW', energy: 0.85, vibe: 'GROOVY' },
                    { beats: 32, structure: 'BUILDUP', energy: 0.6, vibe: 'CHILL' },
                    { beats: 64, structure: 'FLOW', energy: 0.85, vibe: 'GROOVY' },
                    { beats: 32, structure: 'BUILDUP', energy: 0.6, vibe: 'CHILL' }
                ],
                observe: () => {
                    State.tiltZ = 1.5;                                   // a bright set: the prism has reasons to fire
                    const on = State.layerTargets.prism > 0;
                    if (on && !was) n++;
                    was = on;
                }
            });
        }
        return n;
    };
    const without = count(-1), over = count(1);
    console.log(`       sparkles in 8 runs: ${without} without SCAN, ${over} over SCAN`);
    if (over > without * 0.4) fail('prism-scan', `${over} sparkles over SCAN against ${without} without`);
});

const passed = results.filter(Boolean).length;
console.log(passed === results.length ? `\nall autopilot checks passed (${results.length})` : `\n${results.length - passed} autopilot check(s) FAILED`);
process.exit(passed === results.length ? 0 : 1);
