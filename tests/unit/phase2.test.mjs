import { jstMs } from '../../js/core/time.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, createMemoryStorage, migrateState, defaultState } from '../../js/core/store.js';
import {
  STATIONS, findStation, resolveStation, stationStorageKey, migrateLegacyStorage,
  saveSelectedStation, withStation, LEGACY_STORAGE_KEY, SELECTED_STATION_KEY, DEFAULT_STATION_ID, findEdition,
} from '../../js/stations/registry.js';
import { defaultAudioConfig, migrateAudioConfig, channelEnabled, shouldAnnounceTrain } from '../../js/audio/config.js';
import { screenSequence, currentScreen, clampInterval, isDisrupted } from '../../js/board/rotation.js';
import { langFor } from '../../js/core/schedule.js';
import { lcdRow, lcdScreenContent, toFullWidthDigits } from '../../js/lcd/content.js';
import { LCD_SPEC, screenHeight } from '../../js/lcd/spec.js';
import { normalizeTrain, changeDestination } from '../../js/core/model.js';
import { ensureDemoTimetable } from '../../js/core/demo.js';
import { readFileSync } from 'node:fs';

const sampleText = readFileSync(new URL('../../data/sample-timetable.json', import.meta.url), 'utf8');
const fakeFetch = async () => ({ ok: true, status: 200, text: async () => sampleText });

/* ---------- 駅の登録簿 ---------- */
test('駅：博多・JR九州直方は利用可能、平成筑豊の直方は準備中で設備仕様を持たない', () => {
  assert.equal(findStation('jrkyushu-hakata').available, true);
  assert.equal(findStation('jrkyushu-nogata').available, true);
  for (const id of ['heichiku-nogata']) {
    const s = findStation(id);
    assert.equal(s.available, false);
    assert.equal(s.lcd, undefined);
    assert.equal(s.lines, undefined);
    assert.equal(s.sampleUrl, undefined);
  }
  assert.equal(new Set(STATIONS.map((s) => s.id)).size, STATIONS.length);
});

test('駅：URL 指定 > 端末の選択 > 既定 の順で決まる', () => {
  const st = createMemoryStorage();
  assert.equal(resolveStation('', st).id, DEFAULT_STATION_ID);
  assert.equal(resolveStation('', st).source, 'default');
  st.setItem(SELECTED_STATION_KEY, 'heichiku-nogata'); // 準備中の駅は選択として使わない
  assert.equal(resolveStation('', st).id, DEFAULT_STATION_ID);
  const r = resolveStation('?station=heichiku-nogata', st);
  assert.equal(r.unavailable, true);
  assert.equal(resolveStation('?station=nowhere', st).unknown, true);
  assert.equal(saveSelectedStation(st, 'heichiku-nogata'), false);
  assert.equal(saveSelectedStation(st, 'jrkyushu-hakata'), true);
  assert.equal(resolveStation('', st).source, 'saved');
});

test('駅：保存先は駅ごとに独立し、切り替えても他駅のデータは消えない', () => {
  const st = createMemoryStorage();
  const a = createStore(st, { key: stationStorageKey('a') });
  const b = createStore(st, { key: stationStorageKey('b') });
  a.update((s) => { s.message.ja = 'A駅'; });
  b.update((s) => { s.message.ja = 'B駅'; });
  b.reset();
  assert.equal(createStore(st, { key: stationStorageKey('a') }).state.message.ja, 'A駅');
});

test('駅：旧保存データを博多駅へ複写し、旧データは残す', () => {
  const st = createMemoryStorage();
  st.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ ...defaultState(), revision: 5 }));
  assert.equal(migrateLegacyStorage(st), true);
  assert.notEqual(st.getItem(LEGACY_STORAGE_KEY), null);
  assert.equal(JSON.parse(st.getItem(stationStorageKey(DEFAULT_STATION_ID))).revision, 5);
  assert.equal(migrateLegacyStorage(st), false); // 2回目以降は上書きしない
});

test('駅：withStation はクエリ・ハッシュを保つ', () => {
  assert.equal(withStation('board.html', 'x'), 'board.html?station=x');
  assert.equal(withStation('board.html?embed=1&screen=A', 'x'), 'board.html?embed=1&screen=A&station=x');
  assert.equal(withStation('board.html?station=y#a', 'x'), 'board.html?station=x#a');
});

test('年代：既定の年代（現代）の保存先は年代なしのキーと同じ（既存データを移行なしで使える）', () => {
  const h = findStation(DEFAULT_STATION_ID);
  assert.equal(h.defaultEdition, 'current');
  assert.equal(findEdition(h).id, 'current');
  assert.equal(findEdition(h).revisionDate, null); // 改正日を推測で入れない
  assert.equal(stationStorageKey(DEFAULT_STATION_ID), 'stationcore:v2:station:jrkyushu-hakata');
  assert.equal(stationStorageKey(DEFAULT_STATION_ID, 'current'), 'stationcore:v2:station:jrkyushu-hakata');
  assert.equal(stationStorageKey(DEFAULT_STATION_ID, '1986-11'), 'stationcore:v2:station:jrkyushu-hakata@1986-11');
});

test('年代：URL の edition で年代を決める。未登録の年代は案内のみ', () => {
  const st = createMemoryStorage();
  const r = resolveStation('?station=jrkyushu-hakata', st);
  assert.equal(r.editionId, 'current');
  assert.ok(r.edition.lcd);
  assert.equal(resolveStation('?station=jrkyushu-hakata&edition=current', st).unknownEdition, false);
  const x = resolveStation('?station=jrkyushu-hakata&edition=1978-10', st);
  assert.equal(x.unknownEdition, true);
  assert.equal(x.edition, null);
  assert.equal(resolveStation('?station=heichiku-nogata', st).unknownEdition, false);
});

test('年代：リンクには既定以外の年代だけを付ける', () => {
  assert.equal(withStation('board.html', DEFAULT_STATION_ID, 'current'), 'board.html?station=jrkyushu-hakata');
  assert.equal(withStation('board.html?edition=x', DEFAULT_STATION_ID), 'board.html?station=jrkyushu-hakata');
  assert.equal(withStation('board.html', DEFAULT_STATION_ID, '1995'), 'board.html?station=jrkyushu-hakata&edition=1995');
});

test('年代：年代ごとの保存先は独立する', () => {
  const st = createMemoryStorage();
  const now = createStore(st, { key: stationStorageKey(DEFAULT_STATION_ID) });
  const old = createStore(st, { key: stationStorageKey(DEFAULT_STATION_ID, '1986-11') });
  now.update((s) => { s.message.ja = '現代'; });
  old.update((s) => { s.message.ja = '1986'; });
  assert.equal(createStore(st, { key: stationStorageKey(DEFAULT_STATION_ID) }).state.message.ja, '現代');
});

/* ---------- 音声設定 ---------- */
test('音声：初期設定はすべて OFF', () => {
  const a = defaultState().audio;
  assert.equal(a.master, false);
  assert.equal(a.announce.mode, 'off');
  for (const c of Object.values(a.channels)) assert.equal(c.enabled, false);
  assert.equal(channelEnabled(a, 'announcement'), false);
  assert.deepEqual(migrateState({ trains: [] }).audio, defaultAudioConfig());
});

test('音声：全体スイッチと個別設定の両方が ON のときだけ鳴らす。放送対象の選択', () => {
  const a = migrateAudioConfig({ master: true, announce: { mode: 'limited' }, channels: { announcement: { enabled: true, volume: 150 } } });
  assert.equal(a.channels.announcement.volume, 100);
  assert.equal(channelEnabled(a, 'melody'), false);
  assert.equal(shouldAnnounceTrain(a, { type: 'ltd_exp' }), true);
  assert.equal(shouldAnnounceTrain(a, { type: 'local' }), false);
  a.announce.mode = 'all';
  assert.equal(shouldAnnounceTrain(a, { type: 'local' }), true);
  a.announce.mode = 'manual';
  assert.equal(shouldAnnounceTrain(a, { type: 'ltd_exp' }), false);
  a.master = false;
  a.announce.mode = 'all';
  assert.equal(shouldAnnounceTrain(a, { type: 'local' }), false);
  assert.equal(migrateAudioConfig({ announce: { mode: 'bogus' } }).announce.mode, 'off');
});

test('音声：消音中も表示内容は同じ（表示は音声設定に依存しない）', async () => {
  const st = createStore(createMemoryStorage());
  await ensureDemoTimetable(st, fakeFetch);
  const now = jstMs(2026, 12, 5, 9, 0, 0);
  const muted = lcdScreenContent(LCD_SPEC.screens.B, st.state, now, 'ja');
  const loud = lcdScreenContent(LCD_SPEC.screens.B, { ...st.state, audio: { ...defaultAudioConfig(), master: true } }, now, 'ja');
  assert.deepEqual(muted, loud);
  assert.ok(muted.sections[0].rows.some((r) => r));
});

/* ---------- 画面切替・言語 ---------- */
test('切替：平常時 A→B、輸送障害時・強制時 A→B→C、固定', () => {
  const s = defaultState();
  assert.deepEqual(screenSequence(s), ['A', 'B']);
  s.board.forceInfo = true;
  assert.deepEqual(screenSequence(s), ['A', 'B', 'C']);
  s.board.forceInfo = false;
  s.operation.lines.nagasaki.status = 'delay';
  assert.equal(isDisrupted(s), true);
  assert.deepEqual(screenSequence(s), ['A', 'B', 'C']);
  s.board.mode = 'B';
  assert.deepEqual(screenSequence(s), ['B']);
});

test('切替：間隔 10〜120秒、実時刻から決まる（端末間で揃う）', () => {
  assert.equal(clampInterval(5), 10);
  assert.equal(clampInterval(500), 120);
  assert.equal(clampInterval('x'), 30);
  const s = defaultState();
  assert.equal(currentScreen(s, 0).id, 'A');
  assert.equal(currentScreen(s, 30000).id, 'B');
  assert.equal(currentScreen(s, 60000).id, 'A');
  assert.equal(currentScreen(s, 29000).remainMs, 1000);
});

test('言語：日本語固定・英語固定・日英自動（6秒／4秒）', () => {
  assert.equal(langFor({ langMode: 'ja', langJaSec: 6, langEnSec: 4 }, 7000), 'ja');
  assert.equal(langFor({ langMode: 'en', langJaSec: 6, langEnSec: 4 }, 0), 'en');
  const auto = { langMode: 'auto', langJaSec: 6, langEnSec: 4 };
  assert.equal(langFor(auto, 1000), 'ja');
  assert.equal(langFor(auto, 7000), 'en');
  assert.equal(langFor(auto, 10500), 'ja');
});

/* ---------- LCD 表示内容 ---------- */
test('LCD：画面は盤面の高さに収まる', () => {
  for (const sc of Object.values(LCD_SPEC.screens)) assert.ok(screenHeight(sc) <= LCD_SPEC.height, sc.id);
});

test('LCD：併結列車は2段、号数は全角', () => {
  assert.equal(toFullWidthDigits('43'), '４３');
  const t = normalizeTrain({
    id: 't1', time: '16:14', type: 'ltd_exp', name: { ja: 'みどり', en: 'Midori' }, number: '43',
    dest: { ja: '佐世保', en: 'Sasebo' }, platform: '4', line: 'nagasaki',
    coupled: { name: { ja: 'リレーかもめ', en: 'Relay Kamome' }, number: '', dest: { ja: '長崎', en: 'Nagasaki' } },
  });
  const r = lcdRow(t, 'ja');
  assert.equal(r.name.lines.length, 2);
  assert.match(r.name.lines[0], /みどり４３号/);
  assert.match(r.name.lines[1], /リレーかもめ/);
  assert.deepEqual(r.dest.lines.map((s) => s.replace(/[()（）]/g, '')), ['佐世保', '長崎']);
});

test('LCD：運休・遅延・のりば変更・行先変更の表示', () => {
  const base = normalizeTrain({ id: 't2', time: '10:00', type: 'local', dest: { ja: '久留米', en: 'Kurume' }, platform: '5', line: 'kagoshima_down' });
  assert.equal(lcdRow({ ...base, cancelled: true }, 'ja').remark.text, '運休');
  assert.match(lcdRow({ ...base, delay: 10 }, 'ja').remark.text, /10分/);
  const moved = { ...base, platform: '6', originalPlatform: '5' };
  assert.equal(lcdRow(moved, 'ja').platform.changed, true);
  const chg = changeDestination(structuredClone(base), { ja: '鳥栖', en: 'Tosu' });
  assert.equal(chg.originalDest.ja, '久留米');
  assert.equal(lcdRow(chg, 'ja').remark.text, '行先変更');
  const back = changeDestination(chg, { ja: '久留米', en: 'Kurume' });
  assert.equal(back.originalDest, null);
});

test('LCD：発車済み列車は表示から外れ、繰り上がる', async () => {
  const st = createStore(createMemoryStorage());
  await ensureDemoTimetable(st, fakeFetch);
  const t0 = jstMs(2026, 12, 5, 9, 0, 0);
  const a = lcdScreenContent(LCD_SPEC.screens.B, st.state, t0, 'ja').sections[0].rows;
  const first = a[0];
  const [hh, mm] = first.time.split(':').map(Number);
  const after = jstMs(2026, 12, 5, hh, mm, 0) + 2 * 60000;
  const b = lcdScreenContent(LCD_SPEC.screens.B, st.state, after, 'ja').sections[0].rows;
  assert.notEqual(b[0].id, first.id);
  assert.equal(b[0].id, a[1].id);
});

test('LCD：各画面には対象路線の列車だけを表示', async () => {
  const st = createStore(createMemoryStorage());
  await ensureDemoTimetable(st, fakeFetch);
  const now = jstMs(2026, 12, 5, 12, 0, 0);
  const byId = new Map(st.state.trains.map((t) => [t.id, t]));
  for (const sc of Object.values(LCD_SPEC.screens)) {
    const c = lcdScreenContent(sc, st.state, now, 'ja');
    c.sections.forEach((sec, i) => {
      for (const r of sec.rows) if (r) assert.equal(byId.get(r.id).line, sc.sections[i].line);
    });
  }
});

test('試験用ダイヤ：未登録時のみ登録し、架空と明記', async () => {
  const meta = JSON.parse(sampleText).meta;
  assert.equal(meta.fictional, true);
  const st = createStore(createMemoryStorage());
  const n = await ensureDemoTimetable(st, fakeFetch);
  assert.ok(n > 0);
  assert.equal(await ensureDemoTimetable(st, fakeFetch), 0);
});
