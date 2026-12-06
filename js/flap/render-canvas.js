/**
 * 反転フラップ式表示器の Canvas 2D 描画（試作 Phase 4-0）
 *
 * - 1 つの Canvas に盤全体を描く。動いている（変化のあった）ユニットの矩形だけを再描画する（静止中は描画しない）。
 * - 羽根の面（文字）は、面ごとにビットマップを一度だけ作って使い回し、上半分・下半分を切り出して描く。
 * - 倒れている羽根は、ヒンジ（中央の継ぎ目）を軸に、縦方向の縮尺 cosθ の帯として描く（疑似3D。遠近は付けない）。
 * - 陰影：倒れる羽根の明暗（横から見る角度で暗くなる）と、静止している側の半分に落ちる影。
 * - 寸法は装置ピクセルの整数にそろえる（にじみ防止）。Safari 非対応の API（ctx.filter など）は使わない。
 */
import { layoutOf } from './spec.js';

const FONT = '"Hiragino Maru Gothic ProN","Hiragino Kaku Gothic ProN","Noto Sans CJK JP","Noto Sans JP","IPAGothic","Yu Gothic","Meiryo",sans-serif';

function mk(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

export class CanvasFlapRenderer {
  /**
   * @param {HTMLElement} host 描画先の要素
   * @param {object} spec 仕様
   * @param {object} board FlapBoard
   */
  constructor(host, spec, board) {
    this.host = host;
    this.spec = spec;
    this.board = board;
    this.lay = (spec.layoutFn || layoutOf)(spec); // 仕様が独自の配置（複数の区画など）を持つ場合はそれを使う
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'flap-canvas';
    host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.faceCache = new Map();
    this.rects = new Map();
    this.drawn = 0;
    this.resize(host.clientWidth || 1000, host.clientHeight || 700);
  }

  /** 画面の大きさに合わせる。盤全体を縮尺 scale で収め、装置ピクセルの整数に丸める */
  resize(cssW, cssH) {
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    const s = Math.min(cssW / this.lay.width, cssH / this.lay.height);
    this.dpr = dpr;
    this.scale = s;
    const pw = Math.round(this.lay.width * s * dpr);
    const ph = Math.round(this.lay.height * s * dpr);
    this.canvas.width = pw;
    this.canvas.height = ph;
    this.canvas.style.width = `${pw / dpr}px`;
    this.canvas.style.height = `${ph / dpr}px`;
    this.k = pw / this.lay.width; // 論理→装置ピクセル
    this.faceCache.clear();
    this.rects.clear();
    for (const r of this.lay.units) {
      const x = Math.round(r.x * this.k);
      const y = Math.round(r.y * this.k);
      const w = Math.round((r.x + r.w) * this.k) - x;
      const h = Math.round((r.y + r.h) * this.k) - y;
      this.rects.set(`${r.row}.${r.col}.${r.k}`, { x, y, w, h: h - (h % 2) });
    }
    this.drawHousing();
    this.invalidateAll();
  }

  invalidateAll() {
    for (const u of this.board.units) u.dirty = true;
  }

  /** 面のビットマップ（幅 w・高さ h の 1 面を、文字を中央にして描いたもの） */
  face(label, w, h, bg, fg) {
    const key = `${label}|${w}|${h}|${bg}|${fg}`;
    let c = this.faceCache.get(key);
    if (c) return c;
    c = mk(w, h);
    const g = c.getContext('2d');
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    if (label) {
      const size = Math.floor(h * 0.66);
      g.font = `bold ${size}px ${FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = fg;
      const tw = g.measureText(label).width;
      const maxW = w * 0.92;
      g.save();
      g.translate(w / 2, h * 0.53);
      if (tw > maxW) g.scale(maxW / tw, 1); // 欄からはみ出さない（横縮小）
      g.fillText(label, 0, 0);
      g.restore();
    }
    // 面の上下端のわずかな明暗（羽根の厚み）
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, 'rgba(255,255,255,0.05)');
    gr.addColorStop(0.5, 'rgba(0,0,0,0)');
    gr.addColorStop(1, 'rgba(0,0,0,0.10)');
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
    this.faceCache.set(key, c);
    return c;
  }

  /** 面のビットマップ。面の種類ごとの描き方を変えたいときは、これを置き換える */
  faceFor(face, w, h) {
    const c = this.colorsOf(face);
    return this.face(face.label, w, h, c.bg, c.fg);
  }

  colorsOf(face) {
    const u = this.spec.unit;
    return { bg: face.bg || u.bg, fg: face.fg || u.fg };
  }

  /** 外枠・見出し・固定の記号 */
  drawHousing() {
    const g = this.ctx;
    const { housing: hz } = this.spec;
    const k = this.k;
    const W = this.canvas.width;
    const H = this.canvas.height;
    g.fillStyle = hz.color;
    g.fillRect(0, 0, W, H);
    // 筐体の縁（面取り）
    const e = Math.max(1, Math.round(3 * k));
    g.fillStyle = hz.edge;
    g.fillRect(0, 0, W, e);
    g.fillRect(0, 0, e, H);
    g.fillStyle = '#000';
    g.fillRect(0, H - e, W, e);
    g.fillRect(W - e, 0, e, H);
    // 見出しの銘板
    const lay = this.lay;
    g.fillStyle = hz.plate;
    g.fillRect(Math.round(hz.pad * 0.5 * k), Math.round(hz.pad * 0.45 * k), W - Math.round(hz.pad * k), Math.round((hz.header + 6) * k));
    g.font = `bold ${Math.round(hz.header * 0.5 * k)}px ${FONT}`;
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.fillStyle = hz.text;
    for (const c of lay.cols) {
      if (c.label) g.fillText(c.label, Math.round(c.x * k), Math.round((hz.pad * 0.45 + (hz.header + 6) / 2) * k));
    }
    // 各ユニットの外側の溝（ユニットの背面）
    g.fillStyle = this.spec.unit.frame;
    for (const r of lay.units) {
      const rc = this.rects.get(`${r.row}.${r.col}.${r.k}`);
      g.fillRect(rc.x - 2, rc.y - 2, rc.w + 4, rc.h + 4);
    }
    // 印刷された固定の記号（「：」）
    g.fillStyle = this.spec.unit.fg;
    g.textAlign = 'center';
    g.font = `bold ${Math.round(this.spec.cell.h * 0.55 * k)}px ${FONT}`;
    for (const c of lay.cols) {
      if (!c.sepW) continue;
      const colDef = this.spec.columns.find((q) => q.id === c.id);
      for (let r = 0; r < this.spec.rows; r++) {
        const u = lay.units.find((q) => q.row === r && q.col === c.id);
        g.fillText(colDef.suffix, Math.round((c.sepX + c.sepW / 2) * k), Math.round((u.y + u.h * 0.5) * k));
      }
    }
  }

  /** 変化のあったユニットだけを描く。戻り値は描いたユニット数 */
  render() {
    let n = 0;
    for (const u of this.board.units) {
      if (!u.dirty) continue;
      u.dirty = false;
      this.drawUnit(u);
      n++;
    }
    this.drawn += n;
    return n;
  }

  drawUnit(u) {
    const g = this.ctx;
    const rc = this.rects.get(`${u.row}.${u.col}.${u.k}`);
    if (!rc) return;
    const v = u.view();
    const { x, y, w, h } = rc;
    const half = h / 2;
    const cy = y + half;
    const fcur = this.faceFor(v.cur, w, h, u);
    const fnext = this.faceFor(v.next, w, h, u);
    const th = v.angle;
    const c = Math.cos(th);
    const s = Math.sin(th);

    // 静止している上半分（次の面の上半分）と下半分（現在の面の下半分）
    g.drawImage(fnext, 0, 0, w, half, x, y, w, half);
    g.drawImage(fcur, 0, half, w, half, x, cy, w, half);

    // 倒れる羽根が静止側に落とす影
    if (th > 0.02 && th < Math.PI - 0.02) {
      if (c > 0) {
        // 羽根が手前に立っている間：下半分（現在の面）の手前を暗く
        const gr = g.createLinearGradient(0, cy, 0, y + h);
        gr.addColorStop(0, `rgba(0,0,0,${0.5 * s})`);
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = gr;
        g.fillRect(x, cy, w, half);
      } else {
        const gr = g.createLinearGradient(0, y, 0, cy);
        gr.addColorStop(0, 'rgba(0,0,0,0)');
        gr.addColorStop(1, `rgba(0,0,0,${0.5 * s})`);
        g.fillStyle = gr;
        g.fillRect(x, y, w, half);
      }
    }

    // 倒れている羽根（縦の縮尺 |cosθ|、ヒンジは中央の継ぎ目）
    if (th > 0.001 && th < Math.PI - 0.001) {
      const hh = Math.max(1, Math.round(half * Math.abs(c)));
      if (c > 0) {
        g.drawImage(fcur, 0, 0, w, half, x, cy - hh, w, hh);
        g.fillStyle = `rgba(0,0,0,${0.55 * s * s})`;
        g.fillRect(x, cy - hh, w, hh);
      } else {
        g.drawImage(fnext, 0, half, w, half, x, cy, w, hh);
        g.fillStyle = `rgba(0,0,0,${0.55 * s * s})`;
        g.fillRect(x, cy, w, hh);
      }
    } else if (th >= Math.PI - 0.001) {
      // 倒れ切った羽根（下半分は次の面）
      g.drawImage(fnext, 0, half, w, half, x, cy, w, half);
    }

    this.drawSeam(rc);
  }

  /** 中央の継ぎ目（暗い線とその下の薄い明るい線）、左右の軸受け */
  drawSeam({ x, y, w, h }) {
    const g = this.ctx;
    const cy = y + h / 2;
    const t = Math.max(1, Math.round(this.k * 0.9));
    g.fillStyle = this.spec.unit.seam;
    g.fillRect(x, cy - Math.floor(t / 2), w, t);
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(x, cy - Math.floor(t / 2) + t, w, 1);
    // 軸受け（左右の小さな金具）
    const pw = Math.max(2, Math.round(this.k * 2.4));
    g.fillStyle = this.spec.unit.pin;
    g.fillRect(x, cy - pw, Math.max(1, Math.round(this.k * 1.2)), pw * 2);
    g.fillRect(x + w - Math.max(1, Math.round(this.k * 1.2)), cy - pw, Math.max(1, Math.round(this.k * 1.2)), pw * 2);
    // ユニットの縁
    g.strokeStyle = this.spec.unit.frame;
    g.lineWidth = 1;
    g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }

  destroy() {
    this.canvas.remove();
    this.faceCache.clear();
  }

  stats() {
    return { kind: 'canvas', nodes: 1, faceBitmaps: this.faceCache.size };
  }
}
