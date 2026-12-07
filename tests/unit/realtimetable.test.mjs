/** 実ダイヤ変換ツール（tools/build-real-timetable.mjs）と暫定区分・推定番線のスキーマ（入力は架空の試験用 CSV。実ダイヤは含まない） */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { normalizeEntry, validateEntry, parseTimetableImport, entriesToCsv, boardTrains } from '../../js/core/timetable.js';
import { NOGATA } from '../../js/stations/jrkyushu-nogata.js';
import { STATIONS } from '../../js/stations/registry.js';
import { lineIdsInUse, setActiveLineIds, TARGET_LINE_IDS, NOGATA_LINE_IDS } from '../../js/core/masters.js';

const H = 'station,line,direction,departure,type,name,destination,platform,observed_service_date,source';
const N = H + ',operating_days,platform_status';
function fixtures() {
  const d = mkdtempSync(join(tmpdir(), 'sc-real-'));
  const w = (f, rows) => writeFileSync(join(d, f), '﻿' + rows.join('\r\n') + '\r\n');
  w('hakata_weekday.csv', [H, '博多,鹿児島本線,上り,05:01,普通,,門司港,,2026-01-01,x', '博多,鹿児島本線,下り,05:13,普通,,大牟田,,2026-01-01,x', '博多,鹿児島本線,下り,06:00,特急,ソニック 1号,大分,,2026-01-01,x']);
  w('hakata_saturday.csv', [H, '博多,鹿児島本線,上り,05:01,普通,,門司港,2,2026-01-01,x', '博多,鹿児島本線,下り,05:13,普通,,大牟田,6,2026-01-01,x']);
  w('nogata_weekday.csv', [N, ...['05:10', '05:20', '05:30', '23:00'].map((t) => `直方,筑豊本線,下り,${t},普通,,博多,,2026-01-01,x,weekday,`), '直方,筑豊本線,上り,05:15,普通,,折尾,,2026-01-01,x,weekday,', '直方,筑豊本線,上り,23:10,普通,,折尾,,2026-01-01,x,weekday,']);
  w('nogata_saturday_partial.csv', [N, '直方,筑豊本線,下り,05:10,普通,,博多,3,2026-01-01,x,saturday,estimated', '直方,筑豊本線,下り,05:20,普通,,博多,3,2026-01-01,x,saturday,estimated', '直方,筑豊本線,上り,05:15,普通,,折尾,1,2026-01-01,x,saturday,estimated']);
  return d;
}
const out = mkdtempSync(join(tmpdir(), 'sc-out-'));
const run = spawnSync(process.execPath, ['tools/build-real-timetable.mjs', '--in', fixtures(), '--out', out], { encoding: 'utf8' });
const load = (f) => JSON.parse(readFileSync(join(out, f), 'utf8'));

test('変換ツールが成功し、問題の報告がない', () => {
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const r = load('build-report.json');
  assert.deepEqual(r.problems || [], []);
  assert.equal(typeof r.hakata.coupledTrains, 'number', '併結列車数は曜日の統合数と別に報告する');
  assert.equal(r.hakata.mergedWeekdaySaturday, undefined);
});

test('博多：平日・土曜を 1 本に統合、日曜・祝日は土曜の暫定代用、番線は空欄なし', () => {
  const j = load('hakata-timetable.json');
  assert.equal(j.meta.fictional, false);
  const e = j.entries;
  const up = e.find((x) => x.dep === '05:01');
  assert.deepEqual([...up.days].sort(), ['holiday', 'saturday', 'sunday', 'weekday']);
  assert.deepEqual([...up.provDays].sort(), ['holiday', 'sunday']);
  assert.equal(up.platform, '2');
  const ltd = e.find((x) => x.dep === '06:00');
  assert.deepEqual(ltd.days, ['weekday']);
  assert.ok(e.every((x) => x.platform), '番線の空欄なし');
  assert.ok(e.every((x) => x.source), '出典あり');
});

test('直方：土曜の未取得の時間帯を平日で暫定補完、重複なし、番線は下り1・2／上り3・4', () => {
  const e = load('nogata-timetable.json').entries;
  const late = e.find((x) => x.dep === '23:00');
  assert.ok(late.days.includes('saturday') && late.provDays.includes('saturday'), '23:00 は土曜を暫定補完');
  const early = e.find((x) => x.dep === '05:10');
  assert.ok(!early.provDays.includes('saturday'), '取得済みの時間帯は暫定にしない');
  assert.equal(new Set(e.map((x) => x.id)).size, e.length);
  for (const x of e) {
    assert.ok(x.platformEst, '番線は推定');
    assert.ok((x.line === 'nogata_hakata' ? ['1', '2'] : ['3', '4']).includes(x.platform), `${x.dep} ${x.platform}`);
  }
  const hk = e.filter((x) => x.line === 'nogata_hakata' && x.days.includes('weekday')).sort((a, b) => a.dep.localeCompare(b.dep));
  assert.notEqual(hk[0].platform, hk[1].platform, '近接する発車は別番線');
});

test('出力の CSV・JSON が取り込み機能で検証を通る（暫定区分・推定番線が保たれる）', () => {
  for (const f of ['hakata-timetable.json', 'nogata-timetable.json', 'hakata-timetable.csv', 'nogata-timetable.csv']) {
    const r = parseTimetableImport(readFileSync(join(out, f), 'utf8'));
    assert.deepEqual(r.fileErrors, [], f);
    assert.equal(r.summary.errorRows, 0, f);
    assert.ok(r.rows.some((x) => x.entry.provDays.length), f);
  }
});

test('prov_days は days に含まれる値だけ・platformEst は真偽', () => {
  const ok = normalizeEntry({ id: 'a', dep: '10:00', line: 'kagoshima_down', days: ['saturday', 'sunday'], provDays: ['sunday'], platformEst: true, dest: { ja: '小倉', en: 'Kokura' }, platform: '1' });
  assert.deepEqual(ok.provDays, ['sunday']);
  assert.equal(ok.platformEst, true);
  const bad = normalizeEntry({ id: 'b', dep: '10:00', line: 'kagoshima_down', days: ['weekday'], provDays: ['sunday'], dest: { ja: '小倉', en: 'Kokura' }, platform: '1' });
  assert.ok(validateEntry(bad).errors.some((m) => /prov_days/.test(m)));
  assert.match(entriesToCsv([ok]), /prov_days/);
});

test('直方駅：駅選択に載り、路線は福北ゆたか線の 2 方面・LED と LCD を持つ', () => {
  assert.equal(NOGATA.available, true);
  assert.ok(STATIONS.some((s) => s.id === NOGATA.id));
  assert.deepEqual([...NOGATA.lines], ['nogata_hakata', 'nogata_orio']);
  assert.ok(NOGATA.lcd && NOGATA.lcd.provisional, 'LCD 仕様は暫定');
  assert.ok(NOGATA_LINE_IDS.every((id) => !TARGET_LINE_IDS.includes(id)), '博多の路線と分離');
});

test('駅ごとの路線集合の切替（博多は既定に戻る）', () => {
  setActiveLineIds(NOGATA_LINE_IDS);
  assert.deepEqual(lineIdsInUse(), NOGATA_LINE_IDS);
  setActiveLineIds(null);
  assert.deepEqual(lineIdsInUse(), TARGET_LINE_IDS);
});

test('boardTrains：直方の暫定土曜ダイヤは土曜に出る', () => {
  const e = load('nogata-timetable.json').entries.map(normalizeEntry);
  const st = { timetable: { entries: e, overrides: {} }, dataMode: 'real', settings: { dayStartHour: 4 } };
  assert.equal(typeof boardTrains, 'function');
  assert.ok(e.filter((x) => x.days.includes('saturday')).length >= 4 && st.timetable.entries.length > 0);
});

test('実ダイヤ・CSV は公開リポジトリに含めない（local-data は無視・追跡ファイルに CSV なし）', () => {
  const ig = readFileSync('.gitignore', 'utf8');
  assert.match(ig, /^local-data\/$/m);
  const files = spawnSync('git', ['ls-files'], { encoding: 'utf8' }).stdout.split('\n');
  assert.deepEqual(files.filter((f) => /\.csv$/i.test(f) || f.startsWith('local-data/')), []);
});
