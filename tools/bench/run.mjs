/**
 * Test bench. No browser needed, no dependencies.
 *
 *   node tools/bench/run.mjs            everything (also: npm test)
 *   node tools/bench/run.mjs house128   only the audio scenarios named
 *
 * It renders synthetic sets with a known structure (synth.mjs), runs them through the same
 * analysis code the app uses, and checks the result against the truth:
 *   - tempo and beat position, at full volume and 40 dB quieter (must not matter);
 *   - kick detection;
 *   - breakdowns and drops.
 * Then it checks the autopilot's rules (test-autopilot.mjs).
 * Exit code 1 if any check fails.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { renderSet, SCENARIOS } from './synth.mjs';
import { runTempo, scoreTempo } from './bench-tempo.mjs';
import { runBrain, scoreStructure } from './bench-structure.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const only = process.argv.slice(2);
const names = only.length ? only : Object.keys(SCENARIOS);
let failures = 0;
const verdict = (ok) => { if (!ok) failures++; return ok ? 'ok' : 'FAIL'; };

// What each scenario is allowed to do that the generic rules would flag.
const NOTES = {
    dnb174: { note: 'locks at half tempo (87 for 174): fine, the pulse still sits on the beat' },
    pitchRide: { loosePhase: ['ride'], note: 'beat position may lag a little while the tempo is being ridden' },
    ambient: { noBeat: true, note: 'no beat: the clock must stay unlocked' }
};

/** Run a self-contained test file; print its last line, or everything if it failed. */
function runFile(file) {
    if (only.length) { console.log('(skipped: scenario filter given)'); return; }
    const r = spawnSync(process.execPath, [path.join(here, file)], { encoding: 'utf8' });
    console.log(r.stdout.trim().split('\n').slice(-1)[0]);
    if (r.status !== 0) { failures++; console.log(r.stdout, r.stderr); }
}

console.log('== 1. DSP front end ==');
runFile('test-extractor.mjs');

console.log('\n== 2. Tempo and beat position ==');
console.log('scenario      volume   lock    tempo found (true)         beat error, groove sections   verdict');
for (const name of names) {
    const rules = NOTES[name] || {};
    for (const gainDb of [0, -40]) {
        const set = renderSet(SCENARIOS[name]({ sampleRate: 44100, gainDb }));
        const run = runTempo(set);
        if (rules.noBeat) {
            console.log(`${name.padEnd(13)} ${(gainDb + ' dB').padStart(6)}   ${run.lockTime == null ? 'never' : run.lockTime.toFixed(1) + ' s'}   -                          -                             ${verdict(run.lockTime == null)}`);
            continue;
        }
        const sections = scoreTempo(set, run).filter((s) => s.n > 4 && s.kick);
        const ratioOk = (s) => [1, 0.5, 2].some((k) => Math.abs(s.ratio / k - 1) < 0.006) || (rules.loosePhase || []).includes(s.name);
        const strict = sections.filter((s) => !(rules.loosePhase || []).includes(s.name));
        const worst = Math.max(...strict.map((s) => s.medAbsMs));
        const ok = run.lockTime != null && run.lockTime < 12 && sections.every(ratioOk) && worst < 20;
        const found = [...new Set(sections.map((s) => `${s.bpm.toFixed(1)} (${s.trueBpm})`))].join(', ');
        console.log(`${name.padEnd(13)} ${(gainDb + ' dB').padStart(6)}   ${(run.lockTime == null ? 'never' : run.lockTime.toFixed(1) + ' s').padEnd(6)}  ${found.padEnd(26)} median up to ${worst.toFixed(1).padStart(5)} ms          ${verdict(ok)}`);
    }
}

console.log('\n== 3. Kicks, breakdowns and drops ==');
console.log('scenario      drops found   false   breakdown recognised   groove kept   key            verdict');
for (const name of names) {
    const rules = NOTES[name] || {};
    const set = renderSet(SCENARIOS[name]({ sampleRate: 44100 }));
    const s = scoreStructure(set, runBrain(set));
    const breaks = s.sections.filter((x) => x.kind === 'break'), grooves = s.sections.filter((x) => x.kind === 'groove');
    const breakShare = breaks.length ? Math.min(...breaks.map((x) => x.breakShare)) : null;
    const grooveShare = grooves.length ? Math.min(...grooves.map((x) => 1 - x.breakShare)) : null;
    const ok = s.hitDrops === s.trueDrops && s.falseDrops <= (rules.extraDrops || 0) && (breakShare === null || breakShare >= 0.7) && (grooveShare === null || grooveShare >= 0.85);
    const key = Object.entries(s.keys).sort((a, b) => b[1] - a[1])[0];
    console.log(`${name.padEnd(13)} ${(s.hitDrops + '/' + s.trueDrops).padEnd(13)} ${String(s.falseDrops).padEnd(7)} ${(breakShare === null ? '-' : (100 * breakShare).toFixed(0) + '% of it').padEnd(22)} ${(grooveShare === null ? '-' : (100 * grooveShare).toFixed(0) + '%').padEnd(13)} ${(key ? key[0] : '-').padEnd(14)} ${verdict(ok)}`);
}

for (const [name, rules] of Object.entries(NOTES)) if (names.includes(name)) console.log(`   note on ${name}: ${rules.note}`);

console.log('\n== 4. Autopilot rules ==');
runFile('test-autopilot.mjs');

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
