// Scores the whole chain (levels, kicks, beat clock, structure, key) against synthetic sets with known structure.
// Run: node tools/bench/bench-structure.mjs [scenario ...]
import { pathToFileURL } from 'node:url';
import { renderSet, SCENARIOS } from './synth.mjs';
import { extractFrames } from './lib.mjs';
import { FRAME } from '../../js/audio/dsp/featureExtractor.js';
import { AudioBrain } from '../../js/audio/dsp/audioBrain.js';

export function runBrain(set, { tickHz = 60, transport = 0.005 } = {}) {
    const { frames, frameRate } = extractFrames(set.samples, set.sampleRate);
    const brain = new AudioBrain(frameRate);
    const events = [], timeline = [];
    let fi = 0;
    for (let k = 0; k / tickHz < set.truth.duration; k++) {
        const now = k / tickHz;
        while (fi < frames.length && frames[fi][FRAME.T] <= now - transport) brain.pushFrame(frames[fi++]);
        for (const ev of brain.tick(now)) events.push({ ...ev, at: now });
        timeline.push({ t: now, state: brain.structure.state, vibe: brain.structure.vibe, energy: brain.analyzer.energySlow, phraseBeat: brain.phraseBeat, bpm: brain.tempo.bpm, key: brain.key.key ? brain.key.key + ' ' + brain.key.scale : null });
    }
    return { events, timeline, brain };
}

export function scoreStructure(set, run) {
    const T = set.truth;
    const drops = run.events.filter((e) => e.type === 'drop');
    const hitDrops = T.drops.filter((d) => drops.some((e) => Math.abs(e.time - d) < 0.12)).length;
    const falseDrops = drops.filter((e) => !T.drops.some((d) => Math.abs(e.time - d) < 0.12)).length;
    const dropLatency = T.drops.map((d) => { const e = drops.find((x) => Math.abs(x.time - d) < 0.12); return e ? (e.at - d) * 1000 : null; }).filter((x) => x !== null);
    const sections = T.sections.map((sec) => {
        const tl = run.timeline.filter((p) => p.t >= sec.start && p.t < sec.end);
        const share = {}; for (const p of tl) share[p.state] = (share[p.state] || 0) + 1;
        const breakShare = ((share.BREAK || 0) + (share.BUILDUP || 0)) / tl.length;
        const vibes = {}; for (const p of tl) vibes[p.vibe] = (vibes[p.vibe] || 0) + 1;
        return { name: sec.name, kind: sec.kind, share, breakShare, tl: tl.length, vibes };
    });
    // phrase alignment: beats flagged phraseBeat % 16 === 0 after the first drop should sit on true 16-beat boundaries (measured from that drop)
    let phrase = null;
    if (T.drops.length) {
        const d0 = T.drops[0];
        const iDrop = T.beatTimes.findIndex((t) => Math.abs(t - d0) < 0.02);
        const marks = run.events.filter((e) => e.type === 'beat' && e.time > d0 + 1 && e.phraseBeat % 16 === 0);
        const ok = marks.filter((m) => { const j = T.beatTimes.findIndex((t) => Math.abs(t - m.time) < 0.08); return j >= 0 && (j - iDrop) % 16 === 0; }).length;
        phrase = { marks: marks.length, ok };
    }
    const keys = {}; for (const p of run.timeline) if (p.key) keys[p.key] = (keys[p.key] || 0) + 1;
    let keyChanges = 0; for (let i = 1; i < run.timeline.length; i++) if (run.timeline[i].key && run.timeline[i - 1].key && run.timeline[i].key !== run.timeline[i - 1].key) keyChanges++;
    return { hitDrops, trueDrops: T.drops.length, falseDrops, dropLatency, sections, phrase, keys, keyChanges };
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
    const pct = (v) => (100 * v).toFixed(0) + '%';
    const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCENARIOS);
    for (const name of names) {
        const set = renderSet(SCENARIOS[name]({ sampleRate: 44100 }));
        const run = runBrain(set);
        const s = scoreStructure(set, run);
        console.log(`\n${name}: drops ${s.hitDrops}/${s.trueDrops} found, ${s.falseDrops} false` + (s.dropLatency.length ? `, reported ${s.dropLatency.map((x) => x.toFixed(0)).join('/')} ms after the kick` : '') + (s.phrase ? ` | phrase marks on a true 16-beat boundary: ${s.phrase.ok}/${s.phrase.marks}` : '') + ` | key ${Object.entries(s.keys).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ' ' + pct(v / run.timeline.length)).join(', ') || 'none'} (${s.keyChanges} changes)`);
        for (const sec of s.sections) {
            const sh = Object.entries(sec.share).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${pct(v / sec.tl)}`).join(', ');
            const vb = Object.entries(sec.vibes).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${pct(v / sec.tl)}`).join(', ');
            console.log(`   ${sec.name.padEnd(7)} (${sec.kind.padEnd(7)}) ${sh.padEnd(52)} | vibe ${vb}`);
        }
    }
}
