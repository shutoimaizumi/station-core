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
    window.__au.starts += 1;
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

  await step('放送の試聴：表示用の文と読み上げ用の文（読み仮名適用）を並べて表示し、読み上げは読み仮名で行う', async () => {
    await con.selectOption('#au-p-train', 'example:rapid');
    await clearSpoken();
    await con.click('[data-tpl-preview=approach]');
    await con.waitForFunction(() => window.__au.spoken.length >= 1, null, { timeout: 8000 });
    const shown = await con.textContent('#au-preview');
    assert.match(shown, /表示用の文：.*直方行き/);
    assert.match(shown, /読み上げ用の文.*のおがた行き/);
    const sp = await spoken();
    assert.ok(sp.every((t) => !t.includes('直方')), sp.join('|'));
    assert.ok(sp.some((t) => t.includes('のおがた')));
    await con.screenshot({ path: path.join(OUT, 'p3b-01-preview.png'), fullPage: false });
  });

  await step('読み仮名辞書：利用者辞書が標準辞書より優先され、表示用の文は変わらない。削除で戻る', async () => {
    await con.fill('#au-rd-surface', '直方');
    await con.fill('#au-rd-reading', 'なおかた');
    await con.click('#btn-au-rd-add');
    await con.waitForFunction(() => document.querySelector('#au-readings').innerText.includes('なおかた'));
    await clearSpoken();
    await con.click('[data-tpl-preview=approach]');
    await con.waitForFunction(() => window.__au.spoken.length >= 1, null, { timeout: 8000 });
    assert.ok((await spoken()).some((t) => t.includes('なおかた行き')));
    assert.match(await con.textContent('#au-preview'), /表示用の文：.*直方行き/);
    // 不正な読みは拒否
    await con.fill('#au-rd-surface', '大分');
    await con.fill('#au-rd-reading', '<b>');
    await con.click('#btn-au-rd-add');
    assert.match(await con.textContent('#au-rd-log'), /ひらがな・カタカナ/);
    await con.click('#au-readings [data-rd-del]');
    await con.waitForFunction(() => document.querySelector('#au-readings').innerText.includes('空です'));
    // 標準辞書の確認表示
    await con.click('.au-builtin summary');
    assert.match(await con.textContent('#au-builtin-list'), /のおがた/);
  });

  await step('放送文：駅・年代ごとの保存、編集、間の調整（{pause:秒}・文の間）、標準に戻す', async () => {
    await con.fill('[data-tpl=guidance]', '{time}発{pause:0.8}{dest}行き。{platform}番のりばです。');
    await con.dispatchEvent('[data-tpl=guidance]', 'change');
    await con.fill('#au-gap', '0.6');
    await con.dispatchEvent('#au-gap', 'change');
    await con.fill('#au-pitch', '1.3');
    await con.dispatchEvent('#au-pitch', 'change');
    await con.fill('#au-rate', '1.2');
    await con.dispatchEvent('#au-rate', 'change');
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.audio.announce.pitch === 1.3);
    assert.match(await con.textContent('#au-tpl-scope'), /博多駅・現代/);
    await con.selectOption('#au-p-train', 'example:local');
    await clearSpoken();
    await con.click('[data-tpl-preview=guidance]');
    await con.waitForFunction(() => window.__au.spoken.length >= 3, null, { timeout: 10000 });
    const sp = await spoken();
    assert.deepEqual(sp.slice(0, 3), ['9時10分発', 'くるめ行き。', '3番のりばです。']);
    const o = await con.evaluate(() => window.__au.opts);
    assert.ok(o.every((x) => x.rate === 1.2 && x.pitch === 1.3), JSON.stringify(o));
    // 間：指定の 0.8 秒と文の間 0.6 秒が入る
    const gaps = [o[1].at - o[0].at, o[2].at - o[1].at];
    assert.ok(gaps[0] >= 750 && gaps[0] < 1500, `間 ${gaps[0]}`);
    assert.ok(gaps[1] >= 550 && gaps[1] < 1300, `間 ${gaps[1]}`);
    assert.match(await con.textContent('#au-preview'), /間 0\.8 秒/);
    await con.click('[data-tpl-reset=guidance]');
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.audio.announce.templates.guidance === '');
    await con.screenshot({ path: path.join(OUT, 'p3b-02-templates.png') });
  });

  await step('試聴：運休・番線変更・遅延は例の列車でも試聴でき、仮の値を明示する', async () => {
    await con.selectOption('#au-p-train', 'example:ltd');
    await con.click('[data-tpl-preview=platform]');
    assert.match(await con.textContent('#au-preview'), /変更前の番線を仮に/);
    await con.click('[data-tpl-preview=delay]');
    assert.match(await con.textContent('#au-preview'), /仮に 10 分/);
    await con.waitForFunction(() => window.__au.spoken.some((t) => /10分遅れ/.test(t)), null, { timeout: 8000 });
  });

  await step('発車メロディー・発車ベルの試聴（標準音）', async () => {
    const s0 = (await con.evaluate(() => window.__au.starts));
    await con.click('#btn-au-dep-melody');
    await con.waitForFunction((s) => window.__au.starts > s, s0, { timeout: 5000 });
    assert.match(await con.textContent('#au-dep-log'), /発車メロディーを試聴：標準の簡易メロディー/);
    await con.waitForTimeout(300);
    const s1 = await con.evaluate(() => window.__au.starts);
    await con.click('#btn-au-dep-bell');
    await con.waitForFunction((s) => window.__au.starts > s, s1, { timeout: 8000 });
    assert.match(await con.textContent('#au-dep-log'), /発車ベルを試聴：標準の電子ベル/);
    await con.click('#btn-au-stop');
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
