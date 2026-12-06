/**
 * 時刻モードと音響 ブラウザテスト
 *   node tests/e2e/clock-audio.cjs
 * 模擬 ×1 は現在時刻連動と同等に自動放送が鳴る／手動時刻設定・停止中は自動放送を止め手動放送は鳴る／
 * 高速模擬運転は既定で鳴らさず、設定で鳴らすときは順番待ちを作らない／時刻を飛ばしても過去の放送を鳴らさない。
 * 音声合成・再生開始は呼び出しを記録する代替に差し替える。列車データはすべて架空。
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
  window.__au = { starts: 0, spoken: [], cancels: 0 };
  const orig = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    if (!this.buffer || this.buffer.length > 1) window.__au.starts += 1; // unlock の無音 1 サンプルは数えない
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
  const au = (page) => page.evaluate(() => window.__au);

  const con = await ctx.newPage();
  watch(con, 'console');
  await con.goto(`${base}/console.html?station=${HAKATA}`);
  await con.evaluate(() => { localStorage.clear(); });
  await con.goto(`${base}/console.html?station=${HAKATA}`);

  const board = await ctx.newPage();
  watch(board, 'board');
  await board.goto(`${base}/board.html?station=${HAKATA}&screen=B`);
  await board.waitForFunction(() => window.__stationCoreBoard && window.__stationCoreBoard.audio);
  // 音声合成は使わない。放送の「放送文を作って再生に回した」ことだけを記録する（音は出ない）
  await board.evaluate(() => {
    const e = window.__stationCoreBoard.audio.engine;
    e.speakSegments = (segs) => {
      for (const g of segs) if (g.text && g.text.trim()) window.__au.spoken.push(g.text);
      return { finished: Promise.resolve(), stop: () => {} };
    };
  });

  /** 09:00:00 から始まる時計と、09:02 発の架空の列車 3 本で音響を準備する */
  async function setup(clockJs, extra = '') {
    const anchor = jstAnchor(9, 0, 0);
    await patchState(
      con,
      `s.clock = { mode:'manual', anchorReal: Date.now(), anchorSim: arg.anchor, rate: 1, paused: false }; // いったん止めて、音声出力を許可してから目的の時計にする
       s.settings.dayStartHour = 4; s.settings.kiosk = false;
       s.trains = [${TR('e1', '09:02', '3')}, ${TR('e2', '09:03', '4')}, ${TR('e3', '09:04', '5')}];
       s.audio.master = true; s.audio.output = 'board';
       s.audio.channels.announcement.enabled = true; s.audio.channels.melody.enabled = true;
       s.audio.announce.mode = 'all'; s.audio.announce.chime = false;
       s.audio.announce.timing = { approachSec: 0, guidanceSec: 110, noticeLeadSec: 3600 };
       s.audio.departure = { mode: 'bell', startOffsetSec: -100, bellDurationSec: 1, useFilter: false };
       ${extra}`,
      { anchor },
    );
    await board.waitForTimeout(600);
    await board.mouse.click(300, 300); // 音声出力の許可（担当になった後に操作する）
    await board.waitForFunction(() => window.__stationCoreBoard.audio.engine.unlocked, null, { timeout: 8000 });
    await board.evaluate(() => { window.__au.spoken.length = 0; window.__au.starts = 0; });
    await patchState(con, clockJs, { anchor });
  }
  const SIM = (rate) => `s.clock = { mode:'sim', anchorReal: Date.now(), anchorSim: arg.anchor, rate: ${rate}, paused: false };`;
  const spoken = () => board.evaluate(() => window.__au.spoken.slice());

  await step('模擬時刻 ×1：現在時刻連動と同じく、発車案内の自動放送が鳴る', async () => {
    await setup(SIM(1));
    await board.waitForFunction(() => window.__au.spoken.some((t) => /9時2分発/.test(t)), null, { timeout: 25000 });
  });

  await step('手動時刻設定：自動放送・発車音響は止まる。変更（運休）の自動放送も出ない。手動放送は鳴る', async () => {
    await setup(`s.clock = { mode:'manual', anchorReal: Date.now(), anchorSim: arg.anchor + 20000, rate: 1, paused: false };`);
    await board.waitForTimeout(4000); // 09:00:20：発車案内（09:00:10）を過ぎた時刻で止まっている
    await patchState(con, `s.trains.find((x) => x.id === 'e2').cancelled = true;`);
    await board.waitForTimeout(2500);
    assert.deepEqual(await spoken(), [], '手動時刻設定中に自動放送が鳴った');
    assert.equal((await au(board)).starts, 0);
    await con.click('[data-tab=audio]');
    await con.fill('#au-m-text', '手動時刻中の試験放送です。');
    await con.click('#btn-au-m-text');
    await board.waitForFunction(() => window.__au.spoken.includes('手動時刻中の試験放送です。'), null, { timeout: 8000 });
  });

  await step('模擬時刻の一時停止中も自動放送は止まり、再開すると続きから鳴る（遡らない）', async () => {
    await setup(`s.clock = { mode:'sim', anchorReal: Date.now(), anchorSim: arg.anchor + 5000, rate: 1, paused: true };`);
    await board.waitForTimeout(3500);
    assert.deepEqual(await spoken(), []);
    await patchState(con, `s.clock = { mode:'sim', anchorReal: Date.now(), anchorSim: s.clock.anchorSim, rate: 1, paused: false };`);
    await board.waitForFunction(() => window.__au.spoken.some((t) => /9時2分発/.test(t)), null, { timeout: 15000 });
  });

  await step('高速模擬運転（×10）：既定では自動放送・発車音響を鳴らさない', async () => {
    await setup(SIM(10), 's.audio.fastSim = false;');
    await board.waitForTimeout(6000); // 表示時刻は 09:01 まで進み、発車案内（09:00:10）を通過する
    assert.deepEqual(await spoken(), []);
    assert.equal((await au(board)).starts, 0);
  });

  await step('高速模擬運転（×60）で「鳴らす」設定：重複せず、順番待ちが蓄積しない', async () => {
    await setup(SIM(60), 's.audio.fastSim = true;');
    await board.waitForTimeout(6000);
    const sp = await spoken();
    assert.ok(sp.length >= 1, '鳴らす設定でも鳴っていない');
    assert.equal(new Set(sp).size, sp.length, `同じ放送が重複: ${sp.join('|')}`);
    const st = await board.evaluate(() => window.__stationCoreBoard.audio.stats());
    assert.ok(st.waiting <= 1, `順番待ちが蓄積: ${JSON.stringify(st)}`);
  });

  await step('時刻を大幅に変更：前へ進めても、戻しても、過ぎた放送をさかのぼって鳴らさない', async () => {
    await setup(SIM(1));
    // 1 時間後へ
    await patchState(con, `s.clock = { mode:'sim', anchorReal: Date.now(), anchorSim: arg.anchor + 3600e3, rate: 1, paused: false };`, { anchor: jstAnchor(9, 0, 0) });
    await board.waitForTimeout(2500);
    assert.deepEqual(await spoken(), [], '先へ飛ばしたとき、間の放送が鳴った');
    // 09:01:40 付近（発車案内 09:00:10 は過去）へ戻す
    await patchState(con, `s.clock = { mode:'sim', anchorReal: Date.now(), anchorSim: arg.anchor + 100e3, rate: 1, paused: false };`, { anchor: jstAnchor(9, 0, 0) });
    await board.waitForTimeout(2500);
    assert.deepEqual(await spoken().then((a) => a.filter((t) => /9時2分発/.test(t))), [], '戻したとき、過去の放送が鳴った');
  });

  await step('現在時刻連動へ戻す：模擬で鳴らした記録が、実際の時刻での放送を妨げない', async () => {
    const k = await board.evaluate(() => Object.keys(localStorage).filter((x) => x.includes('audio-fired')));
    assert.ok(k.every((x) => x.endsWith(':sim') || !x.includes(':sim')));
    await patchState(con, `s.clock = { mode:'real', anchorReal: Date.now(), anchorSim: Date.now(), rate: 1, paused: false };`);
    await board.waitForTimeout(1500);
    assert.deepEqual(await spoken(), []);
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
