/**
 * 参考写真に近い「区画式」反転フラップ表示器の仕様と配置（DOM 非依存）
 *
 * 参考写真（利用者提供。撮影駅・年代・メーカー・型式は未確認で、史実として扱わない。写真自体は同梱しない）に写る外観を基にした
 * 暫定の再現。写真は低解像度の複製を目視で確認しただけで、寸法・色・比率は実測ではない（basis: C 推定）。
 *
 * 構成（写真から読み取った外観）：
 *   - 上部に白地・黒文字の固定式の案内板（路線名＋方向、右に種別の範囲、下に小さな欄見出し）。
 *   - その下に、濃い緑がかった黒の羽根が並ぶ。1 行は 種別（項目単位）・号数（小）・時の 2 桁・「：」（固定表示）・分の 2 桁・行先（項目単位）・番線（1 桁）。
 *   - 時刻・番線の数字は 1 桁ごとの独立したユニット。種別・愛称・行先は項目単位の羽根。
 *   - ユニットの間には仕切り。区画（路線・方向ごと）は金属の柱で区切られ、下に金属の縁。
 *   - 種別・愛称ごとに羽根の色が違う（特急・愛称入り＝赤地に白、急行＝白地に赤、快速＝白地に黒、普通＝基本の濃い緑黒）。
 * 配色・寸法は spec の値のみで決まり、描画器は値を読むだけ。
 */
import { makeFace, BLANK } from './engine.js';

export const REF_BASIS = Object.freeze({
  provisional: true,
  basis: 'C',
  note: '暫定仕様：参考写真（撮影駅・年代・メーカー・型式は未確認）に近づけた仮の外観。寸法・色・書体は実測ではない',
});

/** 色（暫定）。羽根は濃い緑がかった黒、文字は少し温かい白 */
export const REF_COLORS = Object.freeze({
  void: '#050706', // 筐体の奥
  panel: '#0b1210', // 区画の背面
  flap: '#1b2a25', // 羽根（濃い緑がかった黒）
  flapText: '#ecede5',
  partition: '#0a0f0d', // ユニットの仕切り
  partitionEdge: 'rgba(170,180,170,0.34)',
  seam: '#040605',
  post: '#9aa097', // 区画を区切る金属の柱
  postDark: '#5f655e',
  postLight: '#c3c8bf',
  lip: ['#cfd3cb', '#b0b5ad', '#8a8f88', '#5d625c'], // 下の金属の縁（上から）
  sign: '#e7e5d9', // 上部の案内板（白地）
  signText: '#16171a',
  signCaption: '#3b3d3a',
  signRule: '#1d1f1c',
  frame: '#c9ccc2', // 案内板まわりの枠
});

/** 種別ごとの羽根の配色（暫定。operator が変更できる）。sub＝小さく上に書く種別名 */
export const TYPE_FACE_STYLES = Object.freeze({
  普通: { bg: '#1b2a25', fg: '#eeefe8', two: false },
  快速: { bg: '#e9e7dc', fg: '#15171a', two: true },
  急行: { bg: '#e9e7dc', fg: '#b3262b', two: true },
  寝台急行: { bg: '#e9e7dc', fg: '#243f7c', two: true },
  特急: { bg: '#b3262b', fg: '#fbf3ea', two: true },
  寝台特急: { bg: '#7e1c24', fg: '#fbf3ea', two: true },
});

/** 愛称ごとの配色の上書き（空。個別に色を変えたい愛称をここに追加する） */
export const NAME_FACE_STYLES = Object.freeze({});

/** 寸法（論理単位。1＝数字 1 桁のユニットの幅）。暫定 */
export const REF_DIM = Object.freeze({
  H: 1.62, // ユニットの高さ
  digitW: 1.0,
  typeW: 1.95,
  numW: 0.8,
  colonW: 0.42,
  destW: 2.5,
  platW: 1.05,
  pAfterType: 0.11,
  pAfterNum: 0.11,
  pHour: 0.06, // 時の 2 桁の間
  pMin: 0.06, // 分の 2 桁の間
  pBeforeDest: 0.16,
  pBeforePlat: 0.11,
  padX: 0.3, // 区画の内側の左右
  post: 0.42, // 区画を区切る柱
  frameX: 0.3, // 外枠
  signH: 2.9,
  signGap: 0.16,
  topPad: 0.26,
  rowGap: 0.15,
  bottomPad: 0.3,
  lipH: 0.62,
});

const COL_ORDER = ['type', 'num', 'h1', 'h2', 'colon', 'm1', 'm2', 'dest', 'plat'];
const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

function digitFaces() {
  return [makeFace(BLANK), ...DIGITS.map((d) => Object.assign(makeFace(d), { kind: 'digit' }))];
}

function numFaces() {
  return [makeFace(BLANK), ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => Object.assign(makeFace(d), { kind: 'num' }))];
}

/** 種別＋愛称の面。label は `種別|愛称`（愛称なしは `種別|`）。登録順は与えられた順 */
function typeFaces(entries, typeStyles, nameStyles) {
  const out = [makeFace(BLANK)];
  const seen = new Set([BLANK]);
  for (const e of entries) {
    const label = `${e.type}|${e.name || ''}`;
    if (seen.has(label)) continue;
    seen.add(label);
    const base = typeStyles[e.type] || typeStyles['普通'];
    const over = (e.name && nameStyles[e.name]) || {};
    const f = makeFace(label, { bg: over.bg || base.bg, fg: over.fg || base.fg });
    f.kind = 'type';
    f.sub = e.type;
    f.main = e.name || '';
    f.two = base.two && Boolean(e.name || e.type !== '普通');
    out.push(f);
  }
  return out;
}

function destFaces(dests) {
  const out = [makeFace(BLANK)];
  const seen = new Set([BLANK]);
  for (const d of dests) {
    if (seen.has(d)) continue;
    seen.add(d);
    out.push(Object.assign(makeFace(d), { kind: 'dest' }));
  }
  return out;
}

/**
 * @param {{ sections:{id:string,title:string,note:string,entries:{type:string,name?:string}[],dests:string[]}[], rows?:number,
 *           typeStyles?:object, nameStyles?:object, mech?:object }} o
 */
export function buildRefSpec(o) {
  const typeStyles = { ...TYPE_FACE_STYLES, ...(o.typeStyles || {}) };
  const nameStyles = { ...NAME_FACE_STYLES, ...(o.nameStyles || {}) };
  const columns = [];
  for (const sec of o.sections) {
    const add = (name, faces) => columns.push({ id: `${sec.id}.${name}`, section: sec.id, name, mode: 'item', chars: 1, faces, align: 'left' });
    add('type', typeFaces(sec.entries, typeStyles, nameStyles));
    add('num', numFaces());
    add('h1', digitFaces());
    add('h2', digitFaces());
    add('m1', digitFaces());
    add('m2', digitFaces());
    add('dest', destFaces(sec.dests));
    add('plat', digitFaces());
  }
  const spec = {
    ...REF_BASIS,
    id: 'ref-sections',
    kind: 'flapLarge',
    name: '区画式（参考写真に近い・暫定）',
    rows: o.rows || 3,
    sections: o.sections,
    columns,
    colors: REF_COLORS,
    dim: REF_DIM,
    typeStyles,
    nameStyles,
    // 機構：参考写真からは速度・停止順序を読み取れないため、既定は大型集合式の暫定値（Phase 4-0 と同じ）
    mech: { flipSec: 0.05, speedJitter: 0.07, startSpreadSec: 0.4, startOrder: 'random', settleSec: 0.1, bounce: 0.16, ...(o.mech || {}) },
    // 描画器の配置
    layoutFn: refLayout,
    // 画面に出すフォント（システムのフォントを参照するだけで同梱しない。順に最初に見つかったもの）
    font: '"Hiragino Kaku Gothic ProN","Hiragino Sans","Noto Sans CJK JP","Noto Sans JP","Yu Gothic","Meiryo",sans-serif',
    fontWeight: 700,
  };
  return spec;
}

/** 区画の幅（論理単位） */
export function sectionWidth(d = REF_DIM) {
  return (
    d.padX * 2 + d.typeW + d.pAfterType + d.numW + d.pAfterNum + d.digitW * 2 + d.pHour + d.colonW + d.pMin * 0 + d.digitW * 2 + d.pMin + d.pBeforeDest + d.destW + d.pBeforePlat + d.platW
  );
}

/**
 * 配置を求める（論理単位）。ユニットの矩形、固定の「：」、案内板、柱、縁。
 * ユニットのキーは `${row}.${col}.0`（col は `s0.type` のような ID）。
 */
export function refLayout(spec) {
  const d = spec.dim;
  const secW = sectionWidth(d);
  const nSec = spec.sections.length;
  const width = d.frameX * 2 + nSec * secW + (nSec - 1) * d.post;
  const signTop = d.frameX;
  const bodyTop = signTop + d.signH + d.signGap;
  const rowsTop = bodyTop + d.topPad;
  const rowH = d.H + d.rowGap;
  const bodyH = d.topPad + spec.rows * rowH - d.rowGap + d.bottomPad;
  const lipTop = bodyTop + bodyH;
  const height = lipTop + d.lipH + d.frameX * 0.6;
  const units = [];
  const colons = [];
  const secs = [];
  spec.sections.forEach((sec, si) => {
    const x0 = d.frameX + si * (secW + d.post);
    let x = x0 + d.padX;
    const cols = {};
    const put = (name, w, gapAfter) => {
      cols[name] = { x, w };
      x += w + gapAfter;
    };
    put('type', d.typeW, d.pAfterType);
    put('num', d.numW, d.pAfterNum);
    put('h1', d.digitW, d.pHour);
    put('h2', d.digitW, 0);
    put('colon', d.colonW, 0);
    put('m1', d.digitW, d.pMin);
    put('m2', d.digitW, d.pBeforeDest);
    put('dest', d.destW, d.pBeforePlat);
    put('plat', d.platW, 0);
    for (let r = 0; r < spec.rows; r++) {
      const y = rowsTop + r * rowH;
      for (const name of COL_ORDER) {
        if (name === 'colon') {
          colons.push({ row: r, section: si, x: cols.colon.x, y, w: cols.colon.w, h: d.H });
          continue;
        }
        units.push({ row: r, col: `${sec.id}.${name}`, k: 0, x: cols[name].x, y, w: cols[name].w, h: d.H });
      }
    }
    secs.push({ id: sec.id, x: x0, w: secW, cols, signX: x0, signY: signTop, signW: secW, signH: d.signH, bodyTop, bodyH });
  });
  return { width, height, units, colons, secs, signTop, bodyTop, bodyH, lipTop, rowsTop, rowH };
}

/** 区画の行データ。trains: { type, name?, dep:'HH:MM'|'H:MM', dest, plat, num? } の配列（行数ぶん。足りない行は空白） */
export function refRowData(spec, trainsBySection) {
  const rows = Array.from({ length: spec.rows }, () => ({}));
  spec.sections.forEach((sec) => {
    const list = trainsBySection[sec.id] || [];
    for (let r = 0; r < spec.rows; r++) {
      const t = list[r];
      const row = rows[r];
      if (!t) continue;
      const [hh, mm] = String(t.dep).split(':');
      const h = String(Number(hh));
      const m = String(mm).padStart(2, '0');
      row[`${sec.id}.type`] = `${t.type}|${t.name || ''}`;
      row[`${sec.id}.num`] = t.num ? String(t.num) : '';
      row[`${sec.id}.h1`] = h.length === 2 ? h[0] : '';
      row[`${sec.id}.h2`] = h.slice(-1);
      row[`${sec.id}.m1`] = m[0];
      row[`${sec.id}.m2`] = m[1];
      row[`${sec.id}.dest`] = t.dest;
      row[`${sec.id}.plat`] = String(t.plat);
    }
  });
  return rows;
}
