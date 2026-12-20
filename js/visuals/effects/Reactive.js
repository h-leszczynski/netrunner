/** Effects driven directly by the beat and by drum hits: sonar, bloom, shockwaves, crosshair, sparks. */
import { State } from '../../state.js';
import { Colors } from '../colors.js';

let sonarRadius = 0;
let shockwaves = [];
let crosshairs = [];
let sparks = [];

export function resetReactive() { sonarRadius = 0; shockwaves = []; crosshairs = []; sparks = []; }

/** A square ring growing from the centre, restarted on every beat and fading with the beat's pulse. */
export function renderSonar(grid, cols, rows, w) {
    if (w <= 0.01) return;
    if (State.beat.isBeat) sonarRadius = 0;
    sonarRadius = Math.min(sonarRadius + 0.5 * State.globalSpeed, cols + rows);     // bounded even if no beat ever comes
    if (State.energy < 0.2) return;
    const cx = Math.floor(cols / 2), cy = Math.floor(rows / 2), r = Math.floor(sonarRadius);
    const brightness = w * Math.max(0, 1 - r / (cols / 1.5)) * State.beat.pulse;
    if (brightness <= 0) return;
    const color = Colors.getGroupColor('reactive');
    const ring = (x, y) => {
        if (x < 0 || x >= cols || y < 0 || y >= rows) return;
        const cell = grid[x][y];
        if (cell.brightness < 1) { cell.brightness = brightness; cell.color = color; }
    };
    for (let x = cx - r; x <= cx + r; x++) { ring(x, cy - r); ring(x, cy + r); }
    for (let y = cy - r + 1; y <= cy + r - 1; y++) { ring(cx - r, y); ring(cx + r, y); }
}

/** Small crosses popping up at random places. */
export function renderBloom(grid, cols, rows, w) {
    if (w <= 0.01) return;
    if (State.energy > 0.3 && Math.random() < 0.08 * w) {
        const cx = Math.floor(Math.random() * cols), cy = Math.floor(Math.random() * rows);
        const color = Colors.getGroupColor('melodic');
        for (let i = -2; i <= 2; i++) {
            if (cx + i >= 0 && cx + i < cols) { grid[cx + i][cy].brightness = w; grid[cx + i][cy].color = color; }
            if (cy + i >= 0 && cy + i < rows) { grid[cx][cy + i].brightness = w; grid[cx][cy + i].color = color; }
        }
        grid[cx][cy].scale = 2;
        grid[cx][cy].color = { r: 255, g: 255, b: 255 };
    }
}

/**
 * Start a shockwave (a hollow square that flashes and fades) at a random place.
 * @param {number} strength 0..1, scales how long it lasts
 */
export function triggerShockwave(cols, rows, strength = 1) {
    // When the bass dominates and the highs are absent, waves get bigger and last longer:
    // they fill the space the hi-hat sparks would otherwise occupy.
    const bassHeavy = State.levels.bass > 0.6 && State.levels.treble < 0.45;
    const loud = State.levels.bass > 0.9;
    shockwaves.push({
        x: Math.floor(Math.random() * cols),
        y: Math.floor(Math.random() * rows),
        r: bassHeavy ? (loud ? 6 : 4) : (loud ? 3 : 2),
        life: Math.max(0.35, Math.min(1, strength)),
        decay: bassHeavy ? 0.055 : 0.1
    });
}

export function renderShockwaves(grid, cols, rows) {
    if (!shockwaves.length) return;
    const color = { ...Colors.palette.highlight };
    const plot = (x, y, b) => {
        if (x < 0 || x >= cols || y < 0 || y >= rows) return;
        const cell = grid[x][y];
        if (cell.brightness < b) { cell.brightness = b; cell.color = color; cell.scale = 1.1; }
    };
    for (let i = shockwaves.length - 1; i >= 0; i--) {
        const wave = shockwaves[i];
        wave.life -= wave.decay;
        if (wave.life <= 0) { shockwaves.splice(i, 1); continue; }
        const b = Math.min(1.5, wave.life * 2), r = wave.r;
        for (let x = wave.x - r; x <= wave.x + r; x++) { plot(x, wave.y - r, b); plot(x, wave.y + r, b); }
        for (let y = wave.y - r + 1; y <= wave.y + r - 1; y++) { plot(wave.x - r, y, b); plot(wave.x + r, y, b); }
    }
}

/** Full-width and full-height lines crossing at a random point: one flash per clap. */
export function renderCrosshair(grid, cols, rows, w) {
    if (w >= 0.1 && Math.random() < 0.08 * w) {
        crosshairs.push({ x: Math.floor(Math.random() * cols), y: Math.floor(Math.random() * rows), life: 1, color: { ...Colors.palette.highlight } });
    }
    for (let i = crosshairs.length - 1; i >= 0; i--) {
        const c = crosshairs[i];
        c.life -= 0.1;
        if (c.life <= 0 || c.x >= cols || c.y >= rows) { crosshairs.splice(i, 1); continue; }
        const b = c.life * Math.max(w, 0.1) * 2;
        for (let x = 0; x < cols; x++) { const cell = grid[x][c.y]; if (cell.brightness < b) { cell.brightness = b; cell.color = c.color; } }
        for (let y = 0; y < rows; y++) { const cell = grid[c.x][y]; if (cell.brightness < b) { cell.brightness = b; cell.color = c.color; } }
    }
}

/** Short vertical flashes: more and faster with busier hi-hats. */
export function renderSparks(grid, cols, rows, w) {
    if (w > 0.05) {
        const count = Math.floor(w * 4);
        for (let i = 0; i < count; i++) {
            sparks.push({ x: Math.floor(Math.random() * cols), y: Math.floor(Math.random() * rows), life: 1, speed: 0.1 + w * 0.2 });
        }
    }
    if (!sparks.length) return;
    const white = { r: 255, g: 255, b: 255 };
    for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.life -= s.speed;
        if (s.life <= 0 || s.x >= cols) { sparks.splice(i, 1); continue; }
        const b = s.life * Math.max(w, 0.3) * 1.5;
        for (let k = -1; k <= 1; k++) {
            const y = s.y + k;
            if (y < 0 || y >= rows) continue;
            const cell = grid[s.x][y];
            if (cell.brightness < b) { cell.brightness = b; cell.color = white; }
        }
    }
}
