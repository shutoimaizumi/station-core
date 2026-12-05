/**
 * LEDドットマトリクスの論理ビットマップ（DOM非依存）
 * 各ドットは色番号（0=消灯, 1=赤, 2=緑, 3=橙）を持つ。
 */
export class Bitmap {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.data = new Uint8Array(w * h);
  }

  clear() {
    this.data.fill(0);
    return this;
  }

  get(x, y) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 0;
    return this.data[y * this.w + x];
  }

  set(x, y, c) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.data[y * this.w + x] = c;
  }

  /**
   * 1bitグリフ（{w,h,bits}）を色付きで描く。clip は描画可能なx範囲 [x0, x1)。
   */
  blitGlyph(g, x, y, color, clip = null) {
    const cx0 = clip ? Math.max(0, clip[0]) : 0;
    const cx1 = clip ? Math.min(this.w, clip[1]) : this.w;
    for (let gy = 0; gy < g.h; gy++) {
      const ty = y + gy;
      if (ty < 0 || ty >= this.h) continue;
      for (let gx = 0; gx < g.w; gx++) {
        if (!g.bits[gy * g.w + gx]) continue;
        const tx = x + gx;
        if (tx < cx0 || tx >= cx1) continue;
        this.data[ty * this.w + tx] = color;
      }
    }
  }

  /** 別のビットマップを転写する（消灯ドットは透過）。 */
  blit(src, x, y, clip = null) {
    const cx0 = clip ? Math.max(0, clip[0]) : 0;
    const cx1 = clip ? Math.min(this.w, clip[1]) : this.w;
    const sx0 = Math.max(0, cx0 - x);
    const sx1 = Math.min(src.w, cx1 - x);
    for (let sy = 0; sy < src.h; sy++) {
      const ty = y + sy;
      if (ty < 0 || ty >= this.h) continue;
      for (let sx = sx0; sx < sx1; sx++) {
        const c = src.data[sy * src.w + sx];
        if (c) this.data[ty * this.w + x + sx] = c;
      }
    }
  }

  equals(other) {
    if (!other || other.w !== this.w || other.h !== this.h) return false;
    const a = this.data;
    const b = other.data;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  clone() {
    const b = new Bitmap(this.w, this.h);
    b.data.set(this.data);
    return b;
  }

  /** デバッグ・テスト用の文字列表現 */
  toString() {
    const ch = ['.', 'R', 'G', 'O'];
    const lines = [];
    for (let y = 0; y < this.h; y++) {
      let s = '';
      for (let x = 0; x < this.w; x++) s += ch[this.data[y * this.w + x]] || '?';
      lines.push(s);
    }
    return lines.join('\n');
  }
}
