/**
 * 簡易ランダム再生モード（登録音源のみ・標準音と音声合成は使わない）。列車はすべて架空。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { jstMs } from '../../js/core/time.js';
import { defaultState, migrateState } from '../../js/core/store.js';
import { normalizeTrain } from '../../js/core/model.js';
import { activeTrains } from '../../js/core/timetable.js';
import { defaultAudioConfig, migrateAudioConfig } from '../../js/audio/config.js';
import { defaultRandomConfig, normalizeRandom, pickSound, chimeDelayMs, chimeStep, randomDepartureEvents, randomSummary } from '../../js/audio/random.js';
import { makeBackup, parseBackup } from '../../js/core/backup.js';
import { readFileSync } from 'node:fs';

test('既定は OFF で、音源は空（音源がなければ無音）', () => {
  const r = defaultAudioConfig().random;
  assert.equal(r.enabled, false);
  assert.deepEqual([r.announce.ids, r.chime.ids], [[], []]);
  assert.deepEqual(randomSummary(r, ['a']), { announce: 0, chime: 0 });
  assert.equal(pickSound([], ['a']), null);
  assert.equal(pickSound(['x'], ['a']), null, '登録されていない音源は選ばない');
});

test('正規化：標準音（builtin:）は取り除く。同じ音源は 2 つのグループに入れない。範囲外は丸める', () => {
  const r = normalizeRandom({
    enabled: true,
    announce: { ids: ['a', 'builtin:chime', 'a', 'b'], volume: 150, leadSec: -5, chancePct: 'x' },
    chime: { ids: ['b', 'c'], intervalMin: 0, randomize: 'yes' },
  });
  assert.deepEqual(r.announce.ids, ['a', 'b']);
  assert.deepEqual(r.chime.ids, ['c']);
  assert.equal(r.announce.volume, 100);
  assert.equal(r.announce.leadSec, 0);
  assert.equal(r.announce.chancePct, 100);
  assert.equal(r.chime.intervalMin, 1);
  assert.equal(r.chime.randomize, false);
  assert.deepEqual(normalizeRandom(null), defaultRandomConfig());
  assert.equal(normalizeRandom({ enabled: 'true' }).enabled, false);
});

test('同じ音源の連続再生を避ける（2 つ以上のとき）。1 つだけなら繰り返す', () => {
  const ids = ['a', 'b', 'c'];
  let last = null;
  for (let i = 0; i < 300; i++) {
    const p = pickSound(ids, ids, last);
    assert.notEqual(p, last);
    last = p;
  }
  assert.equal(pickSound(['a'], ['a'], 'a'), 'a');
  // 全種類が選ばれる
  const seen = new Set();
  let l = null;
  for (let i = 0; i < 200; i++) seen.add((l = pickSound(ids, ids, l)));
  assert.equal(seen.size, 3);
  assert.equal(pickSound(ids, ids, null, () => 0), 'a');
  assert.equal(pickSound(ids, ids, null, () => 0.99), 'c');
});

test('チャイム：一定間隔・ランダム間隔。時刻の飛び・初回・停止中は鳴らさず予定を取り直す', () => {
  const cfg = { intervalMin: 10, randomize: false };
  assert.equal(chimeDelayMs(cfg), 600000);
  assert.equal(chimeDelayMs({ intervalMin: 10, randomize: true }, () => 0), 300000);
  assert.equal(chimeDelayMs({ intervalMin: 10, randomize: true }, () => 1), 900000);
  const t0 = jstMs(2026, 12, 5, 9, 0);
  let r = chimeStep({ nextAt: null }, t0, true, cfg);
  assert.deepEqual([r.fire, r.st.nextAt], [false, t0 + 600000], '初回は鳴らさず予定を立てる');
  r = chimeStep(r.st, t0 + 599000, true, cfg);
  assert.equal(r.fire, false);
  r = chimeStep(r.st, t0 + 600000, true, cfg);
  assert.deepEqual([r.fire, r.st.nextAt], [true, t0 + 1200000]);
  // 時刻が大きく飛んだ（窓なし）：鳴らさず、新しい時刻から数え直す
  const j = chimeStep(r.st, t0 + 5 * 3600e3, false, cfg);
  assert.deepEqual([j.fire, j.st.nextAt], [false, t0 + 5 * 3600e3 + 600000]);
});

test('発車前の放送：発車の指定秒前に 1 回。取り消し・発車済み・翌営業日の列車は対象外。営業日の区切りをまたぐ', () => {
  const st = defaultState();
  st.trains = [
    normalizeTrain({ id: 'a', dep: '09:10', dest: '架空A', platform: '1' }),
    normalizeTrain({ id: 'b', dep: '09:10', dest: '架空B', platform: '2', cancelled: true }),
    normalizeTrain({ id: 'c', dep: '03:59', dest: '架空C', platform: '3' }), // 営業日 27:59
    normalizeTrain({ id: 'd', dep: '05:03', dest: '架空D', platform: '4' }),
  ];
  const rnd = { ...defaultRandomConfig(), enabled: true };
  rnd.announce.leadSec = 30;
  const at = (ms) => activeTrains(st, ms);
  const ev = randomDepartureEvents(rnd, at, { from: jstMs(2026, 12, 5, 9, 9), to: jstMs(2026, 12, 5, 9, 10) }, 4 * 3600);
  assert.deepEqual(ev.map((e) => e.train.id), ['a']);
  assert.equal(ev[0].atMs, jstMs(2026, 12, 5, 9, 9, 30));
  assert.equal(ev[0].channel, 'random');
  assert.equal(ev[0].key, '2026-12-05|a|random');
  // 区切り（4:00）をまたぐ範囲：前営業日の深夜の列車を取りこぼさず、翌営業日の始発は前日に鳴らさない
  const x = randomDepartureEvents(rnd, at, { from: jstMs(2026, 12, 6, 3, 58), to: jstMs(2026, 12, 6, 4, 1) }, 4 * 3600);
  assert.deepEqual(x.map((e) => e.key), ['2026-12-05|c|random']);
  assert.deepEqual(randomDepartureEvents(rnd, at, { from: jstMs(2026, 12, 6, 0, 0), to: jstMs(2026, 12, 6, 3, 58) }, 4 * 3600), []);
  const d = randomDepartureEvents(rnd, at, { from: jstMs(2026, 12, 6, 5, 2), to: jstMs(2026, 12, 6, 5, 3) }, 4 * 3600);
  assert.deepEqual(d.map((e) => e.key), ['2026-12-06|d|random']);
  // OFF・放送用 OFF・窓なし
  assert.deepEqual(randomDepartureEvents({ ...rnd, enabled: false }, at, { from: 0, to: 1 }, 4 * 3600), []);
  assert.deepEqual(randomDepartureEvents({ ...rnd, announce: { ...rnd.announce, enabled: false } }, at, { from: jstMs(2026, 12, 5, 9, 9), to: jstMs(2026, 12, 5, 9, 10) }, 4 * 3600), []);
  assert.deepEqual(randomDepartureEvents(rnd, at, null, 4 * 3600), []);
});

test('保存・移行・バックアップ：旧データは簡易モード OFF。設定は往復し、既存の詳細設定・音源の割り当ては残る', () => {
  const old = migrateState({ schemaVersion: 5, audio: { master: true, rules: [{ kind: 'melody', soundId: 'usr_x' }] } });
  assert.equal(old.audio.random.enabled, false);
  assert.equal(old.audio.master, true);
  assert.equal(old.audio.rules.length, 1);
  const st = defaultState();
  st.audio.random = normalizeRandom({ enabled: true, announce: { ids: ['usr_a'], volume: 40 }, chime: { ids: ['usr_b'], intervalMin: 5, randomize: true } });
  const r = parseBackup(JSON.stringify(makeBackup(st, { stationId: 'jrkyushu-hakata' })), { stationId: 'jrkyushu-hakata' });
  assert.ok(r.ok);
  assert.deepEqual(r.state.audio.random, st.audio.random);
  assert.equal(migrateAudioConfig({ random: { enabled: true } }).random.enabled, true);
});

test('標準合成音・音声合成を使わない：ランダム再生のコードは synth・音声合成・builtin 音源を参照しない', () => {
  const src = readFileSync(new URL('../../js/audio/random.js', import.meta.url), 'utf8');
  assert.ok(!/synth|speechSynthesis|SpeechSynthesis|builtin:(chime|bell|melody)/.test(src.replace(/builtin:\W/g, '').replace(/標準の合成音（builtin:）/g, '')));
  const eng = readFileSync(new URL('../../js/audio/engine.js', import.meta.url), 'utf8');
  const i = eng.indexOf("if (item.channel === 'random')");
  const block = eng.slice(i, eng.indexOf('return;', i));
  assert.ok(block.includes('userBuffer') && !/this\.buffer\(|speak|synthes/.test(block));
});
