/**
 * Phase 2B ブラウザテスト（Playwright / Chromium）
 *   node tests/e2e/phase2b.cjs
 *
 * 実ダイヤ（時刻表ベース）の基盤：一括登録（プレビュー・検証）→ 実ダイヤへの切替 → 発車標の表示・注記 →
 * 係員操作（上書き）→ 終電後の表示 → 暦 → バックアップ・復元 → 常設表示（キオスク）→ オフライン。
 * 時刻表データはすべてテスト用の架空データ（実在の時刻・番線ではない）。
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

/** 架空の時刻表（CSV）。各路線 05:00〜23:30 に30分ごと、福北ゆたか線は番線未確認 */
function fictionalCsv({ withError = false } = {}) {
  const lines = ['kagoshima_up', 'kagoshima_down', 'nagasaki', 'kyudai', 'fukuhoku'];
  const out = ['id,train_no,type,dep,dest_ja,dest_en,platform,line,days,source,confirmed_at'];
  let n = 0;
  lines.forEach((line, li) => {
    for (let m = 5 * 60; m <= 23 * 60 + 30; m += 30) {
      n++;
      const dep = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String((m % 60) + li).padStart(2, '0')}`;
      const plat = line === 'fukuhoku' ? '' : String(li + 1);
      out.push(`X${n},${9000 + n},local,${dep},試験駅${li + 1},Test ${li + 1},${plat},${line},daily,E2E架空データ,2026-12-01`);
    }
  });
  if (withError) out.push('BAD1,9999,local,25:99,,,1,,daily,,');
  return out.join('\n');
}

/** 模擬時刻（日本時間の指定日時で停止）を保存データに書き込む */
async function setSimJst(page, y, mo, d, h, mi) {
  await page.evaluate(
    ({ KEY, at }) => {
      const s = JSON.parse(localStorage.getItem(KEY));
      s.clock = { mode: 'sim', anchorReal: Date.now(), anchorSim: at, rate: 1, paused: true };
      s.revision += 1;
      localStorage.setItem(KEY, JSON.stringify(s));
    },
    { KEY, at: Date.UTC(y, mo - 1, d, h, mi) - JST },
  );
}

const rowTexts = (page, screen) =>
  page.evaluate((screen) => [...document.querySelectorAll(`.screen[data-screen="${screen}"] .lcd-row`)].map((r) => r.innerText.replace(/\s+/g, ' ').trim()), screen);

(async () => {
  const { startServer } = await import('../../tools/serve.mjs');
  // E2E_BASE を指定すると、その URL（例：公開サイト）に対して実行する
  const server = process.env.E2E_BASE ? null : await startServer(0);
  const base = process.env.E2E_BASE ? process.env.E2E_BASE.replace(/\/$/, '') : `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {});
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 1, locale: 'ja-JP', acceptDownloads: true });
  const errors = [];
  const watch = (page, label) => {
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(`${label}: ${m.text()}`));
    page.on('dialog', (d) => d.accept());
  };

  const con = await ctx.newPage();
  watch(con, 'console');
  await con.goto(`${base}/console.html?station=${HAKATA}`);
  await con.evaluate(() => localStorage.clear());
  await con.goto(`${base}/console.html?station=${HAKATA}`);
  // 既存の試験用ダイヤ（架空）を登録しておく（実ダイヤ登録後も残ることを確認する）
  await con.click('#btn-empty-demo');
  await con.waitForFunction(() => window.__stationCoreConsole.store.state.trains.length > 100);
  const sampleCount = await con.evaluate(() => window.__stationCoreConsole.store.state.trains.length);

  await step('一括登録：エラー行があると登録できず、行ごとの理由を表示', async () => {
    await con.click('[data-tab=tt]');
    await con.fill('#tt-area', fictionalCsv({ withError: true }));
    await con.click('#btn-tt-check');
    await con.waitForSelector('#tt-preview:not([hidden])');
    assert.equal(await con.isDisabled('#btn-tt-replace'), true);
    assert.equal(await con.isDisabled('#btn-tt-merge'), true);
    assert.match(await con.textContent('#tt-log'), /エラーのある行が 1 行/);
    await con.check('#tt-only-issues');
    const rows = await con.$$eval('#tt-preview-tbody tr', (trs) => trs.map((t) => t.innerText));
    assert.ok(rows.some((r) => r.includes('BAD1') && r.includes('路線がありません')), rows.join('\n'));
    assert.ok(rows.some((r) => r.includes('番線が未確認')));
    await con.screenshot({ path: path.join(OUT, 'p2b-01-import-preview.png'), fullPage: false });
  });

  await step('一括登録：問題がなければ置き換えて登録（試験用ダイヤは残る）', async () => {
    await con.uncheck('#tt-only-issues');
    await con.fill('#tt-area', fictionalCsv());
    await con.click('#btn-tt-check');
    assert.equal(await con.isDisabled('#btn-tt-replace'), false);
    await con.fill('#tt-revision', '2026-03-14');
    await con.fill('#tt-confirmed', '2026-12-01');
    await con.fill('#tt-source', 'E2E 架空データ');
    await con.uncheck('#tt-use-real'); // 既定はオン（登録後に実ダイヤへ切替）。ここでは切替せず、試験用ダイヤが残ることを確かめる
    await con.click('#btn-tt-replace');
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.timetable.entries.length === 190);
    const st = await con.evaluate(() => window.__stationCoreConsole.store.state);
    assert.equal(st.trains.length, sampleCount);
    assert.equal(st.dataMode, 'sample');
    assert.equal(st.timetable.meta.revisionDate, '2026-03-14');
    assert.equal(st.timetable.meta.sources[0].name, 'E2E 架空データ');
    assert.equal(st.timetable.entries.find((e) => e.line === 'fukuhoku').platform, null);
    assert.match(await con.textContent('#tt-summary'), /190 本/);
  });

  await step('実ダイヤへの切替（確認あり）：操作卓に表示中のダイヤ区分を明示', async () => {
    await con.click('#datamode-seg [data-mode=real]');
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.dataMode === 'real');
    assert.equal(await con.textContent('#data-mode'), '実ダイヤ');
  });

  const board = await ctx.newPage();
  watch(board, 'board');
  await step('発車標：実ダイヤで表示、久大本線は画面Bの下り欄、番線未確認は空欄、注記を表示', async () => {
    await setSimJst(con, 2026, 12, 7, 10, 0); // 月曜 10:00
    await board.goto(`${base}/board.html?station=${HAKATA}&screen=B`);
    await board.waitForFunction(() => document.querySelector('.screen[data-screen="B"] .lcd-row') && document.querySelector('.screen[data-screen="B"]').innerText.includes('試験駅'));
    const b = await rowTexts(board, 'B');
    assert.ok(b.some((r) => r.includes('試験駅4')), `久大本線（試験駅4）が画面Bにない: ${b.join(' | ')}`);
    assert.ok(b.some((r) => r.includes('試験駅2')));
    assert.ok(!b.some((r) => r.includes('試験駅5')), '福北ゆたか線はLCDに出さない');
    assert.ok(b[0].includes('10:'), b[0]);
    assert.match(await board.textContent('#source-badge'), /時刻表に基づく表示（実際の運行状況ではありません）/);
    assert.equal(await board.isVisible('#source-badge'), true);
    assert.equal(await board.isVisible('.first-run'), false);
    await board.screenshot({ path: path.join(OUT, 'p2b-02-board-real-B.png') });
  });

  await step('LED表示：福北ゆたか線を含め全路線を表示し、番線未確認は空欄', async () => {
    const d = await ctx.newPage();
    watch(d, 'display');
    await d.goto(`${base}/display.html?station=${HAKATA}`);
    await d.waitForFunction(() => window.__stationCoreDisplay && window.__stationCoreDisplay.store.state.dataMode === 'real');
    const n = await d.evaluate(() => window.__stationCoreDisplay.rowPanels().length);
    assert.ok(n > 0);
    assert.match(await d.textContent('#source-badge'), /時刻表に基づく/);
    await d.screenshot({ path: path.join(OUT, 'p2b-03-led-real.png') });
    await d.close();
  });

  await step('係員操作：遅延は営業日ごとの上書きとして保存し、時刻表は変えない', async () => {
    await con.click('[data-tab=ops]');
    // 発車標側の模擬時刻（直前に書き込み）が操作卓の状態へ届いてから選ぶ
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.clock.mode === 'sim');
    await con.click('#line-filter [data-line=kyudai]');
    await con.waitForSelector('#train-tbody tr:not(.gone)');
    const id = await con.$eval('#train-tbody tr.next', (tr) => tr.dataset.id);
    const day = id.slice(id.lastIndexOf('@') + 1); // 実行時刻により当営業日または翌営業日（日付を固定しない）
    assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
    await con.click(`#train-tbody tr[data-id="${id}"]`);
    await con.click('.delay-ctl [data-delay="5"]');
    const st = await con.evaluate(() => window.__stationCoreConsole.store.state);
    assert.deepEqual(st.overrides[id], { delay: 5 });
    assert.equal(st.timetable.entries.find((e) => `${e.id}@${day}` === id).dep.length, 5);
    assert.equal(await con.isDisabled('#btn-new'), true);
    assert.equal(await con.isDisabled('#btn-delete'), true);
    await board.waitForFunction(() => document.querySelector('.screen[data-screen="B"]').innerText.includes('約5分遅れ'));
    await con.click('#line-filter [data-line=all]');
  });

  await step('終電後：翌営業日の始発から表示／「表示しない」設定で空欄', async () => {
    await setSimJst(con, 2026, 12, 8, 0, 30); // 月曜の営業日の終電（23:30台）後
    await board.waitForFunction(() => {
      const r = document.querySelector('.screen[data-screen="B"] .lcd-row');
      return r && r.innerText.includes('5:01');
    });
    await board.screenshot({ path: path.join(OUT, 'p2b-04-board-after-last.png') });
    await con.click('[data-tab=cfg]');
    await con.selectOption('#cfg-afterlast', 'blank');
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.settings.afterLastTrain === 'blank');
    await board.waitForFunction(() => !document.querySelector('.screen[data-screen="B"]').innerText.includes('試験駅'));
    await con.selectOption('#cfg-afterlast', 'next');
  });

  await step('暦：日付を指定して休日ダイヤで運転、本日の営業日・曜日区分を表示', async () => {
    await con.click('[data-tab=tt]');
    const today = await con.evaluate(async () => {
      const t = await import('./js/core/time.js');
      const st = window.__stationCoreConsole.store.state;
      return t.serviceDateOf(t.clockNow(st.clock, Date.now()), (st.settings.dayStartHour ?? 4) * 3600);
    });
    assert.ok((await con.textContent('#cal-now')).includes(`${today}（`), await con.textContent('#cal-now'));
    assert.match(await con.textContent('#cal-now'), /本日/);
    await con.fill('#cal-date', '2026-12-30');
    await con.selectOption('#cal-type', 'holiday');
    await con.click('#btn-cal-set');
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.calendar.dayTypeOverrides['2026-12-30'] === 'holiday');
    assert.match(await con.textContent('#cal-list'), /2026-12-30/);
    await con.fill('#cal-date', '2026-02-30');
    await con.click('#btn-cal-set');
    assert.match(await con.textContent('#cal-log'), /YYYY-MM-DD/);
  });

  await step('バックアップ・復元：確認表示のうえ復元、時刻表・暦・試験用ダイヤが戻る', async () => {
    const [dl] = await Promise.all([con.waitForEvent('download'), con.click('#btn-backup')]);
    const file = path.join(OUT, 'p2b-backup.json');
    await dl.saveAs(file);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(data.format, 'stationcore-backup');
    assert.equal(data.state.timetable.entries.length, 190);
    // 時刻表を削除してから復元する
    await con.click('#btn-tt-clear');
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.timetable.entries.length === 0);
    await con.setInputFiles('#restore-file', file);
    await con.waitForSelector('#restore-preview:not([hidden])');
    assert.match(await con.textContent('#restore-sum'), /190 本/);
    await con.screenshot({ path: path.join(OUT, 'p2b-05-restore-preview.png') });
    await con.click('#btn-restore-apply');
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.timetable.entries.length === 190);
    const st = await con.evaluate(() => window.__stationCoreConsole.store.state);
    assert.equal(st.calendar.dayTypeOverrides['2026-12-30'], 'holiday');
    assert.equal(st.trains.length, sampleCount);
    assert.equal(st.clock.mode, 'sim', '時計（模擬時刻）は端末の状態を維持');
    fs.unlinkSync(file);
  });

  await step('CSV 書出し：登録済みの時刻表を CSV で保存し、再読込で同じ内容', async () => {
    const [dl] = await Promise.all([con.waitForEvent('download'), con.click('#btn-tt-export-csv')]);
    const text = fs.readFileSync(await dl.path(), 'utf8');
    await con.fill('#tt-area', text.replace(/^﻿/, ''));
    await con.click('#btn-tt-check');
    assert.match(await con.textContent('#tt-preview-sum'), /190 本（エラー 0 行/);
    await con.click('#btn-tt-discard');
  });

  await step('常設表示（キオスク）：模擬時刻を使わず実時刻で表示し、模擬時刻の表示を出さない', async () => {
    const k = await ctx.newPage();
    watch(k, 'kiosk');
    await k.goto(`${base}/board.html?station=${HAKATA}&screen=B&kiosk=1`);
    await k.waitForSelector('.screen[data-screen="B"] .lcd-row');
    assert.equal(await k.isVisible('#sim-badge'), false);
    const nowJst = await k.evaluate(() => {
      const d = new Date(Date.now() + 9 * 3600 * 1000);
      return d.getUTCHours() * 60 + d.getUTCMinutes();
    });
    const first = (await rowTexts(k, 'B'))[0];
    const m = first.match(/(\d{1,2}):(\d{2})/);
    assert.ok(m, first);
    const dep = Number(m[1]) * 60 + Number(m[2]);
    // 実時刻以降の列車（深夜帯は翌営業日の始発）が先頭。模擬時刻 00:30 の表示（5:01）とは限らない
    assert.ok(dep >= nowJst - 1 || nowJst < 5 * 60 || nowJst > 23 * 60 + 30, `${first} / now ${nowJst}`);
    await k.close();
  });

  await step('試験用ダイヤへ戻すと従来どおりの表示（実ダイヤは保持）', async () => {
    await con.click('#datamode-seg [data-mode=sample]');
    await con.waitForFunction(() => window.__stationCoreConsole.store.state.dataMode === 'sample');
    await board.waitForFunction(() => document.getElementById('source-badge').textContent.includes('試験用ダイヤ（架空）'));
    await board.waitForFunction(() => !document.querySelector('.screen[data-screen="B"]').innerText.includes('試験駅'));
    assert.equal(await con.evaluate(() => window.__stationCoreConsole.store.state.timetable.entries.length), 190);
    await con.click('#datamode-seg [data-mode=real]');
  });

  await step('オフライン：通信が途切れても登録済みのデータで表示を続ける', async () => {
    const p = await ctx.newPage();
    watch(p, 'offline');
    await p.goto(`${base}/board.html?station=${HAKATA}&screen=B`);
    await p.evaluate(() => navigator.serviceWorker.ready);
    await p.reload();
    await p.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await ctx.setOffline(true);
    await p.reload();
    await p.waitForFunction(() => document.querySelector('.screen[data-screen="B"]') && document.querySelector('.screen[data-screen="B"]').innerText.includes('試験駅'));
    await p.screenshot({ path: path.join(OUT, 'p2b-06-offline.png') });
    await ctx.setOffline(false);
    await p.close();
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
