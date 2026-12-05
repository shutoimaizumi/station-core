/**
 * LCD発車標の DOM 描画
 *
 * - 盤面は論理解像度（1920×1080）で組み、外側で一括して拡大縮小する（stage.js）。
 *   欄の位置・文字の大きさはすべて論理px のため、画面サイズが変わっても配置は崩れない。
 * - 文字が欄に収まらない場合は横方向に縮小する（実機の長体表示に相当）。横幅が minScale を下回る極端に長い文字列は、
 *   字形がそれ以上細くならないよう縦も縮め、欄からはみ出さないことを優先する。
 * - 内容が変わった行だけを書き換える。
 */
import { LCD_SPEC } from './spec.js';

function el(tag, cls, style) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (style) Object.assign(e.style, style);
  return e;
}

function px(n) {
  return `${n}px`;
}

function color(spec, key) {
  return spec.colors[key] || spec.colors.text;
}

/**
 * 欄に収まるよう横方向に縮小する。base は字形の基準倍率。
 * 文字列が欄より長いと text-align が効かなくなるため、縮小後の位置を揃え方に合わせて明示的に求める。
 */
export function fitInline(inner, avail, base = 1, align = 'left', minScale = LCD_SPEC.minScale) {
  inner.style.transform = '';
  const natural = inner.offsetWidth;
  // 文書が描画されていない（非表示の iframe 内など）と幅を測れない。0 を返し、呼び出し側で次回に再配置する
  if (!natural) return inner.textContent ? 0 : 1;
  // 横方向の倍率。欄に必ず収める。minScale より細くなる場合は、字形がそれ以上細くならないよう縦も同じ比率で縮める
  const s = Math.min(base, avail / natural);
  const sy = s < minScale ? s / minScale : 1;
  // 縮小前の配置位置（text-align による）
  const free = Math.max(0, avail - natural);
  const before = align === 'right' ? free : align === 'center' ? free / 2 : 0;
  const scaled = natural * s;
  const want = align === 'right' ? avail - scaled : align === 'center' ? (avail - scaled) / 2 : 0;
  const dx = Math.round((want - before) * 100) / 100;
  inner.style.transformOrigin = 'left center';
  inner.style.transform = s === 1 && dx === 0 ? '' : sy === 1 ? `translateX(${dx}px) scaleX(${s})` : `translateX(${dx}px) scale(${s}, ${sy})`;
  return s;
}

/** 一部の文字だけ横に詰める（「のりば」など）。レイアウト上の幅も詰める。 */
function condense(span, s) {
  span.style.transform = '';
  span.style.marginRight = '';
  const w = span.offsetWidth;
  span.style.display = 'inline-block';
  span.style.transformOrigin = 'left center';
  span.style.transform = `scaleX(${s})`;
  span.style.marginRight = px(-w * (1 - s));
}

function cell(col, extra = {}) {
  return el('div', 'lcd-cell', {
    position: 'absolute',
    top: '0',
    left: px(col.x),
    width: px(col.w),
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    ...extra,
  });
}

function line(fontSize, fontWeight, family, align = 'left') {
  const wrap = el('div', 'lcd-line', { textAlign: align, lineHeight: '1', width: '100%' });
  const span = el('span', 'lcd-fit', {
    display: 'inline-block',
    fontSize: px(fontSize),
    fontWeight: String(fontWeight),
    fontFamily: family,
  });
  wrap.appendChild(span);
  return { wrap, span };
}

class LcdRow {
  constructor(parent, top, showSeparator, spec = LCD_SPEC) {
    this.spec = spec;
    const C = spec.columns;
    const H = spec.rowH;
    this.root = el('div', 'lcd-row', { position: 'absolute', left: '0', top: px(top), width: px(spec.width), height: px(H) });
    if (showSeparator) {
      this.root.appendChild(
        el('div', 'lcd-sep', { position: 'absolute', left: '0', top: px(-spec.separatorW / 2), width: '100%', height: px(spec.separatorW), background: spec.colors.separator }),
      );
    }
    this.cType = cell(C.type);
    this.cName = cell(C.name);
    this.cTime = cell(C.time);
    this.cDest = cell(C.dest);
    this.cRemark = cell(C.remark);
    this.cPlat = cell(C.platform);
    for (const c of [this.cType, this.cName, this.cTime, this.cDest, this.cRemark, this.cPlat]) this.root.appendChild(c);
    parent.appendChild(this.root);
    this.key = null;
  }

  update(row) {
    const spec = this.spec;
    const C = spec.columns;
    const fonts = spec.fonts;
    let unmeasured = false;
    const fit = (span, w, base, align) => {
      if (fitInline(span, w, base, align, spec.minScale) === 0) unmeasured = true;
    };
    const key = JSON.stringify(row);
    if (key === this.key) return false;
    this.key = key;
    for (const c of [this.cType, this.cName, this.cTime, this.cDest, this.cRemark, this.cPlat]) c.textContent = '';
    this.root.dataset.trainId = row ? row.id : '';
    if (!row) return true;
    const ja = fonts.ja;
    const dg = fonts.digits;
    const hasName = row.name.lines.length > 0 && row.name.lines[0] !== '';

    // 種別
    const typeW = hasName ? C.type.w : C.type.wNoName;
    this.cType.style.width = px(typeW);
    const t = line(C.type.fontSize, C.type.fontWeight, ja);
    t.span.style.color = color(spec, row.type.color);
    if (row.type.spread) {
      const chars = Array.from(row.type.text);
      const first = el('span', '', { marginRight: `${C.type.spread2}em` });
      first.textContent = chars[0];
      t.span.appendChild(first);
      t.span.appendChild(document.createTextNode(chars.slice(1).join('')));
    } else {
      t.span.textContent = row.type.text;
    }
    this.cType.appendChild(t.wrap);
    fit(t.span, typeW, C.type.scaleX);

    // 列車愛称（併結時は2段）
    const two = row.name.lines.length > 1;
    for (const text of row.name.lines) {
      const l = line(two ? spec.coupled.fontSize : C.name.fontSize, C.name.fontWeight, ja, two ? 'center' : 'left');
      if (two) l.wrap.style.margin = px(spec.coupled.lineGap / 2) + ' 0';
      l.span.textContent = text;
      l.span.style.color = color(spec, row.name.color);
      this.cName.appendChild(l.wrap);
      fit(l.span, C.name.w, two ? spec.coupled.nameScaleX : C.name.scaleX, two ? 'center' : 'left');
    }

    // 発車時刻
    const tm = line(C.time.fontSize, C.time.fontWeight, dg, 'right');
    tm.span.textContent = row.time;
    tm.span.style.color = color(spec, 'text');
    tm.span.style.letterSpacing = px(C.time.letterSpacing);
    tm.span.style.fontVariantNumeric = 'tabular-nums';
    this.cTime.appendChild(tm.wrap);
    fit(tm.span, C.time.w, C.time.scaleX, 'right');

    // 行先（併結時は2段）
    const destW = row.remark ? C.dest.wWithRemark : C.dest.w;
    this.cDest.style.width = px(destW);
    const twoDest = row.dest.lines.length > 1;
    for (const text of row.dest.lines) {
      const l = line(twoDest ? spec.coupled.fontSize : C.dest.fontSize, C.dest.fontWeight, ja);
      if (twoDest) l.wrap.style.margin = px(spec.coupled.lineGap / 2) + ' 0';
      l.span.textContent = text;
      l.span.style.color = color(spec, 'text');
      this.cDest.appendChild(l.wrap);
      fit(l.span, destW, C.dest.scaleX);
    }

    // 備考（暫定）
    if (row.remark) {
      const r = line(C.remark.fontSize, C.remark.fontWeight, ja, 'right');
      r.span.textContent = row.remark.text;
      r.span.style.color = color(spec, row.remark.color);
      this.cRemark.appendChild(r.wrap);
      fit(r.span, C.remark.w, C.remark.scaleX, 'right');
    }

    // のりば
    const p = line(C.platform.numSize, C.platform.fontWeight, dg, 'right');
    p.span.style.color = color(spec, row.platform.changed ? 'alertSub' : 'text');
    if (row.platform.pre) {
      const pre = el('span', '', { fontSize: px(C.platform.labelSize), fontFamily: ja });
      pre.textContent = row.platform.pre;
      p.span.appendChild(pre);
    }
    const num = el('span', 'lcd-plat-num');
    num.textContent = row.platform.num;
    p.span.appendChild(num);
    let label = null;
    if (row.platform.post) {
      label = el('span', '', { fontSize: px(C.platform.labelSize), fontFamily: ja });
      label.textContent = row.platform.post;
      p.span.appendChild(label);
    }
    this.cPlat.appendChild(p.wrap);
    if (label) condense(label, C.platform.labelScaleX);
    fit(p.span, C.platform.w, 1, 'right');
    if (unmeasured) this.key = null; // 測定できなかった場合は次回の更新で再配置する
    return true;
  }
}

class LcdHeading {
  constructor(parent, top, spec = LCD_SPEC) {
    this.spec = spec;
    const h = spec.heading;
    this.root = el('div', 'lcd-heading', {
      position: 'absolute',
      left: '0',
      top: px(top),
      width: px(spec.width),
      height: px(spec.headingH),
      background: spec.colors.headingBg,
      color: spec.colors.headingInk,
      fontFamily: spec.fonts.ja,
      fontSize: px(h.fontSize),
      fontWeight: String(h.fontWeight),
    });
    this.cLine = cell({ x: h.lineX, w: h.dirX - h.lineX - 24 });
    this.cDir = cell({ x: h.dirX, w: h.statusX - h.dirX - 24 });
    this.cStatus = cell({ x: h.statusX, w: h.statusW });
    for (const c of [this.cLine, this.cDir, this.cStatus]) this.root.appendChild(c);
    parent.appendChild(this.root);
    this.key = null;
  }

  update(hd) {
    const key = JSON.stringify(hd);
    if (key === this.key) return;
    this.key = key;
    const spec = this.spec;
    const h = spec.heading;
    let unmeasured = false;
    const put = (c, text, w, align = 'left', style = {}) => {
      c.textContent = '';
      if (!text) return;
      const l = line(h.fontSize, h.fontWeight, spec.fonts.ja, align);
      l.span.textContent = text;
      Object.assign(l.span.style, style);
      c.appendChild(l.wrap);
      if (fitInline(l.span, w, 1, align, spec.minScale) === 0) unmeasured = true;
    };
    put(this.cLine, hd.name, h.dirX - h.lineX - 24);
    put(this.cDir, hd.dir, h.statusX - h.dirX - 24);
    put(this.cStatus, hd.status, h.statusW, 'right', { color: '#c01800', fontWeight: '800' });
    this.root.dataset.status = hd.statusId;
    if (unmeasured) this.key = null;
  }
}

/** 1画面（A または B）の LCD 盤面 */
export class LcdScreen {
  constructor(container, screen, spec = LCD_SPEC) {
    this.screen = screen;
    this.spec = spec;
    this.root = el('div', 'lcd-screen', {
      position: 'absolute',
      left: '0',
      top: '0',
      width: px(spec.width),
      height: px(spec.height),
      background: spec.colors.background,
      overflow: 'hidden',
    });
    this.root.dataset.screen = screen.id;
    this.sections = [];
    let y = 0;
    for (const sec of screen.sections) {
      const heading = new LcdHeading(this.root, y, spec);
      y += spec.headingH;
      const rows = [];
      for (let i = 0; i < sec.rows; i++) {
        rows.push(new LcdRow(this.root, y, i > 0, spec));
        y += spec.rowH;
      }
      this.sections.push({ heading, rows });
    }
    container.appendChild(this.root);
  }

  /** @param {ReturnType<import('./content.js').lcdScreenContent>} content */
  update(content) {
    let changed = 0;
    content.sections.forEach((sec, i) => {
      const s = this.sections[i];
      if (!s) return;
      s.heading.update(sec.heading);
      sec.rows.forEach((row, j) => {
        if (s.rows[j] && s.rows[j].update(row)) changed++;
      });
    });
    return changed;
  }

  /** フォント読込完了後などに全行を再配置する */
  invalidate() {
    for (const s of this.sections) {
      s.heading.key = null;
      for (const r of s.rows) r.key = null;
    }
  }
}
