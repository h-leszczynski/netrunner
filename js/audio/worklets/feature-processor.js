/**
 * AudioWorklet side of the analysis: runs FeatureExtractor on the audio thread and posts
 * one feature frame (~11 ms of audio) at a time to the main thread.
 *
 * Doing this here, instead of polling an AnalyserNode from the render loop, makes the
 * timing sample-accurate and independent of the frame rate, and it keeps working while
 * the tab is in the background.
 */
import { FeatureExtractor } from '../dsp/featureExtractor.js';

class FeatureProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this._mono = new Float32Array(128);
        this._extractor = new FeatureExtractor(sampleRate, (frame) => {
            const copy = frame.slice();
            this.port.postMessage(copy, [copy.buffer]);
        });
    }

    process(inputs) {
        const input = inputs[0];
        if (!input || input.length === 0) return true;          // nothing connected
        const n = input[0].length;
        if (this._mono.length !== n) this._mono = new Float32Array(n);
        const mono = this._mono;
        if (input.length === 1) mono.set(input[0]);
        else {
            const scale = 1 / input.length;
            for (let i = 0; i < n; i++) {
                let s = 0;
                for (let c = 0; c < input.length; c++) s += input[c][i];
                mono[i] = s * scale;
            }
        }
        this._extractor.push(mono, currentTime + n / sampleRate);
        return true;
    }
}

registerProcessor('feature-processor', FeatureProcessor);
