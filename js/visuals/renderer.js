/**
 * Renderer — the grid of cells, and the canvas it is drawn on.
 *
 *   step()  one simulation step: effects write into the grid, cells fade
 *   draw()  paint the grid (once per frame, only if something stepped)
 *
 * Keeping the two apart is what makes the picture behave the same on a 60, 120 or 144 Hz display.
 * Where WebGL2 works the grid is drawn on the graphics card (glRenderer.js), which can add the glow of
 * the GLOW layer; elsewhere it is drawn on a 2D canvas, the same picture without the glow.
 */
import { State } from '../state.js';
import { Cell } from './agents.js';
import { Colors } from './colors.js';
import { renderEmbers, renderRain, renderNoise, resetAtmospheric } from './effects/Atmospheric.js';
import { renderScan, renderTraffic, renderRunners, resetKinetic } from './effects/Kinetic.js';
import { renderSonar, renderBloom, triggerShockwave, renderShockwaves, renderCrosshair, renderSparks, resetReactive } from './effects/Reactive.js';
import { renderShred, renderGlitch, renderWarp, renderInverse, renderPrism, renderZap } from './effects/Disruptive.js';
import { createGlRenderer } from './glRenderer.js';

const MAX_PIXEL_RATIO = 2;       // sharp on Retina without quadrupling the work on denser screens
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export const Renderer = {
    canvas: null,
    ctx: null,
    cellSize: 30,
    cols: 0,
    rows: 0,
    grid: [],
    _width: 0,
    _height: 0,
    gpu: null,            // the WebGL2 renderer
    _usingGpu: null,      // the WebGL2 canvas is the one showing
    _paceDue: 0,          // steps the moving effects are owed (they run at State.pace)

    init() {
        this.canvas = document.getElementById('vj-canvas');
        if (!this.canvas) throw new Error('Canvas #vj-canvas not found');
        this.ctx = this.canvas.getContext('2d');
        this.gpu = createGlRenderer();
        State.glowAvailable = this.gpu.init(this.canvas.parentElement);
        Colors.init();
        window.addEventListener('resize', () => this.resize());
        this.resize();
    },

    /** Rebuild the grid for the current window size and cell size. */
    resize() {
        if (!this.canvas) return;
        const ratio = Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio || 1);
        this._width = window.innerWidth;
        this._height = window.innerHeight;
        this.canvas.width = Math.round(this._width * ratio);
        this.canvas.height = Math.round(this._height * ratio);
        this.canvas.style.width = this._width + 'px';
        this.canvas.style.height = this._height + 'px';
        this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        this.gpu.resize(this._width, this._height, ratio);

        const size = Number(State.gridResolution);
        this.cellSize = size > 4 ? size : 30;
        this.cols = Math.max(1, Math.ceil(this._width / this.cellSize));
        this.rows = Math.max(1, Math.ceil(this._height / this.cellSize));
        this.grid = [];
        for (let x = 0; x < this.cols; x++) {
            const column = [];
            for (let y = 0; y < this.rows; y++) column.push(new Cell(x, y));
            this.grid.push(column);
        }
        // Effects keep positions that belong to the old grid: start them afresh.
        resetAtmospheric(); resetKinetic(); resetReactive();
    },

    /** One simulation step. */
    step() {
        const grid = this.grid, cols = this.cols, rows = this.rows, layer = State.layerCurrent;
        Colors.update();

        // --- shockwaves: one burst per kick ---
        const kick = State.hits.kick;
        if (kick > 0 && layer.shockwave > 0.01) {
            // Low hits that fall between beats (an off-beat bass note) get a single wave; the kick on the beat
            // gets the full burst. Without a locked clock every hit counts as on the beat.
            const beat = State.beat;
            const onBeat = !beat.locked || beat.phase < 0.2 || beat.phase > 0.85;
            let count = 1;
            if (onBeat && kick > 0.8 && State.energy > 0.88) count = 2;      // a hard kick in a loud passage
            if (onBeat && State.energy > 0.95) count = 3;                    // clearly above the usual peaks: drops, accents
            if (Math.random() < (layer.shockwave > 0.5 ? 1 : layer.shockwave * 2)) {
                for (let i = 0; i < count; i++) triggerShockwave(cols, rows, 1);
            }
        } else if (!kick && State.layerOverrides.shockwave !== -1 && (State.autoMode || layer.shockwave > 0.01)) {
            // Sustained bass with no highs: a few faint waves keep the picture alive between kicks.
            if (State.levels.bass > 0.6 && State.levels.treble < 0.45 && Math.random() < clamp01((State.levels.bass - 0.5) / 0.5) * 0.022) {
                triggerShockwave(cols, rows, 0.35);
            }
        }
        if (State.impact > 0) {                               // a drop: three full waves at once
            State.impact = 0;
            if (State.layerOverrides.shockwave !== -1) for (let i = 0; i < 3; i++) triggerShockwave(cols, rows, 1);
        }
        renderShockwaves(grid, cols, rows);

        // The moving effects run at the pace of the drums: in a half-time or sparse stretch they skip steps,
        // so they move and spawn more slowly. The drums, sonar (on the beat) and the filters keep every step.
        this._paceDue += State.pace;
        const paced = this._paceDue >= 1;
        if (paced) this._paceDue -= 1;
        if (paced) {
            renderEmbers(grid, cols, rows, layer.embers);
            renderTraffic(grid, cols, rows, layer.traffic);
            renderScan(grid, cols, rows, layer.scan);
            renderRain(grid, cols, rows, layer.rain);
        }
        renderSonar(grid, cols, rows, layer.sonar);
        if (paced) {
            renderBloom(grid, cols, rows, layer.bloom);
            renderRunners(grid, cols, rows, layer.runners);
            renderNoise(grid, cols, rows, layer.noise);
            renderShred(grid, cols, rows, layer.shred);
            renderGlitch(grid, cols, rows, layer.glitch);
        }
        renderCrosshair(grid, cols, rows, layer.crosshair);
        renderSparks(grid, cols, rows, layer.sparks);
        renderWarp(grid, cols, rows, layer.warp);
        renderInverse(grid, cols, rows, layer.inverse);
        renderPrism(grid, cols, rows, layer.prism);
        renderZap(grid, cols, rows, layer.zap);

        // --- fade. Heavy bass slows the fade so the picture keeps its weight between beats. ---
        const bassHold = clamp01((State.levels.bass - 0.45) / 0.55);
        const decay = Math.max(0.018, 0.05 + State.energy * 0.04 - bassHold * 0.028);
        for (let x = 0; x < cols; x++) {
            const column = grid[x];
            for (let y = 0; y < rows; y++) column[y].update(decay);
        }
    },

    /** Paint the grid. */
    draw() {
        const size = this.cellSize, cols = this.cols, rows = this.rows, gain = State.master;
        let gpu = this.gpu.ready;
        if (gpu !== this._usingGpu) this._show(gpu);
        if (gpu && !this.gpu.draw(this.grid, cols, rows, size, gain, clamp01(State.layerCurrent.glow))) {
            this._show(false);                                // the graphics card let go of the context
            gpu = false;
        }
        if (gpu) return;
        const ctx = this.ctx;
        ctx.globalCompositeOperation = 'source-over';
        ctx.clearRect(0, 0, this._width, this._height);
        ctx.globalCompositeOperation = 'lighter';             // overlapping cells add up
        for (let x = 0; x < cols; x++) {
            const column = this.grid[x];
            for (let y = 0; y < rows; y++) column[y].draw(ctx, size, cols, gain);
        }
        ctx.globalCompositeOperation = 'source-over';
    },

    /** Show the WebGL2 canvas or the 2D one. */
    _show(gpu) {
        this._usingGpu = gpu;
        if (this.gpu.canvas) this.gpu.canvas.style.display = gpu ? 'block' : 'none';
        this.canvas.style.display = gpu ? 'none' : 'block';
    }
};
