/** Effects that disturb what is already on the grid: shred, glitch, warp, inverse, prism, zap. */
import { State } from '../../state.js';
import { Colors } from '../colors.js';

const WHITE = { r: 255, g: 255, b: 255 };
const GREY = { r: 50, g: 50, b: 50 };
const ZAP_COLORS = [{ r: 0, g: 255, b: 255 }, { r: 255, g: 255, b: 0 }, { r: 255, g: 255, b: 255 }];   // electric: cyan, yellow, white

/** A whole row turns into random-brightness cells. */
export function renderShred(grid, cols, rows, w) {
    if (w <= 0.01) return;
    if (Math.random() < w * 0.5) {
        const y = Math.floor(Math.random() * rows);
        const color = Colors.getGroupColor('disruptive');
        for (let x = 0; x < cols; x++) {
            grid[x][y].brightness = Math.random();
            grid[x][y].color = color;
        }
    }
}

/** Small rectangles of mis-sized cells. */
export function renderGlitch(grid, cols, rows, w) {
    if (w <= 0.01) return;
    if (Math.random() < 0.2 * w * State.energy) {
        const rw = Math.floor(Math.random() * 4) + 2, rh = Math.floor(Math.random() * 4) + 2;
        const rx = Math.floor(Math.random() * Math.max(1, cols - rw)), ry = Math.floor(Math.random() * Math.max(1, rows - rh));
        const color = Colors.getGroupColor('disruptive');
        for (let x = rx; x < Math.min(cols, rx + rw); x++) {
            for (let y = ry; y < Math.min(rows, ry + rh); y++) {
                const cell = grid[x][y];
                cell.brightness = 1;
                cell.color = color;
                cell.scale = Math.random() > 0.5 ? 0.5 : 1.2;
            }
        }
    }
}

/** A diagonal wave that makes lit cells swell and shrink. */
export function renderWarp(grid, cols, rows, w) {
    if (w <= 0.01) return;
    const time = State.time * 25;
    for (let x = 0; x < cols; x++) {
        for (let y = 0; y < rows; y++) {
            const cell = grid[x][y];
            if (cell.brightness > 0.1) cell.scale = Math.sin(x * 0.5 + y * 0.5 + time) > 0.5 ? 1 + w * 0.5 : 1 - w * 0.3;
        }
    }
}

/** Inverts the brightness of a large block: dark areas flash white, lit ones go dark. */
export function renderInverse(grid, cols, rows, w) {
    if (w <= 0.01) return;
    if (Math.random() < 0.1 * w) {
        const rw = Math.min(cols, Math.floor(Math.random() * (cols / 2)) + 5), rh = Math.min(rows, Math.floor(Math.random() * (rows / 2)) + 5);
        const rx = Math.floor(Math.random() * Math.max(1, cols - rw)), ry = Math.floor(Math.random() * Math.max(1, rows - rh));
        for (let x = rx; x < rx + rw; x++) {
            for (let y = ry; y < ry + rh; y++) {
                const cell = grid[x][y];
                cell.brightness = 1 - cell.brightness;
                cell.color = cell.brightness > 0.5 ? WHITE : GREY;
                cell.scale = 1;
            }
        }
    }
}

/**
 * A sparkle over what is lit: a band of light sweeps across the grid and turns the cells it crosses
 * towards white, the cells breathe in size, and a few catch a rainbow hue.
 */
export function renderPrism(grid, cols, rows, w) {
    if (w <= 0.01) return;
    const time = State.time * 5;
    for (let x = 0; x < cols; x++) {
        for (let y = 0; y < rows; y++) {
            const cell = grid[x][y];
            if (cell.brightness <= 0.05) continue;
            const wave = Math.sin(time + x * 0.1 + y * 0.1);
            cell.scale = Math.max(0.5, 1 + wave * w * 0.5);
            const band = Math.sin(time * 0.8 - (x + y) * 0.25);
            if (band > 0.6) {
                const lift = ((band - 0.6) / 0.4) * w;
                const c = cell.color, k = lift * 0.7;
                cell.color = { r: c.r + (255 - c.r) * k, g: c.g + (255 - c.g) * k, b: c.b + (255 - c.b) * k };
                if (cell.brightness < 0.5 + 0.5 * lift) cell.brightness = 0.5 + 0.5 * lift;
            } else if (Math.random() < w * 0.05) cell.color = Colors.hsl(Math.random() * 360, 1, 0.6);
        }
    }
}

/** Clusters of 3x3 electric cells. */
export function renderZap(grid, cols, rows, w) {
    if (w <= 0.01) return;
    if (Math.random() < 0.3 * w) {
        const clusters = Math.floor(Math.random() * 3) + 1;
        for (let i = 0; i < clusters; i++) {
            const rx = Math.floor(Math.random() * cols), ry = Math.floor(Math.random() * rows);
            for (let x = Math.max(0, rx - 1); x <= Math.min(cols - 1, rx + 1); x++) {
                for (let y = Math.max(0, ry - 1); y <= Math.min(rows - 1, ry + 1); y++) {
                    const cell = grid[x][y];
                    cell.brightness = 1;
                    cell.scale = 0.5 + Math.random();
                    cell.color = ZAP_COLORS[Math.floor(Math.random() * ZAP_COLORS.length)];
                }
            }
        }
    }
}
