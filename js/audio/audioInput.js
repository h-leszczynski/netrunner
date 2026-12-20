/**
 * AudioInput — gets audio into the analysis.
 *
 * Live mode captures the audio of a browser tab (or the system, where the browser offers it)
 * through getDisplayMedia. Nothing is played back by this page: the tab being captured keeps
 * playing on its own.
 *
 *   captured stream -> MediaStreamSource -> AudioWorklet (feature-processor) -> muted gain -> destination
 *
 * The muted connection to the destination only exists so the browser keeps pulling audio
 * through the worklet.
 */

export class InputError extends Error {
    /** @param {'unsupported' | 'cancelled' | 'no-audio' | 'failed'} code */
    constructor(code, message) { super(message); this.code = code; }
}

export const AudioInput = {
    context: null,
    live: false,
    /** @type {(frame: Float64Array) => void} called for every feature frame (see FeatureExtractor) */
    onFrame: null,
    /** @type {(info: { live: boolean, reason: string }) => void} called when capture starts or ends */
    onStateChange: null,

    _stream: null,
    _source: null,
    _node: null,
    _starting: false,

    get sampleRate() { return this.context ? this.context.sampleRate : 0; },
    /** Audio clock, in seconds. Feature frames are stamped on this same clock. */
    get now() { return this.context ? this.context.currentTime : 0; },

    /**
     * Start capturing. Must be called straight from a click handler (the browser requires a user gesture).
     * @throws {InputError}
     */
    async start() {
        if (this.live || this._starting) return;
        if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
            throw new InputError('unsupported', "This browser can't capture tab audio. Use Chrome or Edge on a computer, over HTTPS or localhost.");
        }
        this._starting = true;
        let stream = null;
        try {
            try {
                const options = {
                    video: true,                               // the API insists on video; it is stopped right away
                    // Music, not speech: switch off the voice processing browsers may apply by default.
                    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
                    systemAudio: 'include',
                    selfBrowserSurface: 'exclude'              // the visualizer's own tab is never the one playing
                };
                // By default the browser jumps to the tab being captured. Stay on the visualizer instead.
                if (typeof CaptureController === 'function') {
                    options.controller = new CaptureController();
                    try { options.controller.setFocusBehavior('no-focus-change'); } catch (err) { /* older browser: keep the default */ }
                }
                stream = await navigator.mediaDevices.getDisplayMedia(options);
            } catch (err) {
                if (err && (err.name === 'NotAllowedError' || err.name === 'AbortError')) throw new InputError('cancelled', 'Capture cancelled.');
                throw new InputError('failed', "Couldn't start the capture: " + (err && err.message ? err.message : err));
            }
            if (!stream.getAudioTracks().length) {
                throw new InputError('no-audio', 'The capture has no audio. Pick the tab that is playing and turn on "Also share tab audio".');
            }
            // Only the sound is used. Stop the video at once, so the browser does not keep grabbing frames of the tab.
            for (const track of stream.getVideoTracks()) track.stop();
            await this._ensureGraph();
            this._attach(this.context.createMediaStreamSource(stream));
            this._stream = stream;
            stream = null;                                     // ownership handed over: do not stop it below
            // The user can also end the share from the browser's own bar.
            for (const track of this._stream.getAudioTracks()) track.addEventListener('ended', () => this.stop('ended'));
            this._setLive(true, 'started');
        } catch (err) {
            if (err instanceof InputError) throw err;
            throw new InputError('failed', "Couldn't set up the audio: " + (err && err.message ? err.message : err));
        } finally {
            if (stream) stream.getTracks().forEach((t) => t.stop());
            this._starting = false;
        }
    },

    /** Stop capturing and release the shared tab. Safe to call at any time. */
    stop(reason = 'user') {
        if (!this.live) return;
        this._detach();
        if (this._stream) {
            this._stream.getTracks().forEach((t) => t.stop());
            this._stream = null;
        }
        this._setLive(false, reason);
    },

    /**
     * Feed any AudioNode of this context instead of a captured stream (test bench, future inputs).
     * Call `await AudioInput.prepare()` first.
     */
    connectSource(node) {
        this._detach();
        this._attach(node);
        this._setLive(true, 'external');
    },

    /** Create the context and the analysis worklet if they do not exist yet. Needs a prior user gesture. */
    async prepare() { await this._ensureGraph(); return this.context; },

    async _ensureGraph() {
        if (!this.context) {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            this.context = new Ctx({ latencyHint: 'interactive' });
        }
        if (!this._node) {
            await this.context.audioWorklet.addModule(new URL('./worklets/feature-processor.js', import.meta.url));
            this._node = new AudioWorkletNode(this.context, 'feature-processor', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
            this._node.port.onmessage = (event) => { if (this.live && this.onFrame) this.onFrame(event.data); };
            const mute = this.context.createGain();
            mute.gain.value = 0;
            this._node.connect(mute);
            mute.connect(this.context.destination);
        }
        if (this.context.state === 'suspended') await this.context.resume();
    },

    _attach(node) {
        this._source = node;
        node.connect(this._node);
    },

    _detach() {
        if (!this._source) return;
        try { this._source.disconnect(this._node); } catch (err) { /* already disconnected */ }
        this._source = null;
    },

    _setLive(live, reason) {
        this.live = live;
        if (this.onStateChange) this.onStateChange({ live, reason });
    }
};
