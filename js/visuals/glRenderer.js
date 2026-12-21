/**
 * GlRenderer — draws the grid on the graphics card (WebGL2) and adds a glow: the light of the cells
 * bleeds into the dark around them, like LEDs in a dark room.
 *
 *   cells -> scene   one square per cell, the same size, gap, edge fade and colour as on the 2D canvas;
 *                    where swollen cells overlap their light adds up, as 'lighter' does there
 *   scene -> glow    blurred copies at a quarter and an eighth of the size: a tight halo and a wide haze
 *   scene + glow     on the screen
 *
 * How much glow is added is the GLOW layer of the effects (a filter, run by the autopilot or by hand).
 * Without it the picture equals the 2D canvas's. Without WebGL2, or after the graphics card dropped the
 * context, the 2D canvas draws (no glow) and nothing else changes. Each window that shows the picture (the main
 * one, the output window) has its own: createGlRenderer().
 */


const VS_CELLS = `#version 300 es
uniform sampler2D cells;        // one texel per cell: colour times opacity, and the cell's scale
uniform int rows;
uniform float cellSize;         // CSS px
uniform vec2 view;              // CSS px
in vec2 corner;
out vec3 color;
void main() {
    int x = gl_InstanceID / rows, y = gl_InstanceID % rows;
    vec4 cell = texelFetch(cells, ivec2(x, y), 0);
    float size = cellSize * cell.a;
    float drawn = floor(size - 1.0);                       // 1 px gap between cells
    vec2 origin = floor(vec2(float(x), float(y)) * cellSize + (cellSize - size) * 0.5);
    vec2 p = origin + corner * drawn;
    if (drawn <= 0.0 || cell.r + cell.g + cell.b <= 0.0) p = vec2(-8.0);   // dark: a square of no size
    color = cell.rgb;
    vec2 clip = p / view * 2.0 - 1.0;
    gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

const FS_CELLS = `#version 300 es
precision mediump float;
in vec3 color;
out vec4 outColor;
void main() { outColor = vec4(color, 1.0); }`;

const VS_QUAD = `#version 300 es
in vec2 corner;
out vec2 uv;
void main() { uv = corner; gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0); }`;

// Half the size: four bilinear taps, a 4x4 box.
const FS_DOWN = `#version 300 es
precision mediump float;
uniform sampler2D src;
uniform vec2 texel;
in vec2 uv;
out vec4 outColor;
void main() {
    outColor = 0.25 * (texture(src, uv + texel * vec2(-1.0, -1.0)) + texture(src, uv + texel * vec2(1.0, -1.0))
                     + texture(src, uv + texel * vec2(-1.0, 1.0)) + texture(src, uv + texel * vec2(1.0, 1.0)));
}`;

// One direction of a 9-tap Gaussian, in five bilinear taps.
const FS_BLUR = `#version 300 es
precision mediump float;
uniform sampler2D src;
uniform vec2 dir;
in vec2 uv;
out vec4 outColor;
void main() {
    vec4 c = texture(src, uv) * 0.2270270270;
    c += (texture(src, uv + dir * 1.3846153846) + texture(src, uv - dir * 1.3846153846)) * 0.3162162162;
    c += (texture(src, uv + dir * 3.2307692308) + texture(src, uv - dir * 3.2307692308)) * 0.0702702703;
    outColor = c;
}`;

// The glow lights the dark around the cells, not the cells themselves: they keep their colour, as on the
// 2D canvas, and the halo shows in the gaps and around them.
const FS_COMPOSE = `#version 300 es
precision mediump float;
uniform sampler2D scene, near, far;
uniform float nearGain, farGain;
in vec2 uv;
out vec4 outColor;
void main() {
    vec3 s = texture(scene, uv).rgb;
    vec3 g = texture(near, uv).rgb * nearGain + texture(far, uv).rgb * farGain;
    float room = 1.0 - smoothstep(0.02, 0.1, max(s.r, max(s.g, s.b)));
    outColor = vec4(min(s + g * room, vec3(1.0)), 1.0);
}`;

export function createGlRenderer() {
    return Object.assign(Object.create(GL), {
        strength: { near: 0.6, far: 0.5 },   // of the halo and of the haze
        canvas: null,
        gl: null,
        supported: false,     // WebGL2 could be set up here
        ready: false,         // and the context is there right now
        _data: null,
        _cols: 0,
        _rows: 0
    });
}

const GL = {
    /** Make the WebGL2 canvas in `container` (hidden until used). Returns whether it works. */
    init(container) {
        const canvas = container.ownerDocument.createElement('canvas');
        canvas.id = 'vj-gl';
        canvas.style.display = 'none';
        container.appendChild(canvas);
        this.canvas = canvas;
        const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
        if (!gl) return false;
        this.gl = gl;
        canvas.addEventListener('webglcontextlost', (event) => { event.preventDefault(); this.ready = false; });
        canvas.addEventListener('webglcontextrestored', () => { this.ready = this._setup(); if (this._size) this.resize(...this._size); });
        this.supported = this.ready = this._setup();
        return this.supported;
    },

    /** Programs, the quad, and the cell texture (everything that does not depend on the size). */
    _setup() {
        const gl = this.gl;
        try {
            this._float = !!gl.getExtension('EXT_color_buffer_float');          // smoother glow, if the card can
            this._programs = {
                cells: this._program(VS_CELLS, FS_CELLS),
                down: this._program(VS_QUAD, FS_DOWN),
                blur: this._program(VS_QUAD, FS_BLUR),
                compose: this._program(VS_QUAD, FS_COMPOSE)
            };
            this._vao = gl.createVertexArray();
            gl.bindVertexArray(this._vao);
            const corners = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, corners);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
            gl.enableVertexAttribArray(0);                                      // 'corner', bound to 0 in every program
            gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
            this._cellTex = gl.createTexture();
            this._cols = this._rows = 0;
            this._targets = null;
            return !gl.isContextLost();
        } catch (err) {
            console.warn('[NetRunner] WebGL2 glow unavailable:', err.message);
            return false;
        }
    },

    /** Let the graphics card have its memory back, and take the canvas away. */
    destroy() {
        this.ready = false;
        const lose = this.gl && this.gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
        if (this.canvas) this.canvas.remove();
        this.gl = null;
    },

    _program(vsSource, fsSource) {
        const gl = this.gl;
        const shader = (type, source) => {
            const s = gl.createShader(type);
            gl.shaderSource(s, source);
            gl.compileShader(s);
            if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader did not compile');
            return s;
        };
        const program = gl.createProgram();
        gl.attachShader(program, shader(gl.VERTEX_SHADER, vsSource));
        gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fsSource));
        gl.bindAttribLocation(program, 0, 'corner');
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'program did not link');
        const uniforms = {};
        const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < count; i++) {
            const name = gl.getActiveUniform(program, i).name;
            uniforms[name] = gl.getUniformLocation(program, name);
        }
        return { program, uniforms };
    },

    /** Size of the picture in CSS px, and the device pixel ratio. */
    resize(width, height, ratio) {
        this._size = [width, height, ratio];
        if (!this.ready) return;
        const gl = this.gl, w = Math.round(width * ratio), h = Math.round(height * ratio);
        this.canvas.width = w;
        this.canvas.height = h;
        this.canvas.style.width = width + 'px';
        this.canvas.style.height = height + 'px';
        this._width = width; this._height = height;
        if (this._targets) for (const t of Object.values(this._targets)) { gl.deleteTexture(t.texture); gl.deleteFramebuffer(t.fbo); }
        const half = (n, k) => Math.max(1, Math.round(n / k));
        this._targets = {
            scene: this._target(w, h, false),                   // 8 bits, like the 2D canvas: clamps where light adds up
            half: this._target(half(w, 2), half(h, 2), this._float),
            nearA: this._target(half(w, 4), half(h, 4), this._float),
            nearB: this._target(half(w, 4), half(h, 4), this._float),
            farA: this._target(half(w, 8), half(h, 8), this._float),
            farB: this._target(half(w, 8), half(h, 8), this._float)
        };
    },

    _target(w, h, float) {
        const gl = this.gl, texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, float ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, float ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        return { texture, fbo, w, h };
    },

    /**
     * Draw one frame.
     * @param {number} gain  0..1, master brightness of the cells (the warm-up mode dims them)
     * @param {number} glow  0..1, how much of the glow to add
     */
    draw(grid, cols, rows, cellSize, gain, glow) {
        const gl = this.gl;
        if (!this.ready || !this._targets || gl.isContextLost()) return false;
        this._upload(grid, cols, rows, gain);
        const t = this._targets, p = this._programs;
        gl.bindVertexArray(this._vao);

        // cells -> scene
        this._into(t.scene);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(p.cells.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this._cellTex);
        gl.uniform1i(p.cells.uniforms.cells, 0);
        gl.uniform1i(p.cells.uniforms.rows, rows);
        gl.uniform1f(p.cells.uniforms.cellSize, cellSize);
        gl.uniform2f(p.cells.uniforms.view, this._width, this._height);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cols * rows);
        gl.disable(gl.BLEND);

        // scene -> glow
        if (glow > 0.005) {
            this._pass(p.down, t.scene, t.half, { texel: [1 / t.scene.w, 1 / t.scene.h] });
            this._pass(p.down, t.half, t.nearA, { texel: [1 / t.half.w, 1 / t.half.h] });
            this._pass(p.blur, t.nearA, t.nearB, { dir: [1 / t.nearA.w, 0] });
            this._pass(p.blur, t.nearB, t.nearA, { dir: [0, 1 / t.nearB.h] });
            this._pass(p.down, t.nearA, t.farA, { texel: [1 / t.nearA.w, 1 / t.nearA.h] });
            this._pass(p.blur, t.farA, t.farB, { dir: [1 / t.farA.w, 0] });
            this._pass(p.blur, t.farB, t.farA, { dir: [0, 1 / t.farB.h] });
        }

        // scene + glow -> screen
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.useProgram(p.compose.program);
        const bind = (unit, name, target) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, target.texture); gl.uniform1i(p.compose.uniforms[name], unit); };
        bind(0, 'scene', t.scene); bind(1, 'near', t.nearA); bind(2, 'far', t.farA);
        const on = glow > 0.005 ? glow : 0;
        gl.uniform1f(p.compose.uniforms.nearGain, this.strength.near * on);
        gl.uniform1f(p.compose.uniforms.farGain, this.strength.far * on);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return true;
    },

    _into(target) {
        const gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
        gl.viewport(0, 0, target.w, target.h);
    },

    _pass(program, from, to, uniforms) {
        const gl = this.gl;
        this._into(to);
        gl.useProgram(program.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, from.texture);
        gl.uniform1i(program.uniforms.src, 0);
        for (const [name, value] of Object.entries(uniforms)) gl.uniform2f(program.uniforms[name], value[0], value[1]);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },

    /** One texel per cell: colour times opacity (as Cell.draw computes it), and the scale. */
    _upload(grid, cols, rows, gain) {
        const gl = this.gl;
        if (cols !== this._cols || rows !== this._rows) {
            this._cols = cols; this._rows = rows;
            this._data = new Float32Array(cols * rows * 4);
            gl.bindTexture(gl.TEXTURE_2D, this._cellTex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, cols, rows, 0, gl.RGBA, gl.FLOAT, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        }
        const data = this._data;
        for (let x = 0; x < cols; x++) {
            const column = grid[x];
            const fade = x === 0 || x === cols - 1 ? 0.2 : x === 1 || x === cols - 2 ? 0.5 : 1;
            for (let y = 0; y < rows; y++) {
                const cell = column[y], i = (y * cols + x) * 4;
                let opacity = cell.brightness > 0.05 ? cell.brightness * fade * gain : 0;
                if (opacity <= 0.05) { data[i] = data[i + 1] = data[i + 2] = 0; data[i + 3] = 1; continue; }
                if (opacity > 1) opacity = 1;
                const c = cell.color;
                data[i] = ((c.r | 0) / 255) * opacity;
                data[i + 1] = ((c.g | 0) / 255) * opacity;
                data[i + 2] = ((c.b | 0) / 255) * opacity;
                data[i + 3] = cell.scale;
            }
        }
        gl.bindTexture(gl.TEXTURE_2D, this._cellTex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cols, rows, gl.RGBA, gl.FLOAT, data);
    }
};
