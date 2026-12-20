/** Atmosphere and texture: embers, rain, noise. Every effect writes into the shared grid, weighted by `w` (0..1). */
import { State } from '../../state.js';
import { Colors } from '../colors.js';

let embers = [];

export function resetAtmospheric() { embers = []; }

/** Slow horizontal streaks drifting in from the edges. */
export function renderEmbers(grid, cols, rows, w) {
    if (w <= 0.01) return;
    if (Math.random() < 0.5 * w) {
        embers.push({
            x: Math.random() < 0.5 ? 0 : cols,
            y: Math.random() * rows,
            vx: (Math.random() * 0.4 + 0.1) * (Math.random() < 0.5 ? 1 : -1),
            vy: (Math.random() - 0.5) * 0.1,
            life: 1,
            size: Math.random() > 0.8 ? 2 : 1
        });
    }
    for (let i = embers.length - 1; i >= 0; i--) {
        const p = embers[i];
        p.x += p.vx * (1 + State.energy) * State.globalSpeed;
        p.y += p.vy * State.globalSpeed;
        p.life -= 0.01;
        if (p.life <= 0 || p.x < -5 || p.x > cols + 5) { embers.splice(i, 1); continue; }

        const gy = Math.floor(p.y);
        if (gy < 0 || gy >= rows) continue;
        const trail = Math.floor(p.size + Math.abs(p.vx) * 5);
        for (let k = 0; k < trail; k++) {
            const tx = Math.floor(p.x - k * Math.sign(p.vx));
            if (tx < 0 || tx >= cols) continue;
            const brightness = p.life * w * (1 - k / trail);
            const cell = grid[tx][gy];
            if (cell.brightness < brightness) {
                cell.brightness = brightness;
                cell.color = Colors.getGroupColor('atmospheric');
            }
        }
    }
}

/** Scattered cells lighting up in one random column at a time. */
export function renderRain(grid, cols, rows, w) {
    if (w <= 0.01) return;
    if (Math.random() < 0.3 * w) {
        const x = Math.floor(Math.random() * cols);
        const drops = 4 + Math.floor(Math.random() * 8);
        const color = { ...Colors.palette.primary };
        for (let i = 0; i < drops; i++) {
            const cell = grid[x][Math.floor(Math.random() * rows)];
            cell.brightness = w;
            cell.color = color;
        }
    }
}

/** Small bright dots; denser with more energy. */
export function renderNoise(grid, cols, rows, w) {
    if (w <= 0.01 || State.energy < 0.3) return;
    const count = Math.floor(State.energy * 20 * w);
    const color = { ...Colors.palette.highlight };
    for (let i = 0; i < count; i++) {
        const cell = grid[Math.floor(Math.random() * cols)][Math.floor(Math.random() * rows)];
        cell.brightness = w;
        cell.color = color;
        cell.scale = 0.5;
    }
}
