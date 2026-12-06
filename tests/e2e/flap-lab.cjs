/* 比較試作 flap-lab.html：4 案が並び、切替で回転が収まる。公開デザイン（flap-board）に影響しない（E2E_BASE で公開サイトにも実行可） */
const { chromium } = require('playwright');
const BASE = process.env.E2E_BASE || 'http://localhost:8123';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => m.type() === 'error' && !/favicon|Failed to load/.test(m.text()) && errs.push(m.text()));
  await p.goto(`${BASE}/flap-lab.html`);
  await p.waitForFunction('window.__lab&&window.__lab.ready');
  ok((await p.$$('.cell')).length === 4, '4 案が並ぶ');
  ok(/変更していません/.test(await p.textContent('header')) && /基づく値ではなく/.test(await p.textContent('.note')), '試作・仮の値であることを明示');
  const before = await p.evaluate(() => window.__lab.cells.map((c) => c.board.text().length));
  await p.click('#go');
  await p.waitForFunction(() => window.__lab.cells.every((c) => !c.board.busy), null, { timeout: 20000 });
  ok(true, '切替後に全案の回転が収まる');
  const keys = await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('stationcore')));
  ok(keys.length === 0, '何も保存しない');
  // 公開中の発車標は変更されない：同じ spec の既定色
  await p.goto(`${BASE}/flap-board.html`);
  await p.waitForFunction('window.__fb&&window.__fb.ready');
  ok(await p.evaluate(() => window.__fb.board.spec.colors.flap === '#1b2a25'), '公開中の flap-board の羽根色は現行のまま');
  ok(errs.length === 0, 'ページエラーなし ' + errs.join('|'));
  console.log(`${pass}/${pass + fail} passed`);
  await b.close();
  process.exit(fail ? 1 : 0);
})();
