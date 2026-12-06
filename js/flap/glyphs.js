/**
 * 数字 0〜9 の独自ベクターグリフ（時刻・番線用）
 *
 * 参考写真（撮影駅・年代・メーカー・型式は未確認）に写る反転フラップの数字の印象
 * （幅がやや狭い角ゴシック、均一な太さ、「1」は旗のみで下の横棒なし、「2」「5」「7」の端は水平に切る）に近づけた
 * 自作の線画。既存のフォントを使わず、本プロジェクトで描いたもので、利用・再配布に制限はない（本リポジトリと同じ扱い）。
 * 寸法は暫定（写真は低解像度の複製を目視で確認しただけで、実測ではない）。
 *
 * 座標系：幅 W×高さ H の箱（W=9.4, H=16）。線の中心線を描き、太さ STROKE の線で縁取る（端は平ら＝butt、角は尖らせる）。
 * DOM 非依存の定義（パス文字列）。描画は drawDigit()（Canvas 2D の Path2D）。
 */
export const DIGIT_BOX = Object.freeze({ w: 9.4, h: 16, stroke: 2.55 });

/** 中心線のパス（SVG のパス記法。M・L・C・A・Z のみ） */
export const DIGIT_PATHS = Object.freeze({
  0: 'M1.15 4.7A3.55 3.5 0 0 1 8.25 4.7L8.25 11.3A3.55 3.5 0 0 1 1.15 11.3Z',
  1: 'M1.9 4.6L5.5 1.15L5.5 15',
  2: 'M1.2 4.7C1.2 2.5 2.7 1.15 4.7 1.15C6.8 1.15 8.2 2.5 8.2 4.4C8.2 7.4 4.9 10.6 1.2 14.85L8.5 14.85',
  3: 'M1.25 3.9C1.5 2.2 2.9 1.15 4.7 1.15C6.7 1.15 8.1 2.3 8.1 4.2C8.1 6.1 6.8 7.3 4.5 7.5C7 7.6 8.4 9 8.4 11.2C8.4 13.5 6.9 14.85 4.7 14.85C2.7 14.85 1.4 13.8 1.05 12',
  4: 'M6.5 15L6.5 1.15L0.95 10.5L8.9 10.5',
  5: 'M8 1.15L2.1 1.15L1.5 7C2.5 6.3 3.5 6 4.6 6C6.9 6 8.35 7.7 8.35 10.4C8.35 13.2 6.9 14.85 4.6 14.85C2.7 14.85 1.5 13.8 1 12.2',
  6: 'M7.9 2.5C7 1.6 5.9 1.15 4.8 1.15C2.5 1.15 1.15 3.8 1.15 8.6C1.15 13 2.7 14.85 4.7 14.85C6.9 14.85 8.3 13.3 8.3 10.9C8.3 8.5 6.9 7 4.7 7C3.1 7 1.7 7.8 1.2 9.3',
  7: 'M1 1.15L8.5 1.15L3.7 15',
  8: 'M4.7 1.15C2.9 1.15 1.7 2.4 1.7 4.2C1.7 6 3 7.2 4.7 7.5C2.8 7.8 1.2 9.1 1.2 11.2C1.2 13.4 2.7 14.85 4.7 14.85C6.7 14.85 8.2 13.4 8.2 11.2C8.2 9.1 6.6 7.8 4.7 7.5C6.4 7.2 7.7 6 7.7 4.2C7.7 2.4 6.5 1.15 4.7 1.15Z',
  9: 'M1.5 13.5C2.4 14.4 3.5 14.85 4.6 14.85C6.9 14.85 8.25 12.2 8.25 7.4C8.25 3 6.7 1.15 4.7 1.15C2.5 1.15 1.1 2.7 1.1 5.1C1.1 7.5 2.5 9 4.7 9C6.3 9 7.7 8.2 8.2 6.7',
});

/** パス文字列に含まれる数値（座標）を取り出す（テスト用：箱の内に収まるかの確認） */
export function pathNumbers(d) {
  return (d.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
}

const cache = new Map();
function path2d(ch) {
  let p = cache.get(ch);
  if (!p) {
    p = new Path2D(DIGIT_PATHS[ch]);
    cache.set(ch, p);
  }
  return p;
}

/**
 * 数字 1 桁を描く。箱（x,y,w,h）の中に、グリフの高さ glyphH（箱に対する比）で中央に置く。
 * @param {CanvasRenderingContext2D} g
 * @param {string} ch '0'〜'9'
 * @param {{x:number,y:number,w:number,h:number}} box 描く面の矩形（装置ピクセル）
 * @param {string} color
 * @param {{ glyphH?:number, dx?:number, dy?:number }} o
 */
export function drawDigit(g, ch, box, color, o = {}) {
  if (!DIGIT_PATHS[ch]) return;
  const gh = box.h * (o.glyphH ?? 0.74);
  const s = gh / DIGIT_BOX.h;
  const xs = o.xScale ?? 0.93; // 横をやや絞った角ゴシック
  const gw = DIGIT_BOX.w * s * xs;
  g.save();
  g.translate(box.x + (box.w - gw) / 2 + (o.dx || 0) * box.w, box.y + (box.h - gh) / 2 + (o.dy || 0) * box.h);
  g.scale(s * xs, s);
  g.lineWidth = DIGIT_BOX.stroke;
  g.lineJoin = 'miter';
  g.miterLimit = 4;
  g.lineCap = 'butt';
  g.strokeStyle = color;
  g.stroke(path2d(ch));
  g.restore();
}
