/**
 * 簡易ランダム再生モード ブラウザテスト
 *   node tests/e2e/random-audio.cjs
 * 登録音源だけを使う（標準音・音声合成は鳴らさない）、音源未登録は無音、放送用・チャイム用の分類、
 * 同じ音源の連続再生防止、音源どうしの非重複、グループの ON/OFF・音量、夜間消音、詳細モードとの切替、保存後の保持。
 * 再生開始・読み上げは呼び出しを記録する代替に差し替えて確認する。列車データ・音源はすべて架空のテスト用。
 */
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const OUT = path.join(__dirname, 'output');
fs.mkdirSync(OUT, { recursive: true });
const HAKATA = 'jrkyushu-hakata';
const KEY = `stationcore:v2:station:${HAKATA}`;
const JST = 9 * 3600 * 1000;

const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  ok   ${name}`);
  } catch (e) {
    results.push({ name, ok: false, err: e });
    console.log(`  FAIL ${name}\n       ${String(e && e.message).split('\n').join('\n       ')}`);
  }
}

/** テスト用 WAV（0.4 秒の 440Hz） */
function makeWav() {
  const sr = 8000;
  const n = Math.floor(sr * 0.4);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sr) * 12000), 44 + i * 2);
  return buf;
}

/** ヘッドレスで確認できるよう、再生開始・読み上げを記録する代替（全ページに注入） */
const INIT = () => {
  window.__au = { starts: 0, spoken: [], cancels: 0, active: 0, maxActive: 0, gains: [] };
  const orig = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    window.__au.starts += 1;
    window.__au.active += 1;
    window.__au.maxActive = Math.max(window.__au.maxActive, window.__au.active);
    let ended = false;
    const fin = () => { if (!ended) { ended = true; window.__au.active -= 1; } };
    this.addEventListener('ended', fin);
    setTimeout(fin, (a[2] ? a[2] : (this.buffer ? this.buffer.duration : 0.5)) * 1000 + 200);
    return orig.apply(this, a);
  };
  const voice = { name: 'テスト用の声', lang: 'ja-JP', voiceURI: 'test-ja', localService: true, default: true };
  window.SpeechSynthesisUtterance = class {
    constructor(text) { this.text = text; this.volume = 1; this.rate = 1; }
  };
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      getVoices: () => [voice],
      addEventListener() {},
      cancel() { window.__au.cancels += 1; },
      speak(u) {
        if (u.text.trim()) window.__au.spoken.push(u.text);
        setTimeout(() => u.onend && u.onend(), 30);
      },
    },
  });
};

const jstAnchor = (h, mi, s = 0) => {
  const d = new Date(Date.now() + JST);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, mi, s) - JST;
};

async function patchState(page, fn, arg) {
  await page.evaluate(
    ({ KEY, src, arg }) => {
      const s = JSON.parse(localStorage.getItem(KEY));
      new Function('s', 'arg', src)(s, arg);
      s.revision += 1;
      s.updatedAt = Date.now();
      localStorage.setItem(KEY, JSON.stringify(s));
    },
    { KEY, src: fn, arg },
  );
}


const TR = (id, dep, plat) => `{ id:'${id}', trainNo:'${id}', type:'local', name:{ja:'',en:''}, number:null, dep:'${dep}', dest:{ja:'試験駅${id}',en:'Test'}, platform:'${plat}', originalPlatform:null, delay:0, cancelled:false, status:'none', statusAt:null, remark:{ja:'',en:''}, line:'kagoshima_down', coupled:null, originalDest:null }`;

(async () => {
  const { startServer } = await import('../../tools/serve.mjs');
  const server = process.env.E2E_BASE ? null : await startServer(0);
  const base = process.env.E2E_BASE ? process.env.E2E_BASE.replace(/\/$/, '') : `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {});
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 1, locale: 'ja-JP' });
  await ctx.addInitScript(INIT);
  const errors = [];
  const watch = (page, label) => {
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text()) && errors.push(`${label}: ${m.text()}`));
    page.on('dialog', (d) => d.accept());
  };
  const au = (p) => p.evaluate(() => window.__au);

  const con = await ctx.newPage();
  watch(con, 'console');
  await con.goto(`${base}/console.html?station=${HAKATA}`);
  await con.evaluate(async () => { localStorage.clear(); await new Promise((r) => { const q = indexedDB.deleteDatabase('stationcore-audio'); q.onsuccess = q.onerror = q.onblocked = r; }); });
  await con.goto(`${base}/console.html?station=${HAKATA}`);
  await con.click('[data-tab=audio]');

  await step('既定は詳細設定（従来）。簡易モードに切り替えると詳細設定の欄が隠れ、標準音は一覧に出ない', async () => {
    assert.equal(await con.evaluate(() => window.__stationCoreConsole.store.state.audio.random.enabled), false);
    assert.equal(await con.isVisible('#au-simple'), false);
    assert.equal(await con.isVisible('#au-lib'), true);
    assert.ok(!/標準の|自作の合成音/.test(await con.textContent('#au-lib')), '標準の生成音が一覧にある');
    await con.click('#au-rmode [data-v=simple]');
    await con.waitForSelector('#au-simple:not([hidden])');
    assert.equal(await con.isVisible('.au-detail >> nth=0'), false);
    assert.equal(await con.isVisible('#au-rempty'), true, '音源未登録の案内');
    assert.doesNotMatch(await con.textContent('#au-lib'), /標準/);
    assert.match(await con.textContent('#au-rlog'), /放送用 0 件・チャイム用 0 件/);
    await con.screenshot({ path: path.join(OUT, 'random-01-empty.png') });
  });

  await step('登録済みの音源をそのまま使える：登録して「放送用」「チャイム用」に分類するだけ', async () => {
    await con.check('#au-rights');
    await con.setInputFiles('#au-file', { name: 'a1.wav', mimeType: 'audio/wav', buffer: makeWav() });
    await con.waitForFunction(() => document.querySelector('#au-rsounds').innerText.includes('a1.wav'), null, { timeout: 8000 });
    await con.setInputFiles('#au-file', { name: 'a2.wav', mimeType: 'audio/wav', buffer: makeWav() });
    await con.waitForFunction(() => document.querySelector('#au-rsounds').innerText.includes('a2.wav'), null, { timeout: 8000 });
    await con.setInputFiles('#au-file', { name: 'c1.wav', mimeType: 'audio/wav', buffer: makeWav() });
    await con.waitForFunction(() => document.querySelector('#au-rsounds').innerText.includes('c1.wav'), null, { timeout: 8000 });
    await con.setInputFiles('#au-file', { name: 'c2.wav', mimeType: 'audio/wav', buffer: makeWav() });
    await con.waitForFunction(() => document.querySelector('#au-rsounds').innerText.includes('c2.wav'), null, { timeout: 8000 });
    const sel = async (name, v) => con.selectOption(`#au-rsounds tr:has-text("${name}") select`, v);
    await sel('a1.wav', 'announce');
    await sel('a2.wav', 'announce');
    await sel('c1.wav', 'chime');
    await sel('c2.wav', 'chime');
    const r = await con.evaluate(() => window.__stationCoreConsole.store.state.audio.random);
    assert.equal(r.announce.ids.length, 2);
    assert.equal(r.chime.ids.length, 2);
    assert.ok(![...r.announce.ids, ...r.chime.ids].some((x) => x.startsWith('builtin:')));
    assert.match(await con.textContent('#au-rlog'), /放送用 2 件・チャイム用 2 件/);
    await con.screenshot({ path: path.join(OUT, 'random-02-classified.png') });
  });

  const board = await ctx.newPage();
  watch(board, 'board');
  await board.goto(`${base}/board.html?station=${HAKATA}&screen=B`);
  await board.waitForFunction(() => window.__stationCoreBoard && window.__stationCoreBoard.audio);
  const logIds = () => board.evaluate(() => window.__rid.slice());
  await board.evaluate(() => {
    window.__rid = [];
    const e = window.__stationCoreBoard.audio.engine;
    const o = e.userBuffer.bind(e);
    e.userBuffer = async (id) => { window.__rid.push(id); return o(id); };
    const b = e.buffer.bind(e);
    e.buffer = async (...a) => { window.__builtinUsed = (window.__builtinUsed || 0) + 1; return b(...a); };
  });

  /** 09:00:00 に止めた時計で準備し、音声出力を許可してから目的の時計にする */
  async function setup(clockJs, rndJs = '', extra = '') {
    const anchor = jstAnchor(9, 0, 0);
    await patchState(
      con,
      `s.clock = { mode:'manual', anchorReal: Date.now(), anchorSim: arg.anchor, rate: 1, paused: false };
       s.settings.dayStartHour = 4; s.settings.kiosk = false;
       s.trains = [${TR('e1', '09:02', '3')}, ${TR('e2', '09:03', '4')}, ${TR('e3', '09:04', '5')}];
       s.audio.master = true; s.audio.output = 'board'; s.audio.fastSim = true;
       s.audio.night = { enabled:false, from:'23:00', to:'06:00' };
       s.audio.random.enabled = true;
       s.audio.random.announce = Object.assign(s.audio.random.announce, { enabled:true, volume:70, leadSec:110, chancePct:100 });
       s.audio.random.chime = Object.assign(s.audio.random.chime, { enabled:false });
       ${rndJs}
       ${extra}`,
      { anchor },
    );
    await board.waitForTimeout(500);
    await board.mouse.click(300, 300);
    await board.waitForFunction(() => window.__stationCoreBoard.audio.engine.unlocked, null, { timeout: 8000 });
    await board.evaluate(() => { Object.assign(window.__au, { starts: 0, spoken: [], maxActive: 0 }); window.__rid.length = 0; window.__builtinUsed = 0; });
    await patchState(con, clockJs, { anchor });
  }
  const SIM = (rate) => `s.clock = { mode:'sim', anchorReal: Date.now(), anchorSim: arg.anchor, rate: ${rate}, paused: false };`;

  await step('発車時刻：放送用の音源が鳴り、標準音・音声合成は使われない（模擬 ×1）', async () => {
    await setup(SIM(1));
    await board.waitForFunction(() => window.__rid.length >= 1, null, { timeout: 25000 });
    const ids = await logIds();
    const r = await con.evaluate(() => window.__stationCoreConsole.store.state.audio.random.announce.ids);
    assert.ok(ids.every((x) => r.includes(x)), `放送用以外の音源: ${ids}`);
    assert.deepEqual((await au(board)).spoken, [], '音声合成が使われた');
    assert.equal(await board.evaluate(() => window.__builtinUsed), 0, '標準音の読み込み経路が使われた');
    assert.ok((await au(board)).starts >= 1);
  });

  let savedIds = null;
  await step('音源が未分類・未登録なら無音（標準音へ代替しない）', async () => {
    savedIds = await con.evaluate(() => { const r = window.__stationCoreConsole.store.state.audio.random; return { a: r.announce.ids, c: r.chime.ids }; });
    await setup(SIM(1), `s.audio.random.announce.ids = []; s.audio.random.chime.ids = []; s.audio.random.chime.enabled = true; s.audio.random.chime.intervalMin = 1;`);
    await board.waitForTimeout(5000);
    const a = await au(board);
    assert.equal(a.starts, 0, `音が鳴った: ${a.starts}`);
    assert.deepEqual(a.spoken, []);
    assert.equal(await board.evaluate(() => window.__builtinUsed), 0);
    await patchState(con, `s.audio.random.announce.ids = arg.a; s.audio.random.chime.ids = arg.c;`, savedIds); // 分類を戻す
  });

  await step('グループの ON/OFF：放送用 OFF なら発車時刻でも鳴らない。確率 0% でも鳴らない', async () => {
    const ids = await con.evaluate(() => window.__stationCoreConsole.store.state.audio.random);
    await setup(SIM(1), '', 's.audio.random.announce.enabled = false;');
    await board.waitForTimeout(500);
    // 発車 3 本分（09:00:10 〜）を過ぎるまで ×60 で進める
    await patchState(con, `s.clock = { mode:'sim', anchorReal: Date.now(), anchorSim: arg.anchor, rate: 60, paused: false };`, { anchor: jstAnchor(9, 0, 0) });
    await board.waitForTimeout(5000);
    assert.equal((await au(board)).starts, 0, '放送用 OFF なのに鳴った');
    await setup(SIM(60), '', 's.audio.random.announce.chancePct = 0;');
    await board.waitForTimeout(5000);
    assert.equal((await au(board)).starts, 0, '確率 0% なのに鳴った');
    assert.ok(ids);
  });

  await step('チャイム（間隔 1 分・模擬 ×60）：連続して同じ音源を鳴らさず、音源どうしは重ならない', async () => {
    await setup(SIM(60), 's.audio.random.chime = Object.assign(s.audio.random.chime, { enabled:true, intervalMin:1, randomize:false, volume:60 }); s.audio.random.announce.enabled = false;');
    await board.waitForFunction(() => window.__rid.length >= 5, null, { timeout: 30000 });
    const ids = await logIds();
    for (let i = 1; i < ids.length; i++) assert.notEqual(ids[i], ids[i - 1], `連続再生: ${ids.join(',')}`);
    const chimeIds = await con.evaluate(() => window.__stationCoreConsole.store.state.audio.random.chime.ids);
    assert.ok(ids.every((x) => chimeIds.includes(x)), 'チャイム用以外の音源');
    assert.equal((await au(board)).maxActive <= 1, true, `同時再生: ${(await au(board)).maxActive}`);
    assert.deepEqual((await au(board)).spoken, []);
  });

  await step('夜間消音中は鳴らさない', async () => {
    await setup(SIM(60), "s.audio.random.chime = Object.assign(s.audio.random.chime, { enabled:true, intervalMin:1 }); s.audio.random.announce.enabled = false; s.audio.night = { enabled:true, from:'00:00', to:'23:59' };");
    await board.waitForTimeout(6000);
    assert.equal((await au(board)).starts, 0);
  });

  await step('手動時刻設定では鳴らさない。簡易モード中は詳細設定の手動放送（音声合成）も鳴らない', async () => {
    await setup(`s.clock = { mode:'manual', anchorReal: Date.now(), anchorSim: arg.anchor + 30000, rate: 1, paused: false };`, "s.audio.random.chime = Object.assign(s.audio.random.chime, { enabled:true, intervalMin:1 });");
    await board.waitForTimeout(3000);
    assert.equal((await au(board)).starts, 0);
    await patchState(con, `s.audio.random.enabled = true;`);
    const r = await board.evaluate(() => window.__stationCoreBoard.audio.manual({ key: 'm1', kind: 'guidance', channel: 'announcement', priority: 0, maxWaitSec: 30, text: '試験', segments: [{ text: '試験', gapSec: 0 }] }));
    assert.equal(r, 'disabled');
    assert.deepEqual((await au(board)).spoken, []);
  });

  await step('試聴：グループからランダムに 1 つ鳴り、登録音源の試聴も鳴る（標準音は使わない）', async () => {
    await setup(`s.clock = { mode:'manual', anchorReal: Date.now(), anchorSim: arg.anchor, rate: 1, paused: false };`);
    await con.click('[data-tab=audio]');
    await con.click('#au-rmode [data-v=simple]').catch(() => {});
    await board.evaluate(() => { window.__rid.length = 0; });
    await con.click('[data-rtrial=announce]');
    await board.waitForFunction(() => window.__rid.length >= 1, null, { timeout: 8000 });
    await con.click('#au-rsounds [data-rpreview] >> nth=0');
    await board.waitForFunction(() => window.__rid.length >= 2, null, { timeout: 8000 });
    assert.equal(await board.evaluate(() => window.__builtinUsed), 0);
  });

  await step('詳細設定（従来）へ戻すと、従来の設定がそのまま残っている', async () => {
    await patchState(con, `s.audio.random.enabled = false; s.audio.announce.mode = 'all';`);
    await con.reload();
    await con.click('[data-tab=audio]');
    assert.equal(await con.isVisible('#au-simple'), false);
    assert.equal(await con.isVisible('#au-mode'), true);
    const m = await con.evaluate(() => window.__stationCoreConsole.store.state.audio);
    assert.equal(m.announce.mode, 'all');
    assert.equal(m.random.announce.ids.length, 2, '簡易モードの分類は保持される');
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
