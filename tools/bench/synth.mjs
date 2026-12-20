/**
 * Tiny offline drum-machine: renders electronic-music-like test sets with a KNOWN
 * structure (tempo map, beat times, kick times, sections, drops) so the analysis
 * code can be scored against ground truth. Pure JS, deterministic, no dependencies.
 */

function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6D2B79F5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** RBJ biquad, processes a whole buffer in place. type: 'lp' | 'hp' | 'bp' */
function biquad(buf, sr, type, f0, q = 0.707) {
    const w0 = (2 * Math.PI * Math.min(f0, sr * 0.45)) / sr, cs = Math.cos(w0), al = Math.sin(w0) / (2 * q);
    let b0, b1, b2;
    if (type === 'lp') { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = (1 - cs) / 2; }
    else if (type === 'hp') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = (1 + cs) / 2; }
    else { b0 = al; b1 = 0; b2 = -al; }
    const a0 = 1 + al, a1 = -2 * cs, a2 = 1 - al;
    b0 /= a0; b1 /= a0; b2 /= a0;
    const A1 = a1 / a0, A2 = a2 / a0;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < buf.length; i++) {
        const x = buf[i];
        const y = b0 * x + b1 * x1 + b2 * x2 - A1 * y1 - A2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y;
        buf[i] = y;
    }
    return buf;
}

/** 16-step patterns per bar (4 beats). Values are amplitudes (0 = rest). */
const PATTERNS = {
    //            1 . . . 2 . . . 3 . . . 4 . . .
    house:    { kick: [1,0,0,0, 1,0,0,0, 1,0,0,0, 1,0,0,0], snare: [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,0], hat: [0,.3,1,.3, 0,.3,1,.3, 0,.3,1,.3, 0,.3,1,.3], bass: [0,0,1,0, 0,0,1,0, 0,0,1,0, 0,0,1,.6], snareType: 'clap' },
    techno:   { kick: [1,0,0,0, 1,0,0,0, 1,0,0,0, 1,0,0,0], snare: [0,0,0,0, .5,0,0,0, 0,0,0,0, .5,0,0,0], hat: [0,.2,1,.2, 0,.2,1,.2, 0,.2,1,.2, 0,.2,1,.4], bass: [0,.7,.7,.7, 0,.7,.7,.7, 0,.7,.7,.7, 0,.7,.7,.7], snareType: 'clap' },
    trance:   { kick: [1,0,0,0, 1,0,0,0, 1,0,0,0, 1,0,0,0], snare: [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,0], hat: [0,0,1,0, 0,0,1,0, 0,0,1,0, 0,0,1,0], bass: [0,0,1,0, 0,0,1,0, 0,0,1,0, 0,0,1,0], snareType: 'clap' },
    deep:     { kick: [1,0,0,0, 1,0,0,0, 1,0,0,0, 1,0,0,0], snare: [0,0,0,0, .8,0,0,.4, 0,0,0,0, .8,0,.3,0], hat: [.4,.5,1,.5, .4,.5,1,.6, .4,.5,1,.5, .4,.6,1,.7], bass: [0,0,.8,0, 0,.6,0,0, 0,0,.8,0, .6,0,0,.5], snareType: 'clap' },
    minimal:  { kick: [1,0,0,0, 1,0,0,0, 1,0,0,0, 1,0,0,0], snare: [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0], hat: [0,0,.6,0, 0,0,.6,0, 0,0,.6,0, 0,0,.6,0], bass: [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0], snareType: 'clap' },
    dnb:      { kick: [1,0,0,0, 0,0,0,0, 0,0,1,0, 0,0,0,0], snare: [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,0], hat: [.6,0,1,0, .6,0,1,.3, .6,0,1,0, .6,.3,1,0], bass: [1,0,0,0, 0,0,0,.6, 0,0,1,0, 0,0,.5,0], snareType: 'snare' },
    breaks:   { kick: [1,0,0,0, 0,0,1,0, 0,0,1,0, 0,0,0,0], snare: [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,.4], hat: [.7,0,1,0, .7,0,1,0, .7,0,1,0, .7,0,1,.4], bass: [1,0,0,0, 0,0,.8,0, 0,0,.8,0, 0,0,0,0], snareType: 'snare' },
    halftime: { kick: [1,0,0,0, 0,0,0,0, 0,0,0,.5, 0,0,0,0], snare: [0,0,0,0, 0,0,0,0, 1,0,0,0, 0,0,0,0], hat: [.5,0,1,0, .5,0,1,0, .5,0,1,0, .5,0,1,.5], bass: [1,0,0,.7, 0,0,.7,0, 0,.7,0,0, .7,0,0,0], snareType: 'snare' },
    garage:   { kick: [1,0,0,0, 0,0,0,.7, 0,0,1,0, 0,0,0,0], snare: [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,0], hat: [0,.5,1,0, 0,.5,1,.4, 0,.5,1,0, 0,.5,1,.4], bass: [1,0,0,0, 0,0,0,.7, 0,0,.8,0, 0,.6,0,0], snareType: 'clap' }
};

/**
 * @param {object} spec
 *   sampleRate, seed, gainDb, noiseDb
 *   sections: [{ name, beats, bpm (number | [from, to]), pattern, kick, snare, hats, bass, pad, lead, riser (beats), drop (bool), level (0..1) }]
 * @returns {{ samples: Float32Array, sampleRate: number, truth: object }}
 */
export function renderSet(spec) {
    const sr = spec.sampleRate || 44100;
    const rand = rng(spec.seed || 1);

    // ---- tempo map -> absolute time of every beat ----
    const beatTimes = [];
    const sections = [];
    let t = 0.5, beat = 0;
    for (const sec of spec.sections) {
        const start = beat;
        for (let b = 0; b < sec.beats; b++) {
            const bpm = Array.isArray(sec.bpm) ? sec.bpm[0] + ((sec.bpm[1] - sec.bpm[0]) * b) / sec.beats : sec.bpm;
            beatTimes.push(t);
            t += 60 / bpm;
            beat++;
        }
        sections.push({ ...sec, startBeat: start, endBeat: beat });
    }
    beatTimes.push(t);                                   // end marker
    const total = Math.ceil((t + 1.0) * sr);
    const timeAt = (b) => {                              // fractional beat -> seconds
        const i = Math.min(beatTimes.length - 2, Math.floor(b));
        return beatTimes[i] + (b - i) * (beatTimes[i + 1] - beatTimes[i]);
    };

    const kickBuf = new Float32Array(total), bassBuf = new Float32Array(total), hatBuf = new Float32Array(total);
    const snBuf = new Float32Array(total), snTone = new Float32Array(total), padBuf = new Float32Array(total);
    const leadBuf = new Float32Array(total), riseBuf = new Float32Array(total), crashBuf = new Float32Array(total);
    const kicks = [], drops = [];

    const kick = (time, amp) => {
        const s0 = Math.floor(time * sr), n = Math.floor(0.36 * sr);
        let ph = 0;
        for (let i = 0; i < n && s0 + i < total; i++) {
            const tt = i / sr;
            const f = 46 + 125 * Math.exp(-tt / 0.028);
            ph += (2 * Math.PI * f) / sr;
            const env = Math.exp(-tt / 0.085) * Math.min(1, i / (0.0015 * sr));
            kickBuf[s0 + i] += amp * (Math.sin(ph) * env + (i < 0.003 * sr ? (rand() * 2 - 1) * 0.25 * (1 - i / (0.003 * sr)) : 0));
        }
        kicks.push(time);
    };
    const noiseHit = (buf, time, amp, decay, length) => {
        const s0 = Math.floor(time * sr), n = Math.floor(length * sr);
        for (let i = 0; i < n && s0 + i < total; i++) buf[s0 + i] += amp * (rand() * 2 - 1) * Math.exp(-i / (decay * sr)) * Math.min(1, i / (0.001 * sr));
    };
    const tone = (buf, time, freq, amp, decay, length, shape = 'saw') => {
        const s0 = Math.floor(time * sr), n = Math.floor(length * sr);
        for (let i = 0; i < n && s0 + i < total; i++) {
            const p = ((freq * i) / sr) % 1;
            const v = shape === 'saw' ? 2 * p - 1 : shape === 'square' ? (p < 0.5 ? 1 : -1) : Math.sin(2 * Math.PI * p);
            buf[s0 + i] += amp * v * Math.exp(-i / (decay * sr)) * Math.min(1, i / (0.004 * sr));
        }
    };
    const clap = (time, amp) => { for (const d of [0, 0.011, 0.022]) noiseHit(snBuf, time + d, amp * 0.7, 0.03, 0.2); };
    const snare = (time, amp) => { noiseHit(snBuf, time, amp, 0.07, 0.3); tone(snTone, time, 190, amp * 0.5, 0.05, 0.2, 'sine'); };

    const roots = [55, 55, 65.41, 49];                   // A, A, C, G (A minor-ish), one per bar
    const arp = [440, 523.25, 659.25, 880, 659.25, 523.25, 440, 329.63];

    for (const sec of sections) {
        const pat = PATTERNS[sec.pattern || 'house'];
        const lvl = sec.level == null ? 1 : sec.level;
        const t0 = timeAt(sec.startBeat), t1 = timeAt(sec.endBeat);
        if (sec.drop) { drops.push(t0); noiseHit(crashBuf, t0, 0.5, 0.6, 2.5); }

        if (sec.pad) {                                   // sustained chord, slow attack / release
            const s0 = Math.floor(t0 * sr), n = Math.floor((t1 - t0) * sr);
            const freqs = [220, 261.63, 329.63, 440.6, 110.2];
            const att = Math.min(1.5, (t1 - t0) / 4) * sr, rel = 0.3 * sr;
            for (let i = 0; i < n && s0 + i < total; i++) {
                let v = 0;
                for (let k = 0; k < freqs.length; k++) v += 2 * (((freqs[k] * (1 + 0.002 * k) * i) / sr) % 1) - 1;
                const env = Math.min(1, i / att) * Math.min(1, (n - i) / rel);
                padBuf[s0 + i] += sec.pad * v * env * 0.2;
            }
        }
        if (sec.riser) {                                 // noise swell over the last `riser` beats
            const r0 = timeAt(sec.endBeat - sec.riser), s0 = Math.floor(r0 * sr), n = Math.floor((t1 - r0) * sr);
            for (let i = 0; i < n && s0 + i < total; i++) riseBuf[s0 + i] += (sec.riserLevel || 0.25) * (rand() * 2 - 1) * Math.pow(i / n, 2);
        }
        for (let b = sec.startBeat; b < sec.endBeat; b++) {
            const bar = Math.floor((b - sec.startBeat) / 4), beatInBar = (b - sec.startBeat) % 4;
            for (let s = 0; s < 4; s++) {
                const step = beatInBar * 4 + s;
                const swing = sec.swing && s % 2 === 1 ? sec.swing * 0.25 : 0;
                const time = timeAt(b + s / 4 + swing);
                if (sec.kick && pat.kick[step]) kick(time, pat.kick[step] * lvl);
                if (sec.snare && pat.snare[step]) (pat.snareType === 'snare' ? snare : clap)(time, pat.snare[step] * 0.55 * lvl);
                if (sec.hats && pat.hat[step]) noiseHit(hatBuf, time, pat.hat[step] * 0.3 * lvl, 0.012 + 0.02 * pat.hat[step], 0.12);
                if (sec.bass && pat.bass[step]) tone(bassBuf, time, roots[bar % roots.length], pat.bass[step] * 0.5 * lvl, 0.09, 0.22, 'saw');
                if (sec.lead) tone(leadBuf, time, arp[(b * 4 + s) % arp.length], 0.13 * lvl, 0.05, 0.1, 'square');
            }
            if (sec.snareRoll && b >= sec.endBeat - sec.snareRoll) {      // build-up roll: 8ths then 16ths
                const div = b >= sec.endBeat - sec.snareRoll / 2 ? 4 : 2;
                const prog = (b - (sec.endBeat - sec.snareRoll)) / sec.snareRoll;
                for (let s = 0; s < div; s++) snare(timeAt(b + s / div), (0.25 + 0.5 * prog) * 0.6);
            }
        }
    }

    biquad(bassBuf, sr, 'lp', 380); biquad(hatBuf, sr, 'hp', 7500); biquad(snBuf, sr, 'bp', 2200, 0.8);
    biquad(padBuf, sr, 'lp', 1700); biquad(leadBuf, sr, 'bp', 2500, 0.9); biquad(riseBuf, sr, 'hp', 1500); biquad(crashBuf, sr, 'hp', 5000);

    const out = new Float32Array(total);
    const drive = spec.drive == null ? 2.2 : spec.drive, norm = Math.tanh(drive);
    let peak = 0;
    for (let i = 0; i < total; i++) {
        const dry = kickBuf[i] + bassBuf[i] + hatBuf[i] + snBuf[i] * 1.6 + snTone[i] + padBuf[i] + leadBuf[i] + riseBuf[i] + crashBuf[i];
        const v = Math.tanh(dry * drive) / norm;       // soft clip = crude "mastering"
        out[i] = v;
        if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    const g = (0.891 / (peak || 1)) * Math.pow(10, (spec.gainDb || 0) / 20);
    const noise = spec.noiseDb == null ? 0 : Math.pow(10, spec.noiseDb / 20);
    for (let i = 0; i < total; i++) out[i] = out[i] * g + (noise ? (rand() * 2 - 1) * noise : 0);

    return {
        samples: out,
        sampleRate: sr,
        truth: {
            beatTimes: beatTimes.slice(0, -1),
            kicks: kicks.sort((a, b) => a - b),
            drops,
            sections: sections.map((s) => ({ name: s.name, startBeat: s.startBeat, endBeat: s.endBeat, start: timeAt(s.startBeat), end: timeAt(s.endBeat), bpm: s.bpm, kick: !!s.kick, drop: !!s.drop, kind: s.kind || (s.kick ? 'groove' : 'break') })),
            duration: total / sr
        }
    };
}

const full = (extra = {}) => ({ kick: 1, snare: 1, hats: 1, bass: 1, pad: 0.5, ...extra });

/** The scenarios used by the bench. Each returns a spec for renderSet(). */
export const SCENARIOS = {
    house128: (o = {}) => ({ seed: 11, ...o, sections: [
        { name: 'intro', beats: 16, bpm: 128, pattern: 'house', kick: 1, hats: 1 },
        { name: 'main1', beats: 48, bpm: 128, pattern: 'house', ...full() },
        { name: 'break1', beats: 32, bpm: 128, pattern: 'house', pad: 0.35, riser: 8 },
        { name: 'drop1', beats: 64, bpm: 128, pattern: 'house', ...full({ lead: 1 }), drop: true },
        { name: 'break2', beats: 16, bpm: 128, pattern: 'house', pad: 0.35, riser: 4 },
        { name: 'drop2', beats: 32, bpm: 128, pattern: 'house', ...full({ lead: 1 }), drop: true }] }),
    techno138: (o = {}) => ({ seed: 12, ...o, sections: [
        { name: 'intro', beats: 32, bpm: 138, pattern: 'techno', kick: 1, hats: 1 },
        { name: 'main1', beats: 64, bpm: 138, pattern: 'techno', kick: 1, snare: 1, hats: 1, bass: 1 },
        { name: 'break1', beats: 32, bpm: 138, pattern: 'techno', pad: 0.3, hats: 1, level: 0.4, riser: 8 },
        { name: 'drop1', beats: 64, bpm: 138, pattern: 'techno', kick: 1, snare: 1, hats: 1, bass: 1, drop: true }] }),
    trance140: (o = {}) => ({ seed: 13, ...o, sections: [
        { name: 'intro', beats: 32, bpm: 140, pattern: 'trance', kick: 1, hats: 1, bass: 1 },
        { name: 'main1', beats: 32, bpm: 140, pattern: 'trance', ...full({ lead: 1 }) },
        { name: 'break1', beats: 64, bpm: 140, pattern: 'trance', pad: 0.5, lead: 1, level: 0.5, riser: 16, snareRoll: 16 },
        { name: 'drop1', beats: 64, bpm: 140, pattern: 'trance', ...full({ lead: 1 }), drop: true }] }),
    dnb174: (o = {}) => ({ seed: 14, ...o, sections: [
        { name: 'intro', beats: 32, bpm: 174, pattern: 'dnb', hats: 1, pad: 0.4 },
        { name: 'main1', beats: 96, bpm: 174, pattern: 'dnb', ...full() },
        { name: 'break1', beats: 32, bpm: 174, pattern: 'dnb', pad: 0.4, riser: 8 },
        { name: 'drop1', beats: 96, bpm: 174, pattern: 'dnb', ...full(), drop: true }] }),
    breaks110: (o = {}) => ({ seed: 15, ...o, sections: [
        { name: 'main1', beats: 64, bpm: 110, pattern: 'breaks', swing: 0.3, ...full() },
        { name: 'break1', beats: 16, bpm: 110, pattern: 'breaks', pad: 0.4 },
        { name: 'drop1', beats: 64, bpm: 110, pattern: 'breaks', swing: 0.3, ...full(), drop: true }] }),
    halftime140: (o = {}) => ({ seed: 16, ...o, sections: [
        { name: 'main1', beats: 96, bpm: 140, pattern: 'halftime', ...full() },
        { name: 'break1', beats: 32, bpm: 140, pattern: 'halftime', pad: 0.4, riser: 8 },
        { name: 'drop1', beats: 64, bpm: 140, pattern: 'halftime', ...full(), drop: true }] }),
    garage132: (o = {}) => ({ seed: 17, ...o, sections: [
        { name: 'main1', beats: 96, bpm: 132, pattern: 'garage', swing: 0.35, ...full() },
        { name: 'break1', beats: 16, bpm: 132, pattern: 'garage', pad: 0.4 },
        { name: 'drop1', beats: 64, bpm: 132, pattern: 'garage', swing: 0.35, ...full(), drop: true }] }),
    deep120: (o = {}) => ({ seed: 18, ...o, sections: [
        { name: 'main1', beats: 96, bpm: 120, pattern: 'deep', ...full() },
        { name: 'break1', beats: 32, bpm: 120, pattern: 'deep', pad: 0.4, hats: 1, level: 0.5 },
        { name: 'drop1', beats: 64, bpm: 120, pattern: 'deep', ...full(), drop: true }] }),
    minimal126: (o = {}) => ({ seed: 19, ...o, sections: [
        { name: 'main1', beats: 128, bpm: 126, pattern: 'minimal', kick: 1, hats: 1, level: 0.8 },
        { name: 'break1', beats: 16, bpm: 126, pattern: 'minimal', hats: 1, pad: 0.2 },
        { name: 'drop1', beats: 64, bpm: 126, pattern: 'minimal', kick: 1, hats: 1, bass: 1, drop: true }] }),
    pitchRide: (o = {}) => ({ seed: 20, ...o, sections: [          // DJ slowly rides the pitch fader 124 -> 128
        { name: 'a', beats: 64, bpm: 124, pattern: 'house', ...full() },
        { name: 'ride', beats: 64, bpm: [124, 128], pattern: 'house', ...full() },
        { name: 'b', beats: 96, bpm: 128, pattern: 'house', ...full() }] }),
    tempoCut: (o = {}) => ({ seed: 21, ...o, sections: [           // hard cut to a different tempo
        { name: 'a', beats: 80, bpm: 126, pattern: 'house', ...full() },
        { name: 'b', beats: 128, bpm: 140, pattern: 'techno', kick: 1, snare: 1, hats: 1, bass: 1 }] }),
    longBreak: (o = {}) => ({ seed: 22, ...o, sections: [          // 96-beat breakdown: the clock has to free-wheel
        { name: 'main1', beats: 64, bpm: 128, pattern: 'house', ...full() },
        { name: 'break1', beats: 96, bpm: 128, pattern: 'house', pad: 0.4, riser: 16 },
        { name: 'drop1', beats: 64, bpm: 128, pattern: 'house', ...full({ lead: 1 }), drop: true }] }),
    ambient: (o = {}) => ({ seed: 23, ...o, sections: [             // no beat at all
        { name: 'pad', beats: 128, bpm: 120, pattern: 'house', pad: 0.6, kind: 'ambient' }] }),
    slow95: (o = {}) => ({ seed: 24, ...o, sections: [
        { name: 'main1', beats: 96, bpm: 95, pattern: 'breaks', swing: 0.2, ...full() },
        { name: 'break1', beats: 16, bpm: 95, pattern: 'breaks', pad: 0.4 },
        { name: 'drop1', beats: 48, bpm: 95, pattern: 'breaks', swing: 0.2, ...full(), drop: true }] })
};
