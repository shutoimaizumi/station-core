/* 反転フラップ式発車標（国鉄博多駅 1974年・暫定）の E2E。E2E_BASE で公開サイトに対しても実行できる */
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.env.E2E_BASE || 'http://localhost:8123';
const OUT = 'tests/e2e/output';
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };

async function open(b, w, h, qs = '', dpr = 1) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto(`${BASE}/flap-board.html${qs}`);
  await p.waitForFunction('window.__fb&&window.__fb.ready');
  return { p, ctx, errs };
}
const setClock = (p, hhmm, mode = 'manual') => p.evaluate(([h, m]) => {
  const { store } = window.__fb;
  const [hh, mm] = h.split(':').map(Number);
  const d = new Date(Date.now() + 9 * 3600e3);
  const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh - 9, mm, 0);
  store.update((s) => { s.clock = { mode: m, anchorReal: Date.now(), anchorSim: ms, rate: 1, paused: false }; });
}, [hhmm, mode]);
const text = (p) => p.evaluate(() => window.__fb.board.text());
const settle = (p) => p.waitForFunction('!window.__fb.board.busy', null, { timeout: 60000 });

(async () => {
  const b = await chromium.launch();

  // 1) 基本表示・時刻連動・区画選択
  let { p, ctx, errs } = await open(b, 1180, 820, '', 2);
  await setClock(p, '09:00');
  await p.waitForTimeout(800); await settle(p);
  let t = await text(p);
  ok(t[0]['kdx.h2'] === '9' && t[0]['kdx.m1'] + t[0]['kdx.m2'] === '12', `09:00 の先頭は 9:12（実際 ${JSON.stringify(t[0])}）`);
  ok(t[0]['kdx.dest'] === '西鹿児島', '下り特急の先頭は西鹿児島行き');
  ok(await p.evaluate(() => window.__fb.board.warnings.length === 0), '未登録の羽根の警告なし');
  await p.screenshot({ path: `${OUT}/flap-board-ipad.png` });

  // 2) 発車後の更新：回転する／変化のないユニットは動かない
  await setClock(p, '09:12');
  await p.waitForTimeout(1200); // 発車（定刻＋猶予30秒）前
  await setClock(p, '09:13');
  let moved = 0;
  for (let i = 0; i < 40; i++) { moved = Math.max(moved, await p.evaluate(() => window.__fb.board.movingCount)); await p.waitForTimeout(50); }
  ok(moved > 0, '繰り上げで羽根が回転する');
  const total = await p.evaluate(() => window.__fb.board.units.length);
  ok(moved < total, `全ユニットは動かない（最大 ${moved}/${total}）`);
  await settle(p);
  t = await text(p);
  ok(t[0]['kdx.h1'] + t[0]['kdx.h2'] === '10', `繰り上がった先頭は 10:05（実際 ${t[0]['kdx.h1']}${t[0]['kdx.h2']}）`);

  // 3) 回転途中の描画（中間の羽根）を撮影
  await setClock(p, '12:00');
  await p.waitForTimeout(700);
  await p.screenshot({ path: `${OUT}/flap-board-mid.png` });
  await settle(p);

  // 4) 係員操作
  await p.evaluate(() => document.getElementById('op-train').selectedIndex = 0);
  await p.selectOption('#op-train', { index: 0 });
  await p.click('#op-d5'); await p.waitForTimeout(300); await settle(p);
  const d1 = await p.evaluate(() => window.__fb.store.state.trains.filter((x) => x.delay === 5).length);
  ok(d1 === 1, '遅延 +5 分が保存される');
  await p.click('#op-cx'); await p.waitForTimeout(300); await settle(p);
  t = await text(p);
  ok(Object.values(t[0]).includes('運休'), '運休で行先の羽根が「運休」になる');
  await p.click('#op-cx'); await p.waitForTimeout(300); await settle(p);
  await p.selectOption('#op-plat', '8'); await p.click('#op-plat-set'); await p.waitForTimeout(300); await settle(p);
  t = await text(p);
  ok(Object.entries(t[0]).some(([k, v]) => k.endsWith('.plat') && v === '8'), '番線変更が表示に反映される');
  await p.selectOption('#op-dest', { index: 1 }); await p.click('#op-dest-set'); await p.waitForTimeout(300); await settle(p);
  ok(await p.evaluate(() => window.__fb.store.state.trains.some((x) => x.originalDest)), '行先変更が元の行先を保持して保存される');
  // 回帰：係員が番線・行先を選びかけている間に、定期更新（4 秒ごと）で選択が元に戻らない
  await p.selectOption('#op-train', { index: 1 });
  await p.selectOption('#op-dest', { index: 1 });
  const picked = await p.$eval('#op-dest', (s) => s.value);
  await p.selectOption('#op-plat', { index: 2 });
  const platPicked = await p.$eval('#op-plat', (s) => s.value);
  await p.waitForTimeout(4800);
  ok((await p.$eval('#op-dest', (s) => s.value)) === picked && (await p.$eval('#op-plat', (s) => s.value)) === platPicked, '選択中の行先・番線が定期更新で元に戻らない');
  await p.click('#op-dep'); await p.waitForTimeout(500);

  // 5) 区画の選択（5 区画）・保存と復元
  for (const id of ['kul', 'sas']) await p.check(`#sec-sel input[data-sec="${id}"]`);
  await p.waitForTimeout(500);
  ok(await p.evaluate(() => window.__fb.board.spec.sections.length) === 5, '5 区画を表示できる');
  await p.screenshot({ path: `${OUT}/flap-board-5sec.png` });
  await p.reload(); await p.waitForFunction('window.__fb&&window.__fb.ready');
  ok(await p.evaluate(() => window.__fb.prefs.sections.length) === 5, '再読み込み後も区画の選択が復元される');
  ok(await p.evaluate(() => window.__fb.store.state.trains.some((x) => x.delay === 0 && x.cancelled === false) && window.__fb.store.state.trains.some((x) => x.status === 'departed')), '係員操作が再読み込み後も保持される');
  ok(errs.length === 0, `エラーなし（${errs.join(' / ')}）`);
  await ctx.close();

  // 6) 画面寸法：PC・iPad横・Android相当（見切れなし）
  for (const [n, w, h] of [['pc', 1440, 900], ['ipad', 1180, 820], ['ipad-air', 1366, 1024], ['android', 915, 412], ['android-tab', 1280, 800]]) {
    const r = await open(b, w, h, '?sections=kdx,kdl,kux&hide=1', 1);
    await setClock(r.p, '10:00'); await r.p.waitForTimeout(500);
    const box = await r.p.evaluate(() => { const c = document.querySelector('.flap-canvas').getBoundingClientRect(); return { w: c.width, h: c.height, l: c.left, r: c.right, t: c.top, b: c.bottom }; });
    ok(box.l >= -1 && box.r <= w + 1 && box.t >= -1 && box.b <= h + 1, `${n}: 盤が画面に収まる ${JSON.stringify(box)}`);
    await r.p.screenshot({ path: `${OUT}/flap-board-${n}.png` });
    ok(r.errs.length === 0, `${n}: エラーなし`);
    await r.ctx.close();
  }

  // 7) 高速模擬運転・連続更新・メモリ
  ({ p, ctx, errs } = await open(b, 1180, 820, '?sections=kdx,kdl,kux,kul,sas&hide=1'));
  await p.evaluate(() => { const { store } = window.__fb; const d = new Date(Date.now() + 9 * 3600e3); const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 5 - 9, 0, 0); store.update((s) => { s.clock = { mode: 'sim', anchorReal: Date.now(), anchorSim: ms, rate: 60, paused: false }; }); });
  const heap0 = await p.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : 0));
  await p.waitForTimeout(25000);
  const heap1 = await p.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : 0));
  ok(await p.evaluate(() => window.__fb.board.units.reduce((a, u) => a + u.flips, 0)) > 500, '高速模擬で連続して回転する');
  ok(!heap0 || heap1 - heap0 < 60e6, `メモリが増え続けない（${((heap1 - heap0) / 1e6).toFixed(1)} MB）`);
  ok(errs.length === 0, `高速模擬でエラーなし（${errs.join(' / ')}）`);
  await ctx.close();

  // 8) 常設表示（kiosk）：操作部なし・実時刻
  ({ p, ctx, errs } = await open(b, 1180, 820, '?kiosk=1'));
  ok(await p.evaluate(() => getComputedStyle(document.getElementById('bar')).display) === 'none', 'kiosk: 操作部が表示されない');
  await ctx.close();

  await b.close();
  console.log(`${pass}/${pass + fail} passed`);
  process.exit(fail ? 1 : 0);
})();
