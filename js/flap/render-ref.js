/**
 * 参考写真に近い区画式の反転フラップ表示器の描画（Canvas 2D）
 * 暫定：写真は低解像度の複製を目視で確認しただけで、色・寸法・書体は実測ではない。
 * 数字は独自ベクターグリフ（glyphs.js）、日本語は端末の既存フォントを参照するだけで同梱しない。
 */
import { CanvasFlapRenderer } from './render-canvas.js';
import { drawDigit } from './glyphs.js';

export class RefCanvasRenderer extends CanvasFlapRenderer {
  constructor(host, spec, board) {
    super(host, spec, board);
  }

  font(px, weight) {
    return `${weight || this.spec.fontWeight}  ${Math.round(px)}px ${this.spec.font}`;
  }

  /** 横幅に収める文字描画（はみ出すときは横縮小） */
  fit(g, text, cx, cy, maxW, px, weight) {
    g.font = this.font(px, weight);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const tw = g.measureText(text).width;
    g.save();
    g.translate(cx, cy);
    if (tw > maxW) g.scale(maxW / tw, 1);
    g.fillText(text, 0, 0);
    g.restore();
  }

  faceFor(face, w, h) {
    const C = this.spec.colors;
    const key = `${face.kind}|${face.label}|${w}|${h}|${face.bg}|${face.fg}`;
    let c = this.faceCache.get(key);
    if (c) return c;
    c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    const bg = face.bg || C.flap;
    const fg = face.fg || C.flapText;
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    g.fillStyle = fg;
    if (face.kind === 'digit') drawDigit(g, face.label, { x: 0, y: 0, w, h }, fg, { glyphH: 0.74 });
    else if (face.kind === 'num') drawDigit(g, face.label, { x: 0, y: 0, w, h }, fg, { glyphH: 0.5, dy: 0.1 });
    else if (face.kind === 'dest') this.fit(g, face.label, w / 2, h * 0.53, w * 0.9, h * 0.58);
    else if (face.kind === 'type') {
      if (face.two && face.main) {
        this.fit(g, face.sub, w / 2, h * 0.24, w * 0.6, h * 0.24);
        this.fit(g, face.main, w / 2, h * 0.62, w * 0.92, h * 0.46);
      } else if (face.two) this.fit(g, face.sub, w / 2, h * 0.53, w * 0.8, h * 0.52);
      else this.fit(g, face.sub, w / 2, h * 0.53, w * 0.8, h * 0.5);
    }
    // 羽根の面のわずかな明暗（上下端）
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, 'rgba(255,255,255,0.05)');
    gr.addColorStop(0.5, 'rgba(0,0,0,0)');
    gr.addColorStop(1, 'rgba(0,0,0,0.12)');
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
    this.faceCache.set(key, c);
    return c;
  }

  drawHousing() {
    const g = this.ctx;
    const C = this.spec.colors;
    const lay = this.lay;
    const d = this.spec.dim;
    const k = this.k;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const R = (v) => Math.round(v * k);
    g.fillStyle = C.void;
    g.fillRect(0, 0, W, H);
    // 外枠（金属）
    g.fillStyle = C.postDark;
    g.fillRect(0, 0, W, H);
    g.fillStyle = C.post;
    g.fillRect(R(0.06), R(0.06), W - R(0.12), H - R(0.12));

    lay.secs.forEach((s, i) => {
      const x = R(s.x);
      const w = R(s.x + s.w) - x;
      // 案内板（白地・黒文字）
      const sy = R(s.signY);
      const sh = R(s.signY + s.signH) - sy;
      g.fillStyle = C.sign;
      g.fillRect(x, sy, w, sh);
      g.fillStyle = C.signRule;
      g.fillRect(x, sy + sh - 1, w, 1);
      g.fillStyle = C.signText;
      g.textBaseline = 'middle';
      g.textAlign = 'left';
      g.font = this.font(d.signH * 0.34 * k, 700);
      g.fillText(this.spec.sections[i].title, x + R(0.3), sy + R(d.signH * 0.3));
      g.textAlign = 'right';
      g.font = this.font(d.signH * 0.3 * k, 700);
      g.fillText(this.spec.sections[i].note, x + w - R(0.3), sy + R(d.signH * 0.3));
      // 欄見出し（小さな文字）
      g.fillStyle = C.signCaption;
      g.font = this.font(d.signH * 0.2 * k, 500);
      const cap = (name, label) => {
        const cl = s.cols[name];
        g.textAlign = 'center';
        g.fillText(label, R(cl.x + cl.w / 2), sy + R(d.signH * 0.78));
      };
      cap('type', '列車名');
      cap('h1', '発車');
      g.textAlign = 'center';
      g.fillText('時　分', R((s.cols.h1.x + s.cols.m2.x + s.cols.m2.w) / 2), sy + R(d.signH * 0.78));
      cap('dest', '行先');
      cap('plat', '番線');
      // 区画の背面
      g.fillStyle = C.panel;
      g.fillRect(x, R(s.bodyTop), w, R(s.bodyTop + s.bodyH) - R(s.bodyTop));
      // 柱
      if (i < lay.secs.length - 1) {
        const px = R(s.x + s.w);
        const pw = R(s.x + s.w + d.post) - px;
        g.fillStyle = C.postDark;
        g.fillRect(px, sy, pw, R(lay.lipTop + d.lipH) - sy);
        g.fillStyle = C.post;
        g.fillRect(px + 2, sy, pw - 4, R(lay.lipTop + d.lipH) - sy);
        g.fillStyle = C.postLight;
        g.fillRect(px + 2, sy, 2, R(lay.lipTop + d.lipH) - sy);
      }
    });
    // 下の金属の縁
    const lx = R(d.frameX * 0.6);
    const lw = W - lx * 2;
    const ly = R(lay.lipTop);
    const lh = R(d.lipH);
    C.lip.forEach((col, i) => {
      g.fillStyle = col;
      g.fillRect(lx, ly + Math.round((lh * i) / C.lip.length), lw, Math.ceil(lh / C.lip.length));
    });
    // ユニットの仕切り（背面の暗い溝＋細い縁の光）
    for (const r of lay.units) {
      const rc = this.rects.get(`${r.row}.${r.col}.${r.k}`);
      const m = Math.max(2, R(0.05));
      g.fillStyle = C.partition;
      g.fillRect(rc.x - m, rc.y - m, rc.w + m * 2, rc.h + m * 2);
      g.fillStyle = C.partitionEdge;
      g.fillRect(rc.x - m, rc.y - m, rc.w + m * 2, 1);
    }
    // 固定の「：」
    g.fillStyle = C.flapText;
    for (const c of lay.colons) {
      const cx = R(c.x + c.w / 2);
      const r = Math.max(2, R(0.07));
      for (const f of [0.36, 0.66]) {
        g.fillRect(cx - r, R(c.y + c.h * f) - r, r * 2, r * 2);
      }
    }
  }

  drawSeam({ x, y, w, h }) {
    const g = this.ctx;
    const C = this.spec.colors;
    const cy = y + h / 2;
    const t = Math.max(2, Math.round(this.k * 0.06));
    g.fillStyle = C.seam;
    g.fillRect(x, cy - Math.floor(t / 2), w, t);
    g.fillStyle = 'rgba(255,255,255,0.07)';
    g.fillRect(x, cy - Math.floor(t / 2) + t, w, 1);
    const pw = Math.max(2, Math.round(this.k * 0.12));
    g.fillStyle = C.postDark;
    g.fillRect(x, cy - pw, Math.max(2, Math.round(this.k * 0.05)), pw * 2);
    g.fillRect(x + w - Math.max(2, Math.round(this.k * 0.05)), cy - pw, Math.max(2, Math.round(this.k * 0.05)), pw * 2);
  }
}
