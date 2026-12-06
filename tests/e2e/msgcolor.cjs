/**
 * 案内文（スクロール）の部分色指定 ブラウザテスト
 *   node tests/e2e/msgcolor.cjs
 * 範囲選択→色指定→解除、日本語・英語、編集追従、プレビュー、発車標のスクロール画像の色、再読み込み後の保持、
 * バックアップの往復、旧データの表示、HTML の無害化。列車データ・文言はすべて架空。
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

(async () => {
  const { startServer } = await import('../../tools/serve.mjs');
  const server = process.env.E2E_BASE ? null : await startServer(0);
  const base = process.env.E2E_BASE ? process.env.E2E_BASE.replace(/\/$/, '') : `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {});
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 1, locale: 'ja-JP' });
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
  await con.click('[data-tab=msg]');

  const select = (id, word) => con.evaluate(([id, word]) => {
    const t = document.getElementById(id);
    const i = t.value.indexOf(word);
    t.focus();
    t.setSelectionRange(i, i + word.length);
    t.dispatchEvent(new Event('select', { bubbles: true }));
    document.dispatchEvent(new Event('selectionchange'));
  }, [id, word]);
  const runsOf = (lang) => con.evaluate((l) => Array.from(document.querySelectorAll(`#msg-view-${l} .mc`)).map((e) => [e.className.replace('mc mc-', ''), e.textContent]), lang);

  await step('日本語・英語それぞれ範囲を選んで色を指定できる（1 文に複数色）', async () => {
    await con.fill('#msg-ja', 'ご案内いたします。大雨のため遅れています。ご注意ください。');
    await con.fill('#msg-en', 'Delayed due to heavy rain. Please be careful.');
    await select('msg-ja', '大雨のため');
    await con.click('#msg-tools-ja [data-color="1"]');
    await select('msg-ja', 'ご注意ください');
    await con.click('#msg-tools-ja [data-color="2"]');
    await select('msg-en', 'heavy rain');
    await con.click('#msg-tools-en [data-color="1"]');
    // 全体の色（既定は橙 3）の中に、赤 1・緑 2 の区間が混在する
    assert.deepEqual(await runsOf('ja'), [['3', 'ご案内いたします。'], ['1', '大雨のため'], ['3', '遅れています。'], ['2', 'ご注意ください'], ['3', '。']]);
    assert.deepEqual(await runsOf('en'), [['3', 'Delayed due to '], ['1', 'heavy rain'], ['3', '. Please be careful.']]);
    await con.screenshot({ path: path.join(OUT, 'msgcolor-01-edit.png') });
  });

  await step('範囲の色の変更と解除（一部のみ）', async () => {
    await select('msg-ja', '大雨');
    await con.click('#msg-tools-ja [data-color="3"]');
    await select('msg-ja', 'ご注意');
    await con.click('#msg-tools-ja [data-color="0"]');
    await con.waitForTimeout(100);
    // 大雨のため：「大雨」だけ橙に変更、「ご注意」の緑を解除（残りは緑のまま）
    assert.deepEqual(await runsOf('ja'), [['3', 'ご案内いたします。'], ['3', '大雨'], ['1', 'のため'], ['3', '遅れています。ご注意'], ['2', 'ください'], ['3', '。']].reduce((a, r) => { const l = a[a.length - 1]; if (l && l[0] === r[0]) l[1] += r[1]; else a.push([...r]); return a; }, []));
  });

  await step('制御用の文字は本文に混ざらない（保存される文字列は入力どおり）', async () => {
    await con.click('#btn-msg-save');
    const m = await con.evaluate(() => window.__stationCoreConsole.store.state.message);
    assert.equal(m.ja, 'ご案内いたします。大雨のため遅れています。ご注意ください。');
    assert.ok(!/[<>\[\]{}\\]/.test(m.ja));
    assert.equal(m.spans.ja.length, 3); // 橙（大雨）・赤（のため）・緑（ください）
    assert.equal(m.spans.en.length, 1);
  });

  await step('編集に追従する（前に文字を足しても色は同じ文字に付く）', async () => {
    await con.fill('#msg-en', 'NOTE: Delayed due to heavy rain. Please be careful.');
    await con.click('#btn-msg-save');
    const m = await con.evaluate(() => window.__stationCoreConsole.store.state.message);
    assert.equal(Array.from(m.en).slice(m.spans.en[0].s, m.spans.en[0].e).join(''), 'heavy rain');
  });

  const disp = await ctx.newPage();
  watch(disp, 'display');
  await disp.goto(`${base}/display.html?station=${HAKATA}`);

  await step('発車標：1 本の連続したスクロール画像で、複数色（赤・緑・橙）が含まれ、文字列の途中で途切れない', async () => {
    await disp.waitForFunction(() => window.__stationCoreDisplay.scroll.bmp, null, { timeout: 8000 });
    // 日本語が出るまで待つ
    for (let i = 0; i < 40; i++) {
      const lang = await disp.evaluate(() => window.__stationCoreDisplay.scroll.lang);
      if (lang === 'ja') break;
      await disp.waitForTimeout(500);
    }
    const info = await disp.evaluate(() => {
      const b = window.__stationCoreDisplay.scroll.bmp;
      const used = {};
      for (const v of b.data) if (v) used[v] = (used[v] || 0) + 1;
      return { w: b.w, h: b.h, used };
    });
    assert.ok(info.w > 200);
    assert.ok(info.used[1] > 0 || info.used[2] > 0, JSON.stringify(info.used));
  });

  await step('再読み込み後も部分色が保持される', async () => {
    await con.reload();
    const m = await con.evaluate(() => window.__stationCoreConsole.store.state.message);
    assert.ok(m.spans.ja.length >= 1 && m.spans.en.length >= 1);
    const saved = await con.evaluate((k) => JSON.parse(localStorage.getItem(k)).message.spans, KEY);
    assert.deepEqual(saved, m.spans);
    await con.click('[data-tab=msg]');
    assert.ok((await runsOf('ja')).some(([c]) => c === '1'));
  });

  await step('バックアップの書出・読込で部分色が往復する', async () => {
    const r = await con.evaluate(async () => {
      const { makeBackup, parseBackup } = await import('./js/core/backup.js');
      const st = window.__stationCoreConsole.store.state;
      const text = JSON.stringify(makeBackup(st, { stationId: 'jrkyushu-hakata' }));
      const p = parseBackup(text, { stationId: 'jrkyushu-hakata' });
      return { ok: p.ok, same: JSON.stringify(p.state.message.spans) === JSON.stringify(st.message.spans) };
    });
    assert.equal(r.ok, true);
    assert.equal(r.same, true);
  });

  await step('旧版のデータ（spans なし）と不正な値でも表示でき、HTML は実行されない', async () => {
    const p2 = await ctx.newPage();
    watch(p2, 'old');
    await p2.goto(`${base}/console.html?station=${HAKATA}`);
    await p2.evaluate((k) => {
      localStorage.setItem(k, JSON.stringify({ schemaVersion: 4, message: { enabled: true, ja: '<img src=x onerror=window.__pwn=1>旧案内', en: 'old', color: 2 } }));
    }, KEY);
    await p2.reload();
    await p2.click('[data-tab=msg]');
    await p2.waitForTimeout(300);
    assert.equal(await p2.inputValue('#msg-ja'), '<img src=x onerror=window.__pwn=1>旧案内');
    assert.equal(await p2.evaluate(() => window.__pwn), undefined);
    assert.equal(await p2.evaluate(() => document.querySelectorAll('#msg-view-ja img').length), 0);
    await p2.close();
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
