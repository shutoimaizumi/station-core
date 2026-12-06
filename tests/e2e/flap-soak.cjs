/* フラップ発車標の長時間稼働（メモリ・タイマー・例外）。FLAP_SEC（既定 120 秒）、模擬 ×60。E2E_BASE で公開サイトにも実行可 */
const { chromium } = require('playwright');
const BASE = process.env.E2E_BASE || 'http://localhost:8123';
const SEC = Number(process.env.FLAP_SEC || 120);
(async () => {
  const b = await chromium.launch({ args: ['--enable-precise-memory-info'] });
  const p = await (await b.newContext({ viewport: { width: 1180, height: 820 } })).newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await p.goto(`${BASE}/flap-board.html`); await p.evaluate(() => localStorage.clear());
  await p.goto(`${BASE}/flap-board.html?hide=1`); await p.waitForFunction('window.__fb&&window.__fb.ready');
  await p.evaluate(() => {
    const d = new Date(Date.now() + 9 * 3600e3);
    const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 5 - 9, 0, 0);
    window.__fb.store.update((s) => { s.clock = { mode: 'sim', anchorReal: Date.now(), anchorSim: ms, rate: 60, paused: false }; s.settings.kiosk = false; });
  });
  const cdp = await p.context().newCDPSession(p); await cdp.send('HeapProfiler.enable');
  const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576; };
  await p.waitForTimeout(8000);
  const h0 = await heap(); const rows = [h0];
  const t0 = Date.now();
  while ((Date.now() - t0) / 1000 < SEC) { await p.waitForTimeout(Math.max(5000, SEC * 1000 / 6)); rows.push(await heap()); }
  const hN = rows[rows.length - 1];
  console.log('  heapMB: ' + rows.map((x) => x.toFixed(1)).join(' → '));
  const errc = await p.evaluate(() => window.__fb.errors);
  const ok1 = hN - h0 < 10, ok2 = errs.length === 0, ok3 = errc === 0;
  console.log(`  ${ok1 ? 'ok  ' : 'FAIL'} ヒープの増加が小さい（${(hN - h0).toFixed(1)}MB）`);
  console.log(`  ${ok2 ? 'ok  ' : 'FAIL'} ページエラーなし ${errs.slice(0, 2).join('|')}`);
  console.log(`  ${ok3 ? 'ok  ' : 'FAIL'} 周期処理の例外 0（${errc}）`);
  await b.close(); process.exit(ok1 && ok2 && ok3 ? 0 : 1);
})();
