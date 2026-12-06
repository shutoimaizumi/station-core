/**
 * 時刻モード（現在時刻連動・手動時刻設定・模擬時刻運転）
 * ダイヤの選択（試験用・実ダイヤ）とは独立して、日本標準時（JST）で動くこと。列車データはすべて架空。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  jstMs, jstParts, serviceDateOf, defaultClockState, normalizeClock, clockNow, clockLabel, isRealClock,
  switchClockMode, setSimTime, rebaseClock, secOfDayFromMs,
} from '../../js/core/time.js';
import { defaultState, migrateState } from '../../js/core/store.js';
import { normalizeTrain, SCHEMA_VERSION } from '../../js/core/model.js';
import { boardTrains, activeTrains, displayNowMs, rolloverOps, isOpDateStale } from '../../js/core/timetable.js';
import { scanWindow } from '../../js/audio/scheduler.js';
import { makeBackup, parseBackup } from '../../js/core/backup.js';

const sampleState = () => {
  const s = defaultState();
  s.trains = [
    normalizeTrain({ id: 'a', dep: '05:03', dest: '架空A', platform: '1' }),
    normalizeTrain({ id: 'b', dep: '12:00', dest: '架空B', platform: '2' }),
    normalizeTrain({ id: 'c', dep: '23:50', dest: '架空C', platform: '3' }),
    normalizeTrain({ id: 'd', dep: '00:20', dest: '架空D', platform: '4' }),
  ];
  return s;
};

test('既定は現在時刻連動で、倍率や停止の影響を受けない', () => {
  const c = defaultClockState();
  assert.equal(c.mode, 'real');
  assert.equal(clockNow(c, 12345), 12345);
  assert.equal(clockLabel(c), '現在時刻連動');
  assert.ok(!/×/.test(clockLabel({ ...c, rate: 1, paused: false })), '現在時刻連動中は「模擬時刻 ×1」を出さない');
  assert.equal(migrateState({}).clock.mode, 'real');
  assert.equal(defaultState().clock.mode, 'real');
});

test('手動時刻設定は止まり、模擬時刻運転は倍率で進む', () => {
  const real = jstMs(2026, 12, 5, 10, 0);
  const m = setSimTime(defaultClockState(), real, '08:00:00', 'manual');
  assert.equal(m.mode, 'manual');
  assert.equal(secOfDayFromMs(clockNow(m, real + 3600e3)), 8 * 3600);
  const s = setSimTime(defaultClockState(), real, '08:00:00', 'sim');
  assert.equal(secOfDayFromMs(clockNow(rebaseClock(s, real, { rate: 60 }), real)), 8 * 3600);
  const fast = rebaseClock(s, real, { rate: 60 });
  assert.equal(secOfDayFromMs(clockNow(fast, real + 60e3)), 9 * 3600);
  assert.equal(clockLabel(fast), '模擬時刻運転 ×60');
  assert.equal(clockLabel(rebaseClock(fast, real, { paused: true })), '模擬時刻運転（停止中）');
  assert.equal(clockLabel(m), '手動時刻設定');
});

test('モード切替：手動・模擬へは表示中の時刻から始まり、現在時刻連動へ戻すと倍率・停止が解除される', () => {
  const real = jstMs(2026, 12, 5, 10, 30, 15);
  let c = switchClockMode(defaultClockState(), real, 'manual');
  assert.equal(clockNow(c, real + 5000), real);
  c = switchClockMode(c, real + 1000, 'sim');
  assert.equal(clockNow(c, real + 1000), real);
  c = rebaseClock(c, real + 1000, { rate: 30, paused: true });
  const back = switchClockMode(c, real + 2000, 'real');
  assert.equal(back.mode, 'real');
  assert.equal(back.rate, 1);
  assert.equal(back.paused, false);
  assert.equal(clockNow(back, real + 9999), real + 9999);
  assert.equal(switchClockMode(c, real, 'bogus'), c);
});

test('保存：不正な時計は現在時刻連動に戻り、旧版の sim は保持される', () => {
  assert.equal(normalizeClock({ mode: 'bogus' }).mode, 'real');
  assert.equal(normalizeClock({ mode: 'sim', anchorSim: 0 }).mode, 'real'); // 基準時刻がない
  assert.equal(normalizeClock({ mode: 'sim', anchorReal: 1, anchorSim: 5e11, rate: -3 }).rate, 1);
  const old = migrateState({ schemaVersion: 5, clock: { mode: 'sim', anchorReal: 1e12, anchorSim: 1.0e12, rate: 5, paused: true } });
  assert.equal(old.clock.mode, 'sim');
  assert.equal(old.clock.rate, 5);
  assert.equal(old.clock.paused, true);
  assert.equal(old.schemaVersion, SCHEMA_VERSION);
  assert.equal(migrateState({ clock: { mode: 'manual', anchorReal: 1, anchorSim: 1.7e12 } }).clock.mode, 'manual');
  assert.equal(isRealClock({ mode: 'weird' }), true);
});

test('日本標準時：端末のタイムゾーンに依存しない', () => {
  const instant = Date.UTC(2026, 11, 5, 15, 30); // JST 2026-12-06 00:30
  const saved = process.env.TZ;
  try {
    for (const tz of ['UTC', 'America/Los_Angeles', 'Asia/Kolkata', 'Pacific/Auckland']) {
      process.env.TZ = tz;
      const p = jstParts(instant);
      assert.deepEqual([p.year, p.month, p.day, p.hour, p.minute], [2026, 12, 6, 0, 30], tz);
      assert.equal(serviceDateOf(instant, 4 * 3600), '2026-12-05', tz); // 4 時前は前営業日
      assert.equal(secOfDayFromMs(clockNow(setSimTime(defaultClockState(), instant, '09:00', 'manual'), instant)), 9 * 3600, tz);
    }
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
});

test('試験用（架空）ダイヤ：24 時間連続して表示でき、終電後は翌営業日の始発から続く', () => {
  const s = sampleState();
  const at = (h, m) => boardTrains(s, jstMs(2026, 12, 6, h, m));
  assert.deepEqual(at(0, 30).map((t) => t.dep), ['05:03', '12:00', '23:50', '00:20'], '深夜も空にならない');
  assert.ok(at(0, 30).every((t) => t.nextDay), '翌営業日の列車');
  assert.equal(at(0, 30)[0].id, 'a@2026-12-06');
  assert.equal(at(3, 59)[0].nextDay, true);
  assert.equal(at(4, 0)[0].dep, '05:03'); // 4 時に営業日が替わり当日分へ
  assert.equal(at(4, 0)[0].nextDay, undefined);
  assert.equal(at(12, 1)[0].dep, '23:50');
  assert.equal(at(23, 55)[0].dep, '00:20'); // 23:50 は発車済み、00:20 は同じ営業日の深夜便
  // 1 日を 1 分刻みで走査して、一度も空にならない
  for (let m = 0; m < 24 * 60; m++) assert.ok(boardTrains(s, jstMs(2026, 12, 6, 0, 0) + m * 60e3).length > 0, `${m} 分`);
  s.settings.afterLastTrain = 'blank';
  assert.equal(at(1, 0).length, 0);
});

test('営業日が替わると、前の営業日の係員操作（運休・遅延・発車済）は持ち越さない', () => {
  const s = sampleState();
  s.trains[1] = { ...s.trains[1], cancelled: true, delay: 12, status: 'departed', statusAt: 1, originalPlatform: '7', platform: '2', originalDest: { ja: '元', en: '' }, dest: { ja: '架空B', en: '' } };
  const d1 = jstMs(2026, 12, 5, 9, 0);
  const d2 = jstMs(2026, 12, 6, 9, 0);
  // opDate 未設定の旧データは内容を変えず、営業日だけ記録する
  assert.equal(isOpDateStale(s, d1), false);
  assert.equal(rolloverOps(s, d1), true);
  assert.equal(s.opDate, '2026-12-05');
  assert.equal(s.trains[1].cancelled, true);
  assert.equal(rolloverOps(s, d1), false);
  // 同じ営業日（翌日 0:30 も営業日は前日）はそのまま
  assert.equal(isOpDateStale(s, jstMs(2026, 12, 6, 0, 30)), false);
  // 翌営業日：表示側は書き込まずに初期状態で見せ、操作卓の整理で保存する
  assert.equal(isOpDateStale(s, d2), true);
  const view = activeTrains(s, d2).find((t) => t.id === 'b');
  assert.deepEqual([view.cancelled, view.delay, view.status, view.platform, view.dest.ja], [false, 0, 'none', '7', '元']);
  assert.equal(s.trains[1].cancelled, true, '表示のための計算では状態を書き換えない');
  assert.equal(rolloverOps(s, d2), true);
  assert.equal(s.trains[1].cancelled, false);
  assert.equal(s.opDate, '2026-12-06');
  assert.equal(activeTrains(s, d2), s.trains);
});

test('長時間稼働：現在時刻連動は実時刻と常にずれず、模擬時刻運転も基準からの計算でずれが蓄積しない', () => {
  const t0 = jstMs(2026, 12, 5, 8, 0);
  const real = defaultClockState();
  const sim = rebaseClock(setSimTime(defaultClockState(), t0, '08:00:00', 'sim'), t0, { rate: 10 });
  for (const days of [1, 7, 30, 365]) {
    const t = t0 + days * 86400e3 + 123;
    assert.equal(clockNow(real, t), t);
    assert.equal(clockNow(sim, t), t0 + (t - t0) * 10);
  }
});

test('スリープ復帰：現在時刻連動は復帰時に実時刻へ追いつき、音響は飛んだ時間を遡って鳴らさない', () => {
  const st = defaultState();
  const before = jstMs(2026, 12, 5, 9, 0);
  const after = before + 3 * 3600e3; // 3 時間スリープ
  assert.equal(displayNowMs(st, after), after);
  const prev = { displayMs: displayNowMs(st, before), realMs: before, rate: 1 };
  const cur = { displayMs: displayNowMs(st, after), realMs: after, rate: 1 };
  assert.equal(scanWindow(prev, cur), null);
  // 通常の刻み（250 ms〜数秒）は走査される
  const next = { displayMs: before + 1000, realMs: before + 1000, rate: 1 };
  assert.deepEqual(scanWindow(prev, next), { from: before, to: before + 1000 });
});

test('常設表示（キオスク）は時刻モードにかかわらず実時刻。音響・表示は同じ時刻基準（displayNowMs）を使う', () => {
  const st = defaultState();
  const real = jstMs(2026, 12, 5, 9, 0);
  st.clock = setSimTime(st.clock, real, '03:00', 'manual');
  assert.equal(secOfDayFromMs(displayNowMs(st, real)), 3 * 3600);
  assert.equal(displayNowMs(st, real, true), real);
  st.settings.kiosk = true;
  assert.equal(displayNowMs(st, real), real);
});

test('バックアップ：時計は含めず、復元後は現在時刻連動。操作の営業日は保持される', () => {
  const st = sampleState();
  st.opDate = '2026-12-05';
  st.clock = setSimTime(st.clock, jstMs(2026, 12, 5, 9, 0), '03:00', 'manual');
  const text = JSON.stringify(makeBackup(st, { stationId: 'jrkyushu-hakata' }));
  const r = parseBackup(text, { stationId: 'jrkyushu-hakata' });
  assert.ok(r.ok, r.errors.join());
  assert.equal(r.state.clock.mode, 'real');
  assert.equal(r.state.opDate, '2026-12-05');
  assert.equal(r.state.trains.length, 4);
});

test('既存データの保持：schemaVersion 5 の保存データは列車・案内文・設定がそのまま残る', () => {
  const old = { schemaVersion: 5, trains: [{ id: 'x', dep: '08:00', dest: { ja: '架空', en: '' }, platform: '2', delay: 3 }], message: { ja: '案内', en: 'm', color: 1, enabled: true }, settings: { boardRows: 6, kiosk: true } };
  const s = migrateState(old);
  assert.equal(s.trains[0].delay, 3);
  assert.equal(s.message.ja, '案内');
  assert.equal(s.settings.boardRows, 6);
  assert.equal(s.settings.kiosk, true);
  assert.equal(s.settings.hideStatus, false);
  assert.equal(s.opDate, null);
  assert.equal(s.clock.mode, 'real');
});
