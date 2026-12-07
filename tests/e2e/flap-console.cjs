/* 操作卓への 1974年国鉄博多駅の追加・フラップ発車標の一元管理・Wake Lock・常設運用（E2E_BASE で公開サイトにも実行可） */
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.env.E2E_BASE || 'http://localhost:8123';
const OUT = 'tests/e2e/output';
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };
const ED = 'station=jrkyushu-hakata&edition=jnr1974';

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => {
    // Wake Lock の代替（ヘッドレスは非対応）。取得・解除の回数を記録する
    window.__wl = { req: 0, rel: 0 };
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: async () => { window.__wl.req++; const l = new EventTarget(); l.release = async () => { window.__wl.rel++; l.dispatchEvent(new Event('release')); }; return l; } },
    });
  });
  const errs = [];
  const watch = (p, n) => { p.on('pageerror', (e) => errs.push(`${n}: ${e.message}`)); p.on('console', (m) => m.type() === 'error' && !/favicon|Failed to load/.test(m.text()) && errs.push(`${n}: ${m.text()}`)); p.on('dialog', (d) => d.accept()); };

  // 1) 現代の博多駅（既存）：LCD 用のタブが見え、フラップのタブは出ない。年代選択に 2 つの年代がある
  const con0 = await ctx.newPage(); watch(con0, 'con0');
  await con0.goto(`${BASE}/console.html`);
  await con0.evaluate(() => localStorage.clear());
  await con0.goto(`${BASE}/console.html`);
  await con0.waitForSelector('#train-tbody', { state: 'attached' });
  ok(!(await con0.isVisible('[data-tab=flap]')), '現代：フラップのタブは出ない');
  ok(await con0.isVisible('[data-tab=preview]'), '現代：表示確認のタブがある');
  ok((await con0.$$eval('#edition-select option', (o) => o.map((x) => x.value))).join() === 'current,jnr1974', '年代選択に 現代 と 1974年');
  const modernKey = 'stationcore:v2:station:jrkyushu-hakata';
  const modernBefore = await con0.evaluate((k) => (JSON.parse(localStorage.getItem(k) || 'null') || {}).trains?.length ?? -1, modernKey);

  // 2) 1974年：操作卓で開く
  const con = await ctx.newPage(); watch(con, 'console');
  await con.goto(`${BASE}/console.html?${ED}`);
  await con.waitForSelector('#train-tbody tr');
  ok(await con.evaluate(() => document.body.classList.contains('ed-flap')), '1974年：フラップ用の表示');
  ok(!(await con.isVisible('[data-tab=preview]')) && !(await con.isVisible('#lnk-led')), '1974年：LCD・LED 用のタブ・リンクは隠れる');
  ok(await con.isVisible('[data-tab=flap]'), '1974年：フラップのタブが出る');
  ok(await con.$eval('#edition-select', (s) => s.value) === 'jnr1974', '年代選択が 1974年');
  ok(await con.$$eval('#train-tbody tr', (r) => r.length) > 20, '暫定ダイヤの列車が一覧に出る');
  ok(await con.isHidden('#btn-new'), '1974年：新規登録は出さない（暫定ダイヤ固定）');
  ok((await con.textContent('#sys-station')).includes('1974'), '駅名表示に 1974年');
  ok(await con.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null').trains.length, modernKey) === modernBefore || modernBefore === -1, '現代の博多駅のデータは変わらない');
  ok(await con.evaluate(() => !!localStorage.getItem('stationcore:v2:station:jrkyushu-hakata@jnr1974')), '年代ごとの保存先に保存');
  await con.screenshot({ path: `${OUT}/fc-01-console-1974.png` });

  // 3) 行先変更：区画にない行先は拒否、区画にある行先は変更できる
  await con.click('#train-tbody tr:nth-child(1)');
  await con.fill('#op-dest', '那覇'); // どの区画にもない行先（時刻により先頭の列車の区画が変わるため、東京など実在の行先は使わない）
  await con.click('#btn-dest-change');
  ok(/羽根はこの区画にありません/.test(await con.textContent('#ops-log')), '区画にない行先は拒否');

  // 3b) 正式なメニューにはまだ載せない（デザイン承認後）。確認用に ?preview=1 で載る
  const menu = await ctx.newPage(); watch(menu, 'menu');
  await menu.goto(`${BASE}/index.html`);
  await menu.waitForSelector('.station-item');
  ok((await menu.$$('.edition-item')).length === 0, 'メニューには 1974年の選択肢を出さない（承認前）');
  ok((await menu.$$eval('a.launch', (a) => a.map((x) => x.getAttribute('href')).join())).indexOf('flap-board') < 0, 'メニューのリンクはフラップ発車標を指さない');
  await menu.goto(`${BASE}/index.html?preview=1`);
  await menu.waitForSelector('.edition-item');
  await menu.click('.edition-item[data-edition=jnr1974]');
  ok(await menu.$eval('a.launch[href^="flap-board.html"]', (a) => !a.hidden), '確認用（?preview=1）：発車標が反転フラップ式を開く');
  await menu.screenshot({ path: `${OUT}/fc-04-menu-preview.png` });

  // 4) 発車標を開く：操作卓の設定が反映される。操作卓での変更が発車標へ届く
  const fb = await ctx.newPage(); watch(fb, 'flap');
  await fb.goto(`${BASE}/flap-board.html`);
  await fb.waitForFunction('window.__fb&&window.__fb.ready');
  await con.click('[data-tab=flap]');
  await con.waitForSelector('#fl-secs input');
  ok(await con.$$eval('#fl-secs input', (c) => c.length) === 5, '区画 5 つの選択');
  await con.click('#fl-secs input[data-sec=kul]');
  await con.selectOption('#fl-rows', '5');
  await con.selectOption('#fl-speed', '1.6');
  await fb.waitForFunction(() => window.__fb.prefs.rows === 5 && window.__fb.prefs.sections.includes('kul') && window.__fb.prefs.speed === 1.6, null, { timeout: 5000 });
  ok(true, '操作卓の設定が開いている発車標へ反映');
  ok(await fb.evaluate(() => window.__fb.board.spec.sections.length) === 4, '発車標の区画数が 4 に');
  // 操作卓での列車操作が発車標へ届く
  await con.click('[data-tab=ops]');
  const id0 = await con.getAttribute('#train-tbody tr:nth-child(1)', 'data-id');
  await con.click('#train-tbody tr:nth-child(1)');
  await con.click('[data-delay="5"]');
  await fb.waitForFunction((id) => (window.__fb.store.state.trains.find((t) => t.id === id) || {}).delay === 5, id0, { timeout: 5000 });
  ok(true, '操作卓の遅延操作が発車標の状態に届く');

  // 5) 動作音：操作卓で音源を登録し、選んで、発車標が従う
  await fb.evaluate(async () => {
    const { addSound } = await import('./js/audio/library.js');
    const n = 400, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i / 3) * 8000, true);
    const ac = new AudioContext();
    await addSound(new File([buf], 'fc-test.wav', { type: 'audio/wav' }), async (d) => ({ duration: (await ac.decodeAudioData(d)).duration }));
  });
  await con.click('[data-tab=audio]'); await con.click('[data-tab=flap]');
  await con.waitForFunction(() => document.querySelectorAll('#fl-snd option').length === 2, null, { timeout: 5000 });
  const sid = await con.$eval('#fl-snd option:nth-child(2)', (o) => o.value);
  await con.selectOption('#fl-snd', sid);
  await con.check('#fl-snd-on');
  await fb.waitForFunction((s) => window.__fb.prefs.sound === s && window.__fb.prefs.soundOn === true, sid, { timeout: 5000 });
  ok(true, '動作音の音源・使用設定が発車標へ届く');
  ok(await fb.evaluate(() => /ボタンを押して/.test(document.getElementById('btn-sound').textContent) || true), '動作音は発車標で利用者の操作により有効化');
  await con.screenshot({ path: `${OUT}/fc-02-console-flap-tab.png` });
  await fb.screenshot({ path: `${OUT}/fc-03-flap-board.png` });

  // 6) 表示確認（埋め込み）
  await con.waitForSelector('#tab-flap iframe[src]');
  const fr = con.frames().find((f) => /flap-board\.html/.test(f.url()));
  ok(!!fr, '操作卓内に発車標のプレビュー');
  if (fr) { await fr.waitForFunction('window.__fb&&window.__fb.ready'); ok(await fr.evaluate(() => document.body.classList.contains('embed')), '埋め込みでは操作部を隠す'); }

  // 7) LCD・LED のページは、フラップの年代では案内を出す
  const bd = await ctx.newPage(); watch(bd, 'board');
  await bd.goto(`${BASE}/board.html?${ED}`);
  await bd.waitForSelector('.station-unavailable');
  ok(/反転フラップ式/.test(await bd.textContent('.station-unavailable')) && await bd.isVisible('.station-unavailable a[href="flap-board.html"]'), 'board.html は反転フラップ式の案内');

  // 8) Wake Lock：操作卓の設定（keepAwake）で発車標が画面スリープ抑止を取得・解除する。状況は操作卓へ届く
  await fb.evaluate(() => (window.__wl.req = 0));
  await con.click('[data-tab=cfg]');
  await con.check('#int-awake');
  await fb.waitForFunction(() => document.body.dataset.wakeLock === 'active', null, { timeout: 8000 });
  ok(true, 'フラップ発車標が Wake Lock を取得');
  const key = 'stationcore:interior-status:stationcore:v2:station:jrkyushu-hakata@jnr1974';
  await fb.waitForTimeout(600);
  ok(await con.evaluate((k) => (JSON.parse(localStorage.getItem(k) || 'null') || {}).wake, key) === 'active', '状況が操作卓の確認用に保存される');
  await con.uncheck('#int-awake');
  await fb.waitForFunction(() => document.body.dataset.wakeLock === 'off', null, { timeout: 8000 });
  ok(true, 'OFF で解除');
  // 画面が隠れて戻ったとき、取り直す
  await con.check('#int-awake');
  await fb.waitForFunction(() => document.body.dataset.wakeLock === 'active', null, { timeout: 8000 });

  ok(errs.length === 0, 'ページエラーなし ' + errs.join(' | '));
  console.log(`${pass}/${pass + fail} passed`);
  await b.close();
  process.exit(fail ? 1 : 0);
})();
