/** The building blocks of the picture: grid cells, and the runners that walk across them. */

export class Cell {
    constructor(x, y) {
        this.x = x;
        this.y = y;
        this.brightness = 0;
        this.color = { r: 255, g: 255, b: 255 };     // always an { r, g, b } object
        this.scale = 1;
    }

    /** One simulation step: fade, and let the scale settle. */
    update(decay) {
        this.brightness -= decay;
        if (this.brightness <= 0) {
            this.brightness = 0;
            this.scale = 1;                      // a dark cell starts clean for whatever lights it next
        } else if (this.scale > 1) {
            this.scale -= 0.15;                  // "bounce" back after being enlarged
            if (this.scale < 1) this.scale = 1;
        }
    }

    /** @param {number} gain  master brightness, 0..1 */
    draw(ctx, cellSize, cols, gain = 1) {
        if (this.brightness <= 0.05) return;
        // Fade the outer columns so the grid does not end in a hard edge
        let fade = 1;
        if (this.x === 0 || this.x === cols - 1) fade = 0.2;
        else if (this.x === 1 || this.x === cols - 2) fade = 0.5;
        const opacity = this.brightness * fade * gain;
        if (opacity <= 0.05) return;

        const c = this.color;
        ctx.fillStyle = `rgba(${c.r | 0},${c.g | 0},${c.b | 0},${opacity > 1 ? 1 : opacity.toFixed(2)})`;
        const size = cellSize * this.scale;
        const offset = (cellSize - size) / 2;
        const drawn = Math.floor(size - 1);      // 1 px gap between cells
        if (drawn > 0) ctx.fillRect(Math.floor(this.x * cellSize + offset), Math.floor(this.y * cellSize + offset), drawn, drawn);
    }
}

export class NetRunner {
    constructor(cols, rows) {
        this.active = true;
        this.x = Math.floor(Math.random() * cols);
        this.y = Math.floor(Math.random() * rows);
        this.dir = Math.floor(Math.random() * 4);    // 0 up, 1 right, 2 down, 3 left
        this.life = 20 + Math.random() * 30;         // steps
        this.color = { r: 0, g: 100, b: 255 };
    }

    update(grid, cols, rows) {
        if (!this.active) return;
        if (this.dir === 0) this.y--;
        else if (this.dir === 1) this.x++;
        else if (this.dir === 2) this.y++;
        else this.x--;
        if (Math.random() < 0.2) this.dir = Math.random() > 0.5 ? (this.dir + 1) % 4 : (this.dir + 3) % 4;   // 90 degree turn

        if (this.x < 0 || this.x >= cols || this.y < 0 || this.y >= rows) { this.active = false; return; }
        const cell = grid[this.x][this.y];
        cell.brightness = 1;
        cell.color = this.color;
        if (--this.life <= 0) this.active = false;
    }
}
