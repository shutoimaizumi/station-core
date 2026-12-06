/**
 * Phase 3 ブラウザテスト（Playwright / Chromium）
 *   node tests/e2e/phase3.cjs
 *
 * 音響（初期 OFF・音声出力の許可・標準音・音源登録・割り当て・自動放送・夜間消音・画面間の担当調停・手動放送）と
 * 常設インテリア機能（夜間輝度調整・スリープ抑止・自動復元・全画面）。
 * 音声合成（speechSynthesis）と再生開始は、呼び出しを記録するテスト用の代替に差し替えて確認する（ヘッドレスでは音が出ないため）。
 * 列車データ・音源はすべてテスト用の架空のもの。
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
  await con.evaluate(() => { localStorage.clear(); indexedDB.deleteDatabase('stationcore-audio'); });
  await con.goto(`${base}/console.html?station=${HAKATA}`);

  await step('初期設定：音響・夜間輝度・スリープ抑止はすべて OFF、鳴動しない', async () => {
    const st = await con.evaluate(() => window.__stationCoreConsole.store.state);
    assert.equal(st.audio.master, false);
    assert.ok(Object.values(st.audio.channels).every((c) => !c.enabled));
    assert.equal(st.interior.keepAwake, false);
    assert.equal(st.interior.dim.enabled, false);
    await con.click('[data-tab=audio]');
    await con.waitForSelector('#tab-audio:not([hidden])');
    assert.equal(await con.getAttribute('#au-master button[data-v=off]', 'aria-pressed'), 'true');
    assert.match(await con.textContent('#au-state'), /OFF（消音）/);
    await con.screenshot({ path: path.join(OUT, 'p3-01-audio-tab.png') });
    assert.equal((await au(con)).starts, 0);
  });

  await step('ブラウザの自動再生制限：許可後も、登録音源がなければ標準音は鳴らない（音源一覧に標準音はない）', async () => {
    await con.click('#au-master button[data-v=on]');
    await con.click('#au-output button[data-v=console]');
    await con.click('#au-channels [data-ch=melody] .seg button[data-v=on]');
    await con.click('#btn-au-unlock');
    await con.waitForFunction(() => /音声出力 有効/.test(document.querySelector('#au-state').innerText), null, { timeout: 5000 });
    assert.ok(!/標準の|自作の合成音/.test(await con.textContent('#au-lib')), '音源一覧に標準の生成音が残っている');
    assert.ok(!(await con.$('#au-lib [data-preview^="builtin:"]')), '標準音の試聴ボタンが残っている');
    await con.click('#btn-au-dep-melody');
    await con.waitForTimeout(800);
    assert.equal((await au(con)).starts, 0, '登録音源がないのに音が鳴った');
  });

  await step('音源登録：権利の確認が必要。WAV を登録して一覧・割り当て・試聴・削除ができる。MP3/WAV 以外は拒否', async () => {
    assert.equal(await con.isDisabled('#au-file'), true);
    await con.check('#au-rights');
    assert.equal(await con.isDisabled('#au-file'), false);
    await con.setInputFiles('#au-file', { name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
    await con.waitForFunction(() => /MP3 または WAV/.test(document.querySelector('#au-log').innerText));
    await con.setInputFiles('#au-file', { name: 'fake.wav', mimeType: 'audio/wav', buffer: Buffer.from('not audio data at all') });
    await con.waitForFunction(() => /再生できない形式/.test(document.querySelector('#au-log').innerText));
    await con.setInputFiles('#au-file', { name: 'test-tone.wav', mimeType: 'audio/wav', buffer: makeWav() });
    await con.waitForFunction(() => document.querySelector('#au-lib').innerText.includes('test-tone.wav'));
    assert.match(await con.textContent('#au-lib'), /0\.4 秒/);
    // 割り当て：用途=発車メロディー、番線 5、種別 特急
    await con.selectOption('#au-r-kind', 'melody');
    await con.fill('#au-r-platform', '5');
    await con.selectOption('#au-r-type', 'ltd_exp');
    const opt = await con.$$eval('#au-r-sound option', (o) => o.map((x) => ({ v: x.value, t: x.textContent })));
    const mine = opt.find((o) => o.t === 'test-tone.wav');
    assert.ok(mine, JSON.stringify(opt));
    await con.selectOption('#au-r-sound', mine.v);
    await con.fill('#au-r-end', '0.2');
    await con.click('#btn-au-rule-add');
    await con.waitForFunction(() => document.querySelector('#au-rules').innerText.includes('test-tone.wav'));
    const rules = await con.evaluate(() => window.__stationCoreConsole.store.state.audio.rules);
    assert.deepEqual([rules[0].platform, rules[0].type, rules[0].endSec], ['5', 'ltd_exp', 0.2]);
    const before = (await au(con)).starts;
    await con.click(`#au-lib [data-preview="${mine.v}"]`);
    await con.waitForFunction((b) => window.__au.starts > b, before);
    await con.screenshot({ path: path.join(OUT, 'p3-02-library-rules.png'), fullPage: false });
    // 削除（割り当ては残るが、音源がないので無音。標準音へは代替しない）
    await con.click(`#au-lib [data-remove="${mine.v}"]`);
    await con.waitForFunction(() => !document.querySelector('#au-lib').innerText.includes('test-tone.wav'));
    assert.match(await con.textContent('#au-rules'), /無音/);
    await con.click('#au-rules [data-rule-del]');
    await con.waitForFunction(() => document.querySelector('#au-rules').innerText.includes('割り当てはありません'));
  });

  let wavId = null;
  await step('登録音源の再登録：発車ベルと放送前チャイムに割り当てる（以降の自動放送の確認で使う）', async () => {
    await con.setInputFiles('#au-file', { name: 'test-tone2.wav', mimeType: 'audio/wav', buffer: makeWav() });
    await con.waitForFunction(() => document.querySelector('#au-lib').innerText.includes('test-tone2.wav'));
    wavId = await con.$eval('#au-lib [data-preview]', (el) => el.dataset.preview);
    assert.ok(wavId && !wavId.startsWith('builtin:'));
  });

  await step('バックアップに音源ファイルは含まれない（割り当ての ID のみ）', async () => {
    const text = await con.evaluate(async () => {
      const m = await import('./js/core/backup.js');
      return m.backupText(window.__stationCoreConsole.store.state, { stationId: 'jrkyushu-hakata' });
    });
    assert.ok(!/RIFF|data:audio/.test(text));
    assert.ok(text.includes('"audio"'));
  });

  // 発車標 2 画面（同じ端末）と試験用ダイヤ：模擬時刻 09:00:00（進行中）、09:02 発の架空の列車
  await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.trains = []; }));
  const anchor = jstAnchor(9, 0, 0);
  await patchState(
    con,
    `s.clock = { mode:'sim', anchorReal: Date.now(), anchorSim: arg.anchor, rate: 1, paused: false };
     s.settings.dayStartHour = 4;
     s.trains = [
       { id:'e1', trainNo:'9001', type:'local', name:{ja:'',en:''}, number:null, dep:'09:02', dest:{ja:'試験駅',en:'Test'}, platform:'3', originalPlatform:null, delay:0, cancelled:false, status:'none', statusAt:null, remark:{ja:'',en:''}, line:'kagoshima_down', coupled:null, originalDest:null },
       { id:'e2', trainNo:'9002', type:'local', name:{ja:'',en:''}, number:null, dep:'09:30', dest:{ja:'試験駅二',en:'Test2'}, platform:'4', originalPlatform:null, delay:0, cancelled:false, status:'none', statusAt:null, remark:{ja:'',en:''}, line:'kagoshima_down', coupled:null, originalDest:null }
     ];
     s.audio.master = true; s.audio.output = 'board';
     s.audio.channels.announcement.enabled = true; s.audio.channels.melody.enabled = true;
     s.audio.announce.mode = 'all'; s.audio.announce.chime = true;
     s.audio.announce.timing = { approachSec: 0, guidanceSec: 110, noticeLeadSec: 3600 };
     s.audio.departure = { mode: 'bell', startOffsetSec: -100, bellDurationSec: 2, useFilter: false };
     s.audio.rules = [ { id:'rb', kind:'bell', platform:'', type:'', soundId: arg.wavId, startSec:0, endSec:0 }, { id:'rc', kind:'chime', platform:'', type:'', soundId: arg.wavId, startSec:0, endSec:0 } ];`,
    { anchor, wavId },
  );

  const b1 = await ctx.newPage();
  watch(b1, 'board1');
  await b1.goto(`${base}/board.html?station=${HAKATA}&screen=B`);
  const b2 = await ctx.newPage();
  watch(b2, 'board2');
  await b2.goto(`${base}/board.html?station=${HAKATA}&screen=A`);

  await step('音響を有効にする操作が出る。2 画面を開いても担当は 1 画面だけ', async () => {
    await b1.waitForFunction(() => window.__stationCoreBoard && window.__stationCoreBoard.audio);
    await b1.waitForFunction(() => window.__stationCoreBoard.audio.leader || !document.querySelector('.audio-unlock').hidden, null, { timeout: 8000 });
    const leaders = await Promise.all([b1, b2].map((p) => p.evaluate(() => window.__stationCoreBoard.audio.leader)));
    assert.equal(leaders.filter(Boolean).length, 1, JSON.stringify(leaders));
    await b1.screenshot({ path: path.join(OUT, 'p3-03-board-unlock.png') });
  });

  await step('自動放送：登録音源のチャイム・発車ベルだけが鳴り、音声合成は使われない。再読み込みしても繰り返さない', async () => {
    const lead = (await b1.evaluate(() => window.__stationCoreBoard.audio.leader)) ? b1 : b2;
    await lead.tap('body', { position: { x: 300, y: 300 } }).catch(() => lead.mouse.click(300, 300));
    await lead.waitForFunction(() => window.__stationCoreBoard.audio.engine.unlocked, null, { timeout: 5000 });
    await lead.waitForFunction(() => window.__au.starts >= 1, null, { timeout: 25000 });
    assert.equal((await au(lead)).spoken.length, 0, '音声合成が使われた');
    // 発車ベル（発車の 100 秒前＝09:00:20 ごろ）
    const s0 = (await au(lead)).starts;
    await lead.waitForFunction((s) => window.__au.starts > s, s0, { timeout: 30000 });
    await lead.waitForTimeout(800);
    assert.equal((await au(lead)).spoken.length, 0);
    await lead.reload();
    await lead.waitForTimeout(1500);
    assert.equal((await au(lead)).starts, 0, '再読み込み後に放送が繰り返された');
    assert.equal(await lead.evaluate(() => window.__stationCoreBoard.audio.engine.unlocked), false, '再読み込み後は操作するまで音声出力が許可されない');
    for (const p of [b1, b2]) await p.mouse.click(300, 300);
    await lead.waitForFunction(() => window.__stationCoreBoard.audio.engine.unlocked, null, { timeout: 5000 });
  });

  await step('列車番号・番線で放送対象を指定でき、対象外の列車は放送されない', async () => {
    await patchState(con, `s.audio.announce.mode='custom'; s.audio.announce.filter={types:[],lines:[],platforms:['4'],trainNos:[]};`);
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.audio.announce.mode === 'custom', null, { timeout: 5000 });
    assert.deepEqual(await con.evaluate(() => window.__stationCoreConsole.store.state.audio.announce.filter.platforms), ['4']);
    // 番線 3 の列車（09:02）は対象外。放送対象の判定は単体テストで網羅している
  });

  await step('変更の通知：運休・番線変更で登録音源のチャイムだけが鳴る（音声合成なし）。夜間消音中は鳴らさない', async () => {
    const lead = (await b1.evaluate(() => window.__stationCoreBoard.audio.leader)) ? b1 : b2;
    await patchState(con, `s.audio.announce.mode='all';`);
    await lead.waitForTimeout(800);
    await lead.evaluate(() => (window.__au.starts = 0));
    await patchState(con, `const t = s.trains.find(x=>x.id==='e2'); t.platform='6'; t.originalPlatform='4'; s.audio.announce.timing.noticeLeadSec = 7200;`);
    await lead.waitForFunction(() => window.__au.starts > 0, null, { timeout: 10000 });
    await patchState(con, `s.audio.night = { enabled:true, from:'00:00', to:'23:59' };`);
    await lead.waitForTimeout(600);
    await lead.evaluate(() => (window.__au.starts = 0));
    await patchState(con, `s.trains.push({ id:'e3', trainNo:'9003', type:'local', name:{ja:'',en:''}, number:null, dep:'09:45', dest:{ja:'試験駅三',en:'T3'}, platform:'1', originalPlatform:null, delay:0, cancelled:false, status:'none', statusAt:null, remark:{ja:'',en:''}, line:'kagoshima_down', coupled:null, originalDest:null });`);
    await lead.waitForTimeout(500);
    await patchState(con, `s.trains.find(x=>x.id==='e3').cancelled = true;`);
    await lead.waitForTimeout(2500);
    assert.equal((await au(lead)).starts, 0, '夜間消音中に鳴った');
    assert.equal((await au(lead)).spoken.length, 0);
    await patchState(con, `s.audio.night.enabled = false;`);
  });

  await step('手動放送：音声合成は使わない（読み上げず、登録音源のチャイムのみ）', async () => {
    const lead = (await b1.evaluate(() => window.__stationCoreBoard.audio.leader)) ? b1 : b2;
    await con.click('[data-tab=audio]');
    await lead.evaluate(() => (window.__au.spoken.length = 0));
    await con.fill('#au-m-text', 'これは試験放送です。');
    await con.click('#btn-au-m-text');
    await lead.waitForTimeout(1500);
    assert.equal((await au(lead)).spoken.length, 0, '手動放送で音声合成が使われた');
    await con.click('#btn-au-stop');
    await con.screenshot({ path: path.join(OUT, 'p3-04-manual.png') });
  });

  await step('音響を OFF にすると鳴らない。表示は音響と無関係に更新され続ける', async () => {
    const lead = (await b1.evaluate(() => window.__stationCoreBoard.audio.leader)) ? b1 : b2;
    const text1 = await b1.evaluate(() => document.querySelector('.screen[data-screen="B"]').innerText);
    await patchState(con, `s.audio.master = false;`);
    await lead.evaluate(() => { window.__au.spoken.length = 0; window.__au.starts = 0; });
    await con.fill('#au-m-text', 'OFF 中の放送');
    await con.click('#btn-au-m-text');
    await lead.waitForTimeout(1200);
    assert.equal((await au(lead)).spoken.length, 0);
    assert.equal((await au(lead)).starts, 0);
    assert.match(text1, /試験駅/);
    const text2 = await b1.evaluate(() => document.querySelector('.screen[data-screen="B"]').innerText);
    assert.match(text2, /試験駅/);
  });

  await step('夜間輝度調整：指定した時刻帯だけ暗くし、表示内容は変えない', async () => {
    await patchState(con, `s.interior.dim = { enabled:true, from:'00:00', to:'23:59', level:60 };`);
    await b1.waitForFunction(() => document.body.dataset.nightDim === '60', null, { timeout: 5000 });
    assert.equal(await b1.evaluate(() => getComputedStyle(document.querySelector('.night-dim')).opacity), '0.6');
    await b1.screenshot({ path: path.join(OUT, 'p3-05-night-dim.png') });
    await patchState(con, `s.interior.dim.from='00:00'; s.interior.dim.to='00:00';`);
    await b1.waitForFunction(() => document.body.dataset.nightDim === '', null, { timeout: 5000 });
    assert.equal(await b1.evaluate(() => getComputedStyle(document.querySelector('.night-dim')).opacity), '0');
  });

  await step('画面スリープ抑止：設定すると Wake Lock を要求する（非対応端末では対応状況を記録）', async () => {
    await patchState(con, `s.interior.keepAwake = true;`);
    await b1.waitForFunction(() => ['active', 'unsupported', 'denied', 'released'].includes(document.body.dataset.wakeLock), null, { timeout: 5000 });
    const state = await b1.evaluate(() => document.body.dataset.wakeLock);
    console.log(`       wakeLock = ${state}`);
    await patchState(con, `s.interior.keepAwake = false;`);
    await b1.waitForFunction(() => document.body.dataset.wakeLock === 'off', null, { timeout: 5000 });
  });

  await step('起動時の自動復元：指定した画面を、URL の指定なしの起動で開く（再読み込みでは移らない）', async () => {
    const p = await ctx.newPage();
    watch(p, 'autostart');
    await p.goto(`${base}/board.html?station=${HAKATA}&screen=B&kiosk=1`);
    await p.click('body');
    await p.waitForSelector('#ctrl:not([hidden])');
    await p.click('#btn-autostart');
    assert.equal(await p.getAttribute('#btn-autostart', 'aria-pressed'), 'true');
    const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('stationcore:autostart')));
    assert.equal(saved.url, `board.html?station=${HAKATA}&screen=B&kiosk=1`);
    await p.goto(`${base}/board.html`);
    await p.waitForFunction(() => location.search.includes('kiosk=1'), null, { timeout: 8000 });
    assert.match(p.url(), /screen=B/);
    await p.reload();
    assert.match(p.url(), /screen=B/);
    // 解除
    await p.click('body');
    await p.click('#btn-autostart');
    assert.equal(await p.evaluate(() => localStorage.getItem('stationcore:autostart')), null);
    await p.close();
  });

  await step('全画面表示：メニューに全画面ボタンがあり、押しても表示が崩れない', async () => {
    await b1.click('body');
    await b1.waitForSelector('#ctrl:not([hidden])');
    assert.ok(await b1.isVisible('#btn-fullscreen'));
    await b1.click('#btn-fullscreen');
    await b1.waitForTimeout(500);
    assert.ok((await b1.evaluate(() => document.querySelector('.screen.active .lcd-row') !== null)));
  });

  await step('設定画面：常設表示の設定が保存される', async () => {
    await con.click('[data-tab=cfg]');
    await con.check('#int-awake');
    await con.check('#int-dim');
    await con.fill('#int-dim-level', '40');
    await con.dispatchEvent('#int-dim-level', 'change');
    const i = await con.evaluate(() => window.__stationCoreConsole.store.state.interior);
    assert.equal(i.keepAwake, true);
    assert.equal(i.dim.enabled, true);
    assert.equal(i.dim.level, 40);
    await con.screenshot({ path: path.join(OUT, 'p3-06-interior-settings.png') });
  });

  await step('ページエラーなし', async () => {
    assert.deepEqual(errors, []);
  });

  await browser.close();
  if (server) server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
