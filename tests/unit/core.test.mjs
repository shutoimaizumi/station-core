import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parseHHMM, formatHHMM, normalizeHHMM, toServiceSec, clockNow, setSimTime, rebaseClock, defaultClockState } from '../../js/core/time.js';
import { normalizeTrain, validateTrain, changePlatform, setStatus } from '../../js/core/model.js';
import { sortTrains, isDeparted, upcomingTrains, rowContent, buildMessages, langAt } from '../../js/core/schedule.js';
import { exportTimetable, importTimetable, mergeTrains, TIMETABLE_FORMAT } from '../../js/core/io.js';
import { createStore, createMemoryStorage, migrateState, STORAGE_KEY } from '../../js/core/store.js';
import { LED_COLORS } from '../../js/core/masters.js';

/** ローカル時刻 h:m:s のミリ秒（日付は固定） */
const at = (h, m, s = 0) => new Date(2026, 11, 5, h, m, s).getTime();
const train = (o) => normalizeTrain({ type: 'local', dest: { ja: '小倉', en: 'Kokura' }, platform: '1', ...o });

/* ---------- time ---------- */
test('parseHHMM / formatHHMM', () => {
  assert.equal(parseHHMM('08:15'), 8 * 3600 + 15 * 60);
  assert.equal(parseHHMM('8:05'), 8 * 3600 + 5 * 60);
  assert.equal(parseHHMM('25:10'), 25 * 3600 + 600);
  assert.equal(parseHHMM('12:34:56'), 12 * 3600 + 34 * 60 + 56);
  assert.ok(Number.isNaN(parseHHMM('12:60')));
  assert.ok(Number.isNaN(parseHHMM('abc')));
  assert.ok(Number.isNaN(parseHHMM(null)));
  assert.equal(formatHHMM(25 * 3600 + 600), '01:10');
  assert.equal(normalizeHHMM('7:03'), '07:03');
  assert.equal(normalizeHHMM('7:3'), null);
});

test('営業日区切りをまたぐ比較', () => {
  assert.equal(toServiceSec(parseHHMM('00:15')), 24 * 3600 + 900);
  assert.equal(toServiceSec(parseHHMM('04:00')), 4 * 3600);
  assert.ok(toServiceSec(parseHHMM('00:15')) > toServiceSec(parseHHMM('23:50')));
});

test('模擬時刻：設定・倍速・一時停止', () => {
  const real0 = at(10, 0);
  let c = setSimTime(defaultClockState(), real0, '08:00');
  assert.equal(clockNow(c, real0), at(8, 0));
  assert.equal(clockNow(c, real0 + 60_000), at(8, 1));
  c = rebaseClock(c, real0 + 60_000, { rate: 10 });
  assert.equal(clockNow(c, real0 + 120_000), at(8, 11));
  c = rebaseClock(c, real0 + 120_000, { paused: true });
  assert.equal(clockNow(c, real0 + 999_000), at(8, 11));
  assert.equal(clockNow({ ...c, mode: 'real' }, 123), 123);
  assert.throws(() => setSimTime(c, real0, '99:99'));
});

/* ---------- model ---------- */
test('列車の正規化と検証', () => {
  const t = normalizeTrain({ dep: '8:05', trainNo: '1001m', type: 'xxx', dest: '小倉', number: '7', delay: '3.4' });
  assert.equal(t.dep, '08:05');
  assert.equal(t.trainNo, '1001M');
  assert.equal(t.type, 'local');
  assert.deepEqual(t.dest, { ja: '小倉', en: '' });
  assert.equal(t.number, 7);
  assert.equal(t.delay, 3);
  assert.ok(t.id);
  assert.deepEqual(validateTrain(t), []);

  const bad = normalizeTrain({ dep: '25:99', platform: 'x', number: 0 });
  const errs = validateTrain(bad);
  assert.ok(errs.some((e) => e.includes('発車時刻')));
  assert.ok(errs.some((e) => e.includes('行先')));
  assert.ok(errs.some((e) => e.includes('番線')));
  assert.ok(errs.some((e) => e.includes('号数')));
});

test('番線変更：元番線の保持と復帰', () => {
  let t = train({ dep: '08:00', platform: '3' });
  t = changePlatform(t, '5');
  assert.equal(t.platform, '5');
  assert.equal(t.originalPlatform, '3');
  t = changePlatform(t, '6');
  assert.equal(t.originalPlatform, '3', '2回目の変更でも元番線は最初の番線');
  t = changePlatform(t, '3');
  assert.equal(t.originalPlatform, null, '元番線に戻すと変更扱いを解除');
});

test('状態変更は時刻を記録する', () => {
  const t = setStatus(train({ dep: '08:00' }), 'departed', 1000);
  assert.equal(t.status, 'departed');
  assert.equal(t.statusAt, 1000);
  assert.equal(setStatus(t, 'none', 2000).statusAt, null);
  assert.equal(setStatus(t, 'bogus', 2000).status, 'none');
});

/* ---------- schedule ---------- */
test('発車時刻順の整列（深夜帯は末尾）', () => {
  const list = [train({ dep: '00:10', trainNo: 'A' }), train({ dep: '23:50', trainNo: 'B' }), train({ dep: '05:00', trainNo: 'C' }), train({ dep: '05:00', trainNo: '1' })];
  assert.deepEqual(sortTrains(list).map((t) => t.trainNo), ['1', 'C', 'B', 'A']);
});

test('発車済み判定', () => {
  const opts = { graceSec: 30, departedHoldSec: 20 };
  const t = train({ dep: '08:00' });
  assert.equal(isDeparted(t, at(7, 59), opts), false);
  assert.equal(isDeparted(t, at(8, 0, 29), opts), false);
  assert.equal(isDeparted(t, at(8, 0, 30), opts), true);
  // 遅延分は残る
  assert.equal(isDeparted({ ...t, delay: 5 }, at(8, 3), opts), false);
  assert.equal(isDeparted({ ...t, delay: 5 }, at(8, 6), opts), true);
  // 停車中は時刻を過ぎても残る
  assert.equal(isDeparted({ ...t, status: 'stopped' }, at(8, 10), opts), false);
  // 発車操作後は保持時間経過で消える
  const d = setStatus(t, 'departed', at(7, 58));
  assert.equal(isDeparted(d, at(7, 58, 10), opts), false);
  assert.equal(isDeparted(d, at(7, 58, 20), opts), true);
  // 運休は遅延に関係なく定刻で消える
  assert.equal(isDeparted({ ...t, cancelled: true, delay: 30 }, at(8, 1), opts), true);
  // 深夜帯：23:59 時点で 00:10 発は未発車
  assert.equal(isDeparted(train({ dep: '00:10' }), at(23, 59), opts), false);
});

test('upcomingTrains は発車済みを除外して整列する', () => {
  const list = [train({ dep: '09:00', trainNo: 'B' }), train({ dep: '07:00', trainNo: 'X' }), train({ dep: '08:30', trainNo: 'A' })];
  assert.deepEqual(upcomingTrains(list, at(8, 0)).map((t) => t.trainNo), ['A', 'B']);
});

test('行表示内容：日本語・英語・遅延・運休・状態', () => {
  const t = train({ dep: '08:08', type: 'ltd_exp', name: { ja: 'ソニック', en: 'Sonic' }, number: 7, dest: { ja: '大分', en: 'Oita' }, platform: '2' });
  const ja = rowContent(t, 'ja');
  assert.equal(ja.type.text, '特急');
  assert.equal(ja.type.color, LED_COLORS.RED);
  assert.equal(ja.name.text, 'ソニック7号');
  assert.equal(ja.dest.text, '大分');
  assert.equal(ja.remark.text, '');
  const en = rowContent(t, 'en');
  assert.equal(en.type.text, 'Ltd.Exp');
  assert.equal(en.name.text, 'Sonic 7');
  assert.equal(en.dest.text, 'Oita');
  assert.equal(rowContent({ ...t, delay: 10 }, 'ja').remark.text, '10分遅れ');
  assert.equal(rowContent({ ...t, delay: 10 }, 'en').remark.text, '10min late');
  assert.equal(rowContent({ ...t, cancelled: true, delay: 10 }, 'ja').remark.text, '運休');
  const ap = rowContent({ ...t, status: 'approach' }, 'ja').remark;
  assert.equal(ap.text, '接近');
  assert.equal(ap.blink, true);
  assert.equal(rowContent({ ...t, status: 'stopped' }, 'ja').remark.text, '停車中');
  assert.equal(rowContent({ ...t, platform: '4', originalPlatform: '2' }, 'ja').platform.color, LED_COLORS.RED);
  // 英語名がない場合は日本語名を使う
  assert.equal(rowContent({ ...t, name: { ja: 'かいおう', en: '' } }, 'en').name.text, 'かいおう 7');
});

test('案内メッセージの自動生成', () => {
  const list = [
    train({ dep: '08:00', type: 'rapid', cancelled: true }),
    train({ dep: '08:10', platform: '5', originalPlatform: '3' }),
    train({ dep: '08:20', delay: 12 }),
    train({ dep: '08:30', delay: 2 }),
  ];
  const ja = buildMessages(list, { enabled: true, ja: 'ご案内', en: 'Info' }, 'ja');
  assert.equal(ja.length, 4);
  assert.match(ja[0].text, /運休/);
  assert.match(ja[1].text, /3番のりばから5番のりばに変更/);
  assert.match(ja[2].text, /約12分遅れ/);
  assert.equal(ja[3].text, 'ご案内');
  const en = buildMessages(list, { enabled: false, ja: 'x', en: 'y' }, 'en');
  assert.equal(en.length, 3);
  assert.match(en[0].text, /cancelled/);
  assert.equal(buildMessages(list, null, 'ja', { autoNotices: false }).length, 0);
});

test('言語交互表示', () => {
  assert.equal(langAt(0, 6, 4), 'ja');
  assert.equal(langAt(5_999, 6, 4), 'ja');
  assert.equal(langAt(6_000, 6, 4), 'en');
  assert.equal(langAt(10_000, 6, 4), 'ja');
  assert.equal(langAt(7_000, 6, 0), 'ja');
});

/* ---------- io ---------- */
test('JSON 入出力の往復', () => {
  const list = [train({ dep: '09:00', trainNo: '2' }), setStatus(train({ dep: '08:00', trainNo: '1', delay: 3 }), 'stopped', 5)];
  const out = exportTimetable(list, { exportedAt: 'x' });
  assert.equal(out.format, TIMETABLE_FORMAT);
  assert.equal(out.meta.fictional, true);
  assert.equal(out.trains[0].trainNo, '1');
  assert.equal('status' in out.trains[0], false, '運用状態は出力しない');
  const back = importTimetable(JSON.stringify(out));
  assert.deepEqual(back.errors, []);
  assert.equal(back.trains.length, 2);
  assert.equal(back.trains[0].delay, 3);
  assert.equal(back.trains[0].status, 'none');
});

test('JSON 入力：不正データの扱い', () => {
  assert.match(importTimetable('{').errors[0], /構文エラー/);
  assert.match(importTimetable('{"a":1}').errors[0], /trains/);
  assert.match(importTimetable({ format: 'other', trains: [] }).errors[0], /未対応/);
  const r = importTimetable([{ dep: '08:00', dest: '小倉', platform: '1' }, { dep: 'x' }, { id: 'same', dep: '09:00', dest: 'a', platform: '2' }, { id: 'same', dep: '10:00', dest: 'b', platform: '2' }]);
  assert.equal(r.trains.length, 3);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /^2件目/);
  assert.equal(new Set(r.trains.map((t) => t.id)).size, 3, 'ID重複は振り直す');
});

test('統合読込：同じ列番・時刻は置き換え', () => {
  const a = [train({ id: 'a', dep: '08:00', trainNo: '1', platform: '1' })];
  const b = [train({ id: 'b', dep: '08:00', trainNo: '1', platform: '2' }), train({ dep: '09:00', trainNo: '2' })];
  const m = mergeTrains(a, b);
  assert.equal(m.length, 2);
  assert.equal(m[0].platform, '2');
  assert.equal(m[0].id, 'a');
});

test('サンプルダイヤ（架空）が妥当で、架空である旨を含む', () => {
  const text = readFileSync(new URL('../../data/sample-timetable.json', import.meta.url), 'utf8');
  const raw = JSON.parse(text);
  assert.equal(raw.meta.fictional, true);
  assert.match(raw.meta.note, /架空/);
  const r = importTimetable(text);
  assert.deepEqual(r.errors, []);
  assert.ok(r.trains.length > 100);
  // 終日にわたり列車がある
  assert.ok(upcomingTrains(r.trains, at(5, 0)).length > 0);
  assert.ok(upcomingTrains(r.trains, at(23, 50)).length > 0);
});

/* ---------- store ---------- */
test('保存・読込・他画面での変更検知', () => {
  const storage = createMemoryStorage();
  const a = createStore(storage);
  const b = createStore(storage);
  let events = 0;
  b.subscribe(() => events++);
  a.update((s) => {
    s.trains.push(train({ dep: '08:00' }));
  });
  assert.equal(a.state.revision, 1);
  assert.equal(b.state.trains.length, 0);
  assert.equal(b.refresh(), true);
  assert.equal(b.state.trains.length, 1);
  assert.equal(events, 1);
  assert.equal(b.refresh(), false);
  // b が古い状態のまま更新しても a の変更を失わない
  a.update((s) => {
    s.message.ja = 'A';
  });
  b.update((s) => {
    s.settings.boardRows = 3;
  });
  const c = createStore(storage);
  assert.equal(c.state.message.ja, 'A');
  assert.equal(c.state.settings.boardRows, 3);
  assert.equal(c.state.revision, 3);
});

test('壊れた保存データ・旧データの移行', () => {
  const storage = createMemoryStorage();
  storage.setItem(STORAGE_KEY, '{broken');
  const s = createStore(storage);
  assert.equal(s.state.trains.length, 0);
  const m = migrateState({ trains: [{ dep: '8:00', dest: '小倉' }], settings: { boardRows: 7 } });
  assert.equal(m.trains[0].dep, '08:00');
  assert.equal(m.settings.boardRows, 7);
  assert.equal(m.settings.langJaSec, 6, '不足する設定は既定値で補完');
});
