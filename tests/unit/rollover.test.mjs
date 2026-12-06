/**
 * 常設運用：営業日切替（4 時）・翌日始発・終電後・長時間の時計進行。テストデータは架空。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { jstMs, serviceDateOf } from '../../js/core/time.js';
import { defaultState } from '../../js/core/store.js';
import { normalizeEntry, boardTrains, activeTrains } from '../../js/core/timetable.js';

function realState(entries, afterLast = 'next') {
  const s = defaultState();
  s.dataMode = 'real';
  s.timetable.entries = entries.map((e, i) => normalizeEntry({ id: `e${i}`, trainNo: `T${i}`, type: 'local', dest: { ja: '架空', en: 'Dummy' }, line: 'kagoshima', days: 'weekday saturday sunday holiday', ...e }));
  s.settings.afterLastTrain = afterLast;
  return s;
}
const hhmm = (t) => (t.dep || t.depTime || '');

test('営業日は 4 時で切り替わる（0 時では切り替わらない）', () => {
  assert.equal(serviceDateOf(jstMs(2026, 12, 7, 0, 5)), '2026-12-06');
  assert.equal(serviceDateOf(jstMs(2026, 12, 7, 3, 59, 59)), '2026-12-06');
  assert.equal(serviceDateOf(jstMs(2026, 12, 7, 4, 0, 0)), '2026-12-07');
});

test('終電後は翌営業日の始発が続いて表示され、4 時を過ぎると当日の列車として表示される', () => {
  const s = realState([{ dep: '05:10' }, { dep: '23:50' }]);
  // 23:55：当日分は無く、翌営業日（12/7）の始発 05:10 が nextDay として並ぶ
  const late = boardTrains(s, jstMs(2026, 12, 6, 23, 55));
  assert.ok(late.length >= 1);
  assert.equal(late[0].nextDay, true);
  assert.match(late[0].id, /@2026-12-07$/);
  // 0 時を過ぎても営業日は変わらない：同じ列車が引き続き先頭
  const mid = boardTrains(s, jstMs(2026, 12, 7, 0, 30));
  assert.match(mid[0].id, /@2026-12-07$/);
  assert.equal(mid[0].nextDay, true);
  // 4:00 を過ぎると営業日が 12/7 になり、同じ始発が当日の列車（nextDay でない）になる
  const morning = boardTrains(s, jstMs(2026, 12, 7, 4, 0, 5));
  assert.equal(morning[0].nextDay, undefined);
  assert.match(morning[0].id, /@2026-12-07$/);
  assert.equal(activeTrains(s, jstMs(2026, 12, 7, 4, 0, 5)).length, 2);
});

test('終電後の表示を「空白」にしている場合は翌日の列車を並べない', () => {
  const s = realState([{ dep: '05:10' }], 'blank');
  assert.equal(boardTrains(s, jstMs(2026, 12, 6, 23, 55)).length, 0);
});

test('曜日が変わる営業日切替：土曜ダイヤの列車は 4 時を過ぎてから土曜扱い', () => {
  const s = realState([{ dep: '06:00', days: 'saturday', trainNo: 'SAT' }, { dep: '06:05', days: 'weekday', trainNo: 'WK' }], 'blank');
  // 2026-12-04 は金曜。12/5（土）の 3:59 はまだ金曜の営業日
  const friLate = activeTrains(s, jstMs(2026, 12, 5, 3, 59));
  assert.deepEqual(friLate.map((t) => t.trainNo).sort(), ['WK']);
  const sat = activeTrains(s, jstMs(2026, 12, 5, 4, 0, 1));
  assert.deepEqual(sat.map((t) => t.trainNo).sort(), ['SAT']);
});

test('年末年始・うるう日をまたいでも営業日が連続する（長時間稼働の日付計算）', () => {
  let prev = null;
  for (let ms = jstMs(2027, 12, 30, 12); ms < jstMs(2028, 3, 2, 12); ms += 6 * 3600e3) {
    const d = serviceDateOf(ms);
    if (prev && d !== prev) {
      const a = Date.parse(prev + 'T00:00:00Z'), b = Date.parse(d + 'T00:00:00Z');
      assert.equal((b - a) / 86400e3, 1, `${prev} → ${d}`);
    }
    prev = d;
  }
  assert.equal(serviceDateOf(jstMs(2028, 2, 29, 12)), '2028-02-29');
});
