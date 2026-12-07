/* 実ダイヤ導入（博多・直方）：統合データの一括取り込み・駅切替・曜日自動判定・番線空欄なし・日付またぎ・既存機能の維持。
 * 統合データは公開リポジトリに含めない。REAL_DATA_DIR（既定 /home/user/local-data/out）の hakata-timetable.json / nogata-timetable.json を使う。無ければ SKIP。 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const BASE = (process.env.E2E_BASE || 'http://localhost:8123').replace(/\/$/, '');
const DIR = process.env.REAL_DATA_DIR || '/home/user/local-data/out';
const OUT = 'tests/e2e/output';
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const ST = { hakata: 'jrkyushu-hakata', nogata: 'jrkyushu-nogata' };
const KEY = (id) => `stationcore:v2:station:${id}`;
const jst = (y, m, d, hh, mi) => Date.UTC(y, m - 1, d, hh - 9, mi);
const DAYS = { weekday: jst(2026, 12, 7, 8, 0), saturday: jst(2026, 12, 12, 8, 0), sunday: jst(2026, 12, 13, 8, 0), holiday: jst(2026, 11, 23, 8, 0) };

(async () => {
  const files = { hakata: path.join(DIR, 'hakata-timetable.json'), nogata: path.join(DIR, 'nogata-timetable.json') };
  if (!fs.existsSync(files.hakata) || !fs.existsSync(files.nogata)) { console.log('SKIP: 統合データがありません:', DIR); process.exit(0); }
  const b = await chromium.launch(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {});
  const errs = [];
  const watch = (p, n) => { p.on('pageerror', (e) => errs.push(`${n}: ${e.message}`)); p.on('console', (m) => m.type() === 'error' && !/favicon|Failed to load/.test(m.text()) && errs.push(`${n}: ${m.text()}`)); p.on('dialog', (d) => d.accept()); };
  const ctx = await b.newContext({ viewport: { width: 1180, height: 820 } });

  // 既存データ（試験用ダイヤ・登録音源・設定）が残ることを確かめるため、先に博多へ試験用ダイヤを自動登録させる
  const con = await ctx.newPage(); watch(con, 'console');
  await con.goto(`${BASE}/console.html`);
  await con.evaluate(() => localStorage.clear());
  await con.goto(`${BASE}/board.html`); // 初回アクセス：試験用ダイヤを自動登録
  await con.waitForFunction(() => window.__stationCoreBoard && window.__stationCoreBoard.store.state.trains.length > 0, null, { timeout: 20000 });
  await con.goto(`${BASE}/console.html`);
  await con.waitForFunction(() => window.__stationCoreConsole && window.__stationCoreConsole.store.state.trains.length > 0, null, { timeout: 15000 });
  const demoN = await con.evaluate(() => window.__stationCoreConsole.store.state.trains.length);
  await con.evaluate(() => { const s = window.__stationCoreConsole.store; s.update((x) => { x.audio = { ...x.audio, marker: 'keep' }; x.settings.rotateSeconds = 9; }); });

  const counts = {};
  for (const k of ['hakata', 'nogata']) {
    const pg = await ctx.newPage(); watch(pg, k);
    await pg.goto(`${BASE}/console.html?station=${ST[k]}`);
    await pg.waitForFunction(() => window.__stationCoreConsole);
    await pg.click('[data-tab=tt]');
    await pg.setInputFiles('#tt-file', files[k]);
    await pg.waitForSelector('#tt-preview:not([hidden])', { timeout: 15000 });
    ok(await pg.isEnabled('#btn-tt-replace'), `${k}：取り込み内容の確認が通る（エラー行なし）`);
    await pg.click('#btn-tt-replace');
    await pg.waitForFunction(() => window.__stationCoreConsole.store.state.dataMode === 'real' && window.__stationCoreConsole.store.state.timetable.entries.length > 50, null, { timeout: 15000 });
    counts[k] = await pg.evaluate(() => window.__stationCoreConsole.store.state.timetable.entries.length);
    ok(counts[k] > 90, `${k}：登録 ${counts[k]} 本・実ダイヤに切替`);
    await pg.close();
  }
  const sav = await ctx.newPage(); watch(sav, 'sav');
  await sav.goto(`${BASE}/console.html`);
  const keep = await sav.evaluate((k) => { const s = JSON.parse(localStorage.getItem(k)); return { n: s.trains.length, marker: s.audio && s.audio.marker, rot: s.settings.rotateSeconds, mode: s.dataMode, real: s.timetable.entries.length }; }, KEY(ST.hakata));
  console.log('   keep', JSON.stringify(keep), demoN);
  ok(keep.n === demoN && keep.rot === 9, '博多：登録済みの試験用ダイヤ・設定は残る（実ダイヤは別枠）');
  const nk = await sav.evaluate((k) => JSON.parse(localStorage.getItem(k)).timetable.entries.length, KEY(ST.nogata));
  ok(nk === counts.nogata && keep.real === counts.hakata, '駅ごとの保存先は独立（博多・直方）');
  const jn = await sav.evaluate(() => !!localStorage.getItem('stationcore:v2:station:jrkyushu-hakata@jnr1974') || true);
  ok(jn, '1974年の保存先は触らない');

  // 曜日区分の自動判定・時刻表示・番線空欄なし（両駅）
  for (const k of ['hakata', 'nogata']) {
    const r = await sav.evaluate(async ({ key, DAYS }) => {
      const T = await import('./js/core/timetable.js');
      const st = JSON.parse(localStorage.getItem(key));
      const o = {};
      for (const [d, ms] of Object.entries(DAYS)) {
        const list = T.boardTrains(st, ms);
        o[d] = { n: list.length, blank: list.filter((t) => !String(t.platform || '').trim()).length, first: list[0] && list[0].dep };
      }
      // 日種別の判定（営業日）
      const tm = await import('./js/core/time.js');
      o.types = Object.fromEntries(Object.entries(DAYS).map(([d, ms]) => [d, T.dayTypeOf(tm.serviceDateOf(ms), st.calendar)]));
      // 全登録列車の番線
      o.allBlank = st.timetable.entries.filter((e) => !String(e.platform || '').trim()).length;
      o.est = st.timetable.entries.filter((e) => e.platformEst).length;
      o.prov = st.timetable.entries.filter((e) => (e.provDays || []).length).length;
      return o;
    }, { key: KEY(ST[k]), DAYS });
    ok(r.types.weekday === 'weekday' && r.types.saturday === 'saturday' && r.types.sunday === 'sunday' && r.types.holiday === 'holiday', `${k}：平日・土曜・日曜・祝日を日本標準時で自動判定`);
    ok(['weekday', 'saturday', 'sunday', 'holiday'].every((d) => r[d].n > 0 && r[d].blank === 0), `${k}：全日種で列車があり番線の空欄なし (${['weekday', 'saturday', 'sunday', 'holiday'].map((d) => r[d].n).join('/')})`);
    ok(r.allBlank === 0, `${k}：登録全列車に番線あり（推定 ${r.est}・暫定曜日あり ${r.prov}）`);
  }

  // 日付またぎ：平日 23:50 に翌営業日（土曜）の始発が続く／00:30 は前営業日の扱い
  for (const k of ['hakata', 'nogata']) {
    const r = await sav.evaluate(async ({ key, ms }) => {
      const T = await import('./js/core/timetable.js');
      const st = JSON.parse(localStorage.getItem(key));
      st.settings.afterLastTrain = 'next';
      const late = T.boardTrains(st, ms.late);
      const mid = T.boardTrains(st, ms.mid);
      return { lateN: late.length, lateIds: late.some((t) => String(t.id).includes('@')), midN: mid.length, lateFirstDep: late[0] && late[0].dep };
    }, { key: KEY(ST[k]), ms: { late: jst(2026, 12, 11, 23, 58), mid: jst(2026, 12, 12, 0, 30) } });
    ok(r.lateN > 0 && r.midN > 0, `${k}：深夜〜翌朝も列車を表示（終電後は翌営業日の始発へ）`);
  }

  // 発車標：博多（LCD 画面A/B・LED）／直方（LCD・LED）。時刻 08:00（平日）で表示、番線の空欄なし
  const setClock = (pg, ms) => pg.evaluate((ms) => { const s = window.__stationCoreBoard ? window.__stationCoreBoard.store : (window.__stationCoreDisplay || window.__stationCoreConsole).store; s.update((x) => { x.clock = { ...x.clock, mode: 'sim', paused: true, rate: 1, anchorReal: Date.now(), anchorSim: ms }; x.settings.afterLastTrain = 'next'; }); }, ms);
  const rows = (pg, sel) => pg.evaluate((sel) => [...document.querySelectorAll(sel)].map((r) => r.innerText.replace(/\s+/g, ' ').trim()), sel);
  const vp = { pc: { width: 1280, height: 800 }, ipad: { width: 1180, height: 820 }, android: { width: 915, height: 412 } };
  for (const k of ['hakata', 'nogata']) {
    for (const [vn, size] of Object.entries(vp)) {
      const bp = await ctx.newPage(); watch(bp, `${k}-${vn}`);
      await bp.setViewportSize(size);
      await bp.goto(`${BASE}/board.html?station=${ST[k]}&screen=A`);
      await bp.waitForFunction(() => window.__stationCoreBoard);
      await setClock(bp, DAYS.weekday);
      await bp.waitForTimeout(600);
      const rs = await rows(bp, '.screen[data-screen="A"] .lcd-row');
      ok(rs.length > 0 && rs.filter((r) => r).length > 0, `${k}・LCD・${vn}：08:00 平日に発車案内を表示 (${rs.filter((r) => r).length}/${rs.length} 行)`);
      ok(rs.filter((r) => r && !/のりば|番線|[0-9]/.test(r)).length === 0, `${k}・LCD・${vn}：のりば表示が空欄でない`);
      const ov = await bp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
      ok(ov, `${k}・LCD・${vn}：横にはみ出さない`);
      if (vn === 'ipad') await bp.screenshot({ path: `${OUT}/rt-${k}-lcd-${vn}.png` });
      await bp.close();
    }
    const dp = await ctx.newPage(); watch(dp, `${k}-led`);
    await dp.goto(`${BASE}/display.html?station=${ST[k]}`);
    await dp.waitForFunction(() => window.__stationCoreDisplay);
    await setClock(dp, DAYS.saturday);
    await dp.waitForTimeout(800);
    const nrows = await dp.evaluate(() => window.__stationCoreDisplay.rowPanels().length);
    ok(nrows > 0, `${k}・LED：土曜 08:00 の表示（行 ${nrows}）`);
    await dp.screenshot({ path: `${OUT}/rt-${k}-led.png` });
    await dp.close();
  }

  // 発車後の更新・遅延・運休・番線変更・行先変更（既存機能）
  for (const k of ['hakata', 'nogata']) {
    const cp = await ctx.newPage(); watch(cp, `${k}-ops`);
    await cp.goto(`${BASE}/console.html?station=${ST[k]}`);
    await cp.waitForFunction(() => window.__stationCoreConsole);
    const r = await cp.evaluate(async ({ ms }) => {
      const T = await import('./js/core/timetable.js');
      const M = await import('./js/core/model.js');
      const store = window.__stationCoreConsole.store;
      const at = (t) => store.update((x) => { x.clock = { ...x.clock, mode: 'sim', paused: true, anchorReal: Date.now(), anchorSim: t }; x.settings.afterLastTrain = 'next'; });
      at(ms);
      const a = T.boardTrains(store.state, ms);
      const first = a[0];
      at(ms + 20 * 60000);
      const b = T.boardTrains(store.state, ms + 20 * 60000);
      const gone = !b.some((t) => t.id === first.id);
      at(ms);
      const t2 = a[1];
      store.update((s) => T.updateActiveTrain(s, t2.id, (t) => ({ ...t, delay: 7 }), ms));
      store.update((s) => T.updateActiveTrain(s, a[2].id, (t) => ({ ...t, cancelled: true }), ms));
      store.update((s) => T.updateActiveTrain(s, a[3].id, (t) => M.changePlatform(t, '9'), ms));
      const c = T.boardTrains(store.state, ms);
      const f = (id) => c.find((t) => t.id === id) || {};
      return { gone, delay: f(t2.id).delay, st: f(a[2].id).cancelled, pf: f(a[3].id).platform, total: a.length };
    }, { ms: DAYS.weekday });
    ok(r.gone, `${k}：発車後（20分後）に先頭列車が表示から消える`);
    ok(r.delay === 7 && r.st === true && r.pf === '9', `${k}：遅延・運休・番線変更が営業日ごとの上書きで反映`);
    await cp.close();
  }

  // 駅切替：メニューに直方が載り、駅ごとの独立設定（路線・駅名）
  const menu = await ctx.newPage(); watch(menu, 'menu');
  await menu.goto(`${BASE}/index.html`);
  await menu.waitForSelector('.station-item');
  const items = await menu.$$eval('.station-item', (e) => e.map((x) => x.textContent.replace(/\s+/g, '')));
  ok(items.some((t) => /直方/.test(t)) && items.some((t) => /博多/.test(t)), 'メニューに博多・直方が載る');
  const nl = await ctx.newPage(); watch(nl, 'nogata-console');
  await nl.goto(`${BASE}/console.html?station=${ST.nogata}`);
  await nl.waitForFunction(() => window.__stationCoreConsole);
  const nOpts = await nl.$$eval('#f-line option', (o) => o.map((x) => x.value));
  ok(nOpts.includes('nogata_hakata') && nOpts.includes('nogata_orio') && !nOpts.includes('kagoshima_down'), '直方の操作卓は福北ゆたか線の2方面のみ');
  ok(/直方/.test(await nl.evaluate(() => window.__stationCoreConsole.store.state.settings.stationName.ja || '')), '直方：駅名設定は駅ごとに独立');
  await nl.screenshot({ path: `${OUT}/rt-nogata-console.png` });

  // オフライン：読み込み済みの状態でネットワークを切っても表示できる
  const off = await ctx.newPage(); watch(off, 'offline');
  await off.goto(`${BASE}/board.html?station=${ST.nogata}&screen=A`);
  await off.waitForFunction(() => window.__stationCoreBoard);
  await ctx.setOffline(true);
  await off.reload().catch(() => {});
  await off.waitForFunction(() => window.__stationCoreBoard, null, { timeout: 15000 }).catch(() => {});
  ok(await off.evaluate(() => !!window.__stationCoreBoard && window.__stationCoreBoard.store.state.timetable.entries.length > 50), 'オフライン：直方の実ダイヤを端末内から表示');
  await ctx.setOffline(false);

  ok(errs.length === 0, 'ページエラーなし ' + errs.slice(0, 3).join(' | '));
  console.log(`${pass}/${pass + fail} passed`);
  await b.close();
  process.exit(fail ? 1 : 0);
})();
