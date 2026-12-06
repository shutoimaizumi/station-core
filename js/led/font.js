/**
 * LED用文字グリフ生成・文字配置
 *
 * 数字と「:」は独自のドットフォント（digits.js）を使い、それ以外の文字は
 * 端末のフォントを Canvas に超解像（既定4倍）で描画したのち、ドット単位の
 * 被覆率でしきい値処理して 1bit グリフを得る。外部フォントファイルを同梱しない
 * ため、端末によって字形が多少異なる（iPad では ヒラギノ角ゴ）。
 *
 * 文字間隔：全角文字は送り幅（16ドット行で概ね16ドット）を固定、半角英字は
 * 字面の幅に詰めて1ドットの字間を置く。欄に収まらない場合は横方向に縮小して描き直す。
 */
import { digitGlyph } from './digits.js';

export const FONT_FAMILY =
  '"Hiragino Kaku Gothic ProN","Hiragino Sans","Noto Sans JP","Noto Sans CJK JP","Source Han Sans JP","IPAGothic","IPAexGothic","Yu Gothic","Meiryo",sans-serif';

/** 全角扱いにする文字（CJK・かな・全角記号） */
export function isWide(ch) {
  const c = ch.codePointAt(0);
  return (
    (c >= 0x2e80 && c <= 0x9fff) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xff01 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x3000 && c <= 0x303f)
  );
}

/**
 * Canvas を用いたグリフ生成器を作る。
 * @param {() => HTMLCanvasElement|OffscreenCanvas} canvasFactory
 */
export function createCanvasRasterizer(canvasFactory, opts = {}) {
  const S = opts.supersample || 4;
  const family = opts.family || FONT_FAMILY;
  let weight = opts.weight || '400';
  let threshold = opts.threshold ?? 0.36;
  let canvas = null;
  let ctx = null;
  const cache = new Map();

  function ensure(wPx, hPx) {
    if (!canvas) {
      canvas = canvasFactory();
      ctx = canvas.getContext('2d', { willReadFrequently: true });
    }
    if (canvas.width < wPx) canvas.width = wPx;
    if (canvas.height < hPx) canvas.height = hPx;
  }

  function raster(ch, h, scaleX) {
    const key = `${ch}|${h}|${scaleX.toFixed(3)}|${weight}|${threshold}`;
    const hit = cache.get(key);
    if (hit) return hit;

    const wide = isWide(ch);
    const fontPx = h * S * (wide ? 0.98 : 1.0);
    const cellW = h * 2; // 作業領域（ドット）
    ensure(cellW * S, h * S);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = `${weight} ${fontPx}px ${family}`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#fff';
    const padX = 2 * S;
    ctx.setTransform(scaleX, 0, 0, 1, padX, 0);
    const baseline = Math.round(h * (wide ? 0.875 : 0.8)) * S;
    ctx.fillText(ch, 0, baseline);
    const advancePx = ctx.measureText(ch).width * scaleX;
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    const img = ctx.getImageData(0, 0, cellW * S, h * S).data;
    const full = new Uint8Array(cellW * h);
    const area = S * S * 255;
    let minX = Infinity;
    let maxX = -1;
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < cellW; dx++) {
        let sum = 0;
        for (let sy = 0; sy < S; sy++) {
          let p = ((dy * S + sy) * cellW * S + dx * S) * 4 + 3;
          for (let sx = 0; sx < S; sx++, p += 4) sum += img[p];
        }
        if (sum / area >= threshold) {
          full[dy * cellW + dx] = 1;
          if (dx < minX) minX = dx;
          if (dx > maxX) maxX = dx;
        }
      }
    }

    let g;
    if (wide) {
      // 全角：送り幅を固定（作業領域の左余白 2 ドットを除いて切り出す）
      const adv = Math.max(1, Math.round(advancePx / S));
      const w = Math.max(adv, maxX >= 0 ? maxX - 2 + 1 : 0);
      g = cut(full, cellW, h, 2, Math.min(w, adv + 1));
      g.advance = adv;
    } else if (maxX < 0) {
      // 空白
      const adv = Math.max(2, Math.round(advancePx / S));
      g = { w: adv, h, bits: new Uint8Array(adv * h), advance: adv };
    } else {
      g = cut(full, cellW, h, minX, maxX - minX + 1);
      g.advance = g.w;
    }
    cache.set(key, g);
    return g;
  }

  function cut(full, fw, h, x0, w) {
    const bits = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) bits[y * w + x] = full[y * fw + x0 + x] || 0;
    return { w, h, bits };
  }

  return {
    raster,
    configure({ weight: wt, threshold: th } = {}) {
      if (wt && wt !== weight) {
        weight = wt;
        cache.clear();
      }
      if (th !== undefined && th !== threshold) {
        threshold = th;
        cache.clear();
      }
    },
    clearCache: () => cache.clear(),
  };
}

/**
 * 文字列のグリフ配置を求める。
 * @param {{raster:Function}} rasterizer
 * @param {string} text
 * @param {number} h 行の高さ（ドット）
 * @param {{scaleX?:number, ledDigits?:boolean}} opts
 * @returns {{items:{g:object,x:number}[], width:number}}
 */
export function layoutText(rasterizer, text, h, opts = {}) {
  const scaleX = opts.scaleX ?? 1;
  const ledDigits = opts.ledDigits !== false;
  const items = [];
  let x = 0;
  let prevWide = null;
  for (const ch of Array.from(text)) {
    let g = ledDigits ? digitGlyph(ch, h) : null;
    const wide = isWide(ch);
    if (!g) g = rasterizer.raster(ch, h, scaleX);
    // 字間：全角同士は送り幅に含まれるため 0、半角が絡む場合は 1 ドット（縮小時は詰める）
    if (prevWide !== null) {
      const gap = prevWide && wide ? 0 : scaleX < 0.75 ? 0 : 1;
      x += gap;
    }
    items.push({ g, x });
    x += g.advance ?? g.w;
    prevWide = wide;
  }
  return { items, width: x };
}

/**
 * 文字列を欄（field）に収めて描く。収まらない場合は横方向に縮小する。
 * @param {import('./bitmap.js').Bitmap} bmp
 * @param {{x:number,y:number,w:number,h:number}} field
 * @param {'left'|'center'|'right'} align
 */
export function drawText(bmp, rasterizer, text, field, color, { align = 'left', ledDigits = true, minScale = 0.5 } = {}) {
  if (!text) return { width: 0, scaleX: 1 };
  let scaleX = 1;
  let lay = layoutText(rasterizer, text, field.h, { scaleX, ledDigits });
  while (lay.width > field.w && scaleX > minScale) {
    scaleX = Math.max(minScale, scaleX * Math.min(0.95, (field.w / lay.width) * 1.02));
    lay = layoutText(rasterizer, text, field.h, { scaleX, ledDigits: ledDigits && scaleX > 0.7 });
  }
  let x0 = field.x;
  if (lay.width < field.w) {
    if (align === 'center') x0 = field.x + Math.floor((field.w - lay.width) / 2);
    else if (align === 'right') x0 = field.x + field.w - lay.width;
  }
  const clip = [field.x, field.x + field.w];
  for (const it of lay.items) bmp.blitGlyph(it.g, x0 + it.x, field.y, color, clip);
  return { width: lay.width, scaleX };
}

/**
 * 複数の色付き区間を 1 本の横長ビットマップに並べる（スクロール表示用）。
 * @param {{text:string,color:number}[]} segments
 */
export function composeLine(BitmapClass, rasterizer, segments, h, { gap = 32 } = {}) {
  const parts = segments
    .filter((s) => s.text)
    .map((s) => ({ s, lay: layoutText(rasterizer, s.text, h, { ledDigits: false }) }));
  const width = parts.reduce((a, p) => a + p.lay.width, 0) + gap * Math.max(0, parts.length - 1);
  const bmp = new BitmapClass(Math.max(1, width), h);
  let x = 0;
  for (const p of parts) {
    // runs（文字列の一部ごとの色）がある場合は、文全体を 1 度で配置したうえで、文字ごとに色を変える
    // （配置は 1 色のときと同一のため、色の切り替え位置で字間・位置がずれず、スクロールも 1 本の連続したビットマップになる）
    const colors = p.s.runs ? colorsOfRuns(p.s.runs, p.lay.items.length, p.s.color) : null;
    p.lay.items.forEach((it, i) => bmp.blitGlyph(it.g, x + it.x, 0, colors ? colors[i] : p.s.color));
    x += p.lay.width + gap;
  }
  return bmp;
}

/** runs（{text,color}[]）を、1 文字ごとの色の配列にする（足りない分は既定の色） */
function colorsOfRuns(runs, n, fallback) {
  const out = [];
  for (const r of runs) for (let i = 0; i < Array.from(r.text).length; i++) out.push(r.color);
  while (out.length < n) out.push(fallback);
  return out;
}
