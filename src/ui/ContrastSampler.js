/**
 * Accessible dynamic HUD ink contrast sampler modeled after ScoutHunterThreejs.
 * Samples luminance from the rendered WebGL canvas into a tiny 64x36 2D canvas
 * with hysteresis per screen region so text smoothly flips between light ink
 * (over dark glass / night sky) and dark ink (over bright sky / concrete)
 * without flickering.
 */
export class ContrastSampler {
  constructor(glCanvas) {
    this.glCanvas = glCanvas;
    this.sampleW = 64;
    this.sampleH = 36;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.sampleW;
    this.canvas.height = this.sampleH;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });

    this.timer = 0;
    this.interval = 0.18; // ~5.5 Hz — responsive yet virtually zero CPU cost
    this.state = {
      topLeft: false,
      topRight: false,
      bottomLeft: false,
      center: false,
    };
  }

  _regionLuma(x0, y0, x1, y1, data) {
    const w = this.sampleW;
    const h = this.sampleH;
    const ix0 = Math.max(0, Math.floor(x0 * w));
    const ix1 = Math.min(w, Math.ceil(x1 * w));
    const iy0 = Math.max(0, Math.floor(y0 * h));
    const iy1 = Math.min(h, Math.ceil(y1 * h));
    let sum = 0;
    let count = 0;
    for (let y = iy0; y < iy1; y++) {
      for (let x = ix0; x < ix1; x++) {
        const idx = (y * w + x) * 4;
        // Relative sRGB luminance (Rec. 709)
        const r = data[idx] / 255;
        const g = data[idx + 1] / 255;
        const b = data[idx + 2] / 255;
        sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        count++;
      }
    }
    return count > 0 ? sum / count : 0.5;
  }

  _applyHysteresis(key, luma) {
    // Flip to dark ink only when genuinely bright (>0.58), back to light when (<0.44)
    if (this.state[key]) {
      if (luma < 0.44) this.state[key] = false;
    } else {
      if (luma > 0.58) this.state[key] = true;
    }
    return this.state[key];
  }

  update(dt, force = false) {
    this.timer -= dt;
    if (!force && this.timer > 0) return null;
    this.timer = this.interval;

    try {
      this.ctx.drawImage(this.glCanvas, 0, 0, this.sampleW, this.sampleH);
      const data = this.ctx.getImageData(0, 0, this.sampleW, this.sampleH).data;

      this._applyHysteresis('topLeft', this._regionLuma(0.0, 0.0, 0.2, 0.12, data));
      this._applyHysteresis('topRight', this._regionLuma(0.68, 0.0, 1.0, 0.14, data));
      this._applyHysteresis('bottomLeft', this._regionLuma(0.0, 0.78, 0.26, 0.98, data));
      this._applyHysteresis('center', this._regionLuma(0.32, 0.22, 0.68, 0.78, data));

      return this.state;
    } catch {
      return null;
    }
  }
}
