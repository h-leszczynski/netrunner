/**
 * FeatureExtractor — turns raw mono audio into a stream of compact feature frames.
 *
 * Pure DSP: no Web Audio and no DOM, so the exact same code runs inside the
 * AudioWorklet (browser, audio thread) and in Node (tools/bench).
 *
 * One frame is emitted every `hop` samples (~11 ms). Levels are in dB relative to
 * full scale; flux values are "average dB rise per bin since the previous frame",
 * which makes them independent of the playback volume.
 */

/** Layout of a feature frame (Float64Array of FRAME.SIZE values). */
export const FRAME = Object.freeze({
    T: 0,            // audio time (s) of the newest sample in the analysis window
    LOUD: 1,         // full band power, dBFS
    LOW: 2,          // 35-150 Hz (kick / sub), dBFS
    BASS: 3,         // 35-250 Hz, dBFS
    MID: 4,          // 250-4000 Hz, dBFS
    HIGH: 5,         // 4-16 kHz, dBFS
    FLUX_LOW: 6,     // onset strength, kick band
    FLUX_MID: 7,     // onset strength, clap / snare band (1-5 kHz)
    FLUX_HIGH: 8,    // onset strength, hi-hat band (7-16 kHz)
    CENTROID: 9,     // spectral centroid, Hz
    PEAK: 10,        // max |sample| in this hop
    CLAP: 11,        // 1-5 kHz level, dBFS (claps / snares live here)
    HAT: 12,         // 7-16 kHz level, dBFS (hi-hats)
    CHROMA_FRESH: 13, // 1 when the 12 chroma values below were recomputed in this frame
    CHROMA: 14,      // 12 values, C..B, normalised so the strongest pitch class is 1
    SIZE: 26
});

const BANDS = Object.freeze({
    full: [35, 16000],
    low: [35, 150],
    bass: [35, 250],
    mid: [250, 4000],
    high: [4000, 16000],
    fluxMid: [1000, 5000],
    fluxHigh: [7000, 16000],
    chroma: [100, 2100]
});

/** In-place iterative radix-2 FFT (forward). */
function createFFT(n) {
    const levels = Math.log2(n);
    if (levels !== Math.floor(levels)) throw new Error('FFT size must be a power of two');
    const half = n >> 1;
    const cos = new Float64Array(half);
    const sin = new Float64Array(half);
    for (let i = 0; i < half; i++) {
        cos[i] = Math.cos((2 * Math.PI * i) / n);
        sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    const rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
        let r = 0;
        for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b);
        rev[i] = r;
    }
    return function transform(re, im) {
        for (let i = 0; i < n; i++) {
            const j = rev[i];
            if (j > i) {
                let t = re[i]; re[i] = re[j]; re[j] = t;
                t = im[i]; im[i] = im[j]; im[j] = t;
            }
        }
        for (let size = 2; size <= n; size <<= 1) {
            const h = size >> 1;
            const step = n / size;
            for (let i = 0; i < n; i += size) {
                for (let j = i, k = 0; j < i + h; j++, k += step) {
                    const xr = re[j + h], xi = im[j + h];
                    const tr = xr * cos[k] + xi * sin[k];
                    const ti = xi * cos[k] - xr * sin[k];
                    re[j + h] = re[j] - tr; im[j + h] = im[j] - ti;
                    re[j] += tr; im[j] += ti;
                }
            }
        }
    };
}

function hann(n) {
    const w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    return w;
}

export class FeatureExtractor {
    /** Analysis window, in samples, for a sample rate: ~46 ms, a power of two (2048 at 44.1 / 48 kHz). */
    static windowFor(sampleRate) { return 1 << Math.round(Math.log2(sampleRate * 0.0464)); }
    /** Samples between two frames (75 % overlap). */
    static hopFor(sampleRate) { return FeatureExtractor.windowFor(sampleRate) >> 2; }

    /**
     * @param {number} sampleRate
     * @param {(frame: Float64Array) => void} onFrame  receives a REUSED buffer: copy it if you keep it
     */
    constructor(sampleRate, onFrame) {
        this.sampleRate = sampleRate;
        this.onFrame = onFrame;

        const n = FeatureExtractor.windowFor(sampleRate);
        this.N = n;
        this.hop = n >> 2;
        this.bigN = n << 2;                       // long window, only for pitch (chroma)
        this.frameRate = sampleRate / this.hop;
        this.chromaEvery = 4;

        this._ring = new Float32Array(this.bigN);
        this._mask = this.bigN - 1;
        this._wp = 0;
        this._sinceHop = 0;
        this._hopPeak = 0;
        this._frames = 0;

        this._win = hann(n);
        this._re = new Float64Array(n);
        this._im = new Float64Array(n);
        this._fft = createFFT(n);
        this._powScale = 16 / (3 * n * n);         // Hann: band sum of |X|^2 -> mean square of the signal in that band

        this._winBig = hann(this.bigN);
        this._reBig = new Float64Array(this.bigN);
        this._imBig = new Float64Array(this.bigN);
        this._fftBig = createFFT(this.bigN);
        this._magBig = new Float64Array(this.bigN >> 1);

        const bin = (hz, size) => Math.max(1, Math.min((size >> 1) - 2, Math.round((hz * size) / sampleRate)));
        this._k = {};
        for (const name of Object.keys(BANDS)) {
            const size = name === 'chroma' ? this.bigN : n;
            this._k[name] = [bin(BANDS[name][0], size), bin(BANDS[name][1], size)];
        }

        this._prevDb = new Float32Array(n >> 1);
        this._hasPrev = false;
        this._peakDb = -120;                       // slow-release peak of the full band level
        this._peakRelease = 1.5 / this.frameRate;  // dB per frame
        this._chroma = new Float64Array(12);
        this._frame = new Float64Array(FRAME.SIZE);
    }

    /**
     * @param {Float32Array} samples  mono block
     * @param {number} endTime        audio time (s) right after the last sample of the block
     */
    push(samples, endTime) {
        const ring = this._ring, mask = this._mask, hop = this.hop;
        const len = samples.length;
        for (let i = 0; i < len; i++) {
            const v = samples[i];
            ring[this._wp] = v;
            this._wp = (this._wp + 1) & mask;
            const a = v < 0 ? -v : v;
            if (a > this._hopPeak) this._hopPeak = a;
            if (++this._sinceHop === hop) {
                this._sinceHop = 0;
                this._analyze(endTime - (len - 1 - i) / this.sampleRate);
                this._hopPeak = 0;
            }
        }
    }

    _analyze(time) {
        const n = this.N, ring = this._ring, mask = this._mask;
        const re = this._re, im = this._im, win = this._win;
        let idx = (this._wp - n) & mask;
        for (let i = 0; i < n; i++) {
            re[i] = ring[idx] * win[i];
            im[i] = 0;
            idx = (idx + 1) & mask;
        }
        this._fft(re, im);

        const K = this._k, scale = this._powScale, prev = this._prevDb;
        const floorPow = Math.pow(10, (this._peakDb - 75) / 10);
        const [k0, k1] = K.full;
        const [lo0, lo1] = K.low, [ba0, ba1] = K.bass, [mi0, mi1] = K.mid, [hi0, hi1] = K.high;
        const [fm0, fm1] = K.fluxMid, [fh0, fh1] = K.fluxHigh;

        let pFull = 0, pLow = 0, pBass = 0, pMid = 0, pHigh = 0, pClap = 0, pHat = 0;
        let fluxLow = 0, fluxMid = 0, fluxHigh = 0;
        let cNum = 0, cDen = 0;
        for (let k = k0; k <= k1; k++) {
            const p = (re[k] * re[k] + im[k] * im[k]) * scale;
            pFull += p;
            if (k <= ba1) { pBass += p; if (k <= lo1) pLow += p; }
            else if (k <= mi1) pMid += p;
            else pHigh += p;
            if (k >= fm0 && k <= fm1) pClap += p;
            else if (k >= fh0 && k <= fh1) pHat += p;
            const m = Math.sqrt(p);
            cNum += k * m; cDen += m;

            const db = 10 * Math.log10(p + floorPow);
            const rise = db - prev[k];
            prev[k] = db;
            if (rise > 0) {
                if (k <= lo1) fluxLow += rise;
                else if (k >= fm0 && k <= fm1) fluxMid += rise;
                else if (k >= fh0 && k <= fh1) fluxHigh += rise;
            }
        }
        const toDb = (p) => 10 * Math.log10(p + 1e-12);
        const loud = toDb(pFull);
        this._peakDb = Math.max(loud, this._peakDb - this._peakRelease);

        const f = this._frame;
        f[FRAME.T] = time;
        f[FRAME.LOUD] = loud;
        f[FRAME.LOW] = toDb(pLow);
        f[FRAME.BASS] = toDb(pBass);
        f[FRAME.MID] = toDb(pMid);
        f[FRAME.HIGH] = toDb(pHigh);
        if (this._hasPrev) {
            f[FRAME.FLUX_LOW] = fluxLow / (lo1 - lo0 + 1);
            f[FRAME.FLUX_MID] = fluxMid / (fm1 - fm0 + 1);
            f[FRAME.FLUX_HIGH] = fluxHigh / (fh1 - fh0 + 1);
        } else {
            f[FRAME.FLUX_LOW] = f[FRAME.FLUX_MID] = f[FRAME.FLUX_HIGH] = 0;
            this._hasPrev = true;
        }
        f[FRAME.CENTROID] = cDen > 0 ? ((cNum / cDen) * this.sampleRate) / n : 0;
        f[FRAME.PEAK] = this._hopPeak;
        f[FRAME.CLAP] = toDb(pClap);
        f[FRAME.HAT] = toDb(pHat);

        if (this._frames % this.chromaEvery === 0) {
            this._computeChroma();
            f[FRAME.CHROMA_FRESH] = 1;
            for (let i = 0; i < 12; i++) f[FRAME.CHROMA + i] = this._chroma[i];
        } else {
            f[FRAME.CHROMA_FRESH] = 0;
        }
        this._frames++;
        this.onFrame(f);
    }

    /** Pitch-class profile from spectral peaks of a long window (resolves semitones down to ~100 Hz). */
    _computeChroma() {
        const n = this.bigN, ring = this._ring, mask = this._mask;
        const re = this._reBig, im = this._imBig, win = this._winBig, mag = this._magBig;
        let idx = (this._wp - n) & mask;
        for (let i = 0; i < n; i++) {
            re[i] = ring[idx] * win[i];
            im[i] = 0;
            idx = (idx + 1) & mask;
        }
        this._fftBig(re, im);

        const [c0, c1] = this._k.chroma;
        let max = 0;
        for (let k = c0 - 1; k <= c1 + 1; k++) {
            const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
            mag[k] = m;
            if (m > max) max = m;
        }
        const chroma = this._chroma;
        chroma.fill(0);
        if (max <= 0) return;
        const threshold = max * 0.02;
        const hzPerBin = this.sampleRate / n;
        for (let k = c0; k <= c1; k++) {
            const b = mag[k];
            if (b < threshold || b <= mag[k - 1] || b < mag[k + 1]) continue;
            const la = Math.log(mag[k - 1] + 1e-12), lb = Math.log(b), lc = Math.log(mag[k + 1] + 1e-12);
            const denom = la - 2 * lb + lc;
            const delta = denom !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (la - lc)) / denom)) : 0;
            const pitch = 69 + 12 * Math.log2(((k + delta) * hzPerBin) / 440);
            const nearest = Math.round(pitch);
            const c = Math.cos(Math.PI * (pitch - nearest));
            chroma[((nearest % 12) + 12) % 12] += b * c * c;
        }
        let cmax = 0;
        for (let i = 0; i < 12; i++) if (chroma[i] > cmax) cmax = chroma[i];
        if (cmax > 0) for (let i = 0; i < 12; i++) chroma[i] /= cmax;
    }
}
