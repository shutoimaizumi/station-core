/**
 * 参考写真に近い区画式の反転フラップ表示器の描画（Canvas 2D）
 * 暫定：写真は低解像度の複製を目視で確認しただけで、色・寸法・書体は実測ではない。
 * 数字は独自ベクターグリフ（glyphs.js）、日本語は端末の既存フォントを参照するだけで同梱しない。
 *
 * 静止表示とアニメーションは同じ描画仕様（faceFor・drawUnit・drawSeam）を使う。
 */
import { CanvasFlapRenderer } from './render-canvas.js';
import { drawDigit } from './glyphs.js';
import { makeRng } from './engine.js';

export class RefCanvasRenderer extends CanvasFlapRenderer {
  font(px, weight) {
    return `${weight || this.spec.fontWeight} ${Math.round(px)}px ${this.spec.font}`;
  }

  /** 微細な粒状の質感（羽根の印刷面・金属）。決定的な疑似乱数で一度だけ作る */
  grain() {
    if (this._grain) return this._grain;
    const n = 96;
    const c = document.createElement('canvas');
    c.width = n;
    c.height = n;
    const g = c.getContext('2d');
    const im = g.createImageData(n, n);
    const r = makeRng(7);
    for (let i = 0; i < n * n; i++) {
      const v = r();
      const light = v > 0.5;
      im.data[i * 4] = light ? 255 : 0;
      im.data[i * 4 + 1] = light ? 255 : 0;
      im.data[i * 4 + 2] = light ? 255 : 0;
      im.data[i * 4 + 3] = Math.floor(Math.abs(v - 0.5) * 34);
    }
    g.putImageData(im, 0, 0);
    this._grain = g.createPattern(c, 'repeat');
    return this._grain;
  }

  /** 字間を一定にした文字列（中央寄せ、maxW を超えるときは横縮小） */
  spaced(g, text, cx, cy, maxW, px, weight, track = 0, bold = 0) {
    g.font = this.font(px, weight);
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    const chars = [...text];
    const ws = chars.map((ch) => g.measureText(ch).width);
    const total = ws.reduce((a, b) => a + b, 0) + track * px * (chars.length - 1);
    const sx = total > maxW ? maxW / total : 1;
    g.save();
    g.translate(cx, cy);
    g.scale(sx, 1);
    let x = -total / 2;
    if (bold > 0) g.lineWidth = Math.max(1, px * bold);
    g.lineJoin = 'round';
    chars.forEach((ch, i) => {
      if (bold > 0) g.strokeText(ch, x, 0);
      g.fillText(ch, x, 0);
      x += ws[i] + track * px;
    });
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
    g.strokeStyle = fg;
    if (face.kind === 'digit') drawDigit(g, face.label, { x: 0, y: 0, w, h }, fg, { glyphH: 0.76 });
    else if (face.kind === 'num') drawDigit(g, face.label, { x: 0, y: 0, w, h }, fg, { glyphH: 0.5, dy: 0.1 });
    else if (face.kind === 'dest') this.spaced(g, face.label, w / 2, h * 0.53, w * 0.9, h * 0.56, 700, 0.04, 0.025);
    else if (face.kind === 'type') {
      if (face.two && face.main) {
        this.spaced(g, face.sub, w / 2, h * 0.25, w * 0.62, h * 0.23, 700, 0.06, 0.02);
        this.spaced(g, face.main, w / 2, h * 0.64, w * 0.92, h * 0.44, 700, 0.02, 0.025);
      } else this.spaced(g, face.sub, w / 2, h * 0.53, w * 0.84, h * 0.5, 700, 0.05, 0.025);
    }
    // 面の質感：粒状、上下端の光の回り、左右の縁の暗がり
    g.fillStyle = this.grain();
    g.fillRect(0, 0, w, h);
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, 'rgba(255,255,255,0.045)');
    gr.addColorStop(0.46, 'rgba(0,0,0,0)');
    gr.addColorStop(1, 'rgba(0,0,0,0.13)');
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
    const gx = g.createLinearGradient(0, 0, w, 0);
    gx.addColorStop(0, 'rgba(0,0,0,0.22)');
    gx.addColorStop(0.07, 'rgba(0,0,0,0)');
    gx.addColorStop(0.93, 'rgba(0,0,0,0)');
    gx.addColorStop(1, 'rgba(0,0,0,0.22)');
    g.fillStyle = gx;
    g.fillRect(0, 0, w, h);
    this.faceCache.set(key, c);
    return c;
  }

  /** 金属面（縦のヘアライン）。幅・高さ・基調色 */
  metal(g, x, y, w, h, base, hi, lo) {
    const gr = g.createLinearGradient(x, 0, x + w, 0);
    gr.addColorStop(0, lo);
    gr.addColorStop(0.18, hi);
    gr.addColorStop(0.5, base);
    gr.addColorStop(0.82, hi);
    gr.addColorStop(1, lo);
    g.fillStyle = gr;
    g.fillRect(x, y, w, h);
    g.globalAlpha = 0.5;
    g.fillStyle = this.grain();
    g.fillRect(x, y, w, h);
    g.globalAlpha = 1;
  }

  screw(g, cx, cy, r) {
    const gr = g.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.1, cx, cy, r);
    gr.addColorStop(0, '#d9ddd5');
    gr.addColorStop(1, '#6f746d');
    g.fillStyle = gr;
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = '#3d413c';
    g.lineWidth = Math.max(1, r * 0.22);
    g.beginPath();
    g.moveTo(cx - r * 0.62, cy + r * 0.2);
    g.lineTo(cx + r * 0.62, cy - r * 0.2);
    g.stroke();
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
    this.metal(g, 0, 0, W, H, C.post, C.postLight, C.postDark);
    g.fillStyle = 'rgba(0,0,0,0.5)';
    g.fillRect(0, 0, W, 1);
    g.fillRect(0, H - 1, W, 1);
    g.fillRect(0, 0, 1, H);
    g.fillRect(W - 1, 0, 1, H);

    lay.secs.forEach((s, i) => {
      const x = R(s.x);
      const w = R(s.x + s.w) - x;
      const sy = R(s.signY);
      const sh = R(s.signY + s.signH) - sy;
      // 案内板（白地・黒文字）。内側に細い罫
      g.fillStyle = C.sign;
      g.fillRect(x, sy, w, sh);
      g.fillStyle = this.grain();
      g.globalAlpha = 0.35;
      g.fillRect(x, sy, w, sh);
      g.globalAlpha = 1;
      g.fillStyle = C.signRule;
      g.fillRect(x, sy + sh - Math.max(2, R(0.04)), w, Math.max(2, R(0.04)));
      const sec = this.spec.sections[i];
      g.fillStyle = C.signText;
      this.leftText(g, sec.title, x + R(0.32), sy + R(d.signH * 0.3), d.signH * 0.3 * k, 800, 0.1, 0.02);
      this.rightText(g, sec.note, x + w - R(0.32), sy + R(d.signH * 0.3), d.signH * 0.24 * k, 800, 0.08, 0.02);
      // 欄見出し（小さな文字）と欄の区切りの細い罫
      g.fillStyle = C.signCaption;
      const capY = sy + R(d.signH * 0.76);
      const cap = (name, label) => {
        const cl = s.cols[name];
        this.spaced(g, label, R(cl.x + cl.w / 2), capY, R(cl.w), d.signH * 0.19 * k, 600, 0.12);
      };
      cap('type', '列車名');
      this.spaced(g, '発車時刻', R((s.cols.h1.x + s.cols.m2.x + s.cols.m2.w) / 2), capY, R(s.cols.m2.x + s.cols.m2.w - s.cols.h1.x), d.signH * 0.19 * k, 600, 0.12);
      cap('dest', '行先');
      cap('plat', '番線');
      g.fillStyle = C.signRule;
      for (const name of ['num', 'h1', 'dest', 'plat']) {
        const cl = s.cols[name];
        g.fillRect(R(cl.x) - Math.round(R(d.pAfterType) / 2) - 1, sy + R(d.signH * 0.64), 1, R(d.signH * 0.24));
      }
      // 区画の背面
      g.fillStyle = C.panel;
      g.fillRect(x, R(s.bodyTop), w, R(s.bodyTop + s.bodyH) - R(s.bodyTop));
      // 上部の影（案内板の下）
      const sg = g.createLinearGradient(0, R(s.bodyTop), 0, R(s.bodyTop) + R(0.5));
      sg.addColorStop(0, 'rgba(0,0,0,0.55)');
      sg.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = sg;
      g.fillRect(x, R(s.bodyTop), w, R(0.5));
      // 柱
      if (i < lay.secs.length - 1) {
        const px = R(s.x + s.w);
        const pw = R(s.x + s.w + d.post) - px;
        const top = sy;
        const bot = R(lay.lipTop + d.lipH);
        this.metal(g, px, top, pw, bot - top, C.post, C.postLight, C.postDark);
        g.fillStyle = 'rgba(0,0,0,0.45)';
        g.fillRect(px, top, 1, bot - top);
        g.fillRect(px + pw - 1, top, 1, bot - top);
        const sr = Math.max(2, Math.round(pw * 0.14));
        this.screw(g, px + pw / 2, top + R(0.5), sr);
        this.screw(g, px + pw / 2, R(lay.bodyTop) + R(lay.bodyH / 2), sr);
        this.screw(g, px + pw / 2, bot - R(0.28), sr);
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
    g.fillStyle = this.grain();
    g.globalAlpha = 0.5;
    g.fillRect(lx, ly, lw, lh);
    g.globalAlpha = 1;
    // 各ユニットの仕切り（暗い溝＋左の縁の細い光）
    for (const r of lay.units) {
      const rc = this.rects.get(`${r.row}.${r.col}.${r.k}`);
      const m = Math.max(2, R(0.055));
      g.fillStyle = C.partition;
      g.fillRect(rc.x - m, rc.y - m, rc.w + m * 2, rc.h + m * 2);
      g.fillStyle = C.partitionEdge;
      g.fillRect(rc.x - m, rc.y - m, 1, rc.h + m * 2);
      g.fillRect(rc.x - m, rc.y - m, rc.w + m * 2, 1);
    }
    // 固定の「：」
    g.fillStyle = C.flapText;
    for (const c of lay.colons) {
      const cx = R(c.x + c.w / 2);
      const r = Math.max(2, R(0.07));
      for (const f of [0.36, 0.66]) g.fillRect(cx - r, R(c.y + c.h * f) - r, r * 2, r * 2);
    }
  }

  leftText(g, text, x, y, px, weight, track, bold) {
    const w = this.measure(g, text, px, weight, track);
    this.spaced(g, text, x + w / 2, y, Infinity, px, weight, track, bold);
  }

  rightText(g, text, x, y, px, weight, track, bold) {
    const w = this.measure(g, text, px, weight, track);
    this.spaced(g, text, x - w / 2, y, Infinity, px, weight, track, bold);
  }

  measure(g, text, px, weight, track) {
    g.font = this.font(px, weight);
    return [...text].reduce((a, ch) => a + g.measureText(ch).width, 0) + track * px * Math.max(0, [...text].length - 1);
  }

  /** ユニットを描く（静止・回転中とも同じ仕様）。倒れる羽根には厚みの端と陰影を付ける */
  drawUnit(u) {
    const g = this.ctx;
    const rc = this.rects.get(`${u.row}.${u.col}.${u.k}`);
    if (!rc) return;
    const v = u.view();
    const { x, y, w, h } = rc;
    const half = h / 2;
    const cy = y + half;
    const fcur = this.faceFor(v.cur, w, h);
    const fnext = this.faceFor(v.next, w, h);
    const th = v.angle;
    const c = Math.cos(th);
    const s = Math.sin(th);

    g.drawImage(fnext, 0, 0, w, half, x, y, w, half);
    g.drawImage(fcur, 0, half, w, half, x, cy, w, half);

    if (th > 0.02 && th < Math.PI - 0.02) {
      // 倒れる羽根が静止側に落とす影
      const a = 0.55 * s;
      if (c > 0) {
        const gr = g.createLinearGradient(0, cy, 0, y + h);
        gr.addColorStop(0, `rgba(0,0,0,${a})`);
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = gr;
        g.fillRect(x, cy, w, half);
      } else {
        const gr = g.createLinearGradient(0, y, 0, cy);
        gr.addColorStop(0, 'rgba(0,0,0,0)');
        gr.addColorStop(1, `rgba(0,0,0,${a})`);
        g.fillStyle = gr;
        g.fillRect(x, y, w, half);
      }
      // 羽根（縦の縮尺 |cosθ|。ヒンジは中央の継ぎ目）。立っているほど正面、倒れるほど横から見て暗い
      const hh = Math.max(1, Math.round(half * Math.abs(c)));
      const top = c > 0 ? cy - hh : cy;
      if (c > 0) g.drawImage(fcur, 0, 0, w, half, x, top, w, hh);
      else g.drawImage(fnext, 0, half, w, half, x, top, w, hh);
      g.fillStyle = `rgba(0,0,0,${0.18 + 0.5 * s * s})`;
      g.fillRect(x, top, w, hh);
      // 羽根の自由端（厚みの細い明部）
      g.fillStyle = 'rgba(210,220,205,0.28)';
      g.fillRect(x, c > 0 ? top : top + hh - 1, w, 1);
    } else if (th >= Math.PI - 0.02) {
      g.drawImage(fnext, 0, half, w, half, x, cy, w, half);
    }
    this.drawSeam(rc);
  }

  /** 中央の継ぎ目：細い暗線とその下の薄い光。左右の回転軸（金属の受け） */
  drawSeam({ x, y, w, h }) {
    const g = this.ctx;
    const C = this.spec.colors;
    const cy = Math.round(y + h / 2);
    g.fillStyle = C.seam;
    g.fillRect(x, cy - 1, w, 1);
    g.fillStyle = 'rgba(255,255,255,0.10)';
    g.fillRect(x, cy, w, 1);
    const pw = Math.max(2, Math.round(this.k * 0.11));
    const pt = Math.max(2, Math.round(this.k * 0.045));
    const gr = g.createLinearGradient(0, cy - pw, 0, cy + pw);
    gr.addColorStop(0, '#9aa097');
    gr.addColorStop(0.5, '#d4d8cf');
    gr.addColorStop(1, '#5f655e');
    g.fillStyle = gr;
    g.fillRect(x, cy - pw, pt, pw * 2);
    g.fillRect(x + w - pt, cy - pw, pt, pw * 2);
  }
}
