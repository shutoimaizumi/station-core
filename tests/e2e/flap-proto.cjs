/**
 * 反転フラップ式表示器 試作（Phase 4-0）ブラウザテスト
 *   node tests/e2e/flap-proto.cjs
 * Canvas 2D・CSS 3D の両描画器で、表示・動作（途中の面・変更ユニットのみ回転）・型/方式の切替・音との同期・夜間輝度・
 * 画面サイズ変更を確認し、静止画と動作中のスクリーンショットを tests/e2e/output に保存する。時刻・列車はすべて架空。
 */
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const OUT = path.join(__dirname, 'output');
fs.mkdirSync(OUT, { recursive: true });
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
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 2, locale: 'ja-JP' });
  const errors = [];
  const open = async (qs) => {
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await p.goto(`${base}/flap-proto.html${qs}`);
    await p.waitForFunction(() => window.__flap && window.__flap.board);
    return p;
  };
  const settle = (p, ms = 40000) => p.waitForFunction(() => !window.__flap.board.busy, null, { timeout: ms });

  for (const renderer of ['canvas', 'css']) {
    const label = renderer === 'canvas' ? 'Canvas 2D' : 'CSS 3D';

    await step(`${label}：大型集合式が表示され、暫定仕様・架空ダイヤの注記が常に見える`, async () => {
      const p = await open(`?renderer=${renderer}&clean=1`);
      const info = await p.evaluate(() => ({ rows: window.__flap.board.rowsCount, units: window.__flap.board.units.length, text: window.__flap.board.text()[0] }));
      assert.equal(info.rows, 12);
      assert.ok(info.units > 100);
      assert.ok(info.text.dest.length > 0 && info.text.hh.length > 0);
      assert.match(await p.textContent('#note'), /暫定仕様・架空ダイヤ/);
      assert.equal(await p.isVisible('#note'), true);
      await p.screenshot({ path: path.join(OUT, `flap-${renderer}-large-still.png`) });
      await p.close();
    });

    await step(`${label}：ホーム設置型へ切替（行数・寸法が変わる）／文字単位・項目単位の切替`, async () => {
      const p = await open(`?renderer=${renderer}`);
      const before = await p.evaluate(() => window.__flap.board.units.length);
      await p.selectOption('#sel-profile', 'platform');
      const plat = await p.evaluate(() => ({ rows: window.__flap.board.rowsCount, units: window.__flap.board.units.length }));
      assert.equal(plat.rows, 3);
      assert.ok(plat.units < before);
      await p.screenshot({ path: path.join(OUT, `flap-${renderer}-platform-still.png`) });
      await p.selectOption('#sel-profile', 'large');
      const item = await p.evaluate(() => window.__flap.board.units.length);
      await p.selectOption('#sel-dest', 'char');
      await p.selectOption('#sel-name', 'char');
      const chr = await p.evaluate(() => window.__flap.board.units.length);
      assert.ok(chr > item);
      await p.screenshot({ path: path.join(OUT, `flap-${renderer}-char-still.png`) });
      await p.fill('#in-rows', '7');
      await p.dispatchEvent('#in-rows', 'change');
      assert.equal(await p.evaluate(() => window.__flap.board.rowsCount), 7);
      await p.close();
    });

    await step(`${label}：全行入れ替えで途中の面を経由して回り、全ユニットが目的の表示で止まる`, async () => {
      const p = await open(`?renderer=${renderer}&speed=0.5`);
      await p.evaluate(() => {
        // 全ユニットが経由した面を記録する（途中の面の確認）
        window.__seen = new Map(window.__flap.board.units.map((u) => [u, new Set([u.label])]));
        window.__iv = setInterval(() => window.__seen.forEach((set, u) => set.add(u.label)), 8);
      });
      const before = await p.evaluate(() => window.__flap.board.text().map((r) => `${r.dest}${r.hh}${r.mm}`).join('|'));
      await p.evaluate(() => window.__flap.actions.all());
      assert.equal(await p.evaluate(() => window.__flap.board.busy), true);
      await p.waitForTimeout(600);
      await p.screenshot({ path: path.join(OUT, `flap-${renderer}-moving.png`) });
      await settle(p);
      const after = await p.evaluate(() => {
        clearInterval(window.__iv);
        return { t: window.__flap.board.text().map((r) => `${r.dest}${r.hh}${r.mm}`).join('|'), most: Math.max(...[...window.__seen.values()].map((x) => x.size)) };
      });
      assert.notEqual(after.t, before);
      assert.ok(after.most >= 3, `途中の面を経由した最大の数: ${after.most}`);
      assert.equal(await p.evaluate(() => window.__flap.board.warnings.length), 0);
      await p.close();
    });

    await step(`${label}：1行だけ変更すると、変更のあったユニットだけが回る`, async () => {
      const p = await open(`?renderer=${renderer}&speed=0.25`);
      const r = await p.evaluate(() => {
        const res = window.__flap.actions.one();
        const moving = window.__flap.board.units.filter((u) => u.busy);
        return { changed: res.changed, rows: [...new Set(moving.map((u) => u.row))], moving: moving.length, units: window.__flap.board.units.length };
      });
      assert.ok(r.changed >= 1 && r.moving === r.changed);
      assert.equal(r.rows.length, 1);
      assert.ok(r.moving < r.units / 8);
      await p.close();
    });

    await step(`${label}：音と羽根の動作が一致する（倒れた枚数＝再生＋省略）。音は操作後のみ有効`, async () => {
      const p = await open(`?renderer=${renderer}&speed=2`);
      assert.equal(await p.evaluate(() => window.__flap.sound.enabled), false);
      await p.click('#btn-sound');
      assert.equal(await p.evaluate(() => window.__flap.sound.ctx && window.__flap.sound.ctx.state), 'running');
      const f0 = await p.evaluate(() => window.__flap.board.units.reduce((s, u) => s + u.flips, 0));
      await p.evaluate(() => window.__flap.actions.all());
      await settle(p);
      await p.waitForTimeout(300);
      const r = await p.evaluate(() => ({ f: window.__flap.board.units.reduce((s, u) => s + u.flips, 0), s: window.__flap.sound.stats() }));
      const landed = r.f - f0;
      assert.ok(landed > 100, String(landed));
      assert.equal(r.s.played + r.s.skipped, landed);
      assert.ok(r.s.played > 20);
      assert.equal(r.s.voices, 0);
      await p.close();
    });

    await step(`${label}：夜間輝度・速度・画面サイズの変更・操作部の非表示`, async () => {
      const p = await open(`?renderer=${renderer}`);
      await p.evaluate(() => {
        const el = document.getElementById('in-dim');
        el.value = '0.6';
        el.dispatchEvent(new Event('input'));
      });
      assert.equal(await p.evaluate(() => document.getElementById('dim').style.opacity), '0.6');
      await p.setViewportSize({ width: 900, height: 700 });
      await p.waitForTimeout(200);
      const w = await p.evaluate(() => document.querySelector('#stage > *').getBoundingClientRect().width);
      assert.ok(w <= 900);
      await p.keyboard.press('h');
      assert.equal(await p.isVisible('#bar'), false);
      await p.close();
    });
  }

  await step('保存データに触れない（LocalStorage を使わず、既存の駅データ・LCD・LED に影響しない）', async () => {
    const p = await open('?renderer=canvas&clean=1');
    assert.equal(await p.evaluate(() => localStorage.length), 0);
    await p.close();
  });

  await step('ページエラーなし', async () => {
    assert.deepEqual(errors, []);
  });

  await browser.close();
  if (server) server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
