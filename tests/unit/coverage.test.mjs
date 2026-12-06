import test from 'node:test';
import assert from 'node:assert/strict';
import { coverageReport } from '../../js/core/coverage.js';
import { normalizeEntry } from '../../js/core/timetable.js';

const E = (o) => normalizeEntry({ type: '普通', dest: { ja: '試験' }, line: 'kagoshima_down', days: '平日', ...o });

test('収録状況：路線×曜日区分の本数・空白の時間帯・未記入・臨時／適用期間を集計し、目安との差を出す', () => {
  const entries = [
    E({ id: 'a', dep: '05:10', platform: '3', source: 's', confirmedAt: '2026-12-01' }),
    E({ id: 'b', dep: '07:10' }),
    E({ id: 'c', dep: '07:40', days: '土曜' }),
    E({ id: 'd', dep: '00:20', platform: '3' }),
    E({ id: 'e', dep: '12:00', days: '', runDates: ['2026-12-24'] }),
    E({ id: 'f', dep: '08:00', validFrom: '2026-03-14', validTo: '2026-09-30' }),
  ];
  const r = coverageReport(entries, { expected: { kagoshima_down: { weekday: 6, saturday: 1 } } });
  assert.equal(r.total, 6);
  assert.deepEqual(r.byLineDay.kagoshima_down, { weekday: 4, saturday: 1, dated: 1 });
  assert.ok(r.gaps['kagoshima_down|weekday'].includes(6), '5 時台と 7 時台の間の 6 時台は空白');
  assert.ok(!r.gaps['kagoshima_down|weekday'].includes(7));
  assert.equal(r.noPlatform, 4);
  assert.equal(r.noSource, 5);
  assert.equal(r.dated, 1);
  assert.equal(r.periodic, 1);
  assert.deepEqual(r.diffs, [{ line: 'kagoshima_down', day: 'weekday', expected: 6, have: 4, missing: 2 }]);
});
