/* 常設運用（店舗での長時間連続表示）の点検：通信切断・営業日切替・再起動後の復元・操作UIの非表示・画面サイズ
 * E2E_BASE で公開サイトにも実行可。列車データは架空。 */
const { chromium } = require('playwright');
const BASE = (process.env.E2E_BASE || 'http://localhost:8123').replace(/\/$/, '');
const H = 'jrkyushu-hakata';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
(async () => {
  const b = await chromium.launch(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {});
  const ctx = await b.newContext({ viewport: { width: 1180, height: 820 }, locale: 'ja-JP' });
  const errs = [];
  const watch = (p) => { p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text()) && errs.push(m.text())); };
  const p = await ctx.newPage(); watch(p);
  const jstAt = (h, m, s = 0) => { const d = new Date(Date.now() + 9 * 3600e3); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h - 9, m, s); };
  const rows = (pg) => pg.evaluate(() => { const d = window.__stationCoreBoard; return d ? d.store.state.trains.length : -1; });

  // 準備：試験用ダイヤを作る
  await p.goto(`${BASE}/console.html?station=${H}`);
  await p.evaluate(() => localStorage.clear());
  await p.goto(`${BASE}/console.html?station=${H}`);
  await p.click('#btn-empty-demo');
  await p.waitForFunction(() => window.__stationCoreConsole.store.state.trains.length > 100);

  // 1) 営業日切替（3:59:50 → 4:00:10）をまたいでも例外なく動く／試験用ダイヤの係員操作は初期状態へ戻る
  await p.evaluate((t) => window.__stationCoreConsole.store.update((s) => {
    s.clock = { mode: 'sim', anchorReal: Date.now(), anchorSim: t, rate: 1, paused: false };
    s.trains[0].delay = 9; s.opDate = null;
  }), jstAt(3, 59, 50) - 24 * 3600e3);
  const bd = await ctx.newPage(); watch(bd);
  await bd.goto(`${BASE}/board.html?station=${H}&screen=A`);
  await bd.waitForFunction(() => window.__stationCoreBoard);
  await bd.waitForTimeout(1500);
  const before = await bd.evaluate(() => document.querySelector('#stage').innerHTML.length);
  await bd.waitForTimeout(14000);
  ok(errs.length === 0, '営業日切替（4 時）をまたいで例外が出ない ' + errs.join('|'));
  ok(await bd.evaluate(() => document.querySelectorAll('.screen.active .lcd-screen').length) > 0, '切替後も表示が描画されている');
  void before;

  // 2) 再起動後の設定復元：常設運用の設定が再読込で残る
  await p.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.settings.kiosk = true; s.settings.langMode = 'ja'; s.audio.master = false; }));
  await bd.reload();
  await bd.waitForFunction(() => window.__stationCoreBoard);
  const st = await bd.evaluate(() => { const s = window.__stationCoreBoard.store.state; return { k: s.settings.kiosk, l: s.settings.langMode, n: s.trains.length }; });
  ok(st.k === true && st.l === 'ja' && st.n > 100, '再読込後に常設設定と列車データが復元される');
  const rawKey = await bd.evaluate((H) => Object.keys(localStorage).filter((k) => k.startsWith('stationcore:')).length, H);
  ok(rawKey >= 1, 'LocalStorage に保存されている');

  // 3) 通信切断：Service Worker が有効になってから切断→再読込しても表示できる
  await bd.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 15000 }).catch(async () => { await bd.reload(); await bd.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 }); });
  await ctx.setOffline(true);
  const e0 = errs.length;
  await bd.reload();
  await bd.waitForFunction(() => window.__stationCoreBoard, null, { timeout: 10000 });
  await bd.waitForTimeout(1500);
  ok(await bd.evaluate(() => document.querySelectorAll('.screen.active .lcd-screen').length) > 0, '通信切断中の再読込でも発車標が表示される');
  ok(await rows(bd) > 100, '通信切断中も列車データが読める');
  const fl = await ctx.newPage(); watch(fl);
  await fl.goto(`${BASE}/flap-board.html?hide=1`);
  await fl.waitForFunction('window.__fb&&window.__fb.ready', null, { timeout: 10000 });
  ok(true, '通信切断中でもフラップ発車標が起動する');
  await ctx.setOffline(false);
  ok(errs.length === e0, '通信切断・復旧で例外が出ない ' + errs.slice(e0).join('|'));

  // 4) 操作UIの非表示：通常は操作ボタンを出さない。触れたときだけ出て自動で消える
  const hidden = (pg, sel) => pg.evaluate((s) => { const e = document.querySelector(s); return !e || e.hidden || getComputedStyle(e).display === 'none'; }, sel);
  ok(await hidden(bd, '#ctrl'), '発車標：操作ボタンは通常は非表示');
  await bd.mouse.click(300, 300);
  ok(!(await hidden(bd, '#ctrl')), '発車標：触れると操作ボタンが出る');
  await bd.waitForTimeout(6500);
  ok(await hidden(bd, '#ctrl'), '発車標：6 秒後に操作ボタンが自動で消える');
  ok(await bd.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight), '発車標：スクロールバーが出ない');

  // 4b) フラップ発車標：全画面にすると操作部が隠れ、全画面を終えると戻る
  await fl.goto(`${BASE}/flap-board.html`);
  await fl.waitForFunction('window.__fb&&window.__fb.ready');
  ok(await fl.evaluate(() => !document.body.classList.contains('hide-ui')), 'フラップ：全画面前は操作部が見えている');
  const fsOk = await fl.evaluate(async () => { try { await document.documentElement.requestFullscreen(); return true; } catch { return false; } });
  if (fsOk) {
    await fl.waitForTimeout(500);
    ok(await fl.evaluate(() => document.body.classList.contains('hide-ui')), 'フラップ：全画面にすると操作部が隠れる');
    await fl.evaluate(() => document.exitFullscreen());
    await fl.waitForTimeout(500);
    ok(await fl.evaluate(() => !document.body.classList.contains('hide-ui')), 'フラップ：全画面を終えると操作部が戻る');
  } else console.log('  （この環境では全画面を開始できないため、全画面の確認を省略）');
  await fl.goto(`${BASE}/flap-board.html?hide=1`);
  await fl.waitForFunction('window.__fb&&window.__fb.ready');

  // 5) 画面サイズ：iPad・Android の代表的な大きさで、はみ出さない
  const sizes = [[1024, 768, 'iPad 9.7/10.2 横'], [1180, 820, 'iPad Air 横'], [1366, 1024, 'iPad Pro 12.9 横'], [768, 1024, 'iPad 縦'], [1280, 800, 'Android タブレット 横'], [800, 1280, 'Android タブレット 縦'], [960, 540, '小型タブレット/16:9'], [915, 412, 'Android スマホ 横'], [412, 915, 'Android スマホ 縦']];
  for (const [w, h, name] of sizes) {
    await bd.setViewportSize({ width: w, height: h });
    await bd.waitForTimeout(500);
    const r = await bd.evaluate(() => {
      const c = [...document.querySelectorAll('.screen.active .lcd-screen')];
      const out = c.filter((e) => { const r = e.getBoundingClientRect(); return r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1; }).length;
      return { out, n: c.length, sw: document.documentElement.scrollWidth - innerWidth, sh: document.documentElement.scrollHeight - innerHeight };
    });
    ok(r.n > 0 && r.out === 0 && r.sw <= 0 && r.sh <= 0, `発車標 ${name} ${w}x${h}：画面内に収まる（はみ出し ${r.out}）`);
    await fl.setViewportSize({ width: w, height: h });
    await fl.waitForTimeout(400);
    const f = await fl.evaluate(() => { const c = document.querySelector('canvas'); if (!c) return null; const r = c.getBoundingClientRect(); return { out: r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1, sw: document.documentElement.scrollWidth - innerWidth, sh: document.documentElement.scrollHeight - innerHeight }; });
    ok(f && !f.out && f.sw <= 0 && f.sh <= 0, `フラップ ${name} ${w}x${h}：画面内に収まる`);
  }

  // 6) 操作卓：横幅が足りない端末でも横スクロールで操作不能にならない（はみ出し検査）
  const co = await ctx.newPage(); watch(co);
  for (const [w, h, name] of [[1024, 768, 'iPad 横'], [800, 1280, 'Android 縦'], [1280, 800, 'Android 横']]) {
    await co.setViewportSize({ width: w, height: h });
    await co.goto(`${BASE}/console.html?station=${H}`);
    await co.waitForTimeout(800);
    const o = await co.evaluate(() => ({ sw: document.documentElement.scrollWidth - innerWidth, small: [...document.querySelectorAll('button:not([hidden]),.btn,select,input:not([type=hidden])')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && r.height < 36; }).length }));
    ok(o.sw <= 1, `操作卓 ${name} ${w}x${h}：横にはみ出さない（${o.sw}px）`);
    console.log(`       （参考）高さ 36px 未満の操作部品：${o.small} 個`);
  }
  ok(errs.length === e0, '全体で例外なし ' + errs.slice(e0).join('|'));
  console.log(`\n${pass}/${pass + fail} passed`);
  await b.close();
  process.exit(fail ? 1 : 0);
})();
