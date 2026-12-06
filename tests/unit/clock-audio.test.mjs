/**
 * 時刻モードと音響：自動放送・発車メロディーの扱い、時刻が飛んだときの非遡及、深夜帯・営業日またぎ。列車はすべて架空。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { jstMs, defaultClockState, setSimTime, rebaseClock, switchClockMode } from '../../js/core/time.js';
import { defaultState, migrateState } from '../../js/core/store.js';
import { normalizeTrain } from '../../js/core/model.js';
import { activeTrains } from '../../js/core/timetable.js';
import { defaultAudioConfig, migrateAudioConfig } from '../../js/audio/config.js';
import { autoPolicy, limitForFast, scanWindow, timedEvents, timedEventsAcross, unfired, noticeEvents } from '../../js/audio/scheduler.js';
import { createQueue, admit, MAX_QUEUE } from '../../js/audio/queue.js';

const audioOn = () => {
  const a = defaultAudioConfig();
  a.master = true;
  a.announce.mode = 'auto';
  a.departure.mode = 'melody';
  for (const c of Object.keys(a.channels)) a.channels[c].enabled = true;
  return a;
};
const T0 = jstMs(2026, 12, 5, 9, 0);

test('自動放送の扱い：現在時刻連動・常設表示・模擬 ×1 は通常、手動・停止中は止める、高速は設定による', () => {
  const a = audioOn();
  const real = defaultClockState();
  const sim = (rate, paused = false) => rebaseClock(setSimTime(real, T0, '09:00', 'sim'), T0, { rate, paused });
  assert.equal(autoPolicy(real, false, a), 'normal');
  assert.equal(autoPolicy(sim(60), true, a), 'normal', '常設表示は実時刻');
  assert.equal(autoPolicy(sim(1), false, a), 'normal');
  assert.equal(autoPolicy(setSimTime(real, T0, '09:00', 'manual'), false, a), 'off');
  assert.equal(autoPolicy(sim(1, true), false, a), 'off');
  assert.equal(autoPolicy(sim(10), false, a), 'fast-off', '既定は高速模擬運転で鳴らさない');
  assert.equal(autoPolicy(sim(10), false, { ...a, fastSim: true }), 'fast-throttle');
  assert.equal(autoPolicy(switchClockMode(sim(10), T0, 'real'), false, a), 'normal');
});

test('高速模擬運転の設定：既定 OFF、保存・読み込みで保持、不正値は OFF', () => {
  assert.equal(defaultAudioConfig().fastSim, false);
  assert.equal(migrateAudioConfig({ fastSim: true }).fastSim, true);
  assert.equal(migrateAudioConfig({ fastSim: 'yes' }).fastSim, false);
  assert.equal(migrateState({ audio: { fastSim: true } }).audio.fastSim, true);
  assert.equal(migrateState({}).audio.fastSim, false);
});

test('高速模擬運転の間引き：鳴動中・待ちがあるときは受け付けず、空いていれば優先度の高い 1 件だけ', () => {
  const ev = (priority, atMs) => ({ key: `k${priority}${atMs}`, priority, atMs });
  assert.deepEqual(limitForFast([ev(3, 1), ev(2, 2)], true), []);
  assert.deepEqual(limitForFast([], false), []);
  const r = limitForFast([ev(3, 1), ev(2, 5), ev(2, 4)], false);
  assert.equal(r.length, 1);
  assert.equal(r[0].atMs, 4);
});

test('音声キュー：大量のイベントを入れても蓄積は上限まで、同じキーは重複しない', () => {
  const q = createQueue();
  let n = 0;
  for (let i = 0; i < 500; i++) if (admit(q, { key: `k${i}`, priority: 5, maxWaitSec: 30 }, 0) === 'queued') n++;
  assert.ok(q.waiting.length <= MAX_QUEUE);
  assert.equal(admit(q, { key: 'k3', priority: 5 }, 0), 'duplicate');
  assert.ok(n <= MAX_QUEUE);
});

test('時刻の大幅な変更：進んだ・戻った・長時間の休止のいずれも、間のイベントを鳴らさない', () => {
  const cur = (ms, real) => ({ displayMs: ms, realMs: real, rate: 1 });
  const prev = cur(T0, T0);
  assert.equal(scanWindow(prev, cur(T0 + 3 * 3600e3, T0 + 500)), null, '3 時間先へ設定');
  assert.equal(scanWindow(prev, cur(T0 - 3 * 3600e3, T0 + 500)), null, '3 時間前へ設定');
  assert.equal(scanWindow(prev, cur(T0 + 500, T0 + 3 * 3600e3)), null, '休止（スリープ）');
  assert.equal(scanWindow(prev, { displayMs: T0, realMs: T0 + 500, rate: 0 }), null, '停止中・手動');
  // 倍率の範囲内の進みは走査する
  assert.deepEqual(scanWindow(prev, { displayMs: T0 + 30e3, realMs: T0 + 500, rate: 60 }), { from: T0, to: T0 + 30e3 });
});

test('時刻を飛ばした直後：遅延・運休の変更を新しい通知として放送しない（基準に取り直す）', () => {
  const a = audioOn();
  const t = normalizeTrain({ id: 'x', dep: '10:00', dest: '架空', platform: '1', delay: 8 });
  const ctx = { serviceDate: '2026-12-05', dayStartSec: 4 * 3600 };
  const now = jstMs(2026, 12, 5, 9, 59);
  assert.equal(noticeEvents(a, [t], now, null, ctx).events.length, 0, '基準の取り直しでは放送しない');
  const first = noticeEvents(a, [t], now, null, ctx);
  assert.equal(noticeEvents(a, [t], now + 1000, first.seen, ctx).events.length, 0, '続けて確認しても同じ変更は 1 回も放送しない');
});

test('模擬と実時刻の鳴動記録は別：模擬で鳴らしたキーが、実際の時刻での放送を妨げない（記録の分離は station-audio）', () => {
  const a = audioOn();
  const t = normalizeTrain({ id: 'y', dep: '09:10', dest: '架空', platform: '1' });
  const win = { from: jstMs(2026, 12, 5, 9, 9), to: jstMs(2026, 12, 5, 9, 11) };
  const ev = timedEvents(a, [t], win, { serviceDate: '2026-12-05', dayStartSec: 4 * 3600 });
  assert.ok(ev.some((e) => e.kind === 'departure'));
  const simLog = Object.fromEntries(ev.map((e) => [e.key, 1]));
  assert.equal(unfired(ev, simLog).length, 0, '同じ記録なら鳴らさない');
  assert.equal(unfired(ev, {}).length, ev.length, '別の記録（実時刻）なら鳴らす');
});

test('深夜帯：終電後の翌営業日の始発の放送・発車音響は、前日の深夜に鳴らず、当日の正しい時刻に 1 回鳴る', () => {
  const a = audioOn();
  const st = defaultState();
  st.trains = [
    normalizeTrain({ id: 'first', dep: '05:03', dest: '架空始発', platform: '1' }),
    normalizeTrain({ id: 'late', dep: '00:20', dest: '架空終電', platform: '2' }),
  ];
  const day = 4 * 3600;
  const run = (from, to) => timedEventsAcross(a, (ms) => activeTrains(st, ms), { from, to }, day);
  const deps = (evs) => evs.filter((e) => e.kind === 'departure').map((e) => `${e.key.split('|')[0]}|${e.train.id}`);
  // 12/6 00:19:00〜00:20:30（発車音響は 30 秒前）（営業日は 12/5）：終電 00:20 が鳴り、始発 05:03 は鳴らない
  assert.deepEqual(deps(run(jstMs(2026, 12, 6, 0, 19, 0), jstMs(2026, 12, 6, 0, 20, 30))), ['2026-12-05|late']);
  // 深夜 1:00〜3:59 は何も鳴らない
  assert.deepEqual(run(jstMs(2026, 12, 6, 1, 0), jstMs(2026, 12, 6, 3, 59, 59)), []);
  // 営業日の区切り（4:00）をまたぐ範囲でも、始発は前日に鳴らず、5:03 に 1 回だけ（営業日は 12/6）
  assert.deepEqual(deps(run(jstMs(2026, 12, 6, 3, 59, 59), jstMs(2026, 12, 6, 4, 0, 1))), []);
  assert.deepEqual(deps(run(jstMs(2026, 12, 6, 5, 2, 0), jstMs(2026, 12, 6, 5, 3, 30))), ['2026-12-06|first']);
  // 前日 5:03 のキーと翌日 5:03 のキーは別（毎日鳴る）
  const k1 = run(jstMs(2026, 12, 5, 5, 2, 0), jstMs(2026, 12, 5, 5, 3, 30)).find((e) => e.kind === 'departure').key;
  const k2 = run(jstMs(2026, 12, 6, 5, 2, 0), jstMs(2026, 12, 6, 5, 3, 30)).find((e) => e.kind === 'departure').key;
  assert.notEqual(k1, k2);
});

test('営業日の区切りをまたぐ確認範囲：区切り直前に発車する前営業日の深夜の列車を取りこぼさない', () => {
  const a = audioOn();
  const st = defaultState();
  st.trains = [normalizeTrain({ id: 'n', dep: '03:59', dest: '架空', platform: '1' })]; // 営業日 27:59
  const win = { from: jstMs(2026, 12, 6, 3, 58, 0), to: jstMs(2026, 12, 6, 4, 0, 10) };
  const ev = timedEventsAcross(a, (ms) => activeTrains(st, ms), win, 4 * 3600).filter((e) => e.kind === 'departure');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].key.split('|')[0], '2026-12-05');
});
