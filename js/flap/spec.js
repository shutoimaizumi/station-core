/**
 * 反転フラップ式表示器の仕様（DOM 非依存）
 *
 * 特定の駅・年代に固定しない。表示器の「型」ごとの仕様（寸法・配色・列の構成・機構の速度）をここに置く。
 * 駅・年代との対応は駅プロファイル側で表示器の型 ID を指定する（Phase 4 本実装で追加）。
 *
 * ★本ファイルの値はすべて暫定（provisional）である。国鉄博多駅の表示器の実測・写真に基づく値ではない。
 *   一般的な反転フラップの構造に基づく仮の寸法・配色で、史実の再現ではない。basis は根拠区分（C 推定／D 未確認）。
 *
 * 将来追加する表示器（幕式・札式・ブラウン管式・既存の LED・LCD）は、同じ「表示器の型」の枠（kind）で追加し、
 * 描画器を差し替える（表示内容の生成と描画の分離）。
 */
import { BLANK, makeFace } from './engine.js';

export const DISPLAY_KINDS = Object.freeze({
  flapLarge: '大型集合式反転フラップ',
  flapPlatform: 'ホーム設置型反転フラップ',
  // 将来：'curtain'（幕式）、'plate'（札式）、'crt'（ブラウン管式）、'led'（既存LED）、'lcd'（既存LCD）
});

/** 種別ごとの配色（暫定。選択式：種別色／単色） */
export const TYPE_STYLES = Object.freeze({
  寝台特急: { bg: '#8c1d1d', fg: '#fff4e0' },
  特急: { bg: '#b3261e', fg: '#fff4e0' },
  寝台急行: { bg: '#2d3f73', fg: '#f3f0e6' },
  急行: { bg: '#d9791b', fg: '#171717' },
  快速: { bg: '#2a6f4a', fg: '#f3f0e6' },
  普通: { bg: '#1a1b1e', fg: '#f3f0e6' },
});

const BASE = {
  basis: 'C',
  provisional: true,
  note: '暫定仕様（寸法・配色・速度は一般的な反転フラップに基づく仮の値。実在の機器の実測ではない）',
};

/** 表示器の型の仕様（寸法の単位は設計上の論理ピクセル。描画時に画面へ拡大縮小する） */
export const PROFILES = Object.freeze({
  large: {
    ...BASE,
    id: 'large',
    kind: 'flapLarge',
    name: '大型集合式（暫定）',
    rows: 12,
    cell: { w: 34, h: 50 }, // 1 文字ユニット
    gapX: 3, // 同じ列のユニット間（機械の継ぎ目）
    gapY: 7, // 行間
    colGap: 10, // 列間
    housing: { pad: 22, header: 30, footer: 6, color: '#0e0f11', edge: '#2a2c30', plate: '#18191c', text: '#8d8f94' },
    unit: { bg: '#18191c', fg: '#f1eee4', frame: '#050506', seam: '#000000', pin: '#5a5c60', radius: 2 },
    mech: { flipSec: 0.05, speedJitter: 0.06, startSpreadSec: 0.35, startOrder: 'random', settleSec: 0.1, bounce: 0.16 },
  },
  platform: {
    ...BASE,
    id: 'platform',
    kind: 'flapPlatform',
    name: 'ホーム設置型（暫定）',
    rows: 3,
    cell: { w: 54, h: 80 },
    gapX: 4,
    gapY: 10,
    colGap: 14,
    housing: { pad: 26, header: 34, footer: 8, color: '#101113', edge: '#2e3034', plate: '#1b1c20', text: '#8d8f94' },
    unit: { bg: '#1a1b1e', fg: '#f1eee4', frame: '#050506', seam: '#000000', pin: '#5a5c60', radius: 2 },
    mech: { flipSec: 0.07, speedJitter: 0.08, startSpreadSec: 0.2, startOrder: 'left', settleSec: 0.12, bounce: 0.2 },
  },
});

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

/** 文字単位の羽根の登録順（暫定：空白→数字→与えられた文字を登場順） */
export function charFaces(charset) {
  const seen = new Set([BLANK]);
  const out = [makeFace(BLANK)];
  for (const ch of [...DIGITS, ...[...charset]]) {
    if (!seen.has(ch)) {
      seen.add(ch);
      out.push(makeFace(ch));
    }
  }
  return out;
}

/** 項目単位の羽根の登録順（空白＋与えられた語を順に。種別は種別色の面） */
export function wordFaces(words, styleOf) {
  const seen = new Set([BLANK]);
  const out = [makeFace(BLANK)];
  for (const w of words) {
    if (!seen.has(w)) {
      seen.add(w);
      out.push(makeFace(w, styleOf ? styleOf(w) : {}));
    }
  }
  return out;
}

/**
 * 仕様を組み立てる。
 * @param {string} profileId 'large' | 'platform'
 * @param {{ types:string[], names:string[], dests:string[], destMode?:'item'|'char', nameMode?:'item'|'char', colorByType?:boolean, rows?:number }} opts
 */
export function buildSpec(profileId, opts) {
  const p = PROFILES[profileId];
  if (!p) throw new Error(`未知の表示器の型: ${profileId}`);
  const destMode = opts.destMode || 'item';
  const nameMode = opts.nameMode || 'item';
  const colorByType = opts.colorByType !== false;
  const typeStyle = (w) => (colorByType && TYPE_STYLES[w]) || {};
  const nameChars = Math.max(...opts.names.map((s) => [...s].length), 4);
  const destChars = Math.max(...opts.dests.map((s) => [...s].length), 4);
  const charset = [...new Set([...opts.names, ...opts.dests].join(''))].join('');
  const cf = charFaces(charset);
  const columns = [
    { id: 'type', label: '種別', mode: 'item', chars: 4, faces: wordFaces(opts.types, typeStyle), align: 'left' },
    nameMode === 'item'
      ? { id: 'name', label: '列車名', mode: 'item', chars: nameChars, faces: wordFaces(opts.names), align: 'left' }
      : { id: 'name', label: '列車名', mode: 'char', chars: nameChars, faces: cf, align: 'left' },
    destMode === 'item'
      ? { id: 'dest', label: '行先', mode: 'item', chars: destChars, faces: wordFaces(opts.dests), align: 'left' }
      : { id: 'dest', label: '行先', mode: 'char', chars: destChars, faces: cf, align: 'left' },
    { id: 'hh', label: '発車', mode: 'char', chars: 2, faces: charFaces(''), align: 'right', suffix: ':' },
    { id: 'mm', label: '', mode: 'char', chars: 2, faces: charFaces(''), align: 'left' },
    { id: 'plat', label: '番線', mode: 'char', chars: 2, faces: charFaces(''), align: 'right' },
  ];
  return {
    ...p,
    rows: opts.rows || p.rows,
    columns,
    colorByType,
    destMode,
    nameMode,
  };
}

/**
 * 配置を求める（論理ピクセル）。各ユニットの矩形と、盤全体の大きさ。
 * item 列：1 ユニットで chars 文字分の幅。char 列：chars 個のユニット。
 * suffix（「：」）は羽根ではなく印刷された固定の記号として、時と分の間に置く。
 */
export function layoutOf(spec) {
  const { cell, gapX, gapY, colGap, housing } = spec;
  const cols = [];
  let x = housing.pad;
  for (const col of spec.columns) {
    const unitW = col.mode === 'item' ? col.chars * cell.w + (col.chars - 1) * 0 : cell.w;
    const count = col.mode === 'item' ? 1 : col.chars;
    const w = count * unitW + (count - 1) * gapX;
    const sepW = col.suffix ? 14 : 0;
    cols.push({ id: col.id, x, unitW, count, w, sepX: x + w, sepW, label: col.label });
    x += w + sepW + (col.id === 'hh' ? 0 : colGap);
  }
  const width = x - colGap + housing.pad;
  const top = housing.pad + housing.header;
  const rowH = cell.h + gapY;
  const height = top + spec.rows * rowH - gapY + housing.pad + housing.footer;
  const units = [];
  for (let r = 0; r < spec.rows; r++) {
    const y = top + r * rowH;
    for (const c of cols) {
      for (let k = 0; k < c.count; k++) {
        units.push({ row: r, col: c.id, k, x: c.x + k * (c.unitW + gapX), y, w: c.unitW, h: cell.h });
      }
    }
  }
  return { width, height, cols, units, top, rowH };
}
