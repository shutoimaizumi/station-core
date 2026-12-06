import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePrefs, loadPrefs, savePrefs, PREFS_KEY } from '../../js/flap/prefs.js';
import { seedHakata1974, resetHakata1974Trains } from '../../js/flap/seed.js';
import { resolveStation, stationStorageKey, findStation } from '../../js/stations/registry.js';
import { autostartUrl, parseAutostart } from '../../js/core/interior.js';
import { createStore } from '../../js/core/store.js';
import { sectionOf } from '../../js/flap/hakata1974.js';

const mem = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};

test('年代 jnr1974：登録簿に反転フラップ式の年代として登録され、保存先は年代ごとに分かれる', () => {
  const st = findStation('jrkyushu-hakata');
  assert.deepEqual(st.editions.map((e) => e.id), ['current', 'jnr1974']);
  assert.equal(st.defaultEdition, 'current');
  const r = resolveStation('?station=jrkyushu-hakata&edition=jnr1974', mem());
  assert.equal(r.unavailable, false);
  assert.equal(r.unknownEdition, false);
  assert.equal(r.edition.display, 'flap');
  assert.equal(r.edition.lcd, null);
  assert.equal(r.edition.provisional, true);
  assert.equal(stationStorageKey('jrkyushu-hakata', 'jnr1974'), 'stationcore:v2:station:jrkyushu-hakata@jnr1974');
  assert.equal(stationStorageKey('jrkyushu-hakata'), 'stationcore:v2:station:jrkyushu-hakata'); // 既存の保存先は変わらない
  // 既定（現代）は LCD のまま
  assert.ok(resolveStation('?station=jrkyushu-hakata', mem()).edition.lcd);
});

test('フラップの表示設定：正規化（不正値は既定へ・旧版の標準音選択は無効）', () => {
  const d = normalizePrefs({});
  assert.deepEqual(d.sections, ['kdx', 'kdl', 'kux']);
  assert.equal(d.rows, 4);
  assert.equal(d.speed, 1);
  assert.equal(d.sound, '');
  assert.equal(d.soundOn, false);
  const n = normalizePrefs({ sections: ['sas', 'kdx', 'zzz'], rows: 9, speed: 3, sound: 'builtin', soundOn: true });
  assert.deepEqual(n.sections, ['kdx', 'sas']);
  assert.equal(n.rows, 6);
  assert.equal(n.speed, 1);
  assert.equal(n.sound, '', '標準の生成音の選択は無効');
  assert.equal(normalizePrefs({ rows: 1 }).rows, 3);
  assert.deepEqual(normalizePrefs({}, '?sections=kul,sas&rows=5').sections, ['kul', 'sas']);
});

test('フラップの表示設定：保存・読み込み（操作卓と発車標で共用）', () => {
  const s = mem();
  assert.equal(savePrefs(s, { sections: ['kul'], rows: 5, speed: 1.6, sound: 'usr_a', soundOn: true }), true);
  assert.ok(s.getItem(PREFS_KEY));
  assert.deepEqual(loadPrefs(s), { sections: ['kul'], rows: 5, speed: 1.6, sound: 'usr_a', soundOn: true });
  s.setItem(PREFS_KEY, '{壊れた');
  assert.equal(loadPrefs(s).rows, 4);
});

test('1974年の暫定ダイヤの登録：未登録のときだけ。既存の列車・操作は変えない。年代ごとに独立', () => {
  const s = mem();
  const store = createStore(s, { key: stationStorageKey('jrkyushu-hakata', 'jnr1974') });
  assert.equal(seedHakata1974(store, s, Date.now()), true);
  assert.ok(store.state.trains.length > 50 && store.state.trains.every((t) => sectionOf(t)));
  assert.equal(store.state.dataMode, 'sample');
  store.update((x) => { x.trains[0].delay = 7; });
  assert.equal(seedHakata1974(store, s, Date.now()), false, '2 回目は何もしない');
  assert.equal(store.state.trains[0].delay, 7);
  resetHakata1974Trains(store, Date.now());
  assert.equal(store.state.trains[0].delay, 0);
  assert.equal(s.getItem(stationStorageKey('jrkyushu-hakata')), null, '現代の博多駅の保存先には書かない');
});

test('起動時に開く画面：フラップ発車標も保存できる', () => {
  assert.equal(autostartUrl('/x/flap-board.html', '?kiosk=1&hide=1'), 'flap-board.html?kiosk=1&hide=1');
  assert.ok(parseAutostart(JSON.stringify({ url: 'flap-board.html?kiosk=1' })));
  assert.equal(autostartUrl('/x/console.html', ''), null);
});
