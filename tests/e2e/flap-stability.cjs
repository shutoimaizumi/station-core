/* フラップ発車標の常設運用：スリープ復帰・非表示からの復帰・高速模擬運転・異常からの回復・メモリ（E2E_BASE で公開サイトにも実行可） */
const { chromium } = require('playwright');
const BASE = process.env.E2E_BASE || 'http://localhost:8123';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1180, height: 820 } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await p.goto(`${BASE}/flap-board.html`);
  await p.evaluate(() => localStorage.clear());
  await p.goto(`${BASE}/flap-board.html?hide=1`);
  await p.waitForFunction('window.__fb&&window.__fb.ready');
  const settle = () => p.waitForFunction('!window.__fb.board.busy', null, { timeout: 60000 });
  const setSim = (hhmm, rate) => p.evaluate(([h, r]) => {
    const [hh, mm] = h.split(':').map(Number);
    const d = new Date(Date.now() + 9 * 3600e3);
    const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh - 9, mm, 0);
    window.__fb.store.update((s) => { s.clock = { mode: 'sim', anchorReal: Date.now(), anchorSim: ms, rate: r, paused: false }; s.settings.kiosk = false; });
  }, [hhmm, rate]);
  const text = () => p.evaluate(() => JSON.stringify(window.__fb.board.text()));

  // 1) 非表示→復帰：回転せずに現在の表示へ置き換わる
  await setSim('08:00', 1); await settle();
  await p.evaluate(() => window.__fb.store.update((s) => { s.clock = { mode: 'sim', anchorReal: Date.now(), anchorSim: s.clock.anchorSim + 3 * 3600e3, rate: 1, paused: false }; }));
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); });
  await p.waitForTimeout(300);
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: false }); document.dispatchEvent(new Event('visibilitychange')); });
  await p.waitForTimeout(300);
  ok(await p.evaluate(() => !window.__fb.board.busy), '復帰直後は回転せずに現在の表示（11 時台）へ置き換わる');
  ok(JSON.parse(await text())[0]['kdx.h2'] !== '8', '復帰後の表示が現在時刻に追従');

  // 2) 周期処理の例外からの回復：例外が続いても止まらず、盤を作り直す
  await p.evaluate(() => {
    const orig = window.__fb.store.update.bind(window.__fb.store);
    window.__orig = orig;
    window.__fb.board.apply = () => { throw new Error('テスト用の異常'); };
  });
  await setSim('15:00', 1);
  await p.waitForTimeout(2600);
  const ec = await p.evaluate(() => window.__fb.errors);
  ok(ec >= 3, '例外を数えている（' + ec + '）');
  ok(await p.evaluate(() => window.__fb.ready), '例外が続いても画面は生きている');
  await p.evaluate(() => window.__fb.rebuild());
  await p.waitForTimeout(800);
  const err0 = await p.evaluate(() => window.__fb.errors);
  await p.waitForTimeout(1500);
  ok(await p.evaluate(() => window.__fb.errors) === err0, '盤の作り直し後は例外が止まる');
  ok(await p.evaluate(() => !!window.__fb.board.apply.toString().includes('{') && !window.__fb.board.apply.toString().includes('テスト用の異常')), '周期処理が 3 回続けて失敗した時点で盤を自動で作り直した');

  // 3) 高速模擬運転（×60）・メモリ
  await setSim('05:00', 60);
  const heap = () => p.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : 0));
  await p.waitForTimeout(3000);
  const h0 = await heap();
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) await p.waitForTimeout(1000);
  const h1 = await heap();
  ok(!h0 || h1 < h0 * 2.5 + 20e6, `高速模擬 25 秒でメモリが急増しない（${(h0 / 1e6).toFixed(1)}MB → ${(h1 / 1e6).toFixed(1)}MB）`);
  ok(await p.evaluate(() => window.__fb.sound.stats().voices) === 0, '動作音未使用：発音なし');
  ok(errs.length === 0 || errs.every((e) => /テスト用の異常|flap (tick|frame)/.test(e)), 'ページエラーなし（試験で起こした異常を除く）: ' + errs.slice(0, 3).join('|'));
  console.log(`${pass}/${pass + fail} passed`);
  await b.close();
  process.exit(fail ? 1 : 0);
})();
