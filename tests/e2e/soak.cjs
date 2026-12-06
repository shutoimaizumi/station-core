/**
 * 長時間連続稼働の検証（Playwright / Chromium）
 *   node tests/e2e/soak.cjs            （既定 150 秒。SOAK_SEC=秒 で変更）
 *
 * 発車標（board.html）を模擬時刻 ×1440（実時間 1 分 ≒ 模擬 1 営業日、150 秒で約 2.5 営業日）で動かし続け、
 * 音響（放送・発車ベル・フラップ動作音）を ON にしたまま、次を一定間隔で計測する：
 *   JS ヒープ（GC 後）、音声の順番待ち・音声データの保持数、鳴動記録の件数・大きさ、LocalStorage の大きさ、
 *   登録された setInterval / タイマーの数、ページエラーの有無。
 * 音声合成・再生は呼び出しを記録する代替に差し替える（ヘッドレスでは音が出ないため）。実機の長時間稼働の代わりにはならない。
 * 列車データはすべて架空。
 */
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const OUT = path.join(__dirname, 'output');
fs.mkdirSync(OUT, { recursive: true });
const HAKATA = 'jrkyushu-hakata';
const KEY = `stationcore:v2:station:${HAKATA}`;
const SEC = Number(process.env.SOAK_SEC || 150);
const RATE = 1440;

const INIT = () => {
  window.__au = { starts: 0, spoken: 0, flaps: 0 };
  const orig = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    window.__au.starts += 1;
    return orig.apply(this, a);
  };
  const voice = { name: 'テスト用の声', lang: 'ja-JP', voiceURI: 'test-ja', localService: true, default: true };
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: { getVoices: () => [voice], addEventListener() {}, cancel() {}, speak(u) { window.__au.spoken += 1; setTimeout(() => u.onend && u.onend(), 400); } },
  });
  // 登録中のタイマー数
  window.__timers = { intervals: new Set(), timeouts: 0 };
  const si = window.setInterval.bind(window);
  const ci = window.clearInterval.bind(window);
  window.setInterval = (...a) => { const id = si(...a); window.__timers.intervals.add(id); return id; };
  window.clearInterval = (id) => { window.__timers.intervals.delete(id); return ci(id); };
};

(async () => {
  const { startServer } = await import('../../tools/serve.mjs');
  const server = process.env.E2E_BASE ? null : await startServer(0);
  const base = process.env.E2E_BASE ? process.env.E2E_BASE.replace(/\/$/, '') : `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'], ...(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {}) });
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1, locale: 'ja-JP' });
  await ctx.addInitScript(INIT);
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
  const anchor = await con.evaluate(() => {
    const d = new Date(Date.now() + 9 * 3600e3);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 5, 0, 0) - 9 * 3600e3;
  });
  await con.evaluate(({ anchor, RATE }) => window.__stationCoreConsole.store.update((s) => {
    s.clock = { mode: 'sim', anchorReal: Date.now(), anchorSim: anchor, rate: RATE, paused: false };
    s.audio.master = true;
    s.audio.output = 'board';
    for (const c of Object.values(s.audio.channels)) c.enabled = true;
    s.audio.announce.mode = 'all';
    s.audio.announce.timing = { approachSec: 90, guidanceSec: 300, noticeLeadSec: 3600 };
    s.audio.departure = { mode: 'bell', startOffsetSec: -30, bellDurationSec: 3, useFilter: false };
    s.audio.night = { enabled: false, from: '23:00', to: '06:00' };
    // 一部の列車に遅延・番線変更・運休を入れ、変更の放送も含める
    s.trains.forEach((t, i) => { if (i % 9 === 0) t.delay = 7; if (i % 13 === 0) { t.originalPlatform = '1'; t.platform = '2'; } if (i % 31 === 0) t.cancelled = true; });
  }), { anchor, RATE });

  const board = await ctx.newPage();
  watch(board, 'board');
  await board.goto(`${base}/board.html?station=${HAKATA}&screen=B`);
  await board.waitForFunction(() => window.__stationCoreBoard && window.__stationCoreBoard.audio);
  await board.mouse.click(300, 300);
  await board.waitForFunction(() => window.__stationCoreBoard.audio.engine.unlocked, null, { timeout: 8000 });

  const cdp = await ctx.newCDPSession(board);
  await cdp.send('HeapProfiler.enable');
  const sample = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    const m = await cdp.send('Runtime.getHeapUsage');
    const v = await board.evaluate((KEY) => {
      const a = window.__stationCoreBoard.audio;
      const fired = localStorage.getItem(`stationcore:audio-fired:${KEY}`) || '{}';
      let total = 0;
      for (let i = 0; i < localStorage.length; i++) total += (localStorage.getItem(localStorage.key(i)) || '').length;
      return { stats: a.stats(), firedKeys: Object.keys(JSON.parse(fired)).length, firedBytes: fired.length, lsChars: total, intervals: window.__timers.intervals.size, au: window.__au, simNow: window.__stationCoreBoard.store.state.clock.rate };
    }, KEY);
    return { heapMB: m.usedSize / 1048576, ...v };
  };

  const rows = [];
  const t0 = Date.now();
  const first = await sample();
  rows.push({ t: 0, ...first });
  const every = Math.max(10, Math.floor(SEC / 8));
  while ((Date.now() - t0) / 1000 < SEC) {
    await board.waitForTimeout(every * 1000);
    rows.push({ t: Math.round((Date.now() - t0) / 1000), ...(await sample()) });
  }
  console.log('  秒   heapMB  待ち 再生中 音声データ 記録件数 記録byte  LS文字  interval  再生開始 読み上げ');
  for (const r of rows) {
    console.log(`  ${String(r.t).padStart(3)}  ${r.heapMB.toFixed(1).padStart(6)}  ${String(r.stats.waiting).padStart(3)}  ${String(r.stats.playing).padStart(5)}  ${String(r.stats.cache).padStart(8)}  ${String(r.firedKeys).padStart(7)}  ${String(r.firedBytes).padStart(7)}  ${String(r.lsChars).padStart(7)}  ${String(r.intervals).padStart(7)}  ${String(r.au.starts).padStart(7)}  ${String(r.au.spoken).padStart(6)}`);
  }
  const days = ((SEC * RATE) / 86400).toFixed(1);
  console.log(`\n  模擬した営業日数：約 ${days} 日（実時間 ${SEC} 秒 × ${RATE}）`);

  const last = rows[rows.length - 1];
  const settle = rows[Math.min(2, rows.length - 1)];
  let fails = 0;
  const check = (name, cond, detail) => {
    console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? `（${detail}）` : ''}`);
    if (!cond) fails += 1;
  };
  check('音声の順番待ちは上限（20）を超えない', rows.every((r) => r.stats.waiting <= 20), `最大 ${Math.max(...rows.map((r) => r.stats.waiting))}`);
  check('音声データの保持数は上限（8）以内', rows.every((r) => r.stats.cache <= 8), `最大 ${Math.max(...rows.map((r) => r.stats.cache))}`);
  check('他画面の通知の保持が増え続けない', rows.every((r) => r.stats.peers <= 8));
  check('鳴動記録は上限（2000 件）以内', rows.every((r) => r.firedKeys <= 2000), `最大 ${Math.max(...rows.map((r) => r.firedKeys))}`);
  check('タイマー（setInterval）の数が増え続けない', last.intervals <= first.intervals + 1, `${first.intervals} → ${last.intervals}`);
  check('JS ヒープ（GC 後）の増加が小さい（安定後からの増加 10MB 以内）', last.heapMB - settle.heapMB < 10, `${settle.heapMB.toFixed(1)}MB → ${last.heapMB.toFixed(1)}MB`);
  check('LocalStorage の使用量が増え続けない（安定後から +200KB 以内）', last.lsChars - settle.lsChars < 200000, `${settle.lsChars} → ${last.lsChars} 文字`);
  // 音源は利用者登録の WAV/MP3 のみ（未登録は無音）。登録音源の長時間再生は long-audio.cjs で確認する
  check('音源未登録のため無音のまま運転し続ける（音声合成・標準音なし）', last.au.spoken === 0, `読み上げ ${last.au.spoken}`);
  check('ページエラーなし', errors.length === 0, errors.slice(0, 3).join(' / '));
  const text = await board.evaluate(() => document.querySelector('.screen[data-screen="B"]').innerText);
  check('表示が更新され続けている（画面 B に列車が表示される）', text.length > 20);
  fs.writeFileSync(path.join(OUT, 'soak-result.json'), JSON.stringify({ sec: SEC, rate: RATE, simDays: Number(days), rows }, null, 1));
  await browser.close();
  if (server) server.close();
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
