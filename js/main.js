/**
 * NetRunner Protocol — entry point.
 *
 * One loop drives everything. The simulation advances in fixed steps of 1/60 s, however fast
 * the display refreshes, so the picture behaves the same at 60, 120 or 144 Hz:
 *
 *   step:  Analysis (audio -> State, events) -> AutoPilot (events -> faders) -> Renderer.step (effects -> grid)
 *   frame: Renderer.draw, and a few times per second the read-outs
 */
import { State, STEPS_PER_SECOND } from './state.js';
import { AudioInput } from './audio/audioInput.js';
import { Analysis } from './audio/analysis.js';
import { AutoPilot } from './logic/autopilot.js';
import { Renderer } from './visuals/renderer.js';
import { Controls } from './ui/controls.js';

const STEP_MS = 1000 / STEPS_PER_SECOND;
const MAX_STEPS_PER_FRAME = 4;        // after a hiccup, catch up a little; after a long pause, just carry on
const UI_INTERVAL_MS = 80;

let lastFrame = 0;
let backlog = 0;
let lastUi = 0;

function step() {
    State.time += 1 / STEPS_PER_SECOND;
    const events = Analysis.update(AudioInput.now);
    AutoPilot.update(events);
    Renderer.step();
    if (State.beat.isBeat) Controls.flashBeat();
}

function frame(now) {
    requestAnimationFrame(frame);
    backlog += Math.min(now - lastFrame, 250);
    lastFrame = now;
    let steps = 0;
    while (backlog >= STEP_MS && steps < MAX_STEPS_PER_FRAME) {
        step();
        backlog -= STEP_MS;
        steps++;
    }
    if (steps === MAX_STEPS_PER_FRAME) backlog = 0;
    if (steps > 0) Renderer.draw();
    if (now - lastUi >= UI_INTERVAL_MS) {
        lastUi = now;
        Controls.render();
    }
}

function boot() {
    try {
        Renderer.init();
        Controls.init();
        AudioInput.onFrame = (data) => Analysis.ingest(data);
        lastFrame = performance.now();
        requestAnimationFrame(frame);
    } catch (err) {
        console.error('[NetRunner] failed to start', err);
        const status = document.getElementById('liveStatus');
        if (status) { status.textContent = 'Failed to start: ' + err.message; status.className = 'live-status error'; }
    }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
