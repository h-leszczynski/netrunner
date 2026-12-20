// Shared helpers for the bench: run audio through the extractor and collect frames.
import { FeatureExtractor } from '../../js/audio/dsp/featureExtractor.js';

/** @returns {{ frames: Float64Array[], frameRate: number }} */
export function extractFrames(samples, sampleRate) {
    const frames = [];
    const fx = new FeatureExtractor(sampleRate, (f) => frames.push(Float64Array.from(f)));
    for (let i = 0; i < samples.length; i += 128) {
        const end = Math.min(samples.length, i + 128);
        fx.push(samples.subarray(i, end), end / sampleRate);
    }
    return { frames, frameRate: fx.frameRate };
}

export const median = (a) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
export const quantile = (a, q) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
export const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);

/** Distance (signed, seconds) from `t` to the nearest value of the sorted array `arr`. */
export function nearestDelta(arr, t) {
    let lo = 0, hi = arr.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arr[m] <= t) lo = m; else hi = m; }
    const a = t - arr[lo], b = t - arr[hi];
    return Math.abs(a) <= Math.abs(b) ? a : b;
}
