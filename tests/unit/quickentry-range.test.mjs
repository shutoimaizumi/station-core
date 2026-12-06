import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQuickEntry } from '../../js/core/quickentry.js';

const HEAD = '@line=kagoshima_down type=普通 dest=試験駅A days=平日\n';

test('クイック入力：時の範囲「10-12: 05 35」で毎時同じ分を 1 行に書ける（個別の番線・列車番号も展開される）', () => {
  const r = parseQuickEntry(`${HEAD}10-12: 05 35/3#7M\n13: 10\n`);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.entries.map((e) => e.dep), ['10:05', '10:35', '11:05', '11:35', '12:05', '12:35', '13:10']);
  assert.equal(r.entries[1].platform, '3');
  assert.equal(r.entries[1].trainNo, '7M');
  assert.equal(new Set(r.entries.map((e) => e.id)).size, r.entries.length, 'ID は重ならない');
});

test('クイック入力：時の範囲は 0〜29 で、小さい時から大きい時の順。誤りは行番号つきで報告する', () => {
  let r = parseQuickEntry(`${HEAD}15-14: 5\n`);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].line, 2);
  r = parseQuickEntry(`${HEAD}25-30: 5\n`);
  assert.equal(r.errors.length, 1);
  r = parseQuickEntry(`${HEAD}5〜6: 10\n`);
  assert.deepEqual(r.entries.map((e) => e.dep), ['05:10', '06:10'], '全角の「〜」も使える');
});
