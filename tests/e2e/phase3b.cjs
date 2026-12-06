/**
 * Phase 3（承認条件への対応）ブラウザテスト
 *   node tests/e2e/phase3b.cjs
 * 読み仮名辞書・放送文の試聴・間の調整・音程、発車メロディー/ベルの試聴、設定の書出/読込、
 * 定時再読み込みの既定 OFF と注意表示、対応状況の表示、Wake Lock 非対応でも表示が続くこと、クイック入力。
 * 音声合成・再生開始は呼び出しを記録する代替に差し替えて確認する。列車データ・時刻はすべて架空。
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

const INIT = () => {
  window.__au = { starts: 0, spoken: [], opts: [], cancels: 0 };
  const orig = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    if (!this.buffer || this.buffer.length > 1) window.__au.starts += 1; // unlock の無音 1 サンプルは数えない
    return orig.apply(this, a);
  };
  const voice = { name: 'テスト用の声', lang: 'ja-JP', voiceURI: 'test-ja', localService: true, default: true };
  window.SpeechSynthesisUtterance = class {
    constructor(text) { this.text = text; this.volume = 1; this.rate = 1; this.pitch = 1; }
  };
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      getVoices: () => [voice],
      addEventListener() {},
      cancel() { window.__au.cancels += 1; },
      speak(u) {
        if (u.text.trim()) { window.__au.spoken.push(u.text); window.__au.opts.push({ rate: u.rate, pitch: u.pitch, at: Date.now() }); }
        setTimeout(() => u.onend && u.onend(), 20);
      },
    },
  });
};

(async () => {
  const { startServer } = await import('../../tools/serve.mjs');
  const server = process.env.E2E_BASE ? null : await startServer(0);
  const base = process.env.E2E_BASE ? process.env.E2E_BASE.replace(/\/$/, '') : `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {});
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 1, locale: 'ja-JP', acceptDownloads: true });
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
  await con.evaluate(() => { localStorage.clear(); });
  await con.goto(`${base}/console.html?station=${HAKATA}`);
  await con.click('#btn-empty-demo');
  await con.waitForFunction(() => window.__stationCoreConsole.store.state.trains.length > 100);
  const spoken = () => con.evaluate(() => window.__au.spoken.slice());
  const clearSpoken = () => con.evaluate(() => { window.__au.spoken.length = 0; window.__au.opts.length = 0; });

  await con.click('[data-tab=audio]');
  await con.click('#btn-au-unlock');
  await con.waitForFunction(() => window.__stationCoreConsole.audioPanel.audio.engine.unlocked, null, { timeout: 5000 });

  await step('標準の生成音・音声合成は使わない：放送文の試聴・手動放送・発車メロディー／ベルの試聴は、登録音源がなければ無音', async () => {
    await clearSpoken();
    const s0 = await con.evaluate(() => window.__au.starts);
    for (const kind of ['approach', 'guidance', 'delay']) {
      await con.selectOption('#au-p-train', 'example:local');
      await con.click(`[data-tpl-preview=${kind}]`);
    }
    await con.click('#btn-au-dep-melody');
    await con.click('#btn-au-dep-bell');
    await con.waitForTimeout(1500);
    assert.equal((await spoken()).length, 0, '音声合成が使われた');
    assert.equal(await con.evaluate(() => window.__au.starts), s0, '登録音源がないのに音が鳴った（標準の生成音）');
    assert.match(await con.textContent('#au-tpl-log'), /音声合成は使用しない/);
    assert.equal(await con.isVisible('#au-voice'), false, '声の選択肢が残っている');
    await con.click('#btn-au-stop');
  });

  await step('放送文：駅・年代ごとの保存、編集、標準に戻す（設定は保存される。読み上げはしない）', async () => {
    await con.fill('[data-tpl=guidance]', '{time}発{pause:0.8}{dest}行き。{platform}番のりばです。');
    await con.dispatchEvent('[data-tpl=guidance]', 'change');
    await con.waitForFunction(() => /\{pause:0\.8\}/.test(window.__stationCoreConsole.store.state.audio.announce.templates.guidance));
    assert.match(await con.textContent('#au-tpl-scope'), /博多駅・現代/);
    await con.click('[data-tpl-reset=guidance]');
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.audio.announce.templates.guidance === '');
  });

  await step('放送文・読み仮名の書き出し／読み込み（駅・年代間の移行用、声は含まない）', async () => {
    await con.fill('#au-rd-surface', '桂川');
    await con.fill('#au-rd-reading', 'けいせん');
    await con.click('#btn-au-rd-add');
    await con.fill('[data-tpl=cancel]', '{dest}行きは運休です。');
    await con.dispatchEvent('[data-tpl=cancel]', 'change');
    const [dl] = await Promise.all([con.waitForEvent('download'), con.click('#btn-au-tpl-export')]);
    const f = path.join(OUT, 'p3b-announce.json');
    await dl.saveAs(f);
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(data.format, 'stationcore-announce');
    assert.equal(data.announce.templates.cancel, '{dest}行きは運休です。');
    assert.equal(data.announce.readings['桂川'], 'けいせん');
    assert.ok(!('voice' in data.announce));
    await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.audio.announce.templates.cancel = ''; s.audio.announce.readings = {}; }));
    await con.setInputFiles('#au-tpl-file', f);
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.audio.announce.readings['桂川'] === 'けいせん', null, { timeout: 5000 });
    assert.equal(await con.evaluate(() => window.__stationCoreConsole.store.state.audio.announce.templates.cancel), '{dest}行きは運休です。');
    fs.writeFileSync(path.join(OUT, 'p3b-bad.json'), '{"format":"x"}');
    await con.setInputFiles('#au-tpl-file', path.join(OUT, 'p3b-bad.json'));
    await con.waitForFunction(() => /読み込めませんでした/.test(document.querySelector('#au-tpl-log').innerText));
  });

  await step('常設運用：定時再読み込みは初期設定 OFF。ON にすると音声再生許可の消失を確認表示する', async () => {
    await con.click('[data-tab=cfg]');
    assert.equal(await con.isChecked('#int-reload'), false);
    assert.match(await con.textContent('#tab-cfg'), /音声再生の許可が失われ/);
    await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.audio.master = true; }));
    let msg = '';
    con.removeAllListeners('dialog');
    con.on('dialog', async (d) => { msg = d.message(); await d.dismiss(); });
    await con.check('#int-reload', { force: true }).catch(() => {});
    assert.match(msg, /音声再生の許可が失われ/);
    assert.equal(await con.evaluate(() => window.__stationCoreConsole.store.state.interior.dailyReload.enabled), false); // 拒否すると ON にならない
    con.removeAllListeners('dialog');
    con.on('dialog', (d) => d.accept());
    await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.audio.master = false; }));
  });

  // 発車標：Wake Lock を持たないブラウザ（iPadOS 16.3 以前など）を模擬する
  const nolock = await ctx.newPage();
  await nolock.addInitScript(() => { delete Navigator.prototype.wakeLock; });
  watch(nolock, 'board-nolock');
  await nolock.goto(`${base}/board.html?station=${HAKATA}&screen=B`);

  await step('Wake Lock 非対応のブラウザでも発車標の表示は続き、操作卓に非対応と表示される', async () => {
    await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.interior.keepAwake = true; }));
    await nolock.waitForFunction(() => document.body.dataset.wakeLock === 'unsupported', null, { timeout: 8000 });
    assert.equal(await nolock.evaluate(() => 'wakeLock' in navigator), false);
    await nolock.waitForFunction(() => document.querySelectorAll('.screen[data-screen="B"] .lcd-row').length > 0);
    const t1 = await nolock.evaluate(() => document.querySelector('.screen[data-screen="B"]').innerText);
    assert.ok(t1.length > 10);
    await con.click('[data-tab=cfg]');
    await con.waitForFunction(() => /非対応のブラウザです/.test(document.querySelector('#int-compat').innerText), null, { timeout: 8000 });
    assert.match(await con.textContent('#int-compat'), /画面スリープ抑止（Wake Lock）/);
    await con.screenshot({ path: path.join(OUT, 'p3b-03-compat.png') });
    // 時刻表示が進み続ける（表示の更新が止まらない）
    const c1 = await nolock.evaluate(() => window.__stationCoreBoard.currentScreen());
    assert.ok(c1);
    await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.interior.keepAwake = false; }));
    await nolock.close(); // 状態の通知先は端末内で 1 つ（最後に通知した画面の状態を表示する）
  });

  await step('対応状況：対応するブラウザでは、発車標の状態（有効／拒否など）を操作卓で確認できる', async () => {
    const ok = await ctx.newPage();
    watch(ok, 'board-ok');
    await ok.goto(`${base}/board.html?station=${HAKATA}&screen=A`);
    await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.interior.keepAwake = true; }));
    await ok.waitForFunction(() => ['active', 'denied', 'released'].includes(document.body.dataset.wakeLock), null, { timeout: 8000 });
    await con.waitForFunction(() => /(有効|拒否|解除)/.test(document.querySelector('#int-compat').innerText.split('発車標の画面')[1] || ''), null, { timeout: 8000 });
    await con.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.interior.keepAwake = false; }));
    await ok.close();
  });

  await step('クイック入力：エラーは行番号つきで報告し変換しない。変換すると一括登録の確認欄で検証され、登録できる', async () => {
    await con.click('[data-tab=tt]');
    await con.fill('#qe-area', '5: 12\n@line=x type=普通 dest=A days=毎日\n30: 10\n');
    await con.click('#btn-qe-convert');
    assert.match(await con.textContent('#qe-errors'), /1 行目：先に @/);
    assert.match(await con.textContent('#qe-errors'), /3 行目：時/);
    assert.equal(await con.inputValue('#tt-area'), '');
    await con.click('#btn-qe-example');
    await con.click('#btn-qe-convert');
    await con.waitForSelector('#tt-preview:not([hidden])');
    assert.match(await con.textContent('#tt-preview-sum'), /9 本（エラー 0 行/);
    assert.equal(await con.isDisabled('#btn-tt-replace'), false);
    await con.fill('#tt-source', 'E2E架空データ');
    await con.click('#btn-tt-replace');
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.timetable.entries.length === 9, null, { timeout: 5000 });
    const e = await con.evaluate(() => window.__stationCoreConsole.store.state.timetable.entries.find((x) => x.dep === '06:41'));
    assert.equal(e.platform, '4');
    await con.screenshot({ path: path.join(OUT, 'p3b-04-quickentry.png') });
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
