// Sanity checks for the DSP front end (run: node tools/bench/test-extractor.mjs)
import { FeatureExtractor, FRAME } from '../../js/audio/dsp/featureExtractor.js';

let failures = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`); if (!ok) failures++; };

for (const sr of [44100, 48000]) {
    // 1) a full-scale-ish sine must read its RMS level in the right band
    const frames = [];
    const fx = new FeatureExtractor(sr, (f) => frames.push(Float64Array.from(f)));
    const n = sr * 2, x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    fx.push(x, n / sr);
    const last = frames[frames.length - 1];
    const expected = 20 * Math.log10(0.5 / Math.SQRT2);   // -9.03 dBFS
    check(`${sr}: window ${fx.N}, hop ${fx.hop}, ${fx.frameRate.toFixed(2)} frames/s`, fx.N === 2048 && fx.hop === 512);
    check(`${sr}: 1 kHz sine level in MID`, Math.abs(last[FRAME.MID] - expected) < 0.3, `${last[FRAME.MID].toFixed(2)} dB vs ${expected.toFixed(2)}`);
    check(`${sr}: 1 kHz sine leaks little into LOW/HIGH`, last[FRAME.LOW] < -60 && last[FRAME.HIGH] < -60, `low ${last[FRAME.LOW].toFixed(0)} high ${last[FRAME.HIGH].toFixed(0)}`);
    check(`${sr}: centroid ~1 kHz`, Math.abs(last[FRAME.CENTROID] - 1000) < 60, last[FRAME.CENTROID].toFixed(0) + ' Hz');
    check(`${sr}: frame times advance by hop`, Math.abs((frames[10][FRAME.T] - frames[9][FRAME.T]) - fx.hop / sr) < 1e-9);
    check(`${sr}: steady sine has ~no flux`, last[FRAME.FLUX_MID] < 0.05, last[FRAME.FLUX_MID].toFixed(3));

    // 2) chroma: an A minor triad must light up A, C, E
    const frames2 = [];
    const fx2 = new FeatureExtractor(sr, (f) => { if (f[FRAME.CHROMA_FRESH]) frames2.push(Float64Array.from(f)); });
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) y[i] = 0.2 * (Math.sin((2 * Math.PI * 220 * i) / sr) + Math.sin((2 * Math.PI * 261.63 * i) / sr) + Math.sin((2 * Math.PI * 329.63 * i) / sr));
    fx2.push(y, n / sr);
    const ch = Array.from(frames2[frames2.length - 1].slice(FRAME.CHROMA, FRAME.CHROMA + 12));
    const top3 = ch.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]).slice(0, 3).map((p) => p[1]).sort((a, b) => a - b);
    check(`${sr}: A minor triad -> pitch classes C(0) E(4) A(9)`, top3.join(',') === '0,4,9', 'top3 = ' + top3.join(','));

    // 3) gain invariance of flux: the same click train 40 dB quieter must give (almost) the same onset strength
    const mk = (gain) => {
        const out = [];
        const e = new FeatureExtractor(sr, (f) => out.push(f[FRAME.FLUX_LOW]));
        const z = new Float32Array(sr * 4);
        for (let b = 0; b < 8; b++) {                         // 8 kicks, 0.5 s apart
            const s0 = Math.floor(b * 0.5 * sr);
            for (let i = 0; i < 0.25 * sr; i++) z[s0 + i] += gain * Math.sin(2 * Math.PI * 60 * i / sr) * Math.exp(-i / (0.06 * sr));
        }
        for (let i = 0; i < z.length; i++) z[i] += gain * 0.01 * Math.sin(2 * Math.PI * 300 * i / sr);   // sustained bed, same relative level
        e.push(z, 4);
        return Math.max(...out.slice(Math.floor(out.length / 2)));
    };
    const a = mk(0.8), b = mk(0.008);
    check(`${sr}: kick flux is volume independent (0 dB vs -40 dB)`, Math.abs(a - b) / a < 0.05, `${a.toFixed(2)} vs ${b.toFixed(2)}`);
}

// 4) FFT against a direct DFT on random data (via Parseval: band sums must match the time-domain mean square)
{
    const sr = 48000, frames = [];
    const fx = new FeatureExtractor(sr, (f) => frames.push(f[FRAME.LOUD]));
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    const x = new Float32Array(sr * 2); let ms = 0;
    // band-limit the noise roughly to the analysed range by a 2-tap average / difference
    let p1 = 0; for (let i = 0; i < x.length; i++) { const w = rnd(); x[i] = 0.3 * (w + p1) / 2; p1 = w; ms += x[i] * x[i]; }
    fx.push(x, 2);
    const avg = frames.slice(8).reduce((s, v) => s + Math.pow(10, v / 10), 0) / (frames.length - 8);
    const truth = ms / x.length;
    check('white-ish noise: summed band power ~ time-domain mean square (35 Hz-16 kHz part)', Math.abs(10 * Math.log10(avg / truth)) < 1.0, `${(10 * Math.log10(avg)).toFixed(2)} dB vs ${(10 * Math.log10(truth)).toFixed(2)} dB`);
}
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall extractor checks passed');
process.exit(failures ? 1 : 0);
