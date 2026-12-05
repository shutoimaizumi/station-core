/**
 * LEDドットマトリクスの Canvas 描画
 *
 * - ドット間隔（ピッチ）は装置ピクセルの整数値に揃え、ドットのにじみ・不揃いを防ぐ。
 * - 消灯ドットはあらかじめ背景として一度だけ描き、点灯ドットは色ごとに用意した
 *   スプライト（発光の芯＋わずかなにじみ）を加算合成で重ねる。
 * - 発光色は 3色LED（赤・緑・橙）を想定した暫定値。
 */
import { LED_COLORS } from '../core/masters.js';

export const LED_PALETTE = Object.freeze({
  [LED_COLORS.RED]: { core: '#ff6a4a', body: '#ff2a12', glow: 'rgba(255,40,10,0.30)' },
  [LED_COLORS.GREEN]: { core: '#c8ff9a', body: '#4cf02a', glow: 'rgba(70,240,40,0.26)' },
  [LED_COLORS.ORANGE]: { core: '#ffd890', body: '#ff9a14', glow: 'rgba(255,150,20,0.30)' },
});

/** 点灯ドットの直径（ピッチ比） */
const DOT_RATIO = 0.74;
const OFF_COLOR = '#1b1a18';

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function makeSprite(pitch, pal) {
  const size = Math.ceil(pitch * 2);
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  const cx = size / 2;
  const r = (pitch * DOT_RATIO) / 2;
  // にじみ（周辺の淡い発光）
  if (pitch >= 3) {
    const g = ctx.createRadialGradient(cx, cx, r * 0.6, cx, cx, pitch * 0.95);
    g.addColorStop(0, pal.glow);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  // 発光体
  const b = ctx.createRadialGradient(cx - r * 0.15, cx - r * 0.15, 0, cx, cx, r);
  b.addColorStop(0, pal.core);
  b.addColorStop(0.55, pal.body);
  b.addColorStop(1, pal.body);
  ctx.fillStyle = b;
  ctx.beginPath();
  ctx.arc(cx, cx, Math.max(0.6, r), 0, Math.PI * 2);
  ctx.fill();
  return c;
}

/** ピッチごとのスプライトを共有する */
const spriteCache = new Map();
function spritesFor(pitch) {
  let s = spriteCache.get(pitch);
  if (!s) {
    s = {};
    for (const [k, pal] of Object.entries(LED_PALETTE)) s[k] = makeSprite(pitch, pal);
    spriteCache.set(pitch, s);
  }
  return s;
}

export class LedPanel {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {number} cols 横ドット数
   * @param {number} rows 縦ドット数
   */
  constructor(canvas, cols, rows) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cols = cols;
    this.rows = rows;
    this.pitch = 0;
    this.bg = null;
    this.last = null;
    this.lastOffset = null;
    this.lastSnapshot = null;
  }

  /**
   * 装置ピクセル単位のピッチを設定する。
   * cssPitch を指定した場合は表示寸法をそれに合わせる（最小ピッチ 2px を下回る小画面用の縮小表示）。
   */
  setPitch(pitchDev, dpr, cssPitch = null) {
    const p = Math.max(2, Math.floor(pitchDev));
    const css = cssPitch ?? p / dpr;
    this.canvas.style.width = `${this.cols * css}px`;
    this.canvas.style.height = `${this.rows * css}px`;
    if (p === this.pitch) return;
    this.pitch = p;
    this.canvas.width = this.cols * p;
    this.canvas.height = this.rows * p;
    this.bg = this.makeBackground();
    this.last = null;
    this.lastSnapshot = null;
    this.lastOffset = null;
  }

  makeBackground() {
    const p = this.pitch;
    const c = makeCanvas(this.cols * p, this.rows * p);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, c.width, c.height);
    // 消灯ドット 1 個分のパターンを作ってタイル状に敷き詰める
    const tile = makeCanvas(p, p);
    const tctx = tile.getContext('2d');
    tctx.fillStyle = OFF_COLOR;
    tctx.beginPath();
    tctx.arc(p / 2, p / 2, Math.max(0.5, (p * DOT_RATIO) / 2), 0, Math.PI * 2);
    tctx.fill();
    ctx.fillStyle = ctx.createPattern(tile, 'repeat');
    ctx.fillRect(0, 0, c.width, c.height);
    return c;
  }

  /**
   * ビットマップを描画する。offsetX を指定すると src の該当位置から切り出して表示（スクロール用）。
   * 内容が前回と同じ場合は描画しない。
   */
  render(bmp, offsetX = 0, { force = false } = {}) {
    if (!this.pitch) return false;
    if (!force && offsetX === this.lastOffset) {
      if (this.last === bmp) return false;
      if (this.lastSnapshot && this.lastSnapshot.equals(bmp)) return false;
    }
    const ctx = this.ctx;
    const p = this.pitch;
    const sprites = spritesFor(p);
    const half = Math.ceil(p * 2) / 2;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(this.bg, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    const data = bmp.data;
    const bw = bmp.w;
    for (let y = 0; y < this.rows && y < bmp.h; y++) {
      const cy = y * p + p / 2 - half;
      const rowBase = y * bw;
      for (let x = 0; x < this.cols; x++) {
        const sx = x + offsetX;
        if (sx < 0 || sx >= bw) continue;
        const c = data[rowBase + sx];
        if (c) ctx.drawImage(sprites[c], x * p + p / 2 - half, cy);
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    this.last = bmp;
    this.lastOffset = offsetX;
    this.lastSnapshot = bmp.w * bmp.h <= 20000 ? bmp.clone() : null;
    return true;
  }
}
