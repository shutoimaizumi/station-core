/**
 * 長時間稼働後の音源再生の確認（利用者登録の WAV のみ使用）
 *   node tests/e2e/long-audio.cjs   （既定 120 秒。LONG_SEC=秒 で変更。模擬時刻は既定 ×30。LONG_RATE で変更。×2 以上は fastSim の間引き運転）
 * 登録音源を使う簡易ランダム再生モードで運転し続け、後半も再生が続くこと・標準音を使わないこと・
 * 音声データ保持数とヒープが増え続けないこと・ページエラーが無いことを確認する。音声合成は使わない。架空データ。
 */
const path = require('node:path');
const { chromium } = require('playwright');
const SEC = Number(process.env.LONG_SEC || 120);
const H = 'jrkyushu-hakata';
const JST = 9 * 3600e3;
let fails = 0;
const check = (n, c, d) => { console.log(`  ${c ? 'ok  ' : 'FAIL'} ${n}${d ? `（${d}）` : ''}`); if (!c) fails++; };
function makeWav() {
  const sr = 8000, n = Math.floor(sr * 0.4), buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sr) * 12000), 44 + i * 2);
  return buf;
}
const INIT = () => {
  window.__au = { starts: 0, spoken: 0 };
  const orig = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) { window.__au.starts += 1; return orig.apply(this, a); };
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [], addEventListener() {}, cancel() {}, speak() { window.__au.spoken += 1; } } });
};
(async () => {
  const { startServer } = await import('../../tools/serve.mjs');
  const server = process.env.E2E_BASE ? null : await startServer(0);
  const base = process.env.E2E_BASE ? process.env.E2E_BASE.replace(/\/$/, '') : `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ args: ['--enable-precise-memory-info'], ...(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {}) });
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, locale: 'ja-JP' });
  await ctx.addInitScript(INIT);
  const errors = [];
  const watch = (p, l) => { p.on('pageerror', (e) => errors.push(`${l}: ${e.message}`)); p.on('console', (m) => m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text()) && errors.push(`${l}: ${m.text()}`)); p.on('dialog', (d) => d.accept()); };
  const con = await ctx.newPage(); watch(con, 'console');
  await con.goto(`${base}/console.html?station=${H}`);
  await con.evaluate(async () => { localStorage.clear(); await new Promise((r) => { const q = indexedDB.deleteDatabase('stationcore-audio'); q.onsuccess = q.onerror = q.onblocked = r; }); });
  await con.goto(`${base}/console.html?station=${H}`);
  await con.click('#btn-empty-demo');
  await con.waitForFunction(() => window.__stationCoreConsole.store.state.trains.length > 100);
  await con.click('[data-tab=audio]');
  await con.click('#au-rmode [data-v=simple]');
  await con.check('#au-rights');
  for (const n of ['a1.wav', 'c1.wav']) {
    await con.setInputFiles('#au-file', { name: n, mimeType: 'audio/wav', buffer: makeWav() });
    await con.waitForFunction((n) => document.querySelector('#au-rsounds').innerText.includes(n), n, { timeout: 8000 });
  }
  await con.selectOption('#au-rsounds tr:has-text("a1.wav") select', 'announce');
  await con.selectOption('#au-rsounds tr:has-text("c1.wav") select', 'chime');
  const d = new Date(Date.now() + JST);
  const anchor = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 5, 0, 0) - JST;
  await con.evaluate((arg) => window.__stationCoreConsole.store.update((s) => {
    s.clock = { mode: 'sim', anchorReal: Date.now(), anchorSim: arg.anchor, rate: arg.rate, paused: false };
    s.audio.master = true; s.audio.output = 'board'; s.audio.fastSim = true;
    s.audio.night = { enabled: false, from: '23:00', to: '06:00' };
    s.audio.random.enabled = true;
    Object.assign(s.audio.random.announce, { enabled: true, volume: 70, leadSec: 110, chancePct: 100 });
    Object.assign(s.audio.random.chime, { enabled: true, volume: 70, chancePct: 100 });
  }), { anchor, rate: Number(process.env.LONG_RATE || 30) });
  const board = await ctx.newPage(); watch(board, 'board');
  await board.goto(`${base}/board.html?station=${H}&screen=B`);
  await board.waitForFunction(() => window.__stationCoreBoard && window.__stationCoreBoard.audio);
  await board.evaluate(() => { const e = window.__stationCoreBoard.audio.engine; const b = e.buffer.bind(e); e.buffer = async (...a) => { window.__builtin = (window.__builtin || 0) + 1; return b(...a); }; });
  await board.mouse.click(300, 300);
  await board.waitForFunction(() => window.__stationCoreBoard.audio.engine.unlocked, null, { timeout: 8000 });
  const cdp = await ctx.newCDPSession(board);
  await cdp.send('HeapProfiler.enable');
  const snap = async () => { await cdp.send('HeapProfiler.collectGarbage'); const m = await cdp.send('Runtime.getHeapUsage'); return { heap: m.usedSize / 1048576, ...(await board.evaluate(() => ({ starts: window.__au.starts, cache: window.__stationCoreBoard.audio.stats().cache, waiting: window.__stationCoreBoard.audio.stats().waiting, spoken: window.__au.spoken }))) }; };
  const rows = [await snap()];
  const step = Math.max(10, Math.floor(SEC / 6));
  const t0 = Date.now();
  while ((Date.now() - t0) / 1000 < SEC) { await board.waitForTimeout(step * 1000); rows.push(await snap()); }
  console.log('  heapMB  再生開始  音声データ  待ち');
  rows.forEach((r) => console.log(`  ${r.heap.toFixed(1).padStart(6)}  ${String(r.starts).padStart(7)}  ${String(r.cache).padStart(8)}  ${String(r.waiting).padStart(4)}`));
  const n = rows.length, last = rows[n - 1], mid = rows[Math.floor(n / 2)], early = rows[1] || rows[0];
  check('前半も後半も登録音源が再生され続けている', mid.starts > early.starts && last.starts > mid.starts, `${early.starts} → ${mid.starts} → ${last.starts}`);
  check('標準の生成音を使っていない', !(await board.evaluate(() => window.__builtin)));
  check('音声合成を使っていない', last.spoken === 0, `読み上げ ${last.spoken}`);
  check('音声データの保持数は上限（8）以内・待ちは上限（20）以内', rows.every((r) => r.cache <= 8 && r.waiting <= 20));
  check('JS ヒープの増加が小さい（安定後から 10MB 以内）', last.heap - rows[Math.min(2, n - 1)].heap < 10, `${rows[Math.min(2, n - 1)].heap.toFixed(1)} → ${last.heap.toFixed(1)}MB`);
  check('ページエラーなし', errors.length === 0, errors.slice(0, 3).join(' / '));
  await browser.close();
  if (server) server.close();
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
