/** 初回アクセスの試験用ダイヤ自動登録：登録済みのダイヤ・設定・実ダイヤの選択は上書きしない（架空データ） */
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultState, createStore, createMemoryStorage } from '../../js/core/store.js';
import { shouldAutoSeed, autoSeedDemo, noAutoDemoKey } from '../../js/core/demo.js';
import { normalizeEntry } from '../../js/core/timetable.js';

const SAMPLE = JSON.stringify({ meta: { fictional: true }, trains: [{ id: 'x1', trainNo: 'X1', type: 'local', dep: '10:00', dest: { ja: '架空', en: 'Dummy' }, platform: '1', line: 'kagoshima_down' }, { id: 'x2', trainNo: 'X2', type: 'local', dep: '10:10', dest: { ja: '架空', en: 'Dummy' }, platform: '2', line: 'kagoshima_down' }] });
const fetchOk = async () => ({ ok: true, text: async () => SAMPLE });
const KEY = 'stationcore:v2:station:test';
const mk = () => { const storage = createMemoryStorage(); return { storage, store: createStore(storage, { key: KEY }) }; };

test('shouldAutoSeed：未登録のときだけ true', () => {
  assert.equal(shouldAutoSeed(defaultState()), true);
  assert.equal(shouldAutoSeed(defaultState(), true), false, '利用者が全削除した端末');
  const a = defaultState(); a.trains = [{ id: 't' }]; assert.equal(shouldAutoSeed(a), false, '登録済みの列車');
  const b = defaultState(); b.dataMode = 'real'; assert.equal(shouldAutoSeed(b), false, '実ダイヤを選択中');
  const c = defaultState(); c.timetable.entries = [normalizeEntry({ id: 'e', dep: '05:00' })]; assert.equal(shouldAutoSeed(c), false, '実ダイヤを取り込み済み');
});

test('初回アクセス：試験用ダイヤを登録し、時計は現在時刻連動のまま・他の設定は変えない', async () => {
  const { storage, store } = mk();
  const before = structuredClone(store.state);
  const n = await autoSeedDemo(store, { storage, storageKey: KEY, fetchImpl: fetchOk });
  assert.equal(n, 2);
  assert.equal(store.state.trains.length, 2);
  assert.equal(store.state.clock.mode, 'real');
  assert.equal(store.state.dataMode, 'sample');
  assert.deepEqual(store.state.settings, before.settings);
  assert.deepEqual(store.state.audio, before.audio);
});

test('登録済みの列車・実ダイヤ・全削除の記録があれば上書きしない（通信もしない）', async () => {
  let calls = 0;
  const f = async () => { calls++; return fetchOk(); };
  { const { storage, store } = mk(); store.update((s) => { s.trains = [{ ...JSON.parse(SAMPLE).trains[0], id: 'mine' }]; });
    assert.equal(await autoSeedDemo(store, { storage, storageKey: KEY, fetchImpl: f }), 0); assert.equal(store.state.trains[0].id, 'mine'); }
  { const { storage, store } = mk(); store.update((s) => { s.dataMode = 'real'; });
    assert.equal(await autoSeedDemo(store, { storage, storageKey: KEY, fetchImpl: f }), 0); assert.equal(store.state.trains.length, 0); assert.equal(store.state.dataMode, 'real'); }
  { const { storage, store } = mk(); storage.setItem(noAutoDemoKey(KEY), '1');
    assert.equal(await autoSeedDemo(store, { storage, storageKey: KEY, fetchImpl: f }), 0); }
  assert.equal(calls, 0);
});

test('読込の間に他の画面が登録していたら、その内容を上書きしない', async () => {
  const { storage, store } = mk();
  const other = createStore(storage, { key: KEY });
  const slow = async () => { other.update((s) => { s.trains = [{ ...JSON.parse(SAMPLE).trains[0], id: 'other' }]; }); return fetchOk(); };
  assert.equal(await autoSeedDemo(store, { storage, storageKey: KEY, fetchImpl: slow }), 0);
  assert.equal(store.state.trains.length, 1);
  assert.equal(store.state.trains[0].id, 'other');
});

test('読込に失敗しても例外は呼び出し側で扱え、状態は変わらない', async () => {
  const { storage, store } = mk();
  await assert.rejects(autoSeedDemo(store, { storage, storageKey: KEY, fetchImpl: async () => ({ ok: false, status: 404 }) }));
  assert.equal(store.state.trains.length, 0);
});
