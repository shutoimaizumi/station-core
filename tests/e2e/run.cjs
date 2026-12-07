/**
 * ブラウザテスト（Playwright / Chromium）
 *   node tests/e2e/run.cjs
 *
 * Playwright は依存パッケージとして同梱しない。実行環境に導入済みのものを使う
 * （npm i -D playwright などで導入してもよい）。
 * 主要な表示環境である iPad 横画面相当（1180×820, タッチ有効）で操作卓と表示画面を
 * 同一ブラウザ内の別ページとして開き、操作卓の操作が表示画面に反映されることを確認する。
 * スクリーンショットは tests/e2e/output/ に保存する。
 */
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const OUT = path.join(__dirname, 'output');
fs.mkdirSync(OUT, { recursive: true });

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

(async () => {
  const { startServer } = await import('../../tools/serve.mjs');
  // E2E_BASE を指定すると、その URL（例：公開サイト）に対して実行する
  const server = process.env.E2E_BASE ? null : await startServer(0);
  const base = process.env.E2E_BASE ? process.env.E2E_BASE.replace(/\/$/, '') : `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {});
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 2, locale: 'ja-JP' });
  const errors = [];
  const watch = (page, label) => {
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(`${label}: ${m.text()}`));
    page.on('dialog', (d) => d.accept());
  };

  const con = await ctx.newPage();
  watch(con, 'console');
  await con.goto(`${base}/console.html`);
  // 初回アクセスは試験用ダイヤを自動登録するため、ここでは「列車なしの案内」を確認する目的で自動登録を止めておく（自動登録は trial-run.cjs で確認）
  await con.evaluate(() => { localStorage.clear(); localStorage.setItem('stationcore:v2:station:jrkyushu-hakata:no-auto-demo', '1'); });
  await con.reload();

  const disp = await ctx.newPage();
  watch(disp, 'display');
  await disp.goto(`${base}/display.html`);

  const dState = () => disp.evaluate(() => window.__stationCoreDisplay.store.state);
  const waitDisp = (fn, arg) => disp.waitForFunction(fn, arg, { timeout: 4000 });

  /** 表示画面の n 行目の指定欄に点灯ドットがあるか（キャンバスの画素から判定） */
  const litInField = (row, x0, x1) =>
    disp.evaluate(
      ({ row, x0, x1 }) => {
        const panel = window.__stationCoreDisplay.rowPanels()[row];
        const c = panel.canvas;
        const p = panel.pitch;
        const d = c.getContext('2d').getImageData(x0 * p, 0, (x1 - x0) * p, c.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] > 300) n++;
        return n;
      },
      { row, x0, x1 },
    );

  console.log('E2E: STATION CORE');

  await step('起動画面（index）にリンクがある', async () => {
    const p = await ctx.newPage();
    watch(p, 'index');
    await p.goto(`${base}/`);
    assert.equal(await p.locator('a[href^="display.html"]').count(), 1);
    assert.equal(await p.locator('a[href^="console.html"]').count(), 1);
    await p.screenshot({ path: path.join(OUT, '00-index.png') });
    await p.close();
  });

  await step('初期状態：列車なしの案内を表示', async () => {
    await disp.waitForTimeout(500);
    assert.ok((await litInField(0, 0, 480)) > 0);
    assert.ok((await litInField(1, 0, 480)) === 0);
  });

  await step('サンプルダイヤ（架空）を登録し、模擬時刻 08:00 に設定', async () => {
    await con.click('[data-tab=dia]');
    await con.click('#btn-sample-replace');
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.trains.length > 100);
    await con.click('#mode-seg [data-mode=sim]');
    await con.fill('#sim-time', '08:00');
    await con.click('#btn-sim-set');
    assert.match(await con.textContent('#clock-time'), /^08:00:0\d$/);
    assert.match(await con.textContent('#clock-mode'), /模擬/);
    await waitDisp(() => window.__stationCoreDisplay.store.state.clock.mode === 'sim');
    await con.screenshot({ path: path.join(OUT, '01-console-dia.png') });
  });

  await step('発車時刻順の整列と発車済み除外（一覧・表示）', async () => {
    await con.click('[data-tab=ops]');
    const times = await con.$$eval('#train-tbody tr .c-time', (els) => els.slice(0, 5).map((e) => e.textContent));
    assert.deepEqual(times, [...times].sort());
    assert.ok(times[0] >= '08:00', `先頭が発車済み: ${times[0]}`);
    const s = await dState();
    assert.ok(s.trains.length > 100);
  });

  await step('状態切替（接近）が表示画面に即時反映される', async () => {
    await con.click('#train-tbody tr:nth-child(1)');
    await con.click('#status-seg [data-status=approach]');
    const id = await con.evaluate(() => window.__stationCoreConsole.store.state.trains.find((t) => t.status === 'approach').id);
    await waitDisp((id) => window.__stationCoreDisplay.store.state.trains.find((t) => t.id === id).status === 'approach', id);
    for (const st of ['arriving', 'stopped']) {
      await con.click(`#status-seg [data-status=${st}]`);
      await waitDisp(([id, st]) => window.__stationCoreDisplay.store.state.trains.find((t) => t.id === id).status === st, [id, st]);
    }
    await disp.waitForTimeout(300);
    assert.ok((await litInField(0, 392, 480)) > 0, '備考欄（停車中）が点灯していない');
  });

  await step('遅延時分・番線変更・運休', async () => {
    await con.click('#train-tbody tr:nth-child(2)');
    await con.click('[data-delay="5"]');
    await con.click('[data-delay="5"]');
    await con.click('[data-delay="-1"]');
    assert.equal(await con.textContent('#delay-out'), '9分');
    const before = await con.evaluate(() => {
      const st = window.__stationCoreConsole.store.state;
      return st.trains.find((t) => t.delay === 9);
    });
    const newPlat = before.platform === '8' ? '7' : '8';
    await con.click(`#plat-ctl [data-plat="${newPlat}"]`);
    await waitDisp(
      ([id, p]) => {
        const t = window.__stationCoreDisplay.store.state.trains.find((x) => x.id === id);
        return t.platform === p && t.originalPlatform && t.delay === 9;
      },
      [before.id, newPlat],
    );
    await con.click('#btn-plat-restore');
    await waitDisp((id) => !window.__stationCoreDisplay.store.state.trains.find((x) => x.id === id).originalPlatform, before.id);
    await con.click(`#plat-ctl [data-plat="${newPlat}"]`);

    await con.click('#train-tbody tr:nth-child(3)');
    await con.click('#btn-cancel-toggle');
    await waitDisp(() => window.__stationCoreDisplay.store.state.trains.some((t) => t.cancelled));
    assert.equal(await con.textContent('#btn-cancel-toggle'), '運休解除');
    await disp.waitForTimeout(600);
    await disp.screenshot({ path: path.join(OUT, '02-display-ops.png') });
    await con.screenshot({ path: path.join(OUT, '03-console-ops.png') });
  });

  await step('新規登録：入力検証と登録・表示反映', async () => {
    await con.click('#btn-new');
    await con.click('#btn-edit-save');
    const errs = await con.$$eval('#edit-errors li', (els) => els.map((e) => e.textContent));
    assert.ok(errs.some((e) => e.includes('発車時刻')));
    assert.ok(errs.some((e) => e.includes('行先')));
    await con.fill('#f-dep', '801');
    await con.fill('#f-name', 'かいおう');
    await con.dispatchEvent('#f-name', 'change');
    await con.fill('#f-number', '3');
    await con.fill('#f-no', 'T999M');
    await con.fill('#f-dest', '直方');
    await con.dispatchEvent('#f-dest', 'change');
    await con.fill('#f-platform', '1');
    assert.equal(await con.inputValue('#f-type'), 'ltd_exp', '愛称から種別を補完');
    assert.equal(await con.inputValue('#f-dest-en'), 'Nogata', '行先の英語表記を補完');
    await con.screenshot({ path: path.join(OUT, '04-console-edit.png') });
    await con.click('#btn-edit-save');
    await waitDisp(() => window.__stationCoreDisplay.store.state.trains.some((t) => t.trainNo === 'T999M' && t.dep === '08:01'));
    const s = await dState();
    const t = s.trains.find((x) => x.trainNo === 'T999M');
    assert.equal(t.name.en, 'Kaiou');
    assert.equal(t.number, 3);
    assert.equal(await con.textContent('#sel-no'), 'T999M');
  });

  await step('編集・削除', async () => {
    await con.click('#btn-edit');
    await con.fill('#f-dep', '08:02');
    await con.click('#btn-edit-save');
    await waitDisp(() => window.__stationCoreDisplay.store.state.trains.find((t) => t.trainNo === 'T999M').dep === '08:02');
    await con.click('#btn-delete');
    await waitDisp(() => !window.__stationCoreDisplay.store.state.trains.some((t) => t.trainNo === 'T999M'));
  });

  await step('発車操作後、保持時間経過で表示から除外', async () => {
    await con.click('[data-tab=cfg]');
    await con.fill('#cfg-hold', '1');
    await con.click('#btn-cfg-save');
    await con.click('[data-tab=ops]');
    const firstId = await con.getAttribute('#train-tbody tr:nth-child(1)', 'data-id');
    await con.click('#train-tbody tr:nth-child(1)');
    await con.click('#status-seg [data-status=departed]');
    await disp.waitForTimeout(1600);
    const shown = await disp.evaluate((id) => {
      const d = window.__stationCoreDisplay;
      return d.store.state.trains.find((t) => t.id === id).status;
    }, firstId);
    assert.equal(shown, 'departed');
    await con.waitForFunction((id) => !document.querySelector(`#train-tbody tr[data-id="${id}"]`), firstId, { timeout: 7000 });
  });

  await step('案内文の変更', async () => {
    await con.click('[data-tab=msg]');
    await con.fill('#msg-ja', 'テスト案内です。');
    await con.fill('#msg-en', 'Test message.');
    await con.click('#btn-msg-save');
    await waitDisp(() => window.__stationCoreDisplay.store.state.message.ja === 'テスト案内です。');
  });

  await step('JSON 出力 → 全削除 → 入力で復元', async () => {
    await con.click('[data-tab=dia]');
    const n = await con.evaluate(() => window.__stationCoreConsole.store.state.trains.length);
    await con.click('#btn-export-text');
    const text = await con.inputValue('#json-area');
    assert.equal(JSON.parse(text).trains.length, n);
    await con.click('#btn-clear-all');
    await waitDisp(() => window.__stationCoreDisplay.store.state.trains.length === 0);
    await con.click('#btn-import-text');
    await waitDisp((n) => window.__stationCoreDisplay.store.state.trains.length === n, n);
    // 不正 JSON
    await con.fill('#json-area', '{ broken');
    await con.click('#btn-import-text');
    assert.match(await con.textContent('#dia-log'), /構文エラー/);
    // ファイル出力（ダウンロード）
    const [dl] = await Promise.all([con.waitForEvent('download'), con.click('#btn-export')]);
    assert.match(dl.suggestedFilename(), /^station-core-timetable-.*\.json$/);
  });

  await step('模擬時刻：倍速・一時停止・時刻送り・実時間復帰', async () => {
    await con.selectOption('#sim-rate', '60');
    // ×60 なら約1秒で1分進む（負荷で描画が遅れても判定できるよう、最大5秒待つ）
    await con.waitForFunction(() => document.getElementById('clock-time').textContent >= '08:01', null, { timeout: 5000 }).catch(() => {});
    const t1 = await con.textContent('#clock-time');
    assert.ok(t1 >= '08:01', `倍速で進んでいない: ${t1}`);
    await con.click('#btn-sim-pause');
    const p1 = await con.textContent('#clock-time');
    await con.waitForTimeout(700);
    assert.equal(await con.textContent('#clock-time'), p1);
    await con.click('[data-skip="600"]');
    await con.waitForTimeout(300);
    assert.notEqual(await con.textContent('#clock-time'), p1);
    await con.click('#mode-seg [data-mode=real]');
    await waitDisp(() => window.__stationCoreDisplay.store.state.clock.mode === 'real');
    assert.equal(await con.textContent('#clock-mode'), '現在時刻連動');
  });

  await step('表示行数の変更が表示画面に反映される', async () => {
    await con.click('[data-tab=cfg]');
    await con.fill('#cfg-rows', '7');
    await con.click('#btn-cfg-save');
    await waitDisp(() => window.__stationCoreDisplay.rowPanels().length === 7);
  });

  await step('表示画面：タップでメニュー、全画面ボタン', async () => {
    await disp.click('#board');
    assert.equal(await disp.isVisible('#ctrl'), true);
    assert.equal(await disp.isVisible('#btn-fullscreen'), true);
    await disp.click('#btn-close-ctrl');
    assert.equal(await disp.isVisible('#ctrl'), false);
  });

  await step('スクロール案内が動作している', async () => {
    const o1 = await disp.evaluate(() => window.__stationCoreDisplay.scroll.lastOffset);
    await disp.waitForTimeout(500);
    const o2 = await disp.evaluate(() => window.__stationCoreDisplay.scroll.lastOffset);
    assert.notEqual(o1, o2);
  });

  await step('模擬時刻で表示画面スクリーンショット（日本語・英語）', async () => {
    await con.click('[data-tab=dia]');
    await con.click('#mode-seg [data-mode=sim]');
    await con.fill('#sim-time', '08:00');
    await con.click('#btn-sim-set');
    await con.selectOption('#sim-rate', '1');
    await con.click('[data-tab=cfg]');
    await con.fill('#cfg-rows', '6');
    await con.click('#btn-cfg-save');
    await disp.waitForTimeout(800);
    // 言語周期（日本語6秒・英語4秒）の各相で撮影
    const shotAt = async (lang, file) => {
      await disp.waitForFunction(
        (lang) => {
          const period = 10000;
          const ph = Date.now() % period;
          return lang === 'ja' ? ph > 500 && ph < 5000 : ph > 6500 && ph < 9500;
        },
        lang,
        { timeout: 12000, polling: 100 },
      );
      await disp.waitForTimeout(300);
      await disp.screenshot({ path: path.join(OUT, file) });
    };
    await shotAt('ja', '05-display-ja.png');
    await shotAt('en', '06-display-en.png');
  });

  await step('スマートフォン縦画面でも操作卓・表示が崩れない', async () => {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const p = await phone.newPage();
    watch(p, 'phone');
    await p.goto(`${base}/console.html`);
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, `横方向にはみ出し: ${overflow}px`);
    await p.screenshot({ path: path.join(OUT, '07-phone-console.png') });
    await p.goto(`${base}/display.html`);
    await p.waitForTimeout(500);
    const w = await p.evaluate(() => document.getElementById('board').getBoundingClientRect().width);
    assert.ok(w <= 390, `盤面が画面幅を超える: ${w}`);
    await phone.close();
  });

  await step('コンソールエラー・例外がない', async () => {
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
