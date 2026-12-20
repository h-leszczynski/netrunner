/**
 * Colors — the palette the effects paint with.
 *
 * The palette glides towards a target (never jumps). Two optional behaviours, both off by default:
 *   - vibe palettes : the target palette follows the vibe of the music
 *   - key reactivity: the whole palette is rotated in hue according to the musical key
 */
import { State } from '../state.js';

const PALETTES = {
    cyber:     { primary: { r: 5, g: 255, b: 255 },   secondary: { r: 255, g: 0, b: 120 },  highlight: { r: 255, g: 255, b: 255 }, bg: { r: 0, g: 0, b: 0 } },      // ultra cyan / shocking pink
    tokyo:     { primary: { r: 180, g: 0, b: 255 },   secondary: { r: 0, g: 255, b: 180 },  highlight: { r: 255, g: 255, b: 255 }, bg: { r: 5, g: 0, b: 15 } },     // electric purple / neon mint
    glitch:    { primary: { r: 255, g: 255, b: 0 },   secondary: { r: 0, g: 100, b: 255 },  highlight: { r: 255, g: 255, b: 255 }, bg: { r: 10, g: 0, b: 10 } },    // laser yellow / electric blue
    toxic:     { primary: { r: 50, g: 255, b: 0 },    secondary: { r: 255, g: 80, b: 0 },   highlight: { r: 200, g: 255, b: 0 },   bg: { r: 0, g: 10, b: 0 } },     // poison green / blaze orange
    matrix:    { primary: { r: 0, g: 255, b: 70 },    secondary: { r: 0, g: 50, b: 20 },    highlight: { r: 200, g: 255, b: 200 }, bg: { r: 0, g: 5, b: 0 } },      // hacker green
    vapor:     { primary: { r: 255, g: 120, b: 230 }, secondary: { r: 120, g: 80, b: 255 }, highlight: { r: 0, g: 255, b: 255 },   bg: { r: 15, g: 0, b: 30 } },    // soft pink / violet
    deepSpace: { primary: { r: 0, g: 120, b: 255 },   secondary: { r: 255, g: 0, b: 255 },  highlight: { r: 255, g: 255, b: 255 }, bg: { r: 2, g: 2, b: 8 } },      // deep blue / magenta
    acid:      { primary: { r: 180, g: 255, b: 0 },   secondary: { r: 0, g: 255, b: 255 },  highlight: { r: 255, g: 0, b: 255 },   bg: { r: 5, g: 5, b: 5 } }       // lime / cyan
};
const DEFAULT_PALETTE = 'cyber';

const PALETTES_BY_VIBE = {
    DARK: ['toxic', 'matrix', 'deepSpace'],
    EUPHORIC: ['cyber', 'acid', 'glitch'],
    GROOVY: ['tokyo', 'vapor'],
    CHILL: ['deepSpace', 'vapor'],
    AGGRESSIVE: ['glitch', 'toxic', 'acid'],
    CHAOS: ['glitch', 'acid', 'toxic']
};
const SLOTS = ['primary', 'secondary', 'highlight', 'bg'];
const DEGREES_PER_FIFTH = 30;      // neighbouring keys on the circle of fifths get neighbouring hues

const clone = (palette) => Object.fromEntries(SLOTS.map((slot) => [slot, { ...palette[slot] }]));

export const Colors = {
    /** The palette in use right now. Read `Colors.palette.primary` etc. */
    palette: clone(PALETTES[DEFAULT_PALETTE]),
    _base: clone(PALETTES[DEFAULT_PALETTE]),      // before the key hue rotation
    _target: PALETTES[DEFAULT_PALETTE],
    _vibe: null,
    _hue: 0,

    init() {
        this._target = PALETTES[DEFAULT_PALETTE];
        this._base = clone(this._target);
        this.palette = clone(this._target);
        this._vibe = null;
        this._hue = 0;
    },

    setTheme(name) {
        if (PALETTES[name]) this._target = PALETTES[name];
    },

    /** One simulation step. */
    update() {
        // 1. Which palette are we heading for?
        if (!State.vibePalettesEnabled) {
            this._target = PALETTES[DEFAULT_PALETTE];
            this._vibe = null;
        } else if (State.currentVibe !== this._vibe) {
            this._vibe = State.currentVibe;
            let candidates = PALETTES_BY_VIBE[this._vibe] || [DEFAULT_PALETTE];
            const minor = State.musicParams.scale === 'minor' && State.musicParams.keyConfidence > 0.3;
            if (State.keyReactivityEnabled && minor) {            // minor keys lean towards the deeper palettes
                candidates = candidates.concat(['deepSpace', 'matrix']).filter((name) => name !== 'acid' && name !== 'glitch');
            }
            this.setTheme(candidates[Math.floor(Math.random() * candidates.length)]);
        }

        // 2. Glide. Snap on a drop, hurry in a build-up, drift during a breakdown.
        let rate = 0.02;
        if (State.currentStructure === 'DROP') rate = 0.1;
        else if (State.currentStructure === 'BUILDUP') rate = 0.05;
        else if (State.currentStructure === 'BREAK') rate = 0.005;
        rate *= 0.5 + State.energy;
        for (const slot of SLOTS) {
            const c = this._base[slot], t = this._target[slot];
            c.r += (t.r - c.r) * rate; c.g += (t.g - c.g) * rate; c.b += (t.b - c.b) * rate;
        }

        // 3. Key reactivity: rotate the hue, taking the short way round and never jumping.
        const fifths = State.musicParams.fifths;
        const wanted = State.keyReactivityEnabled && fifths >= 0 ? fifths * DEGREES_PER_FIFTH : 0;
        let diff = ((wanted - this._hue + 540) % 360) - 180;
        this._hue = (this._hue + diff * 0.02 + 360) % 360;
        const rotate = this._hue > 0.5 && this._hue < 359.5;
        for (const slot of SLOTS) {
            const c = this._base[slot], out = this.palette[slot];
            if (!rotate) { out.r = c.r; out.g = c.g; out.b = c.b; continue; }
            const hsl = this.rgbToHsl(c.r, c.g, c.b);
            const rgb = this.hslToRgb((hsl[0] + this._hue / 360) % 1, hsl[1], hsl[2]);
            out.r = rgb[0]; out.g = rgb[1]; out.b = rgb[2];
        }
    },

    /** Colour for a family of effects. Returns a fresh { r, g, b }. */
    getGroupColor(group) {
        const p = this.palette;
        let base = p.primary;
        if (group === 'atmospheric') base = Math.random() > 0.4 ? p.primary : p.highlight;
        else if (group === 'kinetic' || group === 'disruptive') base = p.secondary;
        else if (group === 'reactive') base = State.energy > 0.8 ? { r: 255, g: 50, b: 50 } : p.highlight;
        else if (group === 'melodic') base = { r: (p.primary.r + 255) / 2, g: (p.primary.g + 255) / 2, b: (p.primary.b + 255) / 2 };

        let { r, g, b } = base;
        if (State.energy > 0.6) {                 // loud passages push the colours towards neon
            const boost = (State.energy - 0.6) * 2;
            if (r > g + b) { r = Math.min(255, r + boost * 100); g = Math.max(0, g - boost * 50); b = Math.max(0, b - boost * 50); }
            else if (b > r + g) { r = Math.max(0, r - boost * 50); g = Math.max(0, g - boost * 50); b = Math.min(255, b + boost * 100); }
            else { r = Math.min(255, r + boost * 30); g = Math.min(255, g + boost * 30); b = Math.min(255, b + boost * 30); }
        }
        return { r, g, b };
    },

    /** { r, g, b } from hue (degrees), saturation and lightness (0..1). */
    hsl(hue, saturation, lightness) {
        const rgb = this.hslToRgb((((hue % 360) + 360) % 360) / 360, saturation, lightness);
        return { r: rgb[0], g: rgb[1], b: rgb[2] };
    },

    rgbToHsl(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const l = (max + min) / 2;
        if (max === min) return [0, 0, l];
        const d = max - min;
        const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        let h;
        if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        return [h / 6, s, l];
    },

    hslToRgb(h, s, l) {
        if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
        const hue2rgb = (p, q, t) => {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1 / 6) return p + (q - p) * 6 * t;
            if (t < 1 / 2) return q;
            if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
            return p;
        };
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        return [Math.round(hue2rgb(p, q, h + 1 / 3) * 255), Math.round(hue2rgb(p, q, h) * 255), Math.round(hue2rgb(p, q, h - 1 / 3) * 255)];
    }
};
