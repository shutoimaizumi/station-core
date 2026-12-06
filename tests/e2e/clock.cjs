/**
 * 時刻モード（現在時刻連動・手動時刻設定・模擬時刻運転）ブラウザテスト
 *   node tests/e2e/clock.cjs
 * 既定が現在時刻連動、端末のタイムゾーンに依存しない JST 表示、操作卓での切替（システムバー・F5）、発車標の表示、
 * 再読み込み後の保持、架空ダイヤでの深夜帯、営業日替わりの整理、常設表示でのステータス非表示。列車データはすべて架空。
 */
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const OUT = path.join(__dirname, 'output');
fs.mkdirSync(OUT, { recursive: true });
const HAKATA = 'jrkyushu-hakata';
const KEY = `stationcore:v2:station:${HAKATA}`;

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ok   ${name}`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`  FAIL ${name}\n       ${String(e && e.message).split('\n').join('\n       ')}`);
  }
}
const jstClock = () => {
  const p = new Date(Date.now() + 9 * 3600e3);
  return p.getUTCHours() * 3600 + p.getUTCMinutes() * 60 + p.getUTCSeconds();
};
const secOf = (t) => Number(t.slice(0, 2)) * 3600 + Number(t.slice(3, 5)) * 60 + Number(t.slice(6, 8));

(async () => {
  const { startServer } = await import('../../tools/serve.mjs');
  const server = process.env.E2E_BASE ? null : await startServer(0);
  const base = process.env.E2E_BASE ? process.env.E2E_BASE.replace(/\/$/, '') : `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {});
  // 端末のタイムゾーンを日本以外にして確認する
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 1, locale: 'ja-JP', timezoneId: 'America/Los_Angeles' });
  const errors = [];
  const watch = (page, label) => {
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text()) && errors.push(`${label}: ${m.text()}`));
    page.on('dialog', (d) => d.accept());
  };
  const con = await ctx.newPage();
  watch(con, 'console');
  await con.goto(`${base}/console.html?station=${HAKATA}`);
  await con.evaluate(() => localStorage.clear());
  await con.goto(`${base}/console.html?station=${HAKATA}`);
  await con.click('#btn-empty-demo');
  await con.waitForFunction(() => window.__stationCoreConsole.store.state.trains.length > 100);
  const disp = await ctx.newPage();
  watch(disp, 'display');
  await disp.goto(`${base}/display.html?station=${HAKATA}`);
  const cstate = () => con.evaluate(() => JSON.parse(JSON.stringify(window.__stationCoreConsole.store.state.clock)));
  const sysTime = () => con.textContent('#clock-time');

  await step('既定は現在時刻連動：表示は JST（端末は米国太平洋時間）で、「模擬時刻 ×1」は出ない', async () => {
    assert.equal((await cstate()).mode, 'real');
    assert.equal(await con.textContent('#clock-mode'), '現在時刻連動');
    assert.equal(await con.getAttribute('#sys-clock-seg [data-mode=real]', 'aria-pressed'), 'true');
    assert.ok(!/模擬|×/.test(await con.textContent('#clock-mode')), '状態表示に「模擬」「×」が出ている');
    const diff = Math.abs(secOf(await sysTime()) - jstClock());
    assert.ok(diff <= 3 || diff >= 86397, `JST との差 ${diff} 秒`);
    assert.equal(await disp.isVisible('#sim-badge'), false);
    await con.screenshot({ path: path.join(OUT, 'clock-01-real.png') });
  });

  await step('システムバーから 手動時刻設定／模擬時刻運転 に切り替わり、発車標に表示される。現在時刻に戻すと消える', async () => {
    await con.click('[data-tab=dia]');
    await con.fill('#sim-time', '00:30:00');
    await con.click('#btn-sim-set');
    assert.equal((await cstate()).mode, 'manual');
    assert.equal(await con.textContent('#clock-mode'), '手動時刻設定');
    assert.ok((await sysTime()).startsWith('00:30'));
    await disp.waitForSelector('#sim-badge:not([hidden])');
    assert.equal(await disp.textContent('#sim-badge'), '手動時刻設定');
    await con.click('#sys-clock-seg [data-mode=sim]');
    assert.equal((await cstate()).mode, 'sim');
    assert.match(await con.textContent('#clock-mode'), /^模擬時刻運転 ×1$/);
    assert.ok((await sysTime()).startsWith('00:30'), '切替で時刻が飛ばない');
    await con.screenshot({ path: path.join(OUT, 'clock-02-sim.png') });
    await con.click('#sys-clock-seg [data-mode=real]');
    await disp.waitForSelector('#sim-badge', { state: 'hidden' });
    assert.equal(await con.textContent('#clock-mode'), '現在時刻連動');
  });

  await step('F5 の「現在時刻連動に戻す」で模擬を解除する（ダイヤの選択は変わらない）', async () => {
    await con.click('#mode-seg [data-mode=sim]');
    await con.selectOption('#sim-rate', '10');
    await con.click('#btn-sim-now');
    const c = await cstate();
    assert.deepEqual([c.mode, c.rate, c.paused], ['real', 1, false]);
    assert.equal(await con.evaluate(() => window.__stationCoreConsole.store.state.dataMode), 'sample');
    assert.equal(await con.isDisabled('#btn-sim-pause'), true);
  });

  await step('架空ダイヤで深夜（00:30）も表示が空にならず、翌営業日の始発から続く', async () => {
    await con.click('#mode-seg [data-mode=manual]');
    await con.fill('#sim-time', '00:30:00');
    await con.click('#btn-sim-set');
    const r = await con.evaluate(async () => {
      const { boardTrains } = await import('./js/core/timetable.js');
      const { clockNow } = await import('./js/core/time.js');
      const st = window.__stationCoreConsole.store.state;
      const l = boardTrains(st, clockNow(st.clock, Date.now()));
      return { n: l.length, first: l[0] && l[0].dep, next: l.some((t) => t.nextDay === true) };
    });
    assert.ok(r.n > 5 && r.next, JSON.stringify(r));
    // 表示画面でも行が点灯している
    await disp.waitForTimeout(600);
    const lit = await disp.evaluate(() => window.__stationCoreDisplay.rowPanels().slice(0, 3).map((panel) => {
      const c = panel.canvas;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 150) n++;
      return n;
    }));
    assert.ok(lit.some((n) => n > 50), `点灯画素 ${lit}`);
    await disp.screenshot({ path: path.join(OUT, 'clock-03-midnight.png') });
  });

  await step('再読み込み後も時刻モードの設定を保持する（手動・模擬・現在時刻連動）', async () => {
    await con.reload();
    assert.equal((await cstate()).mode, 'manual');
    assert.equal(await con.textContent('#clock-mode'), '手動時刻設定');
    await con.click('#sys-clock-seg [data-mode=sim]');
    await con.reload();
    assert.equal((await cstate()).mode, 'sim');
    await con.click('#sys-clock-seg [data-mode=real]');
    await con.reload();
    assert.equal((await cstate()).mode, 'real');
    const saved = await con.evaluate((k) => JSON.parse(localStorage.getItem(k)).clock.mode, KEY);
    assert.equal(saved, 'real');
  });

  await step('営業日が替わると、架空ダイヤの前の営業日の操作（運休）が初期状態に戻る。同じ営業日では保持される', async () => {
    await con.evaluate(async (k) => {
      const s = JSON.parse(localStorage.getItem(k));
      s.trains[0].cancelled = true;
      s.trains[0].delay = 9;
      s.opDate = '2000-01-01';
      localStorage.setItem(k, JSON.stringify(s));
    }, KEY);
    await con.reload();
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.opDate && window.__stationCoreConsole.store.state.opDate !== '2000-01-01', null, { timeout: 5000 });
    const t = await con.evaluate(() => window.__stationCoreConsole.store.state.trains[0]);
    assert.deepEqual([t.cancelled, t.delay], [false, 0]);
    // 同じ営業日の操作は残る
    await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.trains[0].delay = 4; }));
    await con.reload();
    await con.waitForTimeout(1500);
    assert.equal(await con.evaluate(() => window.__stationCoreConsole.store.state.trains[0].delay), 4);
  });

  await step('操作用ステータスを隠す設定（hideStatus）と常設表示', async () => {
    await con.click('[data-tab=dia]');
    await con.click('#mode-seg [data-mode=manual]');
    await disp.waitForSelector('#sim-badge:not([hidden])');
    await con.click('[data-tab=cfg]');
    await con.check('#cfg-hide-status');
    await con.click('#btn-cfg-save');
    await disp.waitForSelector('#sim-badge', { state: 'hidden' });
    assert.equal(await disp.isVisible('.board-foot'), true, '架空ダイヤの注記は残る');
    assert.match(await disp.textContent('.board-foot'), /架空/);
    await con.uncheck('#cfg-hide-status');
    await con.click('#btn-cfg-save');
    await disp.waitForSelector('#sim-badge:not([hidden])');
    await con.click('#sys-clock-seg [data-mode=real]');
    await disp.waitForSelector('#sim-badge', { state: 'hidden' });
  });

  await step('JST の日本の端末（Asia/Tokyo）でも同じ時刻になる', async () => {
    const ctx2 = await browser.newContext({ viewport: { width: 1180, height: 820 }, timezoneId: 'Asia/Tokyo', locale: 'ja-JP' });
    const p = await ctx2.newPage();
    watch(p, 'tokyo');
    await p.goto(`${base}/console.html?station=${HAKATA}`);
    await p.waitForTimeout(800);
    const t = await p.textContent('#clock-time');
    const diff = Math.abs(secOf(t) - jstClock());
    assert.ok(diff <= 3 || diff >= 86397, `JST との差 ${diff} 秒`);
    await ctx2.close();
  });

  await step('ページエラーなし', async () => assert.deepEqual(errors, []));

  await browser.close();
  if (server) server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
