/**
 * 反転フラップ式表示器の CSS 3D 描画（試作 Phase 4-0）
 *
 * - ユニット 1 つ＝要素 1 組（静止する上半分・下半分、倒れる羽根の表裏、影の重ね）。
 * - 羽根の倒れは transform: rotateX（perspective 付き）。機構の状態（角度）は Canvas 版と同じ engine.js から取る。
 * - 動いた（変化した）ユニットの要素だけを更新する。静止中は何も書かない。
 * - 比較のため、寸法・配色・影の考え方は Canvas 版と同じ仕様（spec.js）に従う。
 */
import { layoutOf } from './spec.js';

const FONT = '"Hiragino Maru Gothic ProN","Hiragino Kaku Gothic ProN","Noto Sans CJK JP","Noto Sans JP","IPAGothic","Yu Gothic","Meiryo",sans-serif';

let measureCtx = null;
function textWidth(text, sizePx) {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  measureCtx.font = `bold ${sizePx}px ${FONT}`;
  return measureCtx.measureText(text).width;
}

function el(tag, cls, parent) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (parent) parent.appendChild(e);
  return e;
}

export class CssFlapRenderer {
  constructor(host, spec, board) {
    this.host = host;
    this.spec = spec;
    this.board = board;
    this.lay = layoutOf(spec);
    this.root = el('div', 'flap-css', host);
    this.cells = new Map();
    this.drawn = 0;
    this.resize(host.clientWidth || 1000, host.clientHeight || 700);
  }

  resize(cssW, cssH) {
    const s = Math.min(cssW / this.lay.width, cssH / this.lay.height);
    this.scale = s;
    const W = Math.round(this.lay.width * s);
    const H = Math.round(this.lay.height * s);
    this.root.textContent = '';
    this.cells.clear();
    Object.assign(this.root.style, { width: `${W}px`, height: `${H}px`, background: this.spec.housing.color });
    this.root.style.setProperty('--edge', this.spec.housing.edge);
    const hz = this.spec.housing;
    // 見出しの銘板
    const plate = el('div', 'fc-plate', this.root);
    Object.assign(plate.style, {
      left: `${Math.round(hz.pad * 0.5 * s)}px`,
      top: `${Math.round(hz.pad * 0.45 * s)}px`,
      width: `${W - Math.round(hz.pad * s)}px`,
      height: `${Math.round((hz.header + 6) * s)}px`,
      background: hz.plate,
      color: hz.text,
      fontSize: `${Math.round(hz.header * 0.5 * s)}px`,
      lineHeight: `${Math.round((hz.header + 6) * s)}px`,
    });
    for (const c of this.lay.cols) {
      if (!c.label) continue;
      const t = el('span', 'fc-head', plate);
      t.textContent = c.label;
      t.style.left = `${Math.round(c.x * s - hz.pad * 0.5 * s)}px`;
    }
    // 固定の記号
    for (const c of this.lay.cols) {
      if (!c.sepW) continue;
      const colDef = this.spec.columns.find((q) => q.id === c.id);
      for (let r = 0; r < this.spec.rows; r++) {
        const u = this.lay.units.find((q) => q.row === r && q.col === c.id);
        const m = el('div', 'fc-mark', this.root);
        m.textContent = colDef.suffix;
        Object.assign(m.style, {
          left: `${Math.round(c.sepX * s)}px`,
          width: `${Math.round(c.sepW * s)}px`,
          top: `${Math.round(u.y * s)}px`,
          height: `${Math.round(u.h * s)}px`,
          lineHeight: `${Math.round(u.h * s)}px`,
          fontSize: `${Math.round(this.spec.cell.h * 0.55 * s)}px`,
          color: this.spec.unit.fg,
        });
      }
    }
    for (const r of this.lay.units) this.buildUnit(r, s);
    this.invalidateAll();
  }

  buildUnit(r, s) {
    const x = Math.round(r.x * s);
    const y = Math.round(r.y * s);
    const w = Math.round((r.x + r.w) * s) - x;
    let h = Math.round((r.y + r.h) * s) - y;
    h -= h % 2;
    const half = h / 2;
    const root = el('div', 'fu', this.root);
    Object.assign(root.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`, perspective: `${Math.round(h * 7)}px`, background: this.spec.unit.frame });
    const mk = (parent, cls, bottom) => {
      const box = el('div', cls, parent);
      box.style.height = `${half}px`;
      const span = el('span', 'fs', box);
      Object.assign(span.style, { width: `${w}px`, height: `${h}px`, lineHeight: `${h}px`, fontSize: `${Math.floor(h * 0.66)}px`, top: bottom ? `${-half}px` : '0' });
      return { box, span };
    };
    const top = mk(root, 'fh fh-top', false);
    const bot = mk(root, 'fh fh-bot', true);
    const flap = el('div', 'fflap', root);
    Object.assign(flap.style, { height: `${half}px` });
    const front = mk(flap, 'fh ff-front', false);
    const back = mk(flap, 'fh ff-back', true);
    const shadeTop = el('div', 'fshade fshade-top', root);
    const shadeBot = el('div', 'fshade fshade-bot', root);
    shadeTop.style.height = `${half}px`;
    shadeBot.style.height = `${half}px`;
    const seam = el('i', 'fseam', root);
    seam.style.top = `${half}px`;
    this.cells.set(`${r.row}.${r.col}.${r.k}`, { root, top, bot, front, back, flap, shadeTop, shadeBot, w, h, last: { cur: null, next: null }, curKey: '', nextKey: '' });
  }

  invalidateAll() {
    for (const u of this.board.units) u.dirty = true;
  }

  setFace(part, face, w, h) {
    const u = this.spec.unit;
    part.box.style.background = face.bg || u.bg;
    part.span.style.color = face.fg || u.fg;
    part.span.textContent = face.label;
    if (face.label) {
      const size = Math.floor(h * 0.66);
      const tw = textWidth(face.label, size);
      const maxW = w * 0.92;
      part.span.style.transform = tw > maxW ? `scaleX(${maxW / tw})` : '';
    } else part.span.style.transform = '';
  }

  render() {
    let n = 0;
    for (const u of this.board.units) {
      if (!u.dirty) continue;
      u.dirty = false;
      this.updateUnit(u);
      n++;
    }
    this.drawn += n;
    return n;
  }

  updateUnit(u) {
    const c = this.cells.get(`${u.row}.${u.col}.${u.k}`);
    if (!c) return;
    const v = u.view();
    if (c.last.cur !== v.cur) {
      this.setFace(c.front, v.cur, c.w, c.h);
      this.setFace(c.bot, v.cur, c.w, c.h);
      c.last.cur = v.cur;
    }
    if (c.last.next !== v.next) {
      this.setFace(c.top, v.next, c.w, c.h);
      this.setFace(c.back, v.next, c.w, c.h);
      c.last.next = v.next;
    }
    const th = v.angle;
    const deg = (th * 180) / Math.PI;
    const s = Math.sin(th);
    const cs = Math.cos(th);
    c.flap.style.transform = th > 0.001 && th < Math.PI - 0.001 ? `rotateX(${-deg}deg)` : th >= Math.PI - 0.001 ? 'rotateX(-180deg)' : '';
    c.flap.style.visibility = th <= 0.001 ? 'hidden' : 'visible';
    // 影：羽根の明暗と、静止側に落ちる影
    c.front.box.style.setProperty('--shade', String(0.55 * s * s));
    c.back.box.style.setProperty('--shade', String(0.55 * s * s));
    c.shadeBot.style.opacity = th > 0.02 && th < Math.PI - 0.02 && cs > 0 ? String(0.5 * s) : '0';
    c.shadeTop.style.opacity = th > 0.02 && th < Math.PI - 0.02 && cs <= 0 ? String(0.5 * s) : '0';
  }

  destroy() {
    this.root.remove();
    this.cells.clear();
  }

  stats() {
    return { kind: 'css', nodes: this.root.getElementsByTagName('*').length };
  }
}
