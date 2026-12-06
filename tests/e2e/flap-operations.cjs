/* 常設運用と年代の分離：現代と1974年の混在なし・登録音源の保持・Wake Lock の再取得・定時再読み込み・夜間減光/消音 */
const { chromium } = require('playwright');
const BASE = process.env.E2E_BASE || 'http://localhost:8123';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };
const MODERN = 'stationcore:v2:station:jrkyushu-hakata';
const OLD = `${MODERN}@jnr1974`;
const ED = 'station=jrkyushu-hakata&edition=jnr1974';
const rd = (p, k) => p.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), k);

(async () => {
  const b = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const ctx = await b.newContext({ viewport: { width: 1180, height: 820 } });
  await ctx.addInitScript(() => {
    window.__dt = 0;
    const rn = Date.now.bind(Date);
    Date.now = () => rn() + window.__dt;
    window.__wl = { req: 0, locks: [] };
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: async () => { window.__wl.req++; const l = new EventTarget(); l.release = async () => l.dispatchEvent(new Event('release')); window.__wl.locks.push(l); return l; } },
    });
    const o = AudioBufferSourceNode.prototype.start;
    window.__starts = 0;
    AudioBufferSourceNode.prototype.start = function (...a) { if (!this.buffer || this.buffer.length > 1) window.__starts++; return o.apply(this, a); };
  });
  const errs = [];
  const watch = (p, n) => { p.on('pageerror', (e) => errs.push(`${n}: ${e.message}`)); p.on('dialog', (d) => d.accept()); };

  // ---- 年代の分離 ----
  const con = await ctx.newPage(); watch(con, 'con');
  await con.goto(`${BASE}/console.html`);
  await con.evaluate(() => localStorage.clear());
  await con.goto(`${BASE}/console.html`);
  // 現代に音源を登録し、現代の設定を変える
  await con.evaluate(async () => {
    const { addSound } = await import('./js/audio/library.js');
    const n = 400, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i / 3) * 8000, true);
    const ac = new AudioContext();
    await addSound(new File([buf], 'ops-test.wav', { type: 'audio/wav' }), async (d) => ({ duration: (await ac.decodeAudioData(d)).duration }));
    window.__stationCoreConsole.store.update((s) => { s.settings.stationName = { ja: '現代博多', en: 'M' }; s.audio.random.enabled = true; s.interior.keepAwake = false; });
  });
  const modernBefore = JSON.stringify(await rd(con, MODERN));
  const soundsBefore = await con.evaluate(async () => (await (await import('./js/audio/library.js')).listSounds()).map((s) => s.id).join());
  ok(soundsBefore.startsWith('usr_'), '現代で音源を登録');

  // 1974年へ切り替え（年代選択）→ 設定を変える
  await con.selectOption('#edition-select', 'jnr1974');
  await con.waitForFunction(() => location.search.includes('jnr1974'));
  await con.waitForSelector('#train-tbody tr');
  const old1 = await rd(con, OLD);
  ok(old1 && old1.settings.stationName.ja === '博多', '1974年は現代の駅名設定を引き継がない（初期値）');
  await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.audio.random.enabled = false; s.settings.stationName = { ja: '旧博多', en: 'O' }; s.interior.keepAwake = true; s.interior.dim = { enabled: true, from: '00:00', to: '23:59', level: 60 }; }));
  ok(JSON.stringify(await rd(con, MODERN)) === modernBefore, '1974年での変更は現代の保存データに影響しない');
  // 現代へ戻る
  await con.selectOption('#edition-select', 'current');
  await con.waitForFunction(() => !location.search.includes('jnr1974'));
  await con.waitForSelector('#train-tbody', { state: 'attached' });
  const mAfter = await rd(con, MODERN);
  ok(JSON.stringify(mAfter) === modernBefore, '現代へ戻っても現代の設定は保持（混在なし）');
  ok(mAfter.settings.stationName.ja === '現代博多' && mAfter.audio.random.enabled === true && mAfter.interior.keepAwake === false, '現代の駅名・簡易ランダム・常設設定が元のまま');
  ok((await rd(con, OLD)).settings.stationName.ja === '旧博多', '1974年側の設定も保持');
  ok((await con.evaluate(async () => (await (await import('./js/audio/library.js')).listSounds()).map((s) => s.id).join())) === soundsBefore, '年代の切替で登録音源は消えない');

  // ---- 常設運用（1974年の発車標）----
  const fb = await ctx.newPage(); watch(fb, 'flap');
  await fb.goto(`${BASE}/flap-board.html`);
  await fb.waitForFunction('window.__fb&&window.__fb.ready');
  await fb.waitForFunction(() => document.body.dataset.wakeLock === 'active', null, { timeout: 8000 });
  ok(true, 'Wake Lock 取得（状態を画面に保持：data-wake-lock=active）');
  const st = await rd(fb, `stationcore:interior-status:${OLD}`);
  ok(st && st.wake === 'active' && st.wakeSupported === true, '取得状態が操作卓の確認用に公開される');
  // スリープ：OS が解除 → 復帰で再取得
  await fb.evaluate(() => { window.__wl.locks.forEach((l) => l.dispatchEvent(new Event('release'))); });
  await fb.waitForFunction(() => document.body.dataset.wakeLock === 'released', null, { timeout: 4000 });
  ok(true, '解除されたことを検知（released）');
  const req0 = await fb.evaluate(() => window.__wl.req);
  await fb.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await fb.waitForFunction((n) => window.__wl.req > n && document.body.dataset.wakeLock === 'active', req0, { timeout: 5000 });
  ok(true, 'スリープ復帰（表示に戻ったとき）に再取得');

  // 操作卓の「設定」で取得状態を確認できる
  await con.goto(`${BASE}/console.html?${ED}`);
  await con.click('[data-tab=cfg]');
  await con.waitForFunction(() => /flap-board\.html.*画面スリープ抑止/.test(document.getElementById('int-compat').innerText) && /有効（画面を消灯させません）/.test(document.getElementById('int-compat').innerText), null, { timeout: 8000 });
  ok(true, '操作卓の設定タブで発車標の Wake Lock 状態（有効）を確認できる');

  // 夜間減光（実時刻の JST。終日指定）
  await fb.waitForTimeout(400);
  ok(await fb.evaluate(() => Number(getComputedStyle(document.querySelector('.night-dim')).opacity)) > 0.55, '夜間減光が効く（level 60%）');
  ok(await fb.evaluate(() => !!window.__fb.board.busy === false), '減光中も表示の更新は止まらない');
  await con.goto(`${BASE}/console.html?${ED}`);
  await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.interior.dim.enabled = false; }));
  await fb.waitForFunction(() => Number(getComputedStyle(document.querySelector('.night-dim')).opacity) === 0, null, { timeout: 5000 });
  ok(true, '減光を OFF にすると明るさが戻る');

  // 夜間消音：動作音が止まる
  await con.evaluate(async () => {
    const id = (await (await import('./js/audio/library.js')).listSounds())[0].id;
    localStorage.setItem('stationcore:flap:prefs:v1', JSON.stringify({ sections: ['kdx', 'kdl', 'kux'], rows: 4, speed: 1, sound: id, soundOn: true }));
  });
  await fb.waitForTimeout(500);
  await fb.click('#btn-sound'); // 利用者の操作で有効化
  await fb.waitForTimeout(400);
  const clk = (h) => fb.evaluate((h) => { const d = new Date(Date.now() + 9 * 3600e3); const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h - 9, 0, 0); window.__fb.store.update((s) => { s.clock = { mode: 'sim', anchorReal: Date.now(), anchorSim: ms, rate: 1, paused: false }; }); }, h);
  await clk(8); await fb.waitForFunction('!window.__fb.board.busy', null, { timeout: 60000 });
  await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.audio.night = { enabled: true, from: '00:00', to: '23:59' }; }));
  await fb.waitForTimeout(600);
  const p0 = await fb.evaluate(() => window.__fb.sound.stats().played);
  await clk(14); await fb.waitForFunction('!window.__fb.board.busy', null, { timeout: 60000 });
  ok(await fb.evaluate(() => window.__fb.sound.stats().played) === p0, '夜間消音中は動作音が鳴らない（羽根は回る）');
  await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.audio.night.enabled = false; }));
  await fb.waitForFunction(() => !window.__fb.store.state.audio.night.enabled, null, { timeout: 5000 });
  await clk(6);
  await fb.waitForFunction((n) => window.__fb.sound.stats().played > n, p0, { timeout: 20000 }).catch(() => {});
  ok(await fb.evaluate(() => window.__fb.sound.stats().played) > p0, '夜間消音を解除すると鳴る');
  await fb.waitForFunction('!window.__fb.board.busy', null, { timeout: 60000 });

  // 定時再読み込み：設定・状態が保持され、Wake Lock を再取得する
  await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.trains[0].delay = 9; }));
  const hh = await fb.evaluate(() => { const d = new Date(Date.now() + 9 * 3600e3 + 5 * 60e3); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); });
  await con.evaluate((at) => window.__stationCoreConsole.store.update((s) => { s.interior.dailyReload = { enabled: true, at }; }), hh);
  await fb.waitForTimeout(400);
  const prefsBefore = await rd(fb, 'stationcore:flap:prefs:v1');
  await fb.evaluate(() => { window.__marker = 1; window.__dt = 20 * 60e3; });
  await fb.waitForFunction(() => !window.__marker, null, { timeout: 45000 }).catch(() => {});
  await fb.waitForFunction('window.__fb&&window.__fb.ready', null, { timeout: 15000 });
  ok(await fb.evaluate(() => !window.__marker), '定時再読み込みが実行された');
  ok(JSON.stringify(await rd(fb, 'stationcore:flap:prefs:v1')) === JSON.stringify(prefsBefore), '再読み込み後も表示設定が保持');
  ok((await rd(fb, OLD)).trains[0].delay === 9 && (await rd(fb, OLD)).interior.keepAwake === true, '再読み込み後も状態（係員操作・常設設定）が保持');
  await fb.waitForFunction(() => document.body.dataset.wakeLock === 'active', null, { timeout: 8000 });
  ok(true, '再読み込み後に Wake Lock を再取得');

  ok(errs.length === 0, 'ページエラーなし ' + errs.join('|'));
  console.log(`${pass}/${pass + fail} passed`);
  await b.close();
  process.exit(fail ? 1 : 0);
})();
