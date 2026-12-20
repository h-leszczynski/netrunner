// Scores the tempo / beat tracker against synthetic sets with known beat times.
// Run: node tools/bench/bench-tempo.mjs [scenario ...]
import { pathToFileURL } from 'node:url';
import { renderSet, SCENARIOS } from './synth.mjs';
import { extractFrames, median, quantile, mean, nearestDelta } from './lib.mjs';
import { FRAME } from '../../js/audio/dsp/featureExtractor.js';
import { TempoTracker } from '../../js/audio/dsp/tempoTracker.js';

export function runTempo(set, { tickHz = 60, transport = 0.005 } = {}) {
    const { frames, frameRate } = extractFrames(set.samples, set.sampleRate);
    const tr = new TempoTracker(frameRate);
    const beats = [], log = [];
    let fi = 0, lockTime = null;
    for (let k = 0; k / tickHz < set.truth.duration; k++) {
        const now = k / tickHz;
        while (fi < frames.length && frames[fi][FRAME.T] <= now - transport) {
            const f = frames[fi++];
            tr.push(f[FRAME.T], f[FRAME.FLUX_LOW], f[FRAME.FLUX_MID], f[FRAME.FLUX_HIGH], f[FRAME.LOW]);
        }
        const n = tr.tick(now);
        if (tr.locked && lockTime === null) lockTime = now;
        if (n > 0) beats.push({ t: tr.lastBeat, emitted: now, bpm: tr.bpm, state: tr.state, conf: tr.confidence });
        if (k % tickHz === 0) log.push({ t: now, bpm: tr.bpm, conf: tr.confidence, state: tr.state });
    }
    return { beats, log, lockTime, frameRate };
}

export function scoreTempo(set, run) {
    const T = set.truth, out = [];
    for (const sec of T.sections) {
        const from = Math.max(sec.start, (run.lockTime ?? Infinity) + 2);
        const bs = run.beats.filter((b) => b.t >= from && b.t < sec.end);
        const trueBpm = Array.isArray(sec.bpm) ? (sec.bpm[0] + sec.bpm[1]) / 2 : sec.bpm;
        if (!bs.length) { out.push({ name: sec.name, trueBpm, n: 0 }); continue; }
        const d = bs.map((b) => nearestDelta(T.beatTimes, b.t) * 1000);
        const trueBeats = T.beatTimes.filter((t) => t >= from && t < sec.end).length;
        out.push({
            name: sec.name, kick: sec.kick, trueBpm, n: bs.length,
            bpm: median(bs.map((b) => b.bpm)), ratio: median(bs.map((b) => b.bpm)) / trueBpm,
            medAbsMs: median(d.map(Math.abs)), p90AbsMs: quantile(d.map(Math.abs), 0.9), biasMs: mean(d),
            countRatio: trueBeats ? bs.length / trueBeats : NaN,
            conf: mean(bs.map((b) => b.conf)), states: [...new Set(bs.map((b) => b.state))].join('/')
        });
    }
    return out;
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
    const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCENARIOS);
    const variants = [{ gainDb: 0 }];
    for (const name of names) {
        for (const v of variants) {
            const set = renderSet(SCENARIOS[name]({ sampleRate: 44100, ...v }));
            const run = runTempo(set);
            console.log(`\n${name}  (gain ${v.gainDb} dB)  first lock at ${run.lockTime == null ? 'never' : run.lockTime.toFixed(1) + ' s'}`);
            for (const s of scoreTempo(set, run)) {
                if (!s.n) { console.log(`   ${s.name.padEnd(7)} true ${String(s.trueBpm).padStart(5)} | no beats after lock`); continue; }
                console.log(`   ${s.name.padEnd(7)} true ${s.trueBpm.toFixed(1).padStart(5)} | bpm ${s.bpm.toFixed(2).padStart(7)} (x${s.ratio.toFixed(3)}) | beat error median ${s.medAbsMs.toFixed(1).padStart(5)} ms  p90 ${s.p90AbsMs.toFixed(1).padStart(6)} ms  bias ${s.biasMs.toFixed(1).padStart(6)} ms | beats ${String(s.n).padStart(3)} (x${s.countRatio.toFixed(2)}) | conf ${s.conf.toFixed(2)} ${s.states}`);
            }
        }
    }
}
