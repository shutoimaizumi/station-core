import test from 'node:test';
import assert from 'node:assert/strict';
import { generateRoomKeys, importAes, importSignPriv, importSignPub, randomCode } from '../../js/sync/crypto.js';
import { seal, open, ReplayGuard, MAX_SKEW_MS } from '../../js/sync/envelope.js';
import { extractShared, diffShared, applyOps, mergeShared, adjustClock, estimateOffset } from '../../js/sync/diff.js';
import { validateCommand } from '../../js/sync/commands.js';
import { MemoryHub } from '../../js/sync/transport.js';
import { ConsoleSession, DisplaySession } from '../../js/sync/session.js';
import { defaultState } from '../../js/core/store.js';

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
/** 条件が満たされるまで待つ（暗号処理の時間に依存しない） */
async function until(fn, ms = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if (fn()) return true; } catch { /* まだ */ }
    await wait(10);
  }
  return false;
}
const live = [];
test.afterEach(() => { while (live.length) live.pop().stop(); });
async function setup({ nDisplays = 1, latencyMs = 0 } = {}) {
  const k = await generateRoomKeys();
  const hub = new MemoryHub({ latencyMs });
  const state = defaultState();
  state.trains = [{ id: 'a', dep: '09:00', delay: 0 }, { id: 'b', dep: '09:10', delay: 0 }];
  const con = new ConsoleSession({ room: k.room, aes: k.aes, signPriv: k.signPriv, signPub: k.signPub, transport: hub.create(), hbMs: 60 });
  const displays = [];
  for (let i = 0; i < nDisplays; i++) {
    const got = { shared: null, fulls: 0, patches: 0, cmds: [], statuses: [] };
    const d = new DisplaySession({
      room: k.room, id: `d${i}`, name: `端末${i}`, kind: 'lcd', aes: k.aes, signPub: k.signPub, transport: hub.create(), hbMs: 60,
      onShared: (s, { full }) => { got.shared = s; full ? got.fulls++ : got.patches++; },
      onCommand: async (n, a) => { got.cmds.push([n, a]); return { ok: true }; },
      onStatus: (s) => got.statuses.push(s),
      getInfo: () => ({ page: 'board.html' }),
    });
    displays.push({ d, got });
  }
  live.push(con, ...displays.map((x) => x.d));
  return { k, hub, con, displays, state };
}

test('暗号：封筒は暗号文で、鍵・ヘッダー・内容の改ざんを検出する', async () => {
  const k = await generateRoomKeys();
  const aes = await importAes(k.aes);
  const env = await seal({ room: k.room, from: 'x', to: '*', seq: 1, epoch: 'e', ts: 1000, type: 'hb', body: { secret: 'ひみつ' } }, { aes });
  assert.ok(!JSON.stringify(env).includes('ひみつ'), '中継から内容は読めない');
  assert.equal((await open(env, { room: k.room, aes })).body.secret, 'ひみつ');
  const other = await importAes((await generateRoomKeys()).aes);
  assert.equal((await open(env, { room: k.room, aes: other })).reason, 'decrypt');
  assert.equal((await open({ ...env, seq: 2 }, { room: k.room, aes })).reason, 'decrypt', 'ヘッダーの付け替え');
  assert.equal((await open({ ...env, ct: env.ct.slice(0, -2) + 'AA' }, { room: k.room, aes })).ok, false);
  assert.equal((await open({ ...env, room: 'zzz' }, { room: k.room, aes })).reason, 'room');
});

test('署名：操作卓の署名つきだけが命令として通る。共有鍵だけの端末は偽造できない', async () => {
  const k = await generateRoomKeys();
  const aes = await importAes(k.aes);
  const priv = await importSignPriv(k.signPriv);
  const pub = await importSignPub(k.signPub);
  const good = await seal({ room: k.room, from: 'c', to: '*', seq: 1, epoch: 'e', ts: 1, type: 'cmd', body: { name: 'reload' } }, { aes, signPriv: priv });
  assert.equal((await open(good, { room: k.room, aes, signPub: pub })).ok, true);
  const forged = { ...(await seal({ room: k.room, from: 'x', to: '*', seq: 1, epoch: 'e', ts: 1, type: 'cmd', body: { name: 'reload' } }, { aes })), k: 'c' };
  assert.equal((await open(forged, { room: k.room, aes, signPub: pub })).reason, 'unsigned');
  const otherPair = await generateRoomKeys();
  const wrongSig = await seal({ room: k.room, from: 'x', to: '*', seq: 1, epoch: 'e', ts: 1, type: 'cmd', body: {} }, { aes, signPriv: await importSignPriv(otherPair.signPriv) });
  assert.equal((await open(wrongSig, { room: k.room, aes, signPub: pub })).reason, 'signature');
  assert.equal((await open(good, { room: k.room, aes })).reason, 'unsigned', '公開鍵を持たない側は署名つきを開けない');
  assert.equal(randomCode().length, 8);
});

test('再送対策：同じ封筒の再送・巻き戻し・古い時刻は受け付けない', () => {
  const g = new ReplayGuard();
  const h = (seq, ts = 1000, epoch = 'e1') => ({ from: 'c', epoch, seq, ts });
  assert.equal(g.accept(h(1), 1000), true);
  assert.equal(g.accept(h(1), 1000), false, '同じ封筒');
  assert.equal(g.accept(h(0), 1000), false, '巻き戻し');
  assert.equal(g.accept(h(2), 1000), true);
  assert.equal(g.accept(h(1, 1000, 'e2'), 1000), true, '再起動（新しい epoch）');
  assert.equal(g.accept(h(5, 1000), 1000 + MAX_SKEW_MS + 1), false, '時刻が古すぎる');
});

test('差分：共有スライスの抽出・差分・適用。端末ごとの設定は共有しない', () => {
  const s = defaultState();
  s.trains = [{ id: 'a', delay: 0 }, { id: 'b', delay: 0 }];
  s.settings.kiosk = true;
  s.audio.master = true;
  const a = extractShared(s);
  assert.equal(a.audio, undefined, '音響設定は共有しない');
  assert.equal(a.interior, undefined);
  assert.equal(a.settings.kiosk, undefined);
  const s2 = structuredClone(s);
  s2.trains[1].delay = 5;
  s2.trains.push({ id: 'c', delay: 0 });
  s2.clock = { ...s2.clock, rate: 10 };
  const ops = diffShared(a, extractShared(s2));
  assert.deepEqual(ops.find((o) => o.k === 'trains'), { k: 'trains', up: [{ id: 'b', delay: 5 }, { id: 'c', delay: 0 }], rm: [] });
  assert.equal(ops.length, 2, '変化のないスライスは送らない');
  assert.deepEqual(applyOps(a, ops), extractShared(s2));
  const s3 = structuredClone(s2); s3.trains = s3.trains.filter((t) => t.id !== 'a');
  assert.deepEqual(applyOps(extractShared(s2), diffShared(extractShared(s2), extractShared(s3))).trains.map((t) => t.id), ['b', 'c']);
  // 端末の保存状態へ重ねるとき、端末ごとの項目は残る
  const local = defaultState(); local.settings.kiosk = true; local.audio.master = true;
  const merged = mergeShared(local, a);
  assert.equal(merged.settings.kiosk, true);
  assert.equal(merged.audio.master, true);
  assert.equal(merged.trains.length, 2);
  assert.deepEqual(applyOps({ trains: [] }, [{ k: 'unknown', v: 1 }]), { trains: [] }, '未知のスライスは無視');
});

test('時計のずれ：NTP 方式で推定し、操作卓の時計を端末の時刻へ読み替える', () => {
  // 端末が操作卓より 2000ms 進んでいて、片道 50ms
  const e = estimateOffset(10000 + 2000, 10050, 10060, 10110 + 2000);
  assert.equal(e.offsetMs, 2000);
  assert.equal(e.rttMs, 100);
  const c = { mode: 'sim', anchorReal: 5000, anchorSim: 1, rate: 1, paused: false };
  assert.equal(adjustClock(c, 2000).anchorReal, 7000);
  assert.equal(adjustClock(c, NaN), c);
});

test('命令：許可リストにあるものだけ。範囲外・未知・標準音の指定は拒否', () => {
  assert.equal(validateCommand('assign', { station: 'jrkyushu-hakata', edition: 'jnr1974', display: 'flap' }).ok, true);
  assert.equal(validateCommand('assign', { station: 'x', edition: 'y', display: 'crt' }).error, 'invalid-args');
  assert.equal(validateCommand('rm-rf', {}).error, 'unknown-command');
  assert.equal(validateCommand('device-settings', { settings: { volume: 50, mute: false } }).ok, true);
  assert.equal(validateCommand('device-settings', { settings: { volume: 500 } }).ok, false);
  assert.equal(validateCommand('device-settings', { settings: { soundId: 'builtin:bell' } }).ok, false, '標準音は指定できない');
  assert.equal(validateCommand('device-settings', { settings: { soundId: 'usr_abc123' } }).ok, true);
  assert.equal(validateCommand('device-settings', { settings: { evil: 1 } }).ok, false);
});

test('同期：表示端末に状態が届き、差分で更新される。複数端末・端末ごとの命令・結果の返送', async () => {
  const { con, displays, state } = await setup({ nDisplays: 2 });
  await con.start();
  await con.publish(state);
  for (const { d } of displays) await d.start();
  assert.ok(await until(() => displays.every(({ got }) => got.shared && got.shared.trains.length === 2)), '接続時に全体が届く');
  state.trains[0].delay = 7;
  await con.publish(state);
  assert.ok(await until(() => displays.every(({ got }) => got.shared.trains[0].delay === 7)));
  for (const { got } of displays) {
    assert.equal(got.shared.trains[0].delay, 7);
    assert.ok(got.patches >= 1, '差分で届く');
  }
  const r = await con.command('d0', 'device-settings', { settings: { mute: true, volume: 30 } });
  assert.deepEqual(r.map((x) => x.ok), [true]);
  assert.deepEqual(displays[0].got.cmds, [['device-settings', { settings: { mute: true, volume: 30 } }]]);
  assert.equal(displays[1].got.cmds.length, 0, '他の端末には届かない');
  const all = await con.command('*', 'identify', { seconds: 3 });
  assert.equal(all.length, 2);
  assert.ok(all.every((x) => x.ok));
  const denied = await con.command('*', 'assign', { station: 'a', edition: 'b', display: 'lcd' });
  assert.equal(denied[0].error, 'not-broadcastable', '駅・年代の割り当ては一括では送らない');
  const bad = await con.command('d0', 'device-settings', { settings: { volume: 999 } });
  assert.equal(bad[0].error, 'invalid-args');
  assert.ok(await until(() => con.presence().every((x) => x.inSync)), '生存通知で同期済みが分かる');
  const p = con.presence();
  assert.equal(p.length, 2);
  assert.ok(p.every((x) => x.online && x.inSync && x.kind === 'lcd' && x.info.page === 'board.html'));
  for (const { d } of displays) d.stop();
  con.stop();
});

test('通信断：表示端末は最後の状態で自律運転を続け、復帰すると再同期する。操作卓は端末の状態を把握する', async () => {
  const { con, displays, state, hub } = await setup();
  const { d, got } = displays[0];
  await con.start();
  await con.publish(state);
  await d.start();
  assert.ok(await until(() => got.shared && d.status === 'live'));
  d.transport.setOnline(false);
  await wait(30);
  assert.equal(d.status, 'offline');
  assert.equal(got.shared.trains.length, 2, '切断後も最後の状態を保持（自律運転）');
  state.trains[1].delay = 9;
  state.message.enabled = false;
  await con.publish(state);
  state.trains.push({ id: 'z', dep: '10:00', delay: 0 });
  await con.publish(state);
  await wait(60);
  assert.equal(got.shared.trains[1].delay, 0, '切断中は変わらない');
  assert.ok(await until(() => con.presence()[0].online === false), '操作卓から見て端末は切断');
  d.transport.setOnline(true);
  assert.ok(await until(() => d.status === 'live' && got.shared.trains.length === 3));
  assert.equal(got.shared.trains[1].delay, 9, '復帰後に最新へ同期');
  assert.equal(got.shared.message.enabled, false);
  assert.equal(con.presence()[0].online, true);
  assert.ok(got.fulls >= 2, '復帰時は全体の再同期');
  d.stop(); con.stop();
});

test('版の欠落：差分が 1 通落ちても、次の差分または生存通知で全体を取り直して追いつく', async () => {
  const { con, displays, state, hub } = await setup();
  const { d, got } = displays[0];
  await con.start(); await con.publish(state); await d.start();
  assert.ok(await until(() => got.shared && d.status === 'live'));
  hub.dropNext = 1;
  state.trains[0].delay = 3; await con.publish(state);
  state.trains[1].delay = 4; await con.publish(state);
  assert.ok(await until(() => got.shared.trains[0].delay === 3 && got.shared.trains[1].delay === 4, 4000));
  d.stop(); con.stop();
});

test('大きな状態：分割して送り、端末で組み立てる', async () => {
  const { con, displays, state } = await setup();
  state.trains = Array.from({ length: 1500 }, (_, i) => ({ id: `t${i}`, dep: '09:00', dest: { ja: '行先'.repeat(5) }, delay: 0 }));
  await con.start(); await con.publish(state);
  await displays[0].d.start();
  assert.ok(await until(() => displays[0].got.shared && displays[0].got.shared.trains.length === 1500, 5000));
  displays[0].d.stop(); con.stop();
});

test('安全性：鍵の違う端末・署名のない命令・再送・他の部屋は無視される', async () => {
  const { k, con, displays, state, hub } = await setup();
  const { d, got } = displays[0];
  await con.start(); await con.publish(state); await d.start();
  assert.ok(await until(() => got.shared && d.status === 'live'));
  // 攻撃者：別の鍵で封筒を作って流す
  const evil = await generateRoomKeys();
  const evilAes = await importAes(evil.aes);
  const inject = (env) => hub.members.forEach((m) => m.handlers.forEach((h) => h(JSON.parse(JSON.stringify(env)))));
  inject(await seal({ room: k.room, from: 'evil', to: '*', seq: 1, epoch: 'e', ts: Date.now(), type: 'cmd', body: { cmdId: 'x', name: 'reload', args: {} } }, { aes: evilAes, signPriv: await importSignPriv(evil.signPriv) }));
  // 共有鍵を持つ端末が 'c' を名乗る
  const aes = await importAes(k.aes);
  const fake = { ...(await seal({ room: k.room, from: 'd9', to: '*', seq: 1, epoch: 'e', ts: Date.now(), type: 'cmd', body: { cmdId: 'y', name: 'reload', args: {} } }, { aes })), k: 'c' };
  inject(fake);
  await wait(40);
  assert.equal(got.cmds.length, 0, '偽造された命令は実行されない');
  assert.ok(d.stats.rejected.signature >= 1 && d.stats.rejected.unsigned >= 1);
  // 正規の命令を傍受して再送
  const before = hub.log.length;
  await con.command('d0', 'identify', {});
  const cmdEnv = hub.log.slice(before).find((e) => e.k === 'c' && e.to === 'd0');
  assert.equal(got.cmds.length, 1);
  inject(cmdEnv);
  await wait(40);
  assert.equal(got.cmds.length, 1, '再送された命令は実行されない');
  assert.ok(d.stats.rejected.replay >= 1);
  d.stop(); con.stop();
});

test('時刻のずれ：端末が操作卓より進んでいても、往復で補正値を推定する', async () => {
  const k = await generateRoomKeys();
  const hub = new MemoryHub({ latencyMs: 5 });
  let cn = 1_000_000;
  const con = new ConsoleSession({ room: k.room, aes: k.aes, signPriv: k.signPriv, signPub: k.signPub, transport: hub.create(), hbMs: 5000, now: () => Date.now() });
  const d = new DisplaySession({ room: k.room, id: 'p', aes: k.aes, signPub: k.signPub, transport: hub.create(), hbMs: 5000, now: () => Date.now() + 3000 });
  live.push(con, d);
  await con.start(); await d.start();
  assert.ok(await until(() => d.rttMs !== null), '往復を測定');
  assert.ok(Math.abs(d.offsetMs - 3000) < 25, `推定 ${d.offsetMs}`);
});

test('HTTP 中継（tools/relay.mjs）：SSE＋POST で操作卓と表示端末が同期し、中継は暗号文しか見えない。切断後に再接続して追いつく', async () => {
  const { createRelay } = await import('../../tools/relay.mjs');
  const { HttpTransport } = await import('../../js/sync/http-transport.js');
  const { server } = createRelay();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const k = await generateRoomKeys();
  const state = defaultState();
  state.trains = [{ id: 'a', dep: '09:00', delay: 0 }];
  const seenByRelay = [];
  const spyFetch = (u, o) => { if (o && o.body) seenByRelay.push(o.body); return fetch(u, o); };
  const con = new ConsoleSession({ room: k.room, aes: k.aes, signPriv: k.signPriv, signPub: k.signPub, transport: new HttpTransport({ baseUrl: base, room: k.room, fetchImpl: spyFetch, minRetryMs: 50 }), hbMs: 200 });
  const got = { shared: null };
  const d = new DisplaySession({ room: k.room, id: 'ipad', aes: k.aes, signPub: k.signPub, transport: new HttpTransport({ baseUrl: base, room: k.room, minRetryMs: 50 }), hbMs: 200, onShared: (s) => (got.shared = s) });
  live.push(con, d);
  try {
    await con.start(); await con.publish(state); await d.start();
    assert.ok(await until(() => got.shared && got.shared.trains.length === 1, 5000), '中継経由で届く');
    state.trains[0].delay = 4; await con.publish(state);
    assert.ok(await until(() => got.shared.trains[0].delay === 4, 5000));
    assert.ok(seenByRelay.length > 0 && seenByRelay.every((b) => !b.includes('"trains"') && !b.includes('09:00')), '中継に渡るのは暗号文だけ');
    // 表示端末の受信を止める（切断）→ その間に更新 → 再接続後に追いつく
    d.transport.abort.abort();
    state.trains[0].delay = 8; await con.publish(state);
    assert.ok(await until(() => got.shared.trains[0].delay === 8, 8000), '再接続後に最新へ追いつく');
    // 不正な部屋 ID・大きすぎる本文
    assert.equal((await fetch(`${base}/r/short`, { method: 'POST', body: '{}' })).status, 404);
    assert.equal((await fetch(`${base}/r/${k.room}`, { method: 'POST', body: 'x'.repeat(70000) }).catch(() => ({ status: 413 }))).status, 413);
    assert.equal((await fetch(`${base}/r/${k.room}`, { method: 'POST', body: '{"room":"other"}' })).status, 400);
  } finally {
    live.splice(0).forEach((s) => s.stop());
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('ペアリング：QR に鍵を載せず、操作卓の承認で部屋の資格情報（署名の秘密鍵を除く）を渡す。失効・盗み見・使い回しを拒否', async () => {
  const { createOffer, offerToFragment, offerFromFragment, makeJoin, verifyJoin, makeGrant, openGrant, OFFER_TTL_MS } = await import('../../js/sync/pairing.js');
  const room = await generateRoomKeys();
  const t0 = 1_000_000;
  const { offer, ecdhPriv } = await createOffer(t0);
  const frag = offerToFragment(offer);
  assert.ok(!frag.includes(room.aes) && !frag.includes(room.room) && !frag.includes('"d"'), 'QR に部屋の鍵・署名の秘密鍵を含めない');
  const seen = offerFromFragment(`#${frag}`);
  assert.equal(seen.rendezvous, offer.rendezvous);
  // 表示端末が参加要求
  const { join, ecdhPriv: devPriv, code: devCode } = await makeJoin(seen, { name: 'iPad 1', role: 'display' });
  const v = await verifyJoin(offer, join, t0 + 1000);
  assert.equal(v.ok, true);
  assert.equal(v.code, devCode, '両画面に同じ照合コードが出る');
  assert.equal(v.device.name, 'iPad 1');
  // 承認 → 資格情報
  const grant = await makeGrant(offer, ecdhPriv, join, { room: room.room, aes: room.aes, signPub: room.signPub });
  assert.ok(!JSON.stringify(grant).includes(room.aes), '搬送路には暗号文だけ');
  const got = await openGrant(seen, devPriv, grant);
  assert.equal(got.room, room.room);
  assert.equal(got.aes, room.aes);
  assert.equal(got.role, 'display');
  assert.equal(got.signPriv, undefined, '署名の秘密鍵は渡さない');
  // 盗み見た第三者（QR は撮影したが承認はない）
  const evil = await makeJoin(seen, { name: 'evil' });
  const otherPriv = (await makeJoin(seen, { name: 'x' })).ecdhPriv;
  assert.equal(await openGrant(seen, otherPriv, grant), null, '別の端末の鍵では開けない');
  // 秘密を知らない参加要求・改ざん・失効
  const bad = await makeJoin({ ...seen, secret: 'AAAAAAAAAAAAAAAAAAAAAA' }, { name: 'forger' });
  assert.equal((await verifyJoin(offer, bad.join, t0)).reason, 'mac');
  assert.equal((await verifyJoin(offer, { ...join, body: { ...join.body, role: 'viewer' } }, t0)).reason, 'mac', '役割の書き換え');
  assert.equal((await verifyJoin(offer, join, t0 + OFFER_TTL_MS + 1)).reason, 'expired', '10 分で失効');
  assert.equal(await openGrant(seen, devPriv, { ...grant, ct: grant.ct.slice(0, -2) + 'AA' }), null);
  assert.ok(evil.code !== devCode);
});
