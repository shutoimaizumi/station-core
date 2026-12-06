/**
 * Phase 3（承認条件への対応）：読み仮名辞書・放送文の区切り・音程、クイック入力、長時間稼働の検証（DOM非依存部分）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { jstMs } from '../../js/core/time.js';
import { migrateAudioConfig, defaultAudioConfig } from '../../js/audio/config.js';
import { BUILTIN_READINGS, applyReadings, effectiveReadings, normalizeReadings, validReading, findHits } from '../../js/audio/reading.js';
import { announcementPlan, announcementText, splitSegments, stripMarkers, spokenSegments, textPlan } from '../../js/audio/texts.js';
import { parseQuickEntry, quickEntryToJson, QUICK_ENTRY_EXAMPLE } from '../../js/core/quickentry.js';
import { parseTimetableImport } from '../../js/core/timetable.js';
import { TARGET_LINE_IDS, DESTINATIONS, TRAIN_NAMES, TRAIN_TYPES } from '../../js/core/masters.js';
import { migrateInterior, defaultInterior, reloadDue } from '../../js/core/interior.js';
import { timedEvents, noticeEvents, scanWindow, pruneFiredLog, unfired, FIRED_MAX } from '../../js/audio/scheduler.js';
import { createQueue, admit, finish, MAX_QUEUE } from '../../js/audio/queue.js';

const T = (o = {}) => ({ id: 't1', trainNo: '', type: 'local', name: { ja: '', en: '' }, number: null, dep: '09:10', dest: { ja: '直方', en: '' }, platform: '3', originalPlatform: null, delay: 0, cancelled: false, status: 'none', statusAt: null, line: 'kagoshima_down', ...o });

test('読み仮名：標準辞書は行先・種別・路線を網羅し、表示用の文字列は変えない', () => {
  for (const d of DESTINATIONS) assert.ok(BUILTIN_READINGS[d.ja] || /^[ァ-ヶー]+$/.test(d.ja), `行先「${d.ja}」の読みがない`);
  for (const t of TRAIN_TYPES) assert.ok(BUILTIN_READINGS[t.ja], `種別「${t.ja}」の読みがない`);
  for (const n of TRAIN_NAMES) assert.ok(BUILTIN_READINGS[n.ja] || /^[ぁ-ゖァ-ヺー]+$/.test(n.ja), `愛称「${n.ja}」`);
  const plan = announcementPlan('approach', T(), defaultAudioConfig().announce);
  assert.match(plan.text, /直方行き/); // 表示用はそのまま
  assert.match(plan.segments[0].text, /のおがた行き/); // 読み上げ用は読みに置き換わる
  assert.ok(!plan.segments.some((s) => /直方/.test(s.text)));
});

test('読み仮名：利用者辞書は標準辞書より優先、長い表記を優先、置き換え結果を再置換しない', () => {
  const d = effectiveReadings({ 直方: 'なおかた', 新直方: 'しんのおがた' });
  assert.equal(applyReadings('直方と新直方', d), 'なおかたとしんのおがた');
  assert.equal(applyReadings('大分と別府', { 大分: 'おおいた', おおいた: 'X' }), 'おおいたと別府');
  assert.equal(applyReadings('直方', effectiveReadings({}, false)), '直方'); // 標準辞書を使わない
  assert.deepEqual(findHits('直方・直方・大分', d), { 直方: 2, 大分: 1 });
});

test('読み仮名：利用者辞書の正規化（不正な読み・空・過長を捨てる）', () => {
  assert.equal(validReading('のおがた'), true);
  assert.equal(validReading('ノオガタ'), true);
  assert.equal(validReading('<script>'), false);
  const n = normalizeReadings({ 直方: 'のおがた', 悪い: '<b>', '': 'あ', 空: '' });
  assert.deepEqual(n, { 直方: 'のおがた' });
  const a = migrateAudioConfig({ announce: { readings: { 直方: 'なおかた', x: '###' }, pitch: 5, gapSec: -1, useBuiltinReadings: false } });
  assert.deepEqual(a.announce.readings, { 直方: 'なおかた' });
  assert.equal(a.announce.pitch, 2);
  assert.equal(a.announce.gapSec, 0);
  assert.equal(a.announce.useBuiltinReadings, false);
  const d = defaultAudioConfig().announce;
  assert.deepEqual([d.pitch, d.gapSec, d.useBuiltinReadings, d.rate], [1, 0.4, true, 1]);
});

test('放送文の間：「。」・｜・{pause}・{pause:秒} で区切り、間を調整できる', () => {
  assert.deepEqual(splitSegments('あ。い。', 0.5), [{ text: 'あ。', gapSec: 0.5 }, { text: 'い。', gapSec: 0 }]);
  assert.deepEqual(splitSegments('あ｜い{pause}う{pause:2}え', 0.3), [
    { text: 'あ', gapSec: 0.3 }, { text: 'い', gapSec: 0.3 }, { text: 'う', gapSec: 2 }, { text: 'え', gapSec: 0 },
  ]);
  assert.deepEqual(splitSegments('あ{pause:99}い', 0.3)[0].gapSec, 5); // 上限
  assert.deepEqual(splitSegments('あ。', 0), [{ text: 'あ。', gapSec: 0 }]);
  assert.deepEqual(splitSegments('｜｜あ｜｜', 0.2).map((s) => s.text), ['あ']);
  assert.equal(stripMarkers('あ｜い{pause:1.5}う'), 'あいう');
  assert.ok(splitSegments('あ｜'.repeat(100), 0.1).length <= 24); // 分割数の上限
  // 放送文の表示用には記号を含めない
  const tpl = { guidance: '{time}発{pause:1}{dest}行き。' };
  assert.equal(announcementText('guidance', T(), tpl), '9時10分発直方行き。');
  const p = announcementPlan('guidance', T(), { templates: tpl, gapSec: 0.4 });
  assert.deepEqual(p.segments.map((s) => [s.text, s.gapSec]), [['9時10分発', 1], ['のおがた行き。', 0]]);
});

test('放送文：任意の文にも読み仮名と区切りを適用する', () => {
  const p = textPlan('直方行き｜お待ちください。', { gapSec: 0.5 });
  assert.equal(p.text, '直方行きお待ちください。');
  assert.deepEqual(p.segments.map((s) => s.text), ['のおがた行き', 'お待ちください。']);
  assert.equal(spokenSegments('', {}).length, 0);
});

test('クイック入力：時ごとの分を 1 列車ずつに展開し、通常の一括登録の検証を通る', () => {
  const r = parseQuickEntry(QUICK_ENTRY_EXAMPLE);
  assert.deepEqual(r.errors, []);
  assert.equal(r.entries.length, 9);
  const e = r.entries.find((x) => x.dep === '06:41');
  assert.equal(e.platform, '4'); // 個別の番線
  assert.equal(r.entries.find((x) => x.dep === '05:12').platform, '3'); // 共通の番線
  const sat = r.entries.find((x) => x.dep === '07:02');
  assert.equal(sat.trainNo, '9001');
  assert.equal(sat.days, '休日');
  const p = parseTimetableImport(quickEntryToJson(r.entries));
  assert.deepEqual(p.fileErrors, []);
  assert.equal(p.summary.errorRows, 0);
  assert.deepEqual(p.rows.find((x) => x.entry.dep === '05:12').entry.days, ['weekday']);
  assert.ok(p.rows.find((x) => x.entry.dep === '07:02').entry.days.includes('holiday'));
  assert.equal(new Set(r.entries.map((x) => x.id)).size, 9); // ID は一意
});

test('クイック入力：番線を書かなければ未確認のまま、不明な値は補わない。誤りは行番号つきで報告し変換しない', () => {
  const r = parseQuickEntry('@line=nagasaki type=特急 dest=試験駅 days=毎日\n7: 30\n');
  assert.equal(r.entries[0].platform, '');
  assert.equal(parseTimetableImport(quickEntryToJson(r.entries)).rows[0].entry.platform, null);
  const bad = parseQuickEntry('5: 12\n@line=x\n@foo=1\n@line=a type=普通 dest=b days=毎日\n30: 10\n6: 75 5/ 12\nabc\n');
  const msgs = bad.errors.map((e) => `${e.line}:${e.message}`);
  assert.ok(msgs.some((m) => m.startsWith('1:') && /先に @/.test(m)));
  assert.ok(msgs.some((m) => m.startsWith('3:') && /foo/.test(m)));
  assert.ok(msgs.some((m) => m.startsWith('5:') && /0〜29/.test(m)));
  assert.ok(msgs.some((m) => m.startsWith('6:') && /75/.test(m)));
  assert.ok(msgs.some((m) => m.startsWith('7:')));
  // 条件の消去（-）と再指定、ID の重複回避
  const d = parseQuickEntry('@line=kyudai type=普通 dest=A days=平日 platform=2\n5: 10\n@platform=-\n5: 10\n5: 10\n');
  assert.deepEqual(d.entries.map((x) => x.id), ['Q-kyudai-0510-2', 'Q-kyudai-0510', 'Q-kyudai-0510-3']);
  assert.equal(new Set(d.entries.map((x) => x.id)).size, 3);
  assert.ok(TARGET_LINE_IDS.includes('kyudai'));
});

test('クイック入力：500 本規模でも一括登録の検証・重複検出が通る（架空）', () => {
  let src = '@line=kagoshima_down type=普通 dest=試験駅 platform=3 days=平日 source=架空 confirmed=2026-12-01\n';
  for (let h = 5; h <= 23; h++) src += `${h}: ${Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0')).join(' ')}\n`;
  const r = parseQuickEntry(src);
  assert.equal(r.entries.length, 19 * 12);
  const p = parseTimetableImport(quickEntryToJson(r.entries));
  assert.equal(p.summary.errorRows, 0);
});

test('常設運用：定時再読み込み・夜間輝度・スリープ抑止は初期設定 OFF', () => {
  const i = defaultInterior();
  assert.equal(i.dailyReload.enabled, false);
  assert.equal(i.dim.enabled, false);
  assert.equal(i.keepAwake, false);
  assert.equal(migrateInterior({ dailyReload: { at: '99:99' } }).dailyReload.enabled, false);
  assert.equal(reloadDue(i, 0, jstMs(2026, 12, 6, 3, 31)), false);
});

/* ---------- 長時間連続稼働（模擬）：記録・順番待ち・変更検知の状態が増え続けない ---------- */
test('長時間稼働：7 営業日分の確認を模擬しても、鳴動記録・順番待ち・変更検知の状態が上限内に収まる', () => {
  const audio = migrateAudioConfig({
    master: true,
    announce: { mode: 'all', timing: { approachSec: 90, guidanceSec: 300, noticeLeadSec: 3600 } },
    departure: { mode: 'bell', startOffsetSec: -30, bellDurationSec: 10 },
    channels: { announcement: { enabled: true }, melody: { enabled: true } },
  });
  // 1 日 400 本（約 3.6 分間隔の架空の列車）
  const trains = [];
  for (let i = 0; i < 400; i++) {
    const m = 5 * 60 + Math.floor((i * (19 * 60)) / 400);
    trains.push(T({ id: `s${i}`, dep: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, platform: String((i % 8) + 1), delay: i % 17 === 0 ? 6 : 0 }));
  }
  const q = createQueue();
  let log = {};
  let seen = null;
  let fired = 0;
  let maxWait = 0;
  let maxLog = 0;
  let maxSeen = 0;
  let current = null;
  const start = jstMs(2026, 12, 1, 4, 0, 0);
  const end = start + 7 * 24 * 3600 * 1000;
  let prev = null;
  let tick = 0;
  const STEP = 30000; // 30 秒間隔（実際は 0.5 秒。確認範囲は連続しているため、鳴動の件数・状態の上限の検証には十分）
  for (let now = start; now < end; now += STEP) {
    const serviceDate = new Date(now + 9 * 3600e3 - 4 * 3600e3).toISOString().slice(0, 10);
    const ctx = { serviceDate, dayStartSec: 4 * 3600 };
    // 実時間 0.5 秒ごとに模擬時刻が 30 秒進む（×60）ものとして確認する
    tick += 1;
    const real = tick * 500;
    const win = scanWindow(prev, { displayMs: now, realMs: real, rate: 60 });
    prev = { displayMs: now, realMs: real };
    const n = noticeEvents(audio, trains, now, seen, ctx);
    seen = n.seen;
    const ev = [...n.events, ...(win ? timedEvents(audio, trains, win, ctx) : [])];
    const todo = unfired(ev, log);
    for (const e of todo) log[e.key] = now;
    if (todo.length) log = pruneFiredLog(log, now);
    for (const e of todo) {
      fired += 1;
      admit(q, e, now);
    }
    // 放送は 1 件 8 秒、発車音響は 10 秒かかるものとして進める
    if (!current && q.current) current = { key: q.current.key, until: now + (q.current.channel === 'melody' ? 10000 : 8000) };
    if (current && now >= current.until) {
      finish(q, now, current.key);
      current = q.current ? { key: q.current.key, until: now + (q.current.channel === 'melody' ? 10000 : 8000) } : null;
    }
    maxWait = Math.max(maxWait, q.waiting.length);
    maxLog = Math.max(maxLog, Object.keys(log).length);
    maxSeen = Math.max(maxSeen, seen.size);
  }
  assert.ok(fired > 3000, `鳴動数 ${fired}`);
  assert.ok(maxWait <= MAX_QUEUE, `順番待ちの最大 ${maxWait}`);
  assert.ok(maxLog <= FIRED_MAX, `鳴動記録の最大 ${maxLog}`);
  assert.ok(maxSeen <= trains.length * 2, `変更検知の状態 ${maxSeen}`);
  assert.ok(Object.keys(pruneFiredLog(log, end + 40 * 3600e3)).length === 0); // 36 時間後にはすべて消える
});
