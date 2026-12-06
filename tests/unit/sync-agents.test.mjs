/* Phase 5B：端末管理（操作卓エージェント）と表示端末エージェントの試験。外部サービス不要（メモリ内の搬送路） */
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryHub } from '../../js/sync/transport.js';
import { ConsoleAgent } from '../../js/sync/console-agent.js';
import { DisplayAgent } from '../../js/sync/display-agent.js';
import { joinPairing } from '../../js/sync/pair-client.js';
import { resolveAssign } from '../../js/sync/assign.js';
import { loadDisplayConfig, DISPLAY_KEY } from '../../js/sync/config.js';
import { createStore, createMemoryStorage } from '../../js/core/store.js';
import { stationStorageKey } from '../../js/stations/registry.js';
import { loadRemote, remoteFactor } from '../../js/audio/remote-gain.js';

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if (await fn()) return true; } catch { /* まだ */ }
    await wait(15);
  }
  return false;
}
const H = 'jrkyushu-hakata';
const CUR = `${H}@current`;
const OLD = `${H}@jnr1974`;
const RELAY = 'http://localhost:9';

const live = [];
test.afterEach(() => { while (live.length) { const x = live.pop(); try { x.stop ? x.stop() : x.cancel(); } catch { /* 済み */ } } });

/** ルームごとに別のハブ（＝中継の部屋）を持つ搬送路の工場 */
function makeNet() {
  const hubs = new Map();
  const factory = ({ room }) => {
    if (!hubs.has(room)) hubs.set(room, new MemoryHub());
    return hubs.get(room).create();
  };
  return { hubs, factory };
}

function consoleSide(net, storage = createMemoryStorage()) {
  const stores = new Map();
  const getState = (ctx) => {
    const [id, ed] = ctx.split('@');
    if (!stores.has(ctx)) stores.set(ctx, createStore(storage, { key: stationStorageKey(id, ed) }));
    const s = stores.get(ctx);
    s.refresh();
    return s.state;
  };
  const agent = new ConsoleAgent({ storage, transportFactory: net.factory, getState, ownCtx: CUR, tickMs: 40 });
  live.push(agent);
  return { agent, storage, getState, store: (ctx) => { getState(ctx); return stores.get(ctx); } };
}

function displaySide(net, { ctx = CUR, kind = 'lcd', storage = createMemoryStorage(), calls = {} } = {}) {
  const [id, ed] = ctx.split('@');
  const store = createStore(storage, { key: stationStorageKey(id, ed) });
  const agent = new DisplayAgent({
    storage, store, kind, page: 'board', stationId: id, editionId: ed, transportFactory: net.factory, hbMs: 80,
    resolveAssign, navigate: (u) => (calls.nav = u), reload: () => (calls.reload = (calls.reload || 0) + 1), identify: (n, s) => (calls.identify = [n, s]),
    hasSound: async (sid) => sid === 'usr_known', notifyPrefs: (p) => (calls.prefs = p), onUnpaired: () => (calls.unpaired = true),
  });
  live.push(agent);
  return { agent, storage, store, calls };
}

/** ペアリングを最後まで行う（操作卓の承認つき） */
async function pair(con, net, disp, name) {
  const { fragment } = await con.agent.beginPairing();
  let code = null;
  let done = null;
  const j = await joinPairing({ fragment, relay: RELAY, name, storage: disp.storage, transportFactory: net.factory, retryMs: 50, onCode: (c) => (code = c), onDone: (c) => (done = c), onError: (m) => assert.fail(m) });
  live.push(j);
  assert.ok(await until(() => con.agent.pair && con.agent.pair.state === 'request'), '操作卓に参加要求が届く');
  assert.equal(con.agent.pair.request.code, code, '両画面の照合コードが一致');
  assert.equal(con.agent.pair.request.name, name);
  await con.agent.approve();
  assert.ok(await until(() => done), '端末が資格情報を受け取る');
  return done;
}

async function setupPair(names = ['リビング LCD']) {
  const net = makeNet();
  const con = consoleSide(net);
  const s0 = con.store(CUR);
  s0.update((d) => { d.trains = [{ id: 't1', dep: '09:00', delay: 0, status: 'normal' }, { id: 't2', dep: '09:10', delay: 0, status: 'normal' }]; return d; });
  await con.agent.enable(RELAY);
  const disps = [];
  for (const n of names) {
    const d = displaySide(net, { kind: 'lcd' });
    await pair(con, net, d, n);
    disps.push(d);
  }
  for (const d of disps) assert.equal(await d.agent.start(), true);
  return { net, con, disps };
}

test('初期は OFF：未設定の端末ではエージェントは何もしない（従来どおり単独で動く）', async () => {
  const net = makeNet();
  const d = displaySide(net);
  assert.equal(await d.agent.start(), false);
  assert.equal(d.agent.session, null);
  assert.equal(net.hubs.size, 0, '通信を開かない');
  const con = consoleSide(net);
  assert.equal(await con.agent.start(), false);
  assert.equal(con.agent.enabled, false);
  await assert.rejects(() => con.agent.enable('ftp://x'), /URL/);
  await assert.rejects(() => con.agent.enable('http://example.com'), /URL/, '試験用の localhost 以外の http は不可');
});

test('ペアリング → 状態が届く → 操作卓の変更が端末へ。端末名・状況・最終通信時刻が一覧に出る', async () => {
  const { con, disps } = await setupPair(['リビング LCD']);
  const [d] = disps;
  assert.ok(await until(() => d.store.state.trains.length === 2), '接続時に状態が届く');
  assert.ok(await until(() => con.agent.devices()[0]?.online), '操作卓の一覧に接続中で出る');
  const list = con.agent.devices();
  assert.equal(list[0].name, 'リビング LCD');
  assert.equal(list[0].ctx, CUR);
  assert.equal(list[0].kind, 'lcd');
  assert.ok(list[0].lastSeen > 0);
  assert.equal(list[0].info.clock, 'real');
  assert.equal(list[0].info.vol, 100);
  con.store(CUR).update((s) => { s.trains[0].delay = 7; return s; });
  assert.ok(await until(() => d.store.state.trains[0].delay === 7), '操作卓の遅延操作が端末に届く');
  assert.ok(await until(() => con.agent.devices()[0].inSync));
  assert.ok(!JSON.stringify(d.storage.getItem(DISPLAY_KEY)).includes('signPriv'), '端末に署名の秘密鍵は渡らない');
});

test('個別操作：端末ごとの設定（音量・消音・減光・夜間消音）。音声設定そのものは書き換えず、遠隔の倍率だけ変わる', async () => {
  const { con, disps } = await setupPair(['A', 'B']);
  const [a, b] = disps;
  assert.ok(await until(() => con.agent.devices().filter((x) => x.online).length === 2));
  const idA = con.agent.devices()[0].id;
  const audioBefore = JSON.stringify(a.store.state.audio);
  let r = await con.agent.command(idA, 'device-settings', { settings: { volume: 30, mute: false, dimEnabled: true, dimLevel: 60, nightMuteEnabled: true, keepAwake: true } });
  assert.equal(r[0].ok, true);
  assert.equal(remoteFactor(loadRemote(a.storage)), 0.3);
  assert.equal(a.store.state.interior.dim.enabled, true);
  assert.equal(a.store.state.interior.dim.level, 60);
  assert.equal(a.store.state.interior.keepAwake, true);
  assert.equal(a.store.state.audio.night.enabled, true);
  assert.equal(remoteFactor(loadRemote(b.storage)), 1, '他の端末は変わらない');
  assert.equal(b.store.state.interior.dim.enabled, false);
  r = await con.agent.command(idA, 'device-settings', { settings: { mute: true } });
  assert.equal(remoteFactor(loadRemote(a.storage)), 0);
  r = await con.agent.command(idA, 'device-settings', { settings: { mute: false } });
  assert.equal(remoteFactor(loadRemote(a.storage)), 0.3, '消音を解除すると元の音量');
  assert.equal(JSON.stringify(a.store.state.audio.channels), JSON.stringify(JSON.parse(audioBefore).channels), 'チャンネル音量などの音声設定は書き換えない');
  // 反転フラップ用の設定は LCD の端末では受け付けない
  r = await con.agent.command(idA, 'device-settings', { settings: { rows: 5 } });
  assert.equal(r[0].error, 'not-for-this-device');
  // 音源：標準音・未登録は拒否。登録済み（この端末にある）だけ
  assert.equal((await con.agent.command(idA, 'device-settings', { settings: { soundId: 'builtin:bell' } }))[0].error, 'invalid-args');
});

test('一括操作：全端末へ（device-settings・identify・resync）。駅の割り当て・鍵の更新・解除は一括で送れない', async () => {
  const { con, disps } = await setupPair(['A', 'B', 'C']);
  assert.ok(await until(() => con.agent.devices().filter((x) => x.online).length === 3));
  const res = await con.agent.command('*', 'device-settings', { settings: { volume: 10 } });
  assert.equal(res.length, 3);
  assert.ok(res.every((x) => x.ok));
  for (const d of disps) assert.equal(remoteFactor(loadRemote(d.storage)), 0.1);
  const id = await con.agent.command('*', 'identify', { seconds: 3 });
  assert.ok(id.every((x) => x.ok));
  for (const d of disps) assert.deepEqual(d.calls.identify.slice(1), [3]);
  for (const bad of ['assign', 'rekey', 'unpair', 'rename']) {
    const args = bad === 'assign' ? { station: H, edition: 'current', display: 'lcd' } : bad === 'rename' ? { name: 'x' } : bad === 'rekey' ? { box: { iv: 'a', ct: 'b' } } : {};
    const r = await con.agent.command('*', bad, args);
    assert.equal(r[0].ok, false, `${bad} は一括不可`);
    assert.equal(r[0].error, 'not-broadcastable');
  }
  for (const d of disps) assert.equal(d.calls.nav, undefined);
});

test('駅・年代・表示器の混在防止：異なる ctx の状態は届かない。割り当ては検証し、不一致は拒否', async () => {
  const net = makeNet();
  const con = consoleSide(net);
  con.store(CUR).update((s) => { s.trains = [{ id: 'cur1', dep: '09:00' }]; s.message = { ja: '現代' }; return s; });
  con.store(OLD).update((s) => { s.trains = [{ id: 'old1', dep: '08:00' }, { id: 'old2', dep: '08:10' }]; return s; });
  await con.agent.enable(RELAY);
  const a = displaySide(net, { ctx: CUR, kind: 'lcd' });
  const b = displaySide(net, { ctx: OLD, kind: 'flap' });
  await pair(con, net, a, '現代 LCD');
  await pair(con, net, b, '国鉄博多駅 パタパタ');
  await a.agent.start(); await b.agent.start();
  assert.ok(await until(() => a.store.state.trains.length === 1 && b.store.state.trains.length === 2));
  assert.deepEqual(a.store.state.trains.map((t) => t.id), ['cur1']);
  assert.deepEqual(b.store.state.trains.map((t) => t.id), ['old1', 'old2']);
  con.store(OLD).update((s) => { s.trains[0].delay = 4; return s; });
  assert.ok(await until(() => b.store.state.trains[0].delay === 4));
  assert.equal(a.store.state.trains[0].delay === undefined || a.store.state.trains[0].delay === 0, true, '別の年代の変更は現代の端末に影響しない');
  const names = con.agent.devices().map((d) => `${d.name}:${d.ctx}:${d.kind}`);
  assert.ok(names.includes(`現代 LCD:${CUR}:lcd`) && names.includes(`国鉄博多駅 パタパタ:${OLD}:flap`), '同時に別の駅・年代・表示器が稼働');
  // 割り当ての検証
  const idA = con.agent.devices().find((d) => d.ctx === CUR).id;
  let r = await con.agent.command(idA, 'assign', { station: H, edition: 'jnr1974', display: 'lcd' });
  assert.equal(r[0].error, 'edition-display-mismatch', 'フラップの年代に LCD は割り当てられない');
  r = await con.agent.command(idA, 'assign', { station: H, edition: 'current', display: 'flap' });
  assert.equal(r[0].error, 'edition-display-mismatch');
  r = await con.agent.command(idA, 'assign', { station: 'nowhere', edition: 'current', display: 'lcd' });
  assert.equal(r[0].error, 'unknown-station');
  r = await con.agent.command(idA, 'assign', { station: H, edition: 'jnr1974', display: 'flap' });
  assert.equal(r[0].ok, true);
  assert.ok(await until(() => a.calls.nav && /flap-board\.html\?station=jrkyushu-hakata&edition=jnr1974/.test(a.calls.nav)), '割り当てに従い対応する画面へ移る');
});

test('不正・古い・重複した命令は実行しない。未登録の端末の発信は扱わない', async () => {
  const { con, disps } = await setupPair(['A']);
  const [a] = disps;
  const id = con.agent.devices()[0].id;
  assert.ok(await until(() => con.agent.devices()[0].online));
  assert.equal((await con.agent.command(id, 'format-disk', {}))[0].error, 'unknown-command');
  assert.equal((await con.agent.command(id, 'device-settings', { settings: { volume: 900 } }))[0].error, 'invalid-args');
  assert.equal((await con.agent.command('nobody', 'resync', {}))[0].error, 'unknown-device');
  // 重複：同じ命令 ID は 2 度目を実行しない
  const s = a.agent.session;
  let n = 0;
  const orig = s.cfg.onCommand;
  s.cfg.onCommand = async (...x) => { n++; return orig(...x); };
  const body = { cmdId: 'dup1', name: 'resync', args: {} };
  const header = { to: s.id, ts: Date.now() };
  await s._command(header, body);
  await s._command(header, body);
  assert.equal(n, 1, '重複は 1 回だけ');
  // 古い命令（60 秒超）は実行しない
  s.rttMs = 5; s.offsetMs = 0;
  await s._command({ to: s.id, ts: Date.now() - 120000 }, { cmdId: 'old1', name: 'resync', args: {} });
  assert.equal(n, 1, '古い命令は実行しない');
  // 実行済みの命令 ID は保存され、再起動後の再送でも実行しない
  assert.ok(JSON.parse(a.storage.getItem('stationcore:sync:seen:v1')).includes('dup1'));
});

test('切断中は自律運転、再接続で最新に追いつく。操作卓の再起動・表示端末の再起動からも復帰する', async () => {
  const { net, con, disps } = await setupPair(['A']);
  const [a] = disps;
  assert.ok(await until(() => a.store.state.trains.length === 2));
  // 回線断：表示は最後の状態のまま
  const tA = a.agent.session.transport;
  tA.setOnline(false);
  con.store(CUR).update((s) => { s.trains[1].delay = 11; return s; });
  await wait(300);
  assert.equal(a.store.state.trains[1].delay, 0, '切断中は届かない');
  assert.equal(a.store.state.trains.length, 2, '最後の状態を保って表示を続ける');
  tA.setOnline(true);
  assert.ok(await until(() => a.store.state.trains[1].delay === 11), '復旧で最新に追いつく');
  // 操作卓の再起動（保存済みの設定から復帰。鍵・登録端末は保持）
  const storage = con.storage;
  await con.agent.disable();
  con.store(CUR).update((s) => { s.trains[0].delay = 3; return s; });
  const con2 = consoleSide(net, storage);
  assert.equal(await con2.agent.start(), false, 'disable 後は自動で ON にならない');
  await con2.agent.enable(RELAY);
  assert.equal(con2.agent.devices().length, 1, '登録端末は保持');
  assert.ok(await until(() => a.store.state.trains[0].delay === 3), '再起動した操作卓から状態が届く（世代の変化で全体を取り直す）');
  con2.store(CUR).update((s) => { s.trains[0].delay = 9; return s; });
  assert.ok(await until(() => a.store.state.trains[0].delay === 9), '再起動後も差分が届く');
  // 表示端末の再起動（保存済みの設定から復帰。状態は端末にも残る）
  a.agent.stop();
  const a2 = displaySide(net, { storage: a.storage, kind: 'lcd' });
  assert.equal(a2.store.state.trains[0].delay, 9, '端末の保存状態から即座に表示できる');
  con2.store(CUR).update((s) => { s.trains[1].delay = 2; return s; });
  assert.equal(await a2.agent.start(), true);
  assert.ok(await until(() => a2.store.state.trains[1].delay === 2));
});

test('登録解除：端末は解除され、残りの端末は新しい鍵へ移る。解除した端末は新しい部屋の状態を読めない', async () => {
  const { net, con, disps } = await setupPair(['A', 'B']);
  const [a, b] = disps;
  assert.ok(await until(() => con.agent.devices().filter((x) => x.online).length === 2));
  const [idA, idB] = con.agent.devices().map((d) => d.id);
  const oldCfg = { ...loadDisplayConfig(a.storage) };
  const oldRoom = con.agent.cfg.keys.room;
  assert.equal(await con.agent.unregister(idA), true);
  assert.ok(con.agent.cfg.keys.room !== oldRoom, '部屋の鍵を作り直す');
  assert.deepEqual(con.agent.devices().map((d) => d.id), [idB]);
  assert.ok(await until(() => a.calls.unpaired), '解除された端末は鍵を消して単独運転へ戻る');
  assert.equal(loadDisplayConfig(a.storage), null);
  assert.ok(a.store.state.trains.length === 2, '端末の表示・保存状態は残る');
  assert.ok(await until(() => loadDisplayConfig(b.storage) && loadDisplayConfig(b.storage).room === con.agent.cfg.keys.room), '残りの端末は新しい部屋へ移る');
  con.store(CUR).update((s) => { s.trains[0].delay = 15; return s; });
  assert.ok(await until(() => b.store.state.trains[0].delay === 15), '残りの端末は同期を続ける');
  // 解除前の資格情報で新しい部屋へ入っても、何も得られない
  const { DisplaySession } = await import('../../js/sync/session.js');
  let got = null;
  const spy = new DisplaySession({ room: con.agent.cfg.keys.room, id: idA, aes: oldCfg.aes, signPub: oldCfg.signPub, transport: net.factory({ room: con.agent.cfg.keys.room }), hbMs: 60, onShared: (s) => (got = s) });
  live.push(spy);
  await spy.start();
  await wait(400);
  assert.equal(got, null, '旧い鍵では新しい部屋の状態を復号できない');
  assert.ok((spy.stats.rejected.decrypt || 0) + (spy.stats.rejected.signature || 0) > 0, '拒否として数えられる');
  // 旧い部屋に残った端末（解除済み）が操作卓に現れても、一覧に出ない・状態も受け取らない
  assert.ok(!con.agent.devices().some((d) => d.id === idA));
});

test('鍵の更新に間に合わなかった（オフラインの）端末も、次に接続したとき新しい鍵を受け取る', async () => {
  const { net, con, disps } = await setupPair(['A', 'B']);
  const [a, b] = disps;
  assert.ok(await until(() => con.agent.devices().filter((x) => x.online).length === 2));
  const [idA, idB] = con.agent.devices().map((d) => d.id);
  b.agent.session.transport.setOnline(false); // B はオフライン
  await wait(50);
  await con.agent.unregister(idA);
  assert.equal(loadDisplayConfig(b.storage).room !== con.agent.cfg.keys.room, true, 'B はまだ旧い鍵');
  b.agent.session.transport.setOnline(true);
  assert.ok(await until(() => loadDisplayConfig(b.storage).room === con.agent.cfg.keys.room, 12000), '再接続した B が新しい鍵へ移る');
  con.store(CUR).update((s) => { s.trains[0].delay = 6; return s; });
  assert.ok(await until(() => b.store.state.trains[0].delay === 6));
});

test('端末名の変更は操作卓の登録と端末の両方へ。ペアリングは偽の参加要求・使い回しを受け付けない', async () => {
  const { con, disps } = await setupPair(['リビング LCD']);
  const [a] = disps;
  const id = con.agent.devices()[0].id;
  assert.ok(await until(() => con.agent.devices()[0].online));
  await con.agent.rename(id, '書斎 LED');
  assert.equal(con.agent.devices()[0].name, '書斎 LED');
  assert.ok(await until(() => loadDisplayConfig(a.storage).name === '書斎 LED'));
  assert.ok(await until(() => con.agent.devices()[0].name === '書斎 LED'));
  // 参加の受付を作り、秘密を知らない者の参加要求は無視される
  const net = makeNet();
  const con2 = consoleSide(net);
  await con2.agent.enable(RELAY);
  const { fragment } = await con2.agent.beginPairing();
  const bogus = new URLSearchParams(fragment); bogus.set('s', 'AAAAAAAAAAAAAAAAAAAAAA');
  const d = displaySide(net);
  let err = null;
  const j = await joinPairing({ fragment: bogus.toString(), relay: RELAY, name: '不正', storage: d.storage, transportFactory: net.factory, retryMs: 40, onCode() {}, onDone() { err = 'joined'; }, onError() {} });
  live.push(j);
  await wait(500);
  assert.equal(con2.agent.pair.state, 'waiting', '秘密が違う参加要求は要求として扱われない');
  assert.equal(err, null);
  assert.equal(con2.agent.devices().length, 0);
});
