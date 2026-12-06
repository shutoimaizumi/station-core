/**
 * Phase 2B：実ダイヤ（時刻表ベース）の基盤
 * テストデータはすべて架空（実在の時刻・番線ではない）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { jstMs, jstParts, serviceDateOf, parseDate, addDays, weekdayOf, secOfDayFromMs, setSimTime, defaultClockState, clockNow } from '../../js/core/time.js';
import { holidaysOfYear, holidayName, vernalEquinoxDay, autumnalEquinoxDay } from '../../js/core/holidays.js';
import {
  parseDays, normalizeEntry, validateEntry, findDuplicates, parseCsv, entriesToCsv, CSV_COLUMNS, parseTimetableImport,
  mergeEntries, normalizeTimetable, dayTypeOf, entryRunsOn, trainsForServiceDate, activeTrains, boardTrains,
  updateActiveTrain, pruneOverrides, displayNowMs, dataSourceNotice, storableEntry,
} from '../../js/core/timetable.js';
import { defaultState, migrateState, createStore, createMemoryStorage } from '../../js/core/store.js';
import { makeBackup, backupText, parseBackup } from '../../js/core/backup.js';
import { setStatus, changePlatform, normalizeTrain, SCHEMA_VERSION } from '../../js/core/model.js';
import { lcdScreenContent, lcdRow } from '../../js/lcd/content.js';
import { LCD_SPEC } from '../../js/lcd/spec.js';
import { composeMessage } from '../../js/display/board.js';
import { TARGET_LINE_IDS, findLine } from '../../js/core/masters.js';

/* ---------- 日本標準時 ---------- */
test('JST：端末のタイムゾーンに依存せず日本時間で扱う', () => {
  const ms = Date.UTC(2026, 11, 4, 15, 30, 0); // UTC 12/4 15:30 = JST 12/5 00:30
  assert.deepEqual(jstParts(ms), { year: 2026, month: 12, day: 5, hour: 0, minute: 30, second: 0, weekday: 6, ms: 0 });
  assert.equal(jstMs(2026, 12, 5, 0, 30), ms);
  assert.equal(secOfDayFromMs(ms), 30 * 60);
});

test('営業日：午前4時で切り替わる', () => {
  assert.equal(serviceDateOf(jstMs(2026, 12, 5, 3, 59, 59)), '2026-12-04');
  assert.equal(serviceDateOf(jstMs(2026, 12, 5, 4, 0, 0)), '2026-12-05');
  assert.equal(serviceDateOf(jstMs(2027, 1, 1, 1, 0)), '2026-12-31');
  assert.equal(serviceDateOf(jstMs(2026, 12, 5, 4, 30), 5 * 3600), '2026-12-04');
});

test('日付：検証・加算・曜日', () => {
  assert.equal(parseDate('2026-02-30'), null);
  assert.equal(parseDate('2026-13-01'), null);
  assert.ok(parseDate('2028-02-29'));
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-03-01', -1), '2028-02-29');
  assert.equal(weekdayOf('2026-12-05'), 6);
});

test('模擬時刻の設定は日本時間の時刻として扱う', () => {
  const real = Date.UTC(2026, 11, 5, 1, 0); // JST 10:00
  const c = setSimTime(defaultClockState(), real, '08:00');
  assert.equal(secOfDayFromMs(clockNow(c, real)), 8 * 3600);
});

/* ---------- 祝日 ---------- */
test('祝日：2026年の一覧（内閣府公表と一致）', () => {
  const expect = [
    '2026-01-01', '2026-01-12', '2026-02-11', '2026-02-23', '2026-03-20', '2026-04-29', '2026-05-03', '2026-05-04',
    '2026-05-05', '2026-05-06', '2026-07-20', '2026-08-11', '2026-09-21', '2026-09-22', '2026-09-23', '2026-10-12',
    '2026-11-03', '2026-11-23',
  ];
  assert.deepEqual([...holidaysOfYear(2026).keys()].sort(), expect);
  assert.equal(holidayName('2026-05-06'), '振替休日');
  assert.equal(holidayName('2026-09-22'), '国民の休日');
  assert.equal(holidayName('2026-12-05'), null);
});

test('祝日：法改正・特例（2019年・2020年・2021年）', () => {
  assert.ok(holidayName('2019-05-01'));
  assert.ok(holidayName('2019-04-30'));
  assert.ok(holidayName('2019-05-02'));
  assert.ok(holidayName('2020-07-23'));
  assert.ok(holidayName('2020-07-24'));
  assert.equal(holidayName('2020-10-12'), null);
  assert.ok(holidayName('2021-07-22'));
  assert.ok(holidayName('2021-08-09'));
  assert.equal(holidayName('2021-08-11'), null);
  assert.ok(holidayName('2018-12-23'));
  assert.equal(holidayName('2019-12-23'), null);
  assert.ok(holidayName('2020-02-24'));
});

test('祝日：春分・秋分の日（計算式）', () => {
  assert.equal(vernalEquinoxDay(2026), 20);
  assert.equal(autumnalEquinoxDay(2026), 23);
  assert.equal(vernalEquinoxDay(2027), 21);
  assert.equal(autumnalEquinoxDay(2027), 23);
});

/* ---------- 列車データ ---------- */
const base = {
  id: 'T1', trainNo: '9001M', type: 'rapid', dep: '06:10', dest: { ja: '架空駅', en: 'Kakū' }, platform: '9',
  line: 'kagoshima_down', days: 'weekday', source: '試験', confirmedAt: '2026-12-01',
};

test('運転日区分：別名・不正値', () => {
  assert.deepEqual(parseDays('土休日').days, ['saturday', 'sunday', 'holiday']);
  assert.deepEqual(parseDays('毎日').days, ['weekday', 'saturday', 'sunday', 'holiday']);
  assert.deepEqual(parseDays('weekday;saturday').days, ['weekday', 'saturday']);
  assert.deepEqual(parseDays('平日・月曜').invalid, ['月曜']);
});

test('検証：必須項目・路線は推定しない・番線未確認は警告', () => {
  const ok = validateEntry(normalizeEntry(base));
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.warnings, []);
  const noLine = validateEntry(normalizeEntry({ ...base, line: '' }));
  assert.ok(noLine.errors.some((x) => x.includes('路線')));
  const noPlat = normalizeEntry({ ...base, platform: '' });
  assert.equal(noPlat.platform, null);
  const v = validateEntry(noPlat);
  assert.deepEqual(v.errors, []);
  assert.ok(v.warnings.some((x) => x.includes('番線')));
  const bad = validateEntry(normalizeEntry({ ...base, id: '', dep: '25:99', type: 'xx', days: '', runDates: '2026-02-30' }));
  assert.ok(bad.errors.length >= 4);
  assert.ok(validateEntry(normalizeEntry({ ...base, line: 'kyudai' })).errors.length === 0);
  assert.ok(validateEntry(normalizeEntry({ ...base, line: 'unknown_line' })).errors.length === 1);
  // 種別は日本語表記でも指定できる
  assert.equal(normalizeEntry({ ...base, type: '特急' }).type, 'ltd_exp');
});

test('重複：同一列車IDはエラー、列番・時刻が同じで運転日が重なれば警告', () => {
  const a = normalizeEntry(base);
  const b = normalizeEntry({ ...base, id: 'T2' });
  const c = normalizeEntry({ ...base, id: 'T3', days: 'saturday' });
  const d = normalizeEntry({ ...base });
  const r = findDuplicates([a, b, c, d]);
  assert.equal(r.errors.length, 1);
  assert.deepEqual(r.errors[0].rows, [0, 3]);
  assert.ok(r.warnings.some((w) => w.rows.includes(0) && w.rows.includes(1)));
  assert.ok(!r.warnings.some((w) => w.rows.includes(2)));
  // 適用期間が重ならなければ重複ではない（ダイヤ改正前後）
  const e = normalizeEntry({ ...base, id: 'E1', validTo: '2027-03-12' });
  const f = normalizeEntry({ ...base, id: 'E2', validFrom: '2027-03-13' });
  assert.equal(findDuplicates([e, f]).warnings.length, 0);
});

test('CSV：引用符・改行・BOM、書出し→読込で一致', () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x,1","y ""q""\nz"\r\n'), [['a', 'b'], ['x,1', 'y "q"\nz']]);
  const e = storableEntry(normalizeEntry({
    ...base, name: { ja: '架空号', en: 'Kaku' }, number: 3, coupled: { name: { ja: '併結号', en: '' }, number: 5, dest: { ja: '別駅', en: '' } },
    exceptDates: ['2026-12-31', '2027-01-01'], remark: { ja: '注記, 試験', en: '' },
  }));
  const csv = entriesToCsv([e]);
  assert.ok(csv.startsWith(CSV_COLUMNS.join(',')));
  const r = parseTimetableImport(csv);
  assert.equal(r.fileErrors.length, 0);
  assert.equal(r.rows.length, 1);
  assert.deepEqual(storableEntry(r.rows[0].entry), e);
});

test('一括登録：プレビュー情報（エラー行・警告行・路線別集計）', () => {
  const csv = [
    'id,type,dep,dest_ja,line,days,platform,train_no',
    'A1,local,05:30,架空駅,kagoshima_up,weekday,1,9101',
    'A2,local,5:45,架空駅,fukuhoku,daily,,9103',
    'A3,local,05:50,,kagoshima_up,weekday,1,9105',
    'A1,rapid,06:00,架空駅,nagasaki,weekday,2,9107',
  ].join('\n');
  const r = parseTimetableImport(csv);
  assert.equal(r.format, 'csv');
  assert.equal(r.summary.total, 4);
  assert.equal(r.rows[1].entry.dep, '05:45');
  assert.equal(r.rows[1].entry.platform, null);
  assert.ok(r.rows[2].errors.some((x) => x.includes('行先')));
  assert.ok(r.rows[0].errors.some((x) => x.includes('重複')));
  assert.equal(r.summary.errorRows, 3);
  assert.deepEqual(r.summary.byLine, { kagoshima_up: 2, fukuhoku: 1, nagasaki: 1 });
  assert.equal(r.rows[0].line, 2); // CSV の行番号（見出しが1行目）
});

test('一括登録：見出し不足・未定義列・JSON 形式', () => {
  assert.ok(parseTimetableImport('id,dep\nA,05:00').fileErrors[0].includes('必要な列'));
  assert.ok(parseTimetableImport('id,type,dep,dest_ja,line,days,foo\n').fileErrors.some((x) => x.includes('foo')));
  assert.ok(parseTimetableImport('{bad').fileErrors[0].includes('JSON'));
  assert.ok(parseTimetableImport('{"format":"other","entries":[]}').fileErrors.length);
  const j = parseTimetableImport(JSON.stringify({ format: 'stationcore-timetable', meta: { revisionDate: '2026-03-14' }, entries: [base] }));
  assert.equal(j.format, 'json');
  assert.equal(j.meta.revisionDate, '2026-03-14');
  assert.equal(j.summary.errorRows, 0);
  assert.equal(parseTimetableImport('').fileErrors[0], 'データが空です');
});

test('統合登録：同じ列車IDは更新、それ以外は追加', () => {
  const a = normalizeEntry(base);
  const b = normalizeEntry({ ...base, id: 'T2' });
  const a2 = normalizeEntry({ ...base, dep: '06:11' });
  const r = mergeEntries([a, b], [a2, normalizeEntry({ ...base, id: 'T9' })]);
  assert.equal(r.added, 1);
  assert.equal(r.updated, 1);
  assert.equal(r.entries.find((e) => e.id === 'T1').dep, '06:11');
  assert.equal(r.entries.length, 3);
});

/* ---------- 運転日 ---------- */
test('曜日区分：個別指定 → 祝日 → 曜日', () => {
  assert.equal(dayTypeOf('2026-12-04'), 'weekday');
  assert.equal(dayTypeOf('2026-12-05'), 'saturday');
  assert.equal(dayTypeOf('2026-12-06'), 'sunday');
  assert.equal(dayTypeOf('2026-11-23'), 'holiday');
  assert.equal(dayTypeOf('2026-12-30', { dayTypeOverrides: { '2026-12-30': 'holiday' } }), 'holiday');
});

test('運転日：曜日区分・運転日指定（臨時）・運休日・適用期間（ダイヤ改正）', () => {
  const wk = normalizeEntry(base);
  assert.equal(entryRunsOn(wk, '2026-12-04'), true);
  assert.equal(entryRunsOn(wk, '2026-12-05'), false);
  assert.equal(entryRunsOn(wk, '2026-11-23'), false); // 祝日の月曜
  const ex = normalizeEntry({ ...base, exceptDates: '2026-12-04' });
  assert.equal(entryRunsOn(ex, '2026-12-04'), false);
  const rinji = normalizeEntry({ ...base, days: '', runDates: '2026-12-05;2026-12-06' });
  assert.equal(entryRunsOn(rinji, '2026-12-05'), true);
  assert.equal(entryRunsOn(rinji, '2026-12-07'), false);
  const old = normalizeEntry({ ...base, validTo: '2027-03-12' });
  assert.equal(entryRunsOn(old, '2027-03-12'), true);
  assert.equal(entryRunsOn(old, '2027-03-15'), false);
  assert.equal(entryRunsOn(wk, '2027-03-15', null, { validFrom: '2027-03-13', validTo: null }), true);
  assert.equal(entryRunsOn(wk, '2027-03-12', null, { validFrom: '2027-03-13', validTo: null }), false);
});

/* ---------- 実ダイヤでの運転 ---------- */
function realState(entries, extra = {}) {
  const s = defaultState();
  s.dataMode = 'real';
  s.timetable = normalizeTimetable({ meta: {}, entries });
  return Object.assign(s, extra);
}

const day = [
  { ...base, id: 'D1', dep: '05:30', days: 'daily', line: 'kagoshima_up', trainNo: '9001' },
  { ...base, id: 'D2', dep: '23:50', days: 'daily', line: 'kagoshima_down', trainNo: '9003' },
  { ...base, id: 'D3', dep: '00:20', days: 'daily', line: 'kagoshima_down', trainNo: '9005' }, // 深夜（営業日の終わり）
  { ...base, id: 'W1', dep: '07:00', days: 'weekday', line: 'kyudai', trainNo: '9007' },
  { ...base, id: 'S1', dep: '07:10', days: '土休日', line: 'fukuhoku', trainNo: '9009', platform: '' },
];

test('営業日の列車展開：曜日で切替、深夜0時台は前日の営業日', () => {
  const st = realState(day);
  const sat = activeTrains(st, jstMs(2026, 12, 5, 10, 0)).map((t) => t.entryId).sort();
  assert.deepEqual(sat, ['D1', 'D2', 'D3', 'S1']);
  const fri = activeTrains(st, jstMs(2026, 12, 5, 0, 10)).map((t) => t.entryId).sort(); // 土曜 0:10 は金曜の営業日
  assert.deepEqual(fri, ['D1', 'D2', 'D3', 'W1']);
  assert.ok(activeTrains(st, jstMs(2026, 12, 5, 10, 0)).every((t) => t.id.endsWith('@2026-12-05')));
  // 試験用ダイヤは state.trains をそのまま使う
  const sample = defaultState();
  sample.trains = [normalizeTrain({ dep: '08:00', dest: '架空', platform: '1' })];
  assert.equal(activeTrains(sample, jstMs(2026, 12, 5, 10, 0)), sample.trains);
});

test('終電後：翌営業日の始発から表示（next）／表示しない（blank）', () => {
  const st = realState(day);
  const now = jstMs(2026, 12, 6, 0, 30); // 土曜の営業日、終電（00:20）後
  const next = boardTrains(st, now);
  assert.equal(next[0].entryId, 'D1');
  assert.equal(next[0].serviceDate, '2026-12-06');
  assert.ok(next.every((t) => t.nextDay));
  st.settings.afterLastTrain = 'blank';
  assert.equal(boardTrains(st, now).length, 0);
  // 日中は当日分のあとに翌営業日分を続ける
  st.settings.afterLastTrain = 'next';
  const mid = boardTrains(st, jstMs(2026, 12, 5, 23, 0));
  assert.deepEqual(mid.slice(0, 2).map((t) => t.entryId), ['D2', 'D3']);
  assert.equal(mid[2].serviceDate, '2026-12-06');
});

test('試験用ダイヤ：終電後の表示が blank なら翌営業日の列車を足さない（next の既定は clock.test.mjs）', () => {
  const s = defaultState();
  s.settings.afterLastTrain = 'blank';
  s.trains = [normalizeTrain({ dep: '08:10', dest: '架空', platform: '1' })];
  assert.equal(boardTrains(s, jstMs(2026, 12, 5, 9, 0)).length, 0);
  assert.equal(boardTrains(s, jstMs(2026, 12, 5, 8, 0)).length, 1);
});

test('係員操作：実ダイヤは営業日ごとの上書きとして保存し、元に戻せば消える', () => {
  const st = realState(day);
  const now = jstMs(2026, 12, 5, 7, 0);
  const id = 'D2@2026-12-05';
  updateActiveTrain(st, id, (t) => ({ ...t, delay: 10 }), now);
  updateActiveTrain(st, id, (t) => changePlatform(t, '3'), now);
  updateActiveTrain(st, id, (t) => setStatus(t, 'approach', now), now);
  assert.deepEqual(Object.keys(st.overrides), [id]);
  const t = activeTrains(st, now).find((x) => x.id === id);
  assert.equal(t.delay, 10);
  assert.equal(t.platform, '3');
  assert.equal(t.originalPlatform, '9');
  assert.equal(t.status, 'approach');
  // 時刻表そのものは変わらない
  assert.equal(st.timetable.entries.find((e) => e.id === 'D2').platform, '9');
  // 翌営業日には持ち越さない
  assert.equal(trainsForServiceDate(st.timetable, '2026-12-06', st.calendar, st.overrides).find((x) => x.entryId === 'D2').delay, 0);
  updateActiveTrain(st, id, (x) => ({ ...x, delay: 0, status: 'none', statusAt: null, platform: '9', originalPlatform: null }), now);
  assert.deepEqual(st.overrides, {});
});

test('係員操作：古い営業日の上書きを整理する', () => {
  const st = realState(day);
  st.overrides = { 'D1@2026-12-01': { delay: 5 }, 'D1@2026-12-04': { delay: 5 }, 'D1@2026-12-05': { delay: 5 } };
  pruneOverrides(st, jstMs(2026, 12, 5, 12, 0));
  assert.deepEqual(Object.keys(st.overrides).sort(), ['D1@2026-12-04', 'D1@2026-12-05']);
});

test('試験用ダイヤの係員操作は従来どおり列車を直接更新する', () => {
  const s = defaultState();
  s.trains = [normalizeTrain({ id: 'x1', dep: '08:10', dest: '架空', platform: '1' })];
  updateActiveTrain(s, 'x1', (t) => ({ ...t, delay: 7 }), jstMs(2026, 12, 5, 8, 0));
  assert.equal(s.trains[0].delay, 7);
  assert.deepEqual(s.overrides, {});
});

/* ---------- 表示 ---------- */
test('LCD：久大本線は画面Bの鹿児島本線下りの欄、福北ゆたか線はLCDに出さない、番線未確認は空欄', () => {
  const st = realState(day);
  const now = jstMs(2026, 12, 4, 6, 0); // 金曜（平日）
  const b = lcdScreenContent(LCD_SPEC.screens.B, st, now, 'ja', {});
  const ids = b.sections[0].rows.filter(Boolean).map((r) => r.id.split('@')[0]);
  assert.ok(ids.includes('W1'));
  const a = lcdScreenContent(LCD_SPEC.screens.A, st, jstMs(2026, 12, 5, 6, 0), 'ja', {});
  assert.ok(!a.sections[0].rows.filter(Boolean).some((r) => r.id.startsWith('S1')));
  const t = trainsForServiceDate(st.timetable, '2026-12-05', null, null).find((x) => x.entryId === 'S1');
  assert.deepEqual(lcdRow(t, 'ja').platform, { pre: '', num: '', post: '', changed: false });
  assert.deepEqual(lcdRow(t, 'en').platform, { pre: '', num: '', post: '', changed: false });
});

test('表示の注記：実ダイヤは時刻表に基づくことを明示、LEDの案内にも含める', () => {
  const st = realState(day);
  assert.ok(dataSourceNotice(st).includes('実際の運行状況ではありません'));
  assert.ok(dataSourceNotice(defaultState()).includes('架空'));
  // composeMessage は案内がなければ null。実ダイヤでは注記があるため null にならない
  const seg = (state) => composeMessage(fakeRaster, state, jstMs(2026, 12, 5, 10, 0), 'ja');
  assert.ok(seg(st));
  const s2 = defaultState();
  s2.settings.autoNotices = false;
  s2.message.enabled = false;
  assert.equal(seg(s2), null);
});

test('常設表示（キオスク）：模擬時刻を使わず実時刻で表示する', () => {
  const st = defaultState();
  const real = jstMs(2026, 12, 5, 10, 0);
  st.clock = setSimTime(st.clock, real, '08:00');
  assert.equal(secOfDayFromMs(displayNowMs(st, real)), 8 * 3600);
  assert.equal(displayNowMs(st, real, true), real);
  st.settings.kiosk = true;
  assert.equal(displayNowMs(st, real), real);
});

/* ---------- 保存・移行 ---------- */
test('保存：schemaVersion 3 への移行（既存データを保持し、実ダイヤは空で試験用ダイヤのまま）', () => {
  const v2 = { schemaVersion: 2, trains: [{ id: 'a', dep: '08:00', dest: { ja: '小倉', en: '' }, platform: '1' }], settings: { boardRows: 6 } };
  const s = migrateState(v2);
  assert.equal(s.schemaVersion, SCHEMA_VERSION);
  assert.equal(s.dataMode, 'sample');
  assert.equal(s.trains.length, 1);
  assert.equal(s.settings.boardRows, 6);
  assert.equal(s.settings.afterLastTrain, 'next');
  assert.equal(s.settings.kiosk, false);
  assert.deepEqual(s.timetable.entries, []);
  assert.deepEqual(s.overrides, {});
  assert.equal(migrateState({ ...v2, settings: { afterLastTrain: 'zzz', kiosk: 'yes' } }).settings.afterLastTrain, 'next');
  assert.equal(migrateState({ dataMode: 'bogus' }).dataMode, 'sample');
});

test('保存：実ダイヤを登録しても試験用ダイヤは残り、相互に切り替えられる', () => {
  const store = createStore(createMemoryStorage(), { key: 'k' });
  store.update((s) => void (s.trains = [normalizeTrain({ dep: '08:00', dest: '架空', platform: '1' })]));
  store.update((s) => {
    s.timetable = normalizeTimetable({ meta: { revisionDate: '2026-03-14', confirmedAt: '2026-12-01' }, entries: day });
    s.dataMode = 'real';
  });
  assert.equal(store.state.trains.length, 1);
  assert.equal(store.state.timetable.entries.length, day.length);
  assert.equal(store.state.timetable.meta.revisionDate, '2026-03-14');
  store.update((s) => void (s.dataMode = 'sample'));
  assert.equal(store.state.timetable.entries.length, day.length);
});

/* ---------- バックアップ ---------- */
test('バックアップ・復元：内容の確認、別駅の警告、不正データの拒否', () => {
  const st = realState(day);
  st.trains = [normalizeTrain({ dep: '08:00', dest: '架空', platform: '1' })];
  st.calendar.dayTypeOverrides['2026-12-30'] = 'holiday';
  const text = backupText(st, { stationId: 'jrkyushu-hakata', edition: 'current', exportedAt: '2026-12-05T00:00:00Z' });
  const obj = makeBackup(st, { stationId: 'jrkyushu-hakata' });
  assert.equal(obj.format, 'stationcore-backup');
  assert.equal(obj.state.clock, undefined);
  const r = parseBackup(text, { stationId: 'jrkyushu-hakata', edition: 'current' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.summary.timetableEntries, day.length);
  assert.equal(r.summary.sampleTrains, 1);
  assert.equal(r.summary.calendarOverrides, 1);
  assert.equal(r.state.dataMode, 'real');
  assert.deepEqual(r.state.timetable.entries, st.timetable.entries);
  assert.ok(parseBackup(text, { stationId: 'other' }).warnings[0].includes('別の駅'));
  assert.equal(parseBackup('{', {}).ok, false);
  assert.equal(parseBackup('{"format":"x"}', {}).ok, false);
  assert.equal(parseBackup(JSON.stringify({ ...obj, schemaVersion: 99 }), {}).ok, false);
});

/* ---------- 路線 ---------- */
test('路線：対象5路線（福北ゆたか線・久大本線を含む）、方面は暫定', () => {
  assert.deepEqual(TARGET_LINE_IDS, ['kagoshima_up', 'kagoshima_down', 'nagasaki', 'kyudai', 'fukuhoku']);
  for (const id of TARGET_LINE_IDS) assert.ok(findLine(id).ja);
  assert.ok(findLine('kyudai').provisional);
  assert.ok(findLine('fukuhoku').provisional);
});

/* ---------- オフライン ---------- */
test('オフライン：sw.js の保存対象に画面を構成する全ファイルが含まれ、実在する', () => {
  const root = new URL('../../', import.meta.url);
  const sw = readFileSync(new URL('sw.js', root), 'utf8');
  const list = [...sw.matchAll(/^\s+'([^']+)',$/gm)].map((m) => m[1]);
  for (const f of list) if (f !== './') assert.ok(existsSync(new URL(f, root)), `${f} がありません`);
  const walk = (dir) =>
    readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(`${dir}${d.name}/`) : [`${dir}${d.name}`]));
  for (const f of walk('js/')) assert.ok(list.includes(f), `${f} が sw.js の保存対象にありません`);
  for (const f of ['index.html', 'board.html', 'display.html', 'console.html']) assert.ok(list.includes(f));
});

/* テスト用ラスタライザ（led.test.mjs と同じ：1文字を塗りつぶした矩形） */
const fakeRaster = {
  raster(ch, h, scaleX = 1) {
    const w = Math.max(1, Math.round((ch.charCodeAt(0) > 0xff ? h : 6) * scaleX));
    return { w, h, bits: new Uint8Array(w * h).fill(ch === ' ' ? 0 : 1), advance: w };
  },
};
