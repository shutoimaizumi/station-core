/**
 * Phase 3：音響・常設インテリア機能の単体テスト（DOM非依存部分）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { jstMs, secOfDayFromMs } from '../../js/core/time.js';
import { defaultState, migrateState } from '../../js/core/store.js';
import {
  defaultAudioConfig, migrateAudioConfig, channelEnabled, shouldAnnounceTrain, shouldPlayDeparture, trainMatchesTarget,
  isNightMuted, inTimeWindow, resolveSound,
} from '../../js/audio/config.js';
import { announcementText, spokenTime, spokenTrain } from '../../js/audio/texts.js';
import { scanWindow, timedEvents, noticeEvents, pruneFiredLog, unfired, FIRED_MAX } from '../../js/audio/scheduler.js';
import { createQueue, admit, finish } from '../../js/audio/queue.js';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { AudioEngine } from '../../js/audio/engine.js';
import { normalizeRule, BUILTIN_SOUNDS, builtinFor } from '../../js/audio/config.js';
import { tryLead, releaseLead } from '../../js/audio/leader.js';
import { createMemoryStorage } from '../../js/core/store.js';
import { dimOpacity, reloadDue, migrateInterior, restoreTarget, autostartUrl, parseAutostart } from '../../js/core/interior.js';

const T = (o = {}) => ({ id: 't1', trainNo: '2011M', type: 'local', name: { ja: '', en: '' }, number: null, dep: '09:10', dest: { ja: '久留米', en: '' }, platform: '5', originalPlatform: null, delay: 0, cancelled: false, status: 'none', statusAt: null, line: 'kagoshima_down', ...o });
const ON = (o = {}) => {
  const a = migrateAudioConfig({ master: true, announce: { mode: 'all' }, channels: { announcement: { enabled: true }, melody: { enabled: true }, flapSound: { enabled: true } } });
  return Object.assign(a, o);
};
const CTX = { serviceDate: '2026-12-05', dayStartSec: 4 * 3600 };
const at = (h, m, s = 0) => jstMs(2026, 12, 5, h, m, s);

test('音響：初期設定はすべて OFF、旧設定から移行しても OFF のまま', () => {
  const a = defaultState().audio;
  assert.equal(a.master, false);
  for (const c of Object.values(a.channels)) assert.equal(c.enabled, false);
  assert.equal(a.night.enabled, false);
  assert.equal(migrateState({ audio: { master: true, announce: { mode: 'limited' }, channels: { melody: { enabled: true, volume: 30 } } } }).audio.channels.melody.volume, 30);
  assert.equal(migrateState({ trains: [] }).audio.master, false);
  assert.equal(migrateState({ trains: [] }).interior.keepAwake, false);
});

test('音響：放送対象の指定（全列車・優等のみ・条件指定・手動）', () => {
  const a = ON();
  assert.equal(shouldAnnounceTrain(a, T()), true);
  a.announce.mode = 'limited';
  assert.equal(shouldAnnounceTrain(a, T()), false);
  assert.equal(shouldAnnounceTrain(a, T({ type: 'ltd_exp' })), true);
  a.announce.mode = 'custom';
  a.announce.filter = { types: ['local'], lines: [], platforms: ['5'], trainNos: ['2011M'] };
  assert.equal(shouldAnnounceTrain(a, T()), true);
  assert.equal(shouldAnnounceTrain(a, T({ platform: '3' })), false);
  assert.equal(shouldAnnounceTrain(a, T({ trainNo: '9' })), false);
  a.announce.mode = 'manual';
  assert.equal(trainMatchesTarget(a, T()), false);
  a.announce.mode = 'all';
  a.master = false;
  assert.equal(shouldAnnounceTrain(a, T()), false);
});

test('音響：夜間消音は日付をまたぐ時刻帯でも判定できる', () => {
  assert.equal(inTimeWindow(23 * 3600, '22:00', '06:00'), true);
  assert.equal(inTimeWindow(3 * 3600, '22:00', '06:00'), true);
  assert.equal(inTimeWindow(12 * 3600, '22:00', '06:00'), false);
  assert.equal(inTimeWindow(6 * 3600, '22:00', '06:00'), false);
  const a = ON();
  a.night = { enabled: true, from: '23:00', to: '06:00' };
  assert.equal(isNightMuted(a, secOfDayFromMs(jstMs(2026, 12, 5, 23, 30))), true);
  assert.equal(isNightMuted(a, secOfDayFromMs(jstMs(2026, 12, 5, 10, 0))), false);
  a.night.enabled = false;
  assert.equal(isNightMuted(a, 23.5 * 3600), false);
});

test('音響：音源の割り当て（番線＋種別 → 番線 → 種別 → 条件なし → 標準音）', () => {
  const rules = [
    { id: 'a', kind: 'melody', platform: '', type: '', soundId: 'usr_all' },
    { id: 'b', kind: 'melody', platform: '', type: 'ltd_exp', soundId: 'usr_type' },
    { id: 'c', kind: 'melody', platform: '5', type: '', soundId: 'usr_plat' },
    { id: 'd', kind: 'melody', platform: '5', type: 'ltd_exp', soundId: 'usr_both', startSec: 2, endSec: 8 },
  ];
  assert.equal(resolveSound(rules, 'melody', T({ platform: '5', type: 'ltd_exp' })).soundId, 'usr_both');
  assert.equal(resolveSound(rules, 'melody', T({ platform: '5' })).soundId, 'usr_plat');
  assert.equal(resolveSound(rules, 'melody', T({ platform: '3', type: 'ltd_exp' })).soundId, 'usr_type');
  assert.equal(resolveSound(rules, 'melody', T({ platform: '3' })).soundId, 'usr_all');
  assert.equal(resolveSound([], 'melody', T()).soundId, '');
  assert.equal(resolveSound(rules, 'bell', T()).soundId, '');
  assert.deepEqual([resolveSound(rules, 'melody', T({ platform: '5', type: 'ltd_exp' })).startSec, resolveSound(rules, 'melody', T({ platform: '5', type: 'ltd_exp' })).endSec], [2, 8]);
});

test('音響：保存データの正規化（不正値・範囲外を補正し、権利のない音源参照を作らない）', () => {
  const a = migrateAudioConfig({ master: true, announce: { timing: { approachSec: 99999, guidanceSec: -5 }, delayMin: 0 }, departure: { bellDurationSec: 9999, mode: 'x' }, rules: [{ kind: 'zzz', soundId: 'a' }, { kind: 'bell', soundId: '' }, { kind: 'bell', soundId: 'usr_1' }], night: { from: '25:99' } });
  assert.equal(a.announce.timing.approachSec, 1800);
  assert.equal(a.announce.timing.guidanceSec, 0);
  assert.equal(a.announce.delayMin, 1);
  assert.equal(a.departure.bellDurationSec, 120);
  assert.equal(a.departure.mode, 'bell');
  assert.equal(a.rules.length, 1);
  assert.equal(a.night.from, '23:00');
});

test('放送文：読み上げ用の時刻・列車名・差し込み', () => {
  assert.equal(spokenTime('09:05'), '9時5分');
  assert.equal(spokenTime('10:00'), '10時');
  assert.equal(spokenTrain(T()), '普通列車');
  assert.equal(spokenTrain(T({ type: 'ltd_exp', name: { ja: 'ソニック' }, number: 12 })), '特急、ソニック12号');
  assert.match(announcementText('approach', T()), /5番のりば.*久留米行き/);
  assert.match(announcementText('platform', T({ platform: '6', originalPlatform: '5' })), /5番のりばから、6番のりば/);
  assert.equal(announcementText('cancel', T(), { cancel: '{dest}行き運休' }), '久留米行き運休');
});

test('スケジューラ：確認範囲は、初回・休止復帰・時刻の飛びでは作らない', () => {
  const p = { displayMs: 1000, realMs: 1000 };
  assert.equal(scanWindow(null, p), null);
  assert.deepEqual(scanWindow(p, { displayMs: 1500, realMs: 1500, rate: 1 }), { from: 1000, to: 1500 });
  assert.equal(scanWindow(p, { displayMs: 61000, realMs: 61000, rate: 1 }), null); // 休止復帰
  assert.equal(scanWindow(p, { displayMs: 1000 + 3600e3, realMs: 1500, rate: 1 }), null); // 模擬時刻を進めた
  assert.deepEqual(scanWindow(p, { displayMs: 1000 + 30000, realMs: 1500, rate: 60 }), { from: 1000, to: 31000 }); // ×60 は通常の進み
  assert.equal(scanWindow(p, { displayMs: 900, realMs: 1500, rate: 1 }), null); // 時刻が戻った
});

test('スケジューラ：発車案内・接近・発車ベルを秒単位の指定どおりに生成し、範囲外は生成しない', () => {
  const a = ON();
  a.announce.timing = { approachSec: 90, guidanceSec: 300, noticeLeadSec: 3600 };
  a.departure = { mode: 'bell', startOffsetSec: -30, bellDurationSec: 10, useFilter: false };
  const tr = [T()];
  const ev = (f, t) => timedEvents(a, tr, { from: f, to: t }, CTX).map((e) => e.kind);
  assert.deepEqual(ev(at(9, 4, 59), at(9, 5, 0)), ['guidance']); // 09:10 の 300 秒前
  assert.deepEqual(ev(at(9, 5, 0), at(9, 8, 29)), []); // (from, to] で重複しない
  assert.deepEqual(ev(at(9, 8, 29), at(9, 8, 30)), ['approach']);
  assert.deepEqual(ev(at(9, 9, 29), at(9, 9, 30)), ['departure']);
  assert.deepEqual(ev(at(9, 9, 31), at(9, 12, 0)), []);
  // 遅延は見込み発車時刻を基準にする
  const late = [T({ delay: 3 })];
  assert.deepEqual(timedEvents(a, late, { from: at(9, 12, 29), to: at(9, 12, 30) }, CTX).map((e) => e.kind), ['departure']);
  // 運休・音響 OFF・消音では生成しない
  assert.deepEqual(timedEvents(a, [T({ cancelled: true })], { from: at(9, 0), to: at(9, 20) }, CTX), []);
  a.master = false;
  assert.deepEqual(timedEvents(a, tr, { from: at(9, 0), to: at(9, 20) }, CTX), []);
  // 深夜（営業日をまたぐ 00:10 発）
  const a2 = ON();
  const night = [T({ id: 'n', dep: '00:10' })];
  const evs = timedEvents(a2, night, { from: jstMs(2026, 12, 6, 0, 4, 59), to: jstMs(2026, 12, 6, 0, 5, 0) }, CTX);
  assert.deepEqual(evs.map((e) => e.kind), ['guidance']);
});

test('スケジューラ：「接近」操作でも接近放送を 1 回だけ（同じキー）', () => {
  const a = ON();
  const t = T({ status: 'approach', statusAt: at(9, 6, 0) });
  const e = timedEvents(a, [t], { from: at(9, 5, 59), to: at(9, 6, 1) }, CTX);
  assert.deepEqual(e.map((x) => x.kind), ['approach']);
  assert.equal(e[0].key, '2026-12-05|t1|approach');
});

test('スケジューラ：遅延・運休・番線変更は、開く前からあるものを放送せず、新しい変更だけを 1 回放送', () => {
  const a = ON();
  const base = [T({ delay: 8 })];
  const now = at(9, 0);
  const first = noticeEvents(a, base, now, null, CTX);
  assert.equal(first.events.length, 0); // 初回は基準として記録するだけ
  const same = noticeEvents(a, base, now + 500, first.seen, CTX);
  assert.equal(same.events.length, 0);
  const changed = [T({ delay: 8, cancelled: false, platform: '6', originalPlatform: '5' }), T({ id: 't2', dep: '09:30', cancelled: true })];
  const r = noticeEvents(a, changed, now + 1000, same.seen, CTX);
  assert.deepEqual(r.events.map((e) => e.kind).sort(), ['cancel', 'platform']); // 遅延 8 分は開く前からあったため放送しない
  assert.equal(noticeEvents(a, changed, now + 1500, r.seen, CTX).events.length, 0); // 同じ変更は再度放送しない
  // 遅延時分が変わったら新しい変更として放送
  const worse = [T({ delay: 12, platform: '6', originalPlatform: '5' })];
  assert.deepEqual(noticeEvents(a, worse, now + 2000, r.seen, CTX).events.map((e) => e.kind), ['delay']);
  // 発車時刻を過ぎた列車・手動のみ・OFF は放送しない
  assert.equal(noticeEvents(a, changed, at(9, 40), r.seen, CTX).events.length, 0);
  a.announce.mode = 'manual';
  assert.equal(noticeEvents(a, worse, now, new Set(), CTX).events.length, 0);
});

test('スケジューラ：鳴動記録（再読み込み後の重複防止、古い記録の削除、上限）', () => {
  const a = ON();
  const evs = timedEvents(a, [T()], { from: at(9, 0), to: at(9, 20) }, CTX);
  assert.ok(evs.length >= 2);
  const log = { [evs[0].key]: 1000 };
  assert.equal(unfired(evs, log).some((e) => e.key === evs[0].key), false);
  assert.equal(unfired(evs, log).length, evs.length - 1);
  const now = 100 * 3600e3;
  const pruned = pruneFiredLog({ old: now - 40 * 3600e3, fresh: now - 1000 }, now);
  assert.deepEqual(Object.keys(pruned), ['fresh']);
  const big = {};
  for (let i = 0; i < FIRED_MAX + 50; i++) big[`k${i}`] = now - i;
  assert.equal(Object.keys(pruneFiredLog(big, now)).length, FIRED_MAX);
});

test('順番待ち：同時に 1 つ、優先度順、重複排除、期限切れは省略、優先度の高い音は遅延・案内の放送に割り込む', () => {
  const q = createQueue();
  const it = (key, priority, maxWaitSec = 30) => ({ key, priority, maxWaitSec });
  assert.equal(admit(q, it('g1', 5), 0), 'play');
  assert.equal(admit(q, it('g1', 5), 0), 'duplicate');
  assert.equal(admit(q, it('d1', 3, 5), 100), 'preempt'); // 発車音響は案内放送に割り込む
  assert.equal(q.current.key, 'd1');
  assert.equal(admit(q, it('a1', 2, 30), 200), 'queued'); // 接近は発車音響に割り込まない
  assert.equal(admit(q, it('c1', 1, 30), 300), 'queued');
  assert.equal(q.waiting[0].key, 'c1'); // 優先度順
  assert.equal(admit(q, it('c1', 1), 400), 'duplicate');
  assert.equal(finish(q, 1000, 'd1').next.key, 'c1');
  const r = finish(q, 40_000, 'c1'); // a1 は 30 秒の待ち上限を過ぎた
  assert.equal(r.next, null);
  assert.deepEqual(r.expired.map((e) => e.key), ['a1']);
  assert.equal(admit(q, it('m', 0), 0), 'play');
  assert.equal(admit(q, it('m2', 0), 0), 'preempt'); // 手動は常に割り込む
});

test('標準の生成音は使わない：割り当てがなければ無音、旧版の builtin 割り当ては無効', () => {
  assert.deepEqual([...BUILTIN_SOUNDS], []);
  assert.equal(builtinFor('bell'), null);
  for (const kind of ['bell', 'melody', 'chime', 'flap']) assert.equal(resolveSound([], kind, T()).soundId, '');
  assert.equal(normalizeRule({ kind: 'bell', soundId: 'builtin:bell' }), null);
  const a = migrateAudioConfig({ master: true, rules: [{ id: 'x', kind: 'chime', soundId: 'builtin:chime' }, { id: 'y', kind: 'chime', soundId: 'usr_ok' }] });
  assert.deepEqual(a.rules.map((r) => r.soundId), ['usr_ok']);
});

test('標準の生成音・音声合成は再生しない：エンジンは builtin・未登録に対して無音（null）で、音声合成を持たない', async () => {
  const e = new AudioEngine({ getAudio: () => ({}) });
  assert.equal(await e.buffer('builtin:bell', 'bell'), null);
  assert.equal(await e.buffer('', 'melody'), null);
  assert.equal(await e.userBuffer('builtin:flap'), null);
  assert.equal(e.tts, null);
  assert.equal(e.voice(), null);
  assert.deepEqual(e.japaneseVoices(), []);
  const h = e.speak('テスト', 1);
  await h.finished; // 即座に終わる（何も鳴らさない）
});

test('全呼び出し経路の静的検査：生成音・音声合成の API をソースに含まない（js/ 配下）', () => {
  const bad = /createOscillator|OscillatorNode|speechSynthesis|SpeechSynthesisUtterance|synthesize\(|from '\.\.?\/(?:audio\/)?synth\.js'|buf\[i\]\s*=\s*Math\.sin/;
  const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  const root = new URL('../../js', import.meta.url).pathname;
  const hits = [];
  for (const f of walk(root).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    if (bad.test(src)) hits.push(f);
  }
  assert.deepEqual(hits, []);
  assert.ok(!existsSync(join(root, 'audio/synth.js')));
});

test('音響の担当画面：同時に 1 画面だけ、途絶えたら引き継ぐ', () => {
  const st = createMemoryStorage();
  assert.equal(tryLead(st, 'k', 'A', 1000), true);
  assert.equal(tryLead(st, 'k', 'B', 2000), false);
  assert.equal(tryLead(st, 'k', 'A', 3000), true); // 更新
  assert.equal(tryLead(st, 'k', 'B', 8000), false);
  assert.equal(tryLead(st, 'k', 'B', 3000 + 7000), true); // 記録が途絶えた
  releaseLead(st, 'k', 'A');
  assert.equal(tryLead(st, 'k', 'A', 10500), false); // 他人の記録は消さない
  releaseLead(st, 'k', 'B');
  assert.equal(tryLead(st, 'k', 'A', 10600), true);
});

test('常設インテリア：夜間輝度調整・定時再読み込み・自動復元の判定', () => {
  const i = migrateInterior({ dim: { enabled: true, from: '22:00', to: '06:00', level: 200 }, dailyReload: { enabled: true, at: '03:30' } });
  assert.equal(i.dim.level, 90);
  assert.equal(dimOpacity(i, 23 * 3600), 0.9);
  assert.equal(dimOpacity(i, 12 * 3600), 0);
  assert.equal(dimOpacity(migrateInterior({}), 23 * 3600), 0);
  assert.equal(migrateInterior(null).keepAwake, false);
  // 再読み込み：読込後に 03:30 を迎え、10 分以上稼働していれば true
  const loaded = jstMs(2026, 12, 5, 20, 0);
  assert.equal(reloadDue(i, loaded, jstMs(2026, 12, 5, 23, 0)), false);
  assert.equal(reloadDue(i, loaded, jstMs(2026, 12, 6, 3, 31)), true);
  assert.equal(reloadDue(i, jstMs(2026, 12, 6, 3, 31, 30), jstMs(2026, 12, 6, 3, 35)), false); // 再読み込み直後は繰り返さない
  assert.equal(reloadDue(migrateInterior({}), loaded, jstMs(2026, 12, 6, 3, 31)), false);
  // 自動復元
  assert.equal(autostartUrl('/station-core/board.html', '?station=jrkyushu-hakata&kiosk=1&embed=1'), 'board.html?station=jrkyushu-hakata&kiosk=1');
  assert.equal(autostartUrl('/station-core/console.html', ''), null);
  const saved = parseAutostart(JSON.stringify({ url: 'board.html?kiosk=1' }));
  assert.equal(parseAutostart('{"url":"https://evil.example/"}'), null);
  assert.equal(restoreTarget(saved, { pathname: '/x/board.html', search: '', navigationType: 'navigate' }), 'board.html?kiosk=1');
  assert.equal(restoreTarget(saved, { pathname: '/x/board.html', search: '?screen=A', navigationType: 'navigate' }), null);
  assert.equal(restoreTarget(saved, { pathname: '/x/board.html', search: '', navigationType: 'reload' }), null);
  assert.equal(restoreTarget(null, { pathname: '/x/board.html', search: '', navigationType: 'navigate' }), null);
});

test('音響：表示内容は音声設定に依存しない／発車音響は運休の列車に鳴らさない', () => {
  const a = ON();
  assert.equal(shouldPlayDeparture(a, T()), true);
  assert.equal(shouldPlayDeparture(a, T({ cancelled: true })), false);
  a.departure.mode = 'off';
  assert.equal(shouldPlayDeparture(a, T()), false);
  assert.equal(channelEnabled(defaultAudioConfig(), 'melody'), false);
});
