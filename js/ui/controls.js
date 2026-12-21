/**
 * Controls — everything the operator can click, and the read-outs.
 *
 * The simulation never touches the DOM. `render()` is called a few times per second and
 * copies the relevant bits of State to the page, writing only what actually changed.
 */
import { State, FX_KEYS, fxInGroup } from '../state.js';
import { AudioInput } from '../audio/audioInput.js';
import { Analysis } from '../audio/analysis.js';
import { AutoPilot, PAD_KEYS } from '../logic/autopilot.js';
import { Renderer } from '../visuals/renderer.js';

const LIVE_HINT = 'Pick the tab that is playing and turn on "Also share tab audio".';
const $ = (id) => document.getElementById(id);
const NO_GLOW_HELP = "This browser can't draw on the graphics card (WebGL2), so there is no glow here.";
const LISTENING = 'Listening. The beat clock locks on in a few seconds.';
// The effects panel: groups as the autopilot uses them (state.js), names as shown.
const FX_GROUPS = [['base', 'Drums'], ['rhythm', 'Rhythm'], ['transition', 'Transition'], ['filler', 'Fillers'], ['filter', 'Filters']];
const FX_NAMES = {
    shockwave: ['Shockwave', 'kick'], crosshair: ['Crosshair', 'clap'], sparks: ['Sparks', 'hi-hat'],
    rain: ['Rain'], traffic: ['Traffic'], scan: ['Scan'], glitch: ['Glitch'], inverse: ['Inverse'], shred: ['Shred'],
    noise: ['Noise'], embers: ['Embers'], runners: ['Runners'], bloom: ['Bloom'], sonar: ['Sonar'],
    warp: ['Warp'], prism: ['Prism'], zap: ['Zap'], glow: ['Glow']
};
const FX_LEGEND = {
    auto: 'AUTO is on: a click cycles auto → ON (forced) → OFF (forced) → auto.',
    manual: 'AUTO is off: a click turns an effect on or off.'
};
// Pads played live, and their keys (by place on the keyboard: event.code). HOLD is Space.
const PAD_CODES = {
    warp: 'KeyQ', prism: 'KeyW', zap: 'KeyE', glow: 'KeyR',
    noise: 'KeyA', embers: 'KeyS', runners: 'KeyD', bloom: 'KeyF', sonar: 'KeyG'
};
const HOLD_CODE = 'Space';
const OUTPUT_NAME = 'netrunner-output';                // the output window: one at a time
const OUTPUT_TEXT = {
    open: 'Output window open: drag it to the projector and double-click it for full screen.',
    blocked: 'The browser blocked the output window. Allow pop-ups for this site, then press the button again.',
    failed: "The output window didn't open. Close it and try again."
};
// The analysis calls it silence after 1.5 s below -70 dB. After this many more seconds the status line says so.
const SILENCE_WARNING_S = 3;

export const Controls = {
    _el: {},
    _fx: {},                // key -> { button, bar, level, state }
    _shown: {},             // last values written to the page
    _autoByLive: false,     // the autopilot was switched on by going live (so stopping switches it off again)
    _pads: {},              // key -> button
    _holders: {},           // 'hold' or a pad key -> Set of what holds it down ('key', or a pointer id)
    _output: null,          // the output window, while it is open
    _outputDoc: null,       // the document of it that is drawn into (a reload brings a new one)
    _outputTimer: 0,
    _silentSince: -1,       // State.time when the live tab went silent (-1: it is not silent)
    _silenceShown: false,
    _wakeLock: null,

    init() {
        const el = this._el = {
            ui: $('ui-layer'), live: $('btnLive'), status: $('liveStatus'), auto: $('btnAuto'),
            effects: $('btnToggleControls'), panel: $('effectsPanel'), warmup: $('btnWarmup'), hold: $('btnHold'),
            padsFilter: $('padsFilter'), padsFiller: $('padsFiller'), fxGroups: $('fxGroups'), fxLegend: $('fxLegend'),
            downbeat: $('btnDownbeat'), fullscreen: $('btnFullScreen'), output: $('btnOutput'), hide: $('btnHideUI'), settings: $('btnSettings'),
            resolution: $('resSelect'), beat: $('beatLight'),
            structure: $('mon-structure'), vibe: $('mon-vibe'), keyRow: $('mon-row-key'), key: $('mon-key'),
            energy: $('mon-energy'), bpm: $('mon-bpm'),
            settingsModal: $('settingsModal'), closeSettings: $('closeSettings'), infoModal: $('infoModal'),
            info: $('btnInfo'), closeInfo: $('closeInfo'),
            vibePalettes: $('checkVibePalettes'), keys: $('checkKeys'),
            complexityAuto: $('btnComplexityAuto'), complexityLabel: $('labelComplexity'), complexity: $('complexitySlider')
        };

        // --- live capture ---
        el.live.addEventListener('click', () => this.toggleLive());
        AudioInput.onStateChange = (info) => this._onLiveChange(info);
        this.setStatus(LIVE_HINT);

        // --- autopilot and effects ---
        el.auto.addEventListener('click', () => this.toggleAuto());
        el.effects.addEventListener('click', () => this.togglePanel());
        this._buildEffects();
        el.fxLegend.textContent = FX_LEGEND.manual;

        el.warmup.addEventListener('click', () => this.toggleWarmup());
        this._buildPads();
        this._holdable(el.hold, 'hold');

        el.downbeat.addEventListener('click', () => {
            Analysis.markDownbeat();
            el.downbeat.classList.add('flash');
            setTimeout(() => el.downbeat.classList.remove('flash'), 250);
        });

        // --- window ---
        el.fullscreen.addEventListener('click', () => {
            if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
            else document.exitFullscreen();
        });
        document.addEventListener('fullscreenchange', () => this._syncWakeLock());
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this._syncWakeLock(); });
        el.hide.addEventListener('click', () => this.toggleUI());
        el.output.addEventListener('click', () => this.toggleOutput());
        window.addEventListener('pagehide', () => { if (this._output) this._output.close(); });   // no orphan window
        window.addEventListener('keydown', (event) => this._onKey(event));
        window.addEventListener('keyup', (event) => this._onKeyUp(event));
        // A key or a button let go while the window had no focus never sends its release: let go of everything.
        window.addEventListener('blur', () => this._releaseAll());
        document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') this._releaseAll(); });

        let cursorTimer = 0;                                   // hide the mouse pointer after 3 s without moving
        document.addEventListener('mousemove', () => {
            document.body.classList.remove('hide-cursor');
            clearTimeout(cursorTimer);
            cursorTimer = setTimeout(() => document.body.classList.add('hide-cursor'), 3000);
        });

        el.resolution.value = String(State.gridResolution);
        el.resolution.addEventListener('change', () => {
            State.gridResolution = parseInt(el.resolution.value, 10) || 30;
            window.dispatchEvent(new Event('resize'));          // the renderer rebuilds its grid
            el.resolution.blur();                               // keep keyboard shortcuts working
        });

        // --- modals ---
        el.settings.addEventListener('click', () => el.settingsModal.classList.remove('hidden'));
        el.info.addEventListener('click', () => el.infoModal.classList.remove('hidden'));
        el.closeSettings.addEventListener('click', () => el.settingsModal.classList.add('hidden'));
        el.closeInfo.addEventListener('click', () => el.infoModal.classList.add('hidden'));
        for (const modal of [el.settingsModal, el.infoModal]) {
            modal.addEventListener('click', (event) => { if (event.target === modal) modal.classList.add('hidden'); });
        }

        // --- settings ---
        el.vibePalettes.checked = State.vibePalettesEnabled;
        el.vibePalettes.addEventListener('change', () => { State.vibePalettesEnabled = el.vibePalettes.checked; });
        el.keys.checked = State.keyReactivityEnabled;
        el.keys.addEventListener('change', () => { State.keyReactivityEnabled = el.keys.checked; });
        el.complexity.value = String(State.autoComplexity);
        el.complexity.addEventListener('input', () => { State.autoComplexity = parseFloat(el.complexity.value); });
        el.complexityAuto.addEventListener('click', () => {
            State.autoComplexityMode = !State.autoComplexityMode;
            this._syncComplexity();
        });
        this._syncComplexity();
        this.render();
    },

    // ------------------------------------------------------------------ actions

    async toggleLive() {
        const el = this._el;
        if (AudioInput.live) { AudioInput.stop('user'); return; }
        el.live.disabled = true;
        this.setStatus('Waiting for you to pick a tab…');
        try {
            await AudioInput.start();
        } catch (err) {
            if (err && err.code === 'cancelled') this.setStatus(LIVE_HINT);
            else this.setStatus(err && err.message ? err.message : String(err), 'error');
        } finally {
            el.live.disabled = false;
        }
    },

    _onLiveChange({ live, reason }) {
        const el = this._el;
        State.liveMode = live;
        el.live.classList.toggle('active', live);
        el.live.textContent = live ? 'STOP LIVE' : 'START LIVE MODE';
        if (live) {
            Analysis.configure(AudioInput.sampleRate);
            this.setStatus(LISTENING, 'ok');
            this._silentSince = -1;
            this._silenceShown = false;
            // Going live hands the picture to the autopilot, with a clean slate of manual overrides.
            this._autoByLive = !State.autoMode;
            if (this._autoByLive) {
                for (const key of FX_KEYS) State.layerOverrides[key] = 0;
                this.toggleAuto();
            }
        } else {
            this.setStatus(reason === 'ended' ? 'Sharing stopped. ' + LIVE_HINT : LIVE_HINT);
            if (this._autoByLive && State.autoMode) this.toggleAuto();     // back to the idle screen
            this._autoByLive = false;
        }
        this._syncWakeLock();
    },

    toggleAuto() {
        State.autoMode = !State.autoMode;
        const el = this._el;
        el.ui.classList.toggle('auto-active', State.autoMode);
        el.auto.textContent = State.autoMode ? 'AUTO: ON' : 'AUTO: OFF';
        el.auto.classList.toggle('active', State.autoMode);
        el.fxLegend.textContent = State.autoMode ? FX_LEGEND.auto : FX_LEGEND.manual;
        if (State.autoMode) AutoPilot.start();
        else for (const key of FX_KEYS) if (State.layerOverrides[key] === -1) State.layerOverrides[key] = 0;   // "forced off" means nothing in manual mode
    },

    /** Warm-up: the operator's choice alone (the autopilot never switches it). */
    toggleWarmup() {
        AutoPilot.setWarmup(!State.warmup);
        this._el.warmup.classList.toggle('active', State.warmup);
        this._el.warmup.setAttribute('aria-pressed', String(State.warmup));
    },

    /** Manual mode: off <-> on. With the autopilot running: auto -> forced on -> forced off -> auto. */
    toggleFx(key) {
        const current = State.layerOverrides[key];
        if (!State.autoMode) State.layerOverrides[key] = current === 1 ? 0 : 1;
        else State.layerOverrides[key] = current === 0 ? 1 : current === 1 ? -1 : 0;
        this.render();
    },

    /** The picture alone in a second window, for a projector; the main window keeps the controls and a preview. */
    toggleOutput() {
        if (this._output) { this._closeOutput(true); return; }
        const win = window.open('output.html', OUTPUT_NAME, 'popup,width=1280,height=720');
        if (!win) { this.setStatus(OUTPUT_TEXT.blocked, 'warn'); return; }
        this._output = win;
        this._outputDoc = null;
        this._renderOutput();
        this._outputTimer = setInterval(() => this._watchOutput(), 250);
        this._watchOutput();
    },

    /** Attach to the output window once its page is there, again after a reload, and notice when it closes. */
    _watchOutput() {
        const win = this._output;
        if (!win) return;
        if (win.closed) { this._closeOutput(false); return; }
        let doc;
        try { doc = win.document; } catch (err) { return; }    // still loading
        if (doc === this._outputDoc || doc.readyState !== 'complete' || !doc.getElementById('vj-canvas')) return;
        if (this._outputDoc) Renderer.detachOutput();          // the window was reloaded
        try {
            Renderer.attachOutput(win);
        } catch (err) {
            console.error('[NetRunner] output window', err);
            this.setStatus(OUTPUT_TEXT.failed, 'warn');
            this._closeOutput(true);
            return;
        }
        this._outputDoc = doc;
        // The keys work there too, except Enter (full screen of that window, handled there) and Esc.
        win.addEventListener('keydown', (event) => { if (event.code !== 'Enter' && event.key !== 'Escape') this._onKey(event); });
        win.addEventListener('keyup', (event) => this._onKeyUp(event));
        win.addEventListener('blur', () => this._releaseAll());
        if (!State.liveMode) this.setStatus(OUTPUT_TEXT.open);
    },

    _closeOutput(closeWindow) {
        clearInterval(this._outputTimer);
        const win = this._output;
        this._output = this._outputDoc = null;
        Renderer.detachOutput();
        if (closeWindow && win && !win.closed) win.close();
        this._renderOutput();
        if (!State.liveMode) this.setStatus(LIVE_HINT);
    },

    _renderOutput() {
        const open = !!this._output;
        this._el.output.classList.toggle('active', open);
        this._el.output.setAttribute('aria-pressed', String(open));
    },

    togglePanel() {
        const hidden = this._el.panel.classList.toggle('hidden');
        this._el.effects.classList.toggle('active', !hidden);
        this._el.effects.setAttribute('aria-expanded', String(!hidden));
    },

    toggleUI() {
        State.uiVisible = !State.uiVisible;
        this._el.ui.classList.toggle('hidden', !State.uiVisible);
    },

    /** One line under the live button. kind: '' (hint) | 'ok' | 'warn' | 'error' */
    setStatus(text, kind = '') {
        const status = this._el.status;
        status.textContent = text;
        status.className = 'live-status' + (kind ? ' ' + kind : '');
    },

    /** Called on every beat (from the main loop). */
    flashBeat() {
        if (!State.uiVisible) return;
        const light = this._el.beat;
        light.classList.add('on');
        setTimeout(() => light.classList.remove('on'), 100);
    },

    // ------------------------------------------------------------------ read-outs

    /** Copy State to the page. Cheap: only writes what changed. */
    render() {
        this._watchSilence();
        if (!State.uiVisible) return;
        const el = this._el, shown = this._shown;
        const text = (node, name, value) => { if (shown[name] !== value) { shown[name] = value; node.textContent = value; } };

        text(el.structure, 'structure', State.autoMode ? State.currentStructure : 'MANUAL');
        if (shown.structureDim !== !State.autoMode) { shown.structureDim = !State.autoMode; el.structure.classList.toggle('dim', !State.autoMode); }
        text(el.vibe, 'vibe', State.liveMode ? State.currentVibe : '...');
        text(el.energy, 'energy', State.energy.toFixed(2));
        text(el.bpm, 'bpm', State.liveMode ? State.beat.bpm.toFixed(0) : '--');
        const unlocked = State.liveMode && !State.beat.locked;
        if (shown.unlocked !== unlocked) { shown.unlocked = unlocked; el.bpm.classList.toggle('unlocked', unlocked); }
        if (shown.keyRow !== State.keyReactivityEnabled) { shown.keyRow = State.keyReactivityEnabled; el.keyRow.style.display = State.keyReactivityEnabled ? 'flex' : 'none'; }
        if (State.keyReactivityEnabled) text(el.key, 'key', State.musicParams.key ? `${State.musicParams.key} ${State.musicParams.scale}` : '--');
        if (State.autoComplexityMode && shown.complexity !== State.autoComplexity) { shown.complexity = State.autoComplexity; el.complexity.value = String(State.autoComplexity); }

        if (el.panel.classList.contains('hidden')) return;      // the effect buttons are not on screen
        for (const key of FX_KEYS) {
            const fx = this._fx[key];
            if (!fx) continue;
            const level = Math.round(Math.min(1, State.layerCurrent[key]) * 50) / 50;
            if (fx.level !== level) { fx.level = level; fx.bar.style.transform = `scaleX(${level})`; }
            const override = State.layerOverrides[key];
            const state = override === 1 ? 'force-on' : override === -1 ? 'force-off' : level > 0.1 ? 'active' : '';
            if (fx.state !== state || fx.auto !== State.autoMode) {
                fx.state = state;
                fx.auto = State.autoMode;
                fx.button.classList.remove('force-on', 'force-off', 'active');
                if (state) fx.button.classList.add(state);
                fx.tag.textContent = override === 1 ? 'ON' : override === -1 ? 'OFF' : '';
                const words = override === 1 ? (State.autoMode ? ', forced on' : ', on') : override === -1 ? ', forced off' : '';
                fx.button.setAttribute('aria-label', fx.label + words);
            }
        }
    },

    // ------------------------------------------------------------------ helpers

    /** One button per effect, grouped as the autopilot groups them, in the order of the registry. */
    _buildEffects() {
        const container = this._el.fxGroups;
        container.replaceChildren();
        for (const [group, title] of FX_GROUPS) {
            const keys = fxInGroup(group);
            if (!keys.length) continue;
            const box = document.createElement('div');
            box.className = 'category-box';
            box.setAttribute('role', 'group');
            const heading = document.createElement('div');
            heading.className = 'cat-title';
            heading.id = 'fx-group-' + group;
            heading.textContent = title;
            box.setAttribute('aria-labelledby', heading.id);
            const grid = document.createElement('div');
            grid.className = 'fx-grid';
            for (const key of keys) {
                const [name, sub] = FX_NAMES[key] || [key];
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'fx-toggle';
                button.dataset.fx = key;
                const label = document.createElement('span');
                label.className = 'fx-name';
                label.textContent = name;
                if (sub) {
                    const driver = document.createElement('span');
                    driver.className = 'fx-sub';
                    driver.textContent = ' ' + sub;
                    label.append(driver);
                }
                const tag = document.createElement('span');
                tag.className = 'fx-state';
                const bar = document.createElement('span');
                bar.className = 'fx-level-bar';
                bar.setAttribute('aria-hidden', 'true');
                button.append(label, tag, bar);
                button.addEventListener('click', () => this.toggleFx(key));
                grid.append(button);
                const spoken = sub ? `${name} (${sub})` : name;
                button.setAttribute('aria-label', spoken);
                this._fx[key] = { button, bar, tag, label: spoken, level: -1, state: '' };
            }
            box.append(heading, grid);
            container.append(box);
        }
        for (const key of FX_KEYS) if (!this._fx[key]) console.warn(`[Controls] effect "${key}" has no group in the panel`);
        if (!State.glowAvailable && this._fx.glow) {
            this._fx.glow.button.disabled = true;
            this._fx.glow.button.title = NO_GLOW_HELP;
        }
    },

    /** While live, say so when nothing can be heard: a paused tab, or a tab shared without its audio. */
    _watchSilence() {
        if (!State.liveMode || State.hasSignal) {
            this._silentSince = -1;
            if (this._silenceShown) {
                this._silenceShown = false;
                if (State.liveMode) this.setStatus(LISTENING, 'ok');
            }
            return;
        }
        if (this._silentSince < 0) { this._silentSince = State.time; return; }
        if (this._silenceShown || State.time - this._silentSince < SILENCE_WARNING_S) return;
        this._silenceShown = true;
        this.setStatus('No sound from the tab. Check that it is playing, and that "Also share tab audio" was on when you picked it.', 'warn');
    },

    _syncComplexity() {
        const el = this._el, auto = State.autoComplexityMode;
        el.complexityAuto.classList.toggle('active', auto);
        el.complexityAuto.textContent = auto ? 'AUTO' : 'MANUAL';
        el.complexity.disabled = auto;
        el.complexity.style.display = auto ? 'none' : '';
        el.complexityLabel.style.display = auto ? 'none' : '';
    },

    /** Keyboard shortcuts. Letters go by their place on the keyboard (event.code), so any layout works. */
    _onKey(event) {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
        if (event.key === 'Escape') { this._closeModals(); return; }
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const held = this._heldBy(event.code);
        if (held) {
            event.preventDefault();                          // Space would also click a focused button, or scroll
            if (!event.repeat) this._press(held, 'key');
            return;
        }
        if (event.repeat) return;
        const action = { KeyH: () => this.toggleUI(), KeyU: () => this.toggleWarmup(), KeyO: () => this.toggleOutput() }[event.code];
        if (!action) return;
        event.preventDefault();
        action();
    },

    _onKeyUp(event) {
        const held = this._heldBy(event.code);
        if (!held) return;
        event.preventDefault();
        this._release(held, 'key');
    },

    /** What a key holds down: 'hold', a pad's effect, or nothing. */
    _heldBy(code) {
        if (code === HOLD_CODE) return 'hold';
        for (const key of PAD_KEYS) if (PAD_CODES[key] === code) return key;
        return null;
    },

    /** One button per pad, filters and fillers, with its key. */
    _buildPads() {
        const filters = new Set(fxInGroup('filter'));
        for (const key of PAD_KEYS) {
            const name = (FX_NAMES[key] || [key])[0], letter = PAD_CODES[key].replace('Key', '');
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'btn-perform btn-pad';
            button.dataset.fx = key;
            button.setAttribute('aria-pressed', 'false');
            button.setAttribute('aria-keyshortcuts', letter);
            button.title = `${name}: on while held (${letter})`;
            const kbd = document.createElement('kbd');
            kbd.textContent = letter;
            button.append(name + ' ', kbd);
            if (key === 'glow' && !State.glowAvailable) { button.disabled = true; button.title = NO_GLOW_HELP; }
            (filters.has(key) ? this._el.padsFilter : this._el.padsFiller).append(button);
            this._pads[key] = button;
            this._holdable(button, key);
        }
    },

    /** A button that is on while pressed (mouse, touch or pen), even if the pointer slides off it. */
    _holdable(button, what) {
        button.addEventListener('pointerdown', (event) => {
            if (event.button !== 0 || button.disabled) return;
            event.preventDefault();
            button.setPointerCapture(event.pointerId);
            this._press(what, event.pointerId);
        });
        const up = (event) => this._release(what, event.pointerId);
        button.addEventListener('pointerup', up);
        button.addEventListener('pointercancel', up);
        button.addEventListener('lostpointercapture', up);
        button.addEventListener('click', (event) => event.preventDefault());   // Enter or Space on focus: the key handler does it
        button.addEventListener('contextmenu', (event) => event.preventDefault());
    },

    _press(what, by) {
        const holders = this._holders[what] || (this._holders[what] = new Set());
        const was = holders.size > 0;
        holders.add(by);
        if (!was) this._setHeld(what, true);
    },

    _release(what, by) {
        const holders = this._holders[what];
        if (!holders || !holders.delete(by) || holders.size) return;
        this._setHeld(what, false);
    },

    _releaseAll() {
        for (const [what, holders] of Object.entries(this._holders)) {
            if (!holders.size) continue;
            holders.clear();
            this._setHeld(what, false);
        }
    },

    _setHeld(what, on) {
        if (what === 'hold') State.hold = on;
        else State.layerHeld[what] = on;
        const button = what === 'hold' ? this._el.hold : this._pads[what];
        button.classList.toggle('held', on);
        button.setAttribute('aria-pressed', String(on));
    },

    _closeModals() {
        this._el.settingsModal.classList.add('hidden');
        this._el.infoModal.classList.add('hidden');
    },

    /** Keep the screen awake while it is being used as a visualizer: full screen, or capturing. */
    async _syncWakeLock() {
        const want = (!!document.fullscreenElement || State.liveMode) && document.visibilityState === 'visible';
        try {
            if (want && !this._wakeLock && 'wakeLock' in navigator) {
                this._wakeLock = await navigator.wakeLock.request('screen');
                this._wakeLock.addEventListener('release', () => { this._wakeLock = null; });
            } else if (!want && this._wakeLock) {
                const lock = this._wakeLock;
                this._wakeLock = null;
                await lock.release();
            }
        } catch (err) { /* wake lock is a nicety: ignore refusals */ }
    }
};
