import { jstMs } from '../../js/core/time.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Bitmap } from '../../js/led/bitmap.js';
import { digitGlyph, DIGIT_CHARS } from '../../js/led/digits.js';
import { layoutText, drawText, composeLine, isWide } from '../../js/led/font.js';
import { composeBoard, composeRow } from '../../js/display/board.js';
import { FIELDS, FIELD_ORDER, BOARD_W } from '../../js/display/layout.js';
import { rowContent } from '../../js/core/schedule.js';
import { normalizeTrain } from '../../js/core/model.js';
import { defaultState } from '../../js/core/store.js';

/** テスト用グリフ生成器：全角は 16×16 の枠、半角は 6×16 の塗りつぶし */
const fakeRaster = {
  raster(ch, h, scaleX = 1) {
    const wide = isWide(ch);
    const w = Math.max(1, Math.round((wide ? h : 6) * scaleX));
    const bits = new Uint8Array(w * h).fill(ch === ' ' ? 0 : 1);
    return { w, h, bits, advance: w };
  },
};

test('数字ドットフォントは 16 行に収まり、全文字が定義されている', () => {
  for (const ch of DIGIT_CHARS) {
    const g = digitGlyph(ch, 16);
    assert.ok(g, ch);
    assert.equal(g.h, 16);
    assert.equal(g.bits.length, g.w * 16);
    // 上下 1 ドット以上の余白（行間の確保）
    for (let x = 0; x < g.w; x++) {
      assert.equal(g.bits[x], 0);
      assert.equal(g.bits[15 * g.w + x], 0);
    }
  }
  assert.equal(digitGlyph('A', 16), null);
  assert.equal(digitGlyph('1', 24), null);
});

test('文字配置：時刻の幅と字間', () => {
  const lay = layoutText(fakeRaster, '12:34', 16);
  // 7+1+7+1+2+1+7+1+7
  assert.equal(lay.width, 34);
  const ja = layoutText(fakeRaster, '小倉', 16);
  assert.equal(ja.width, 32, '全角同士は字間なし（送り幅に含む）');
  const mix = layoutText(fakeRaster, '7号', 16);
  assert.equal(mix.width, 7 + 1 + 16);
});

test('欄に収まらない文字列は横方向に縮小される', () => {
  const bmp = new Bitmap(100, 16);
  const r = drawText(bmp, fakeRaster, 'ハウステンボス', { x: 10, y: 0, w: 64, h: 16 }, 3);
  assert.ok(r.scaleX < 1);
  // 欄外には描かれない
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 10; x++) assert.equal(bmp.get(x, y), 0);
    for (let x = 74; x < 100; x++) assert.equal(bmp.get(x, y), 0);
  }
});

test('中央揃え', () => {
  const bmp = new Bitmap(40, 16);
  drawText(bmp, fakeRaster, '小', { x: 0, y: 0, w: 40, h: 16 }, 2, { align: 'center' });
  assert.equal(bmp.get(11, 5), 0);
  assert.equal(bmp.get(12, 5), 2);
  assert.equal(bmp.get(27, 5), 2);
  assert.equal(bmp.get(28, 5), 0);
});

test('欄の配置が重ならず盤面幅に収まる', () => {
  let prevEnd = 0;
  for (const k of FIELD_ORDER) {
    const f = FIELDS[k];
    assert.ok(f.x >= prevEnd, `${k} が前の欄と重なる`);
    prevEnd = f.x + f.w;
  }
  assert.ok(prevEnd <= BOARD_W);
});

test('列車行の合成：点滅中は備考が消える', () => {
  const t = normalizeTrain({ dep: '08:08', type: 'ltd_exp', name: { ja: 'ソニック' }, number: 7, dest: '大分', platform: '2', status: 'approach' });
  const c = rowContent(t, 'ja');
  const on = composeRow(fakeRaster, c, 'ja', true);
  const off = composeRow(fakeRaster, c, 'ja', false);
  const lit = (b, f) => {
    let n = 0;
    for (let y = 0; y < 16; y++) for (let x = f.x; x < f.x + f.w; x++) if (b.get(x, y)) n++;
    return n;
  };
  assert.ok(lit(on, FIELDS.remark) > 0);
  assert.equal(lit(off, FIELDS.remark), 0);
  assert.equal(lit(on, FIELDS.time), lit(off, FIELDS.time));
});

test('盤面合成：行数と空行、列車なしの案内', () => {
  const st = defaultState();
  st.settings.boardRows = 4;
  st.settings.afterLastTrain = 'blank'; // 翌営業日の続けて表示（既定）を切り、行数と空行を確認する
  const now = jstMs(2026, 12, 5, 8, 0);
  st.trains = [normalizeTrain({ dep: '08:10', dest: '小倉', platform: '1' })];
  const b = composeBoard(fakeRaster, st, now, 'ja', true);
  assert.equal(b.rows.length, 4);
  assert.equal(b.trains.length, 1);
  assert.ok(b.rows[0].data.some((v) => v));
  assert.ok(b.rows[1].data.every((v) => !v));
  st.trains = [];
  const e = composeBoard(fakeRaster, st, now, 'ja', true);
  assert.ok(e.rows[0].data.some((v) => v), '列車がないときは案内を表示');
});

test('スクロール用の連結ビットマップ', () => {
  const bmp = composeLine(Bitmap, fakeRaster, [{ text: 'AB', color: 1 }, { text: '', color: 2 }, { text: 'C', color: 3 }], 16, { gap: 10 });
  assert.equal(bmp.w, 6 + 1 + 6 + 10 + 6);
  assert.equal(bmp.get(0, 3), 1);
  assert.equal(bmp.get(bmp.w - 1, 3), 3);
});

test('Bitmap.equals / clone / blit', () => {
  const a = new Bitmap(4, 2);
  a.set(1, 1, 2);
  const b = a.clone();
  assert.ok(a.equals(b));
  b.set(0, 0, 1);
  assert.ok(!a.equals(b));
  const c = new Bitmap(4, 2);
  c.blit(a, 1, 0);
  assert.equal(c.get(2, 1), 2);
  c.blit(a, 0, 0, [2, 4]);
  assert.equal(c.get(1, 1), 0, 'クリップ範囲外には描かない');
});
