/**
 * Phase 2 ブラウザテスト（Playwright / Chromium）
 *   node tests/e2e/phase2.cjs
 *
 * LCD発車標（board.html）・画面切替・言語切替・運行情報・操作卓連動・複数駅の基盤・音声設定の初期値を確認する。
 * 表示環境は iPad 横画面相当（1180×820, タッチ有効）。スクリーンショットは tests/e2e/output/ に保存する。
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

/** LCD の各文字列が欄（.lcd-cell）からはみ出していないか。はみ出した要素の説明を返す。 */
function clippedTexts(page) {
  return page.evaluate(() => {
    const out = [];
    for (const span of document.querySelectorAll('.screen.active .lcd-fit')) {
      if (!span.textContent) continue;
      const cell = span.closest('.lcd-cell');
      const a = span.getBoundingClientRect();
      const c = cell.getBoundingClientRect();
      const tol = 0.75;
      if (a.left < c.left - tol || a.right > c.right + tol || a.top < c.top - tol || a.bottom > c.bottom + tol) {
        out.push(`${span.textContent} [${a.left.toFixed(1)}-${a.right.toFixed(1)}] cell [${c.left.toFixed(1)}-${c.right.toFixed(1)}]`);
      }
    }
    return out;
  });
}

const rowTexts = (page, screen) =>
  page.evaluate((screen) => [...document.querySelectorAll(`.screen[data-screen="${screen}"] .lcd-row`)].map((r) => r.innerText.replace(/\s+/g, ' ').trim()), screen);

(async () => {
  const { startServer } = await import('../../tools/serve.mjs');
  // E2E_BASE を指定すると、その URL（例：公開サイト）に対して実行する
  const server = process.env.E2E_BASE ? null : await startServer(0);
  const base = process.env.E2E_BASE ? process.env.E2E_BASE.replace(/\/$/, '') : `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {});
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 1, locale: 'ja-JP' });
  const errors = [];
  const watch = (page, label) => {
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(`${label}: ${m.text()}`));
    page.on('dialog', (d) => d.accept());
  };

  await step('旧保存データ（v1）を博多駅の保存先へ引き継ぎ、旧データを残す', async () => {
    const p = await ctx.newPage();
    watch(p, 'legacy');
    await p.goto(`${base}/index.html`);
    await p.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('stationcore:v1:state', JSON.stringify({ schemaVersion: 1, revision: 3, trains: [], message: { ja: '旧データ' } }));
    });
    await p.reload();
    const r = await p.evaluate((KEY) => ({ legacy: localStorage.getItem('stationcore:v1:state'), hakata: JSON.parse(localStorage.getItem(KEY)) }), KEY);
    assert.ok(r.legacy);
    assert.equal(r.hakata.message.ja, '旧データ');
    await p.evaluate(() => localStorage.clear());
    await p.close();
  });

  const menu = await ctx.newPage();
  watch(menu, 'menu');

  await step('メニュー：駅の選択（博多・JR九州直方が利用可能、平成筑豊の直方は準備中）', async () => {
    await menu.goto(`${base}/index.html`);
    const items = await menu.$$eval('.station-item', (bs) => bs.map((b) => ({ id: b.dataset.station, disabled: b.disabled, text: b.innerText })));
    assert.equal(items.length, 3);
    assert.deepEqual(items.filter((i) => !i.disabled).map((i) => i.id), [HAKATA, 'jrkyushu-nogata']);
    assert.equal(items.filter((i) => i.disabled).length, 1);
    assert.ok(items.filter((i) => i.disabled).every((i) => /準備中/.test(i.text)));
    assert.match(await menu.getAttribute('a.launch-demo', 'href'), /board\.html\?demo=1&station=jrkyushu-hakata/);
    await menu.screenshot({ path: path.join(OUT, 'p2-menu.png') });
  });

  const board = await ctx.newPage();
  watch(board, 'board');

  await step('初回アクセス：「試験用ダイヤで表示」から発車標に列車が表示される', async () => {
    await menu.click('a.launch-demo');
    await menu.waitForURL(/board\.html/);
    await menu.waitForFunction(() => window.__stationCoreBoard && window.__stationCoreBoard.store.state.trains.length > 100);
    assert.equal(await menu.evaluate(() => document.body.dataset.station), HAKATA);
    assert.ok(await menu.evaluate((KEY) => !!localStorage.getItem(KEY), KEY));
    await menu.close();
  });

  const con = await ctx.newPage();
  watch(con, 'console');
  await con.goto(`${base}/console.html`);
  await con.waitForFunction(() => window.__stationCoreConsole);

  await step('模擬時刻 09:00 に設定し、画面Bを表示（鹿児島本線下り5列車＋長崎本線2列車）', async () => {
    await con.click('[data-tab=dia]');
    await con.click('#mode-seg [data-mode=sim]');
    await con.fill('#sim-time', '09:00');
    await con.click('#btn-sim-set');
    await con.click('#btn-sim-pause');
    await board.goto(`${base}/board.html?screen=B`);
    await board.waitForFunction(() => document.body.dataset.screen === 'B' && window.__stationCoreBoard.store.state.clock.paused);
    await board.waitForTimeout(400);
    const rows = await rowTexts(board, 'B');
    assert.equal(rows.length, 7);
    assert.ok(rows.every((r) => r.length > 0), rows.join(' / '));
    assert.ok(rows.every((r) => /のりば/.test(r)));
    const heads = await board.$$eval('.screen[data-screen="B"] .lcd-heading', (h) => h.map((x) => x.innerText));
    assert.match(heads[0], /鹿児島本線下り/);
    assert.match(heads[1], /長崎本線/);
    await board.screenshot({ path: path.join(OUT, 'p2-board-B-ja.png') });
  });

  await step('文字切れなし：画面A・B（日本語・英語）', async () => {
    for (const lang of ['ja', 'en']) {
      await con.click('[data-tab=view]');
      await con.click(`#lang-seg [data-lang=${lang}]`);
      for (const sc of ['A', 'B']) {
        await board.goto(`${base}/board.html?screen=${sc}`);
        await board.waitForFunction((lang) => document.body.dataset.lang === lang, lang);
        await board.waitForTimeout(400);
        const bad = await clippedTexts(board);
        assert.deepEqual(bad, [], `${sc}/${lang}`);
        await board.screenshot({ path: path.join(OUT, `p2-board-${sc}-${lang}.png`) });
      }
    }
    await con.click('#lang-seg [data-lang=ja]');
  });

  await step('言語：日英自動切替（画面切替とは独立）', async () => {
    await con.click('#lang-seg [data-lang=auto]');
    await board.goto(`${base}/board.html?screen=B`);
    const seen = new Set();
    for (let i = 0; i < 24; i++) {
      seen.add(await board.evaluate(() => document.body.dataset.lang));
      if (seen.size === 2) break;
      await board.waitForTimeout(500);
    }
    assert.deepEqual([...seen].sort(), ['en', 'ja']);
    assert.equal(await board.evaluate(() => document.body.dataset.screen), 'B');
    await con.click('#lang-seg [data-lang=ja]');
  });

  await step('自動切替：平常時 A→B、強制表示で A→B→C、固定モード', async () => {
    await board.goto(`${base}/board.html`);
    await board.waitForFunction(() => document.body.dataset.sequence === 'AB');
    await con.check('#board-force-info');
    await board.waitForFunction(() => document.body.dataset.sequence === 'ABC');
    await con.uncheck('#board-force-info');
    await board.waitForFunction(() => document.body.dataset.sequence === 'AB');
    await con.click('#board-mode-seg [data-mode=C]');
    await board.waitForFunction(() => document.body.dataset.screen === 'C');
    await board.waitForTimeout(1200);
    await board.screenshot({ path: path.join(OUT, 'p2-board-C-ja.png') });
    await con.click('#board-mode-seg [data-mode=auto]');
    await board.waitForFunction(() => document.body.dataset.sequence === 'AB');
  });

  await step('自動切替：間隔10秒で画面が切り替わり、時刻・列車状態は保持される', async () => {
    await con.fill('#board-interval', '10');
    await con.click('#btn-interval-save');
    await board.waitForFunction(() => window.__stationCoreBoard.store.state.board.intervalSec === 10);
    const first = await board.evaluate(() => document.body.dataset.screen);
    const rev = await board.evaluate(() => window.__stationCoreBoard.store.state.revision);
    await board.waitForFunction((f) => document.body.dataset.screen !== f, first, { timeout: 12000 });
    assert.equal(await board.evaluate(() => window.__stationCoreBoard.store.state.revision), rev);
    await con.fill('#board-interval', '30');
    await con.click('#btn-interval-save');
  });

  await step('操作卓連動：遅延・運休・のりば変更・行先変更が画面Bに反映', async () => {
    await board.goto(`${base}/board.html?screen=B`);
    await board.waitForTimeout(400);
    const firstId = await board.evaluate(() => document.querySelector('.screen[data-screen="B"] .lcd-row').dataset.trainId);
    const mutate = (fn) => con.evaluate(([id, src]) => window.__stationCoreConsole.store.update((s) => { const t = s.trains.find((x) => x.id === id); new Function('t', src)(t); }), [firstId, fn]);
    const rowText = () => board.evaluate((id) => document.querySelector(`.screen[data-screen="B"] .lcd-row[data-train-id="${id}"]`)?.innerText || '', firstId);

    await mutate('t.delay = 7;');
    await board.waitForFunction((id) => /約7分遅れ/.test(document.querySelector(`.lcd-row[data-train-id="${id}"]`)?.innerText || ''), firstId);
    await mutate('t.delay = 0; t.originalPlatform = t.platform; t.platform = "7";');
    await board.waitForFunction((id) => /のりば変更/.test(document.querySelector(`.lcd-row[data-train-id="${id}"]`)?.innerText || ''), firstId);
    assert.match(await rowText(), /7\s*のりば/);
    await mutate('t.platform = t.originalPlatform; t.originalPlatform = null; t.originalDest = { ...t.dest }; t.dest = { ja: "鳥栖", en: "Tosu" };');
    await board.waitForFunction((id) => /行先変更/.test(document.querySelector(`.lcd-row[data-train-id="${id}"]`)?.innerText || ''), firstId);
    assert.match(await rowText(), /鳥栖/);
    await mutate('t.dest = t.originalDest; t.originalDest = null; t.cancelled = true;');
    await board.waitForFunction((id) => /運休/.test(document.querySelector(`.lcd-row[data-train-id="${id}"]`)?.innerText || ''), firstId);
    assert.deepEqual(await clippedTexts(board), []);
    await board.screenshot({ path: path.join(OUT, 'p2-board-B-abnormal.png') });
    await mutate('t.cancelled = false;');
  });

  await step('模擬輸送障害：見出しに運転見合わせ、巡回に画面C、操作卓に障害表示', async () => {
    await con.click('[data-tab=opinfo]');
    await con.click('#btn-sim-disrupt');
    await board.waitForFunction(() => /運転見合わせ/.test(document.querySelector('.screen[data-screen="B"] .lcd-heading').innerText));
    assert.equal(await con.isVisible('#tab-flag-op'), true);
    const b2 = await ctx.newPage();
    watch(b2, 'board2');
    await b2.goto(`${base}/board.html`);
    await b2.waitForFunction(() => document.body.dataset.sequence === 'ABC');
    await b2.close();
    assert.deepEqual(await clippedTexts(board), []);
    await board.screenshot({ path: path.join(OUT, 'p2-board-B-disrupted.png') });
    await con.click('#btn-sim-clear');
    await board.waitForFunction(() => !/運転見合わせ/.test(document.querySelector('.screen[data-screen="B"] .lcd-heading').innerText));
  });

  await step('発車後の繰り上がり：先頭列車の発車時刻を過ぎると次の列車が先頭になる', async () => {
    const ids = await board.evaluate(() => [...document.querySelectorAll('.screen[data-screen="B"] .lcd-row')].slice(0, 2).map((r) => r.dataset.trainId));
    const dep = await con.evaluate((id) => window.__stationCoreConsole.store.state.trains.find((t) => t.id === id).dep, ids[0]);
    const [h, m] = dep.split(':').map(Number);
    const next = `${String(h + Math.floor((m + 1) / 60)).padStart(2, '0')}:${String((m + 1) % 60).padStart(2, '0')}`;
    await con.click('[data-tab=dia]');
    await con.fill('#sim-time', next);
    await con.click('#btn-sim-set');
    await board.waitForFunction((id) => document.querySelector('.screen[data-screen="B"] .lcd-row').dataset.trainId === id, ids[1], { timeout: 5000 });
  });

  await step('日付変更：営業日区切り（04:00）をまたいでも表示が続く', async () => {
    await con.fill('#sim-time', '03:59:50');
    await con.click('#btn-sim-set');
    await con.click('#btn-sim-pause'); // 再開
    await board.waitForTimeout(12000);
    const t = await con.textContent('#clock-time');
    assert.match(t, /^04:00:0\d$/);
    const rows = await rowTexts(board, 'B');
    assert.ok(rows[0].length > 0, '04:00 以降の先頭行が空');
    await con.click('#btn-sim-pause');
  });

  await step('操作卓：iPad 横画面（1180×820）で個別操作のボタンが画面内に収まる', async () => {
    await con.click('[data-tab=ops]');
    await con.click('#train-tbody tr');
    const out = await con.evaluate(() => {
      const H = window.innerHeight;
      return [...document.querySelectorAll('#op-panel button')].filter((b) => b.offsetParent).filter((b) => b.getBoundingClientRect().bottom > H + 0.5).map((b) => b.textContent);
    });
    assert.deepEqual(out, []);
    // 他のタブ表示中（プレビューが非表示）に表示内容が変わっても、戻ったときに文字切れがない
    await con.click('[data-tab=view]');
    await con.click('#lang-seg [data-lang=en]');
    await con.waitForTimeout(600);
    await con.click('#lang-seg [data-lang=ja]');
    await con.waitForTimeout(600);
    await con.click('[data-tab=ops]');
    await con.waitForTimeout(800);
    const frame = con.frames().find((f) => /board\.html/.test(f.url()) && !/screen=/.test(f.url()));
    assert.deepEqual(await clippedTexts(frame), []);
    await con.screenshot({ path: path.join(OUT, 'p2-console-ops.png') });
  });

  await step('操作卓：低い画面（1024×600）ではページ全体のスクロールで全ボタンに届く', async () => {
    await con.setViewportSize({ width: 1024, height: 600 });
    const r = await con.evaluate(() => ({ docH: document.documentElement.scrollHeight, H: window.innerHeight, last: [...document.querySelectorAll('#op-panel button')].pop().getBoundingClientRect().bottom + window.scrollY }));
    assert.ok(r.last <= r.docH + 1, JSON.stringify(r));
    await con.setViewportSize({ width: 1180, height: 820 });
  });

  await step('音声：初期設定はすべて OFF（操作卓の音響タブに表示）', async () => {
    // Phase 3：音響の設定は F9「音響」タブへ移動した
    await con.click('[data-tab=audio]');
    assert.match(await con.textContent('#au-state'), /音響全体OFF（消音）/);
    for (const id of ['announcement', 'melody', 'flapSound']) {
      assert.equal(await con.getAttribute(`#au-channels [data-ch=${id}] .seg button[data-v=off]`, 'aria-pressed'), 'true');
    }
    assert.equal(await con.getAttribute('#au-mode button[data-v=off]', 'aria-pressed'), 'true');
  });

  await step('複数駅：準備中の駅を指定すると案内のみ表示し、博多駅のデータは変わらない', async () => {
    const before = await con.evaluate((KEY) => localStorage.getItem(KEY), KEY);
    const p = await ctx.newPage();
    watch(p, 'nogata');
    await p.goto(`${base}/board.html?station=heichiku-nogata`);
    await p.waitForSelector('.station-unavailable');
    assert.match(await p.textContent('.station-unavailable'), /平成筑豊鉄道 直方駅は準備中/);
    assert.equal(await p.$('#stage'), null);
    await p.goto(`${base}/console.html?station=heichiku-nogata`);
    assert.match(await p.textContent('.station-unavailable'), /平成筑豊鉄道 直方駅は準備中/);
    await p.goto(`${base}/board.html?station=unknown-x`);
    assert.match(await p.textContent('.station-unavailable'), /登録されていません/);
    await p.goto(`${base}/board.html?station=${HAKATA}&edition=1978-10`);
    assert.match(await p.textContent('.station-unavailable'), /年代「1978-10」は登録されていません/);
    await p.goto(`${base}/board.html?station=${HAKATA}&edition=current`);
    await p.waitForFunction(() => document.body.dataset.station === 'jrkyushu-hakata');
    await p.close();
    assert.equal(await con.evaluate((KEY) => localStorage.getItem(KEY), KEY), before);
    const keys = await con.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('stationcore:v2:station:')));
    assert.deepEqual(keys, [KEY]);
  });

  await step('複数駅：操作卓のリンク・プレビューに駅指定が引き継がれる', async () => {
    await con.goto(`${base}/console.html?station=${HAKATA}`);
    const hrefs = await con.$$eval('.sysbar a.sys-link', (as) => as.map((a) => a.getAttribute('href')));
    assert.ok(hrefs.every((h) => h.includes(`station=${HAKATA}`)), hrefs.join(','));
    assert.match(await con.getAttribute('#preview', 'src'), /station=jrkyushu-hakata/);
    const opts = await con.$$eval('#station-select option', (os) => os.map((o) => ({ v: o.value, d: o.disabled })));
    assert.equal(opts.length, 3);
    assert.deepEqual(opts.filter((o) => !o.d).map((o) => o.v), [HAKATA, 'jrkyushu-nogata']);
  });

  await step('タブレット表示：盤面が画面内に収まり縦横比を保つ（1180×820／1024×768）', async () => {
    for (const [w, h] of [[1180, 820], [1024, 768]]) {
      await board.setViewportSize({ width: w, height: h });
      await board.goto(`${base}/board.html?screen=B`);
      await board.waitForTimeout(300);
      const r = await board.evaluate(() => ({ ...document.getElementById('stage').getBoundingClientRect().toJSON(), vw: innerWidth, vh: innerHeight }));
      assert.ok(r.left >= -0.5 && r.top >= -0.5 && r.right <= r.vw + 0.5 && r.bottom <= r.vh + 0.5, JSON.stringify(r));
      assert.ok(Math.abs(r.width / r.height - 16 / 9) < 0.01);
      assert.deepEqual(await clippedTexts(board), []);
    }
    await board.setViewportSize({ width: 1180, height: 820 });
  });

  await step('スマートフォン縦画面（390×844）：操作卓・メニューが横にはみ出さない', async () => {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 1 });
    const q = await c.newPage();
    watch(q, 'phone');
    await q.goto(`${base}/console.html`);
    await q.click('#btn-empty-demo');
    await q.waitForFunction(() => window.__stationCoreConsole.store.state.trains.length > 100);
    // 実行時刻によっては全列車が発車済みになるため、発車済みも一覧に出す
    if (await q.isChecked('#chk-hide-departed')) await q.uncheck('#chk-hide-departed');
    await q.click('#train-tbody tr');
    for (const u of ['console.html', 'index.html']) {
      await q.goto(`${base}/${u}`);
      await q.waitForTimeout(500);
      const r = await q.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: innerWidth }));
      assert.ok(r.sw <= r.w + 1, `${u} ${JSON.stringify(r)}`);
    }
    await c.close();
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
