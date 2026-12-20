/** Motion: scan line, traffic, runners. */
import { State } from '../../state.js';
import { Colors } from '../colors.js';
import { NetRunner } from '../agents.js';

let scannerPos = 0;
let runners = [];

export function resetKinetic() { scannerPos = 0; runners = []; }

/** A vertical line sweeping left to right; faster with more energy. */
export function renderScan(grid, cols, rows, w) {
    if (w <= 0.01) return;
    scannerPos += (0.5 + State.energy * 2) * State.globalSpeed;
    if (scannerPos > cols + 10) scannerPos = -10;
    const x = Math.floor(scannerPos);
    if (x < 0 || x >= cols) return;
    const color = Colors.getGroupColor('kinetic');
    const brightness = w * (0.6 + State.energy * 0.4);
    for (let y = 0; y < rows; y++) {
        grid[x][y].brightness = brightness;
        grid[x][y].color = color;
    }
}

/** Broken horizontal lines, in two colours depending on direction. */
export function renderTraffic(grid, cols, rows, w) {
    if (w <= 0.01) return;
    if (Math.random() < 0.05 * w) {
        const y = Math.floor(Math.random() * rows);
        const color = Math.random() > 0.5 ? Colors.getGroupColor('kinetic') : { ...Colors.palette.primary };
        for (let x = 0; x < cols; x++) {
            if (Math.random() > 0.7) continue;
            grid[x][y].brightness = 0.8 * w;
            grid[x][y].color = color;
        }
    }
}

/** Random walkers leaving a trail. */
export function renderRunners(grid, cols, rows, w) {
    if (w <= 0.01) { runners = []; return; }
    if (Math.random() < 0.2 * w * State.energy) {
        const runner = new NetRunner(cols, rows);
        runner.color = Colors.getGroupColor('kinetic');
        runners.push(runner);
    }
    for (let i = runners.length - 1; i >= 0; i--) {
        runners[i].update(grid, cols, rows);
        if (!runners[i].active) runners.splice(i, 1);
    }
}
