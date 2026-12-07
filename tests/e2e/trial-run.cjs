/* 試運転の指摘対応：初回アクセスの試験用ダイヤ自動登録（既存データは上書きしない）、スマートフォンの長押しメニュー（縦・横）
 * E2E_BASE で公開サイトにも実行可。データはすべて架空。 */
const { chromium } = require('playwright');
const BASE = (process.env.E2E_BASE || 'http://localhost:8123').replace(/\/$/, '');
const H = 'jrkyushu-hakata';
const KEY = `stationcore:v2:station:${H}`;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
function makeWav() {
  const sr = 8000, n = Math.floor(sr * 0.4), buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sr) * 12000), 44 + i * 2);
  return buf;
}
(async () => {
  const b = await chromium.launch(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {});
  const errs = [];
  const fresh = async (opts = {}) => {
    const ctx = await b.newContext({ viewport: { width: 1180, height: 820 }, locale: 'ja-JP', ...opts });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errs.push(e.message));
    p.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errs.push(m.text()));
    p.on('dialog', (d) => d.accept());
    return { ctx, p };
  };
  const state = (p) => p.evaluate((K) => JSON.parse(localStorage.getItem(K) || 'null'), KEY);
  const seedState = async (p, mut) => { // 先にオリジンを開いて保存内容を作る
    await p.goto(`${BASE}/console.html?station=${H}`);
    await p.evaluate(() => localStorage.clear());
    await p.goto(`${BASE}/console.html?station=${H}`);
    await p.evaluate((src) => window.__stationCoreConsole.store.update(new Function('s', src)), mut);
  };

  // 1) 初回アクセス：自動登録・実時刻・試験用ダイヤの表示
  { const { ctx, p } = await fresh();
    await p.goto(`${BASE}/board.html?station=${H}`);
    await p.waitForFunction(() => window.__stationCoreBoard && window.__stationCoreBoard.store.state.trains.length > 100, null, { timeout: 15000 });
    const s = await state(p);
    ok(s.trains.length > 100, '初回アクセスで試験用ダイヤ（架空）が自動登録される（' + s.trains.length + ' 本）');
    ok(s.clock.mode === 'real', '時刻は日本標準時の実時刻（現在時刻連動）のまま');
    ok(s.dataMode === 'sample', '試験用ダイヤの区分のまま');
    await p.waitForTimeout(600);
    ok(await p.evaluate(() => !document.querySelector('.first-run') || document.querySelector('.first-run').hidden), '初回案内の枠は出ない');
    ok(/試験用ダイヤ/.test(await p.textContent('#source-badge')) && await p.evaluate(() => !document.getElementById('source-badge').hidden), '試験用ダイヤ（架空）の表示が出ている');
    ok(await p.evaluate(() => document.querySelectorAll('.screen.active .lcd-screen').length) === 1, '発車標が描画されている');
    await ctx.close(); }

  // 1b) LED表示（display.html）でも同様
  { const { ctx, p } = await fresh();
    await p.goto(`${BASE}/display.html?station=${H}`);
    await p.waitForFunction(() => window.__stationCoreDisplay && window.__stationCoreDisplay.store.state.trains.length > 100, null, { timeout: 15000 });
    ok(true, 'LED 表示でも初回アクセスで自動登録される');
    await ctx.close(); }

  // 2) 実ダイヤを選択している端末は切り替えない
  { const { ctx, p } = await fresh();
    await seedState(p, "s.dataMode = 'real'; s.settings.kiosk = false;");
    await p.goto(`${BASE}/board.html?station=${H}`);
    await p.waitForTimeout(2500);
    const s = await state(p);
    ok(s.dataMode === 'real' && s.trains.length === 0, '実ダイヤを選択中の端末は、試験用ダイヤに切り替えず列車も追加しない');
    ok(/時刻表に基づく表示/.test(await p.textContent('#source-badge')), '実ダイヤの区分表示のまま');
    await ctx.close(); }

  // 3) 登録済みのダイヤ・設定は上書きしない
  { const { ctx, p } = await fresh();
    await seedState(p, "s.trains = [{ id:'mine', trainNo:'M1', type:'local', name:{ja:'',en:''}, number:null, dep:'12:34', dest:{ja:'自分の駅',en:'Mine'}, platform:'3', originalPlatform:null, delay:0, cancelled:false, status:'none', statusAt:null, remark:{ja:'',en:''}, line:'kagoshima_down', coupled:null, originalDest:null }]; s.settings.langMode = 'ja'; s.message.ja = '自分の案内文';");
    const before = await state(p);
    await p.goto(`${BASE}/board.html?station=${H}`);
    await p.waitForTimeout(2500);
    const s = await state(p);
    ok(s.trains.length === 1 && s.trains[0].id === 'mine' && s.message.ja === '自分の案内文' && s.settings.langMode === 'ja', '登録済みの列車・案内文・設定は上書きされない');
    ok(s.revision === before.revision, '表示画面は何も書き込まない');
    await ctx.close(); }

  // 4) 操作卓で全列車を削除した端末は自動登録しない。初期化すると再び自動登録の対象になる
  { const { ctx, p } = await fresh();
    await p.goto(`${BASE}/console.html?station=${H}`);
    await p.evaluate(() => localStorage.clear());
    await p.goto(`${BASE}/console.html?station=${H}`);
    await p.click('#btn-empty-demo');
    await p.waitForFunction(() => window.__stationCoreConsole.store.state.trains.length > 100);
    await p.click('[data-tab=dia]');
    await p.click('#btn-clear-all');
    await p.waitForFunction(() => window.__stationCoreConsole.store.state.trains.length === 0);
    await p.goto(`${BASE}/board.html?station=${H}`);
    await p.waitForTimeout(2500);
    ok((await state(p)).trains.length === 0, '利用者が全削除した端末では、自動登録しない（案内ボタンで登録できる）');
    ok(await p.evaluate(() => !document.querySelector('.first-run').hidden), '全削除後は「試験用ダイヤで表示する」の案内が出る');
    await p.click('.first-run-btn');
    await p.waitForFunction((K) => (JSON.parse(localStorage.getItem(K)).trains || []).length > 100, KEY, { timeout: 10000 });
    ok(true, '案内ボタンから登録できる');
    await ctx.close(); }

  // 5) スマートフォン：長押しで設定メニュー（縦・横）。通常表示中は操作UIが出ない
  const longPress = async (p, x, y, ms = 900) => { await p.mouse.move(x, y); await p.mouse.down(); await p.waitForTimeout(ms); await p.mouse.up(); };
  for (const [w, h, name] of [[390, 844, 'スマホ縦'], [844, 390, 'スマホ横'], [820, 1180, 'タブレット縦']]) {
    const { ctx, p } = await fresh({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
    await p.goto(`${BASE}/board.html?station=${H}&demo=1`);
    await p.waitForFunction(() => window.__stationCoreBoard && window.__stationCoreBoard.store.state.trains.length > 100, null, { timeout: 15000 });
    await p.waitForTimeout(500);
    const hidden = (sel) => p.evaluate((s) => { const e = document.querySelector(s); return !e || e.hidden; }, sel);
    ok(await hidden('#ctrl'), `${name}：通常表示中は操作UIが出ていない`);
    await longPress(p, Math.round(w / 2), Math.round(h / 3), 300);
    ok(!(await hidden('#ctrl')), `${name}：軽くタップすると操作ボタンが 6 秒だけ出る（従来どおり）`);
    await p.waitForTimeout(6500);
    await longPress(p, Math.round(w / 2), Math.round(h / 3), 1000);
    ok(!(await hidden('#ctrl')), `${name}：長押しで設定メニューが出る`);
    const box = await p.evaluate(() => { const r = document.getElementById('ctrl').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: innerWidth, h: innerHeight }; });
    ok(box.l >= 0 && box.r <= box.w + 1 && box.t >= 0 && box.b <= box.h + 1, `${name}：メニューが画面内に収まる`);
    await p.waitForTimeout(7000);
    ok(!(await hidden('#ctrl')), `${name}：長押しで出したメニューは 6 秒では消えない（20 秒表示）`);
    await p.screenshot({ path: `tests/e2e/output/trial-menu-${w}x${h}.png` });
    // 「設定」から操作卓の設定画面へ（F キー不要）
    await p.click('#lnk-settings');
    await p.waitForURL(/console\.html/);
    await p.waitForSelector('#tab-cfg:not([hidden])', { timeout: 8000 });
    ok(true, `${name}：メニューの「設定」から操作卓の設定画面が開く`);
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}：設定画面が横にはみ出さない`);
    await p.screenshot({ path: `tests/e2e/output/trial-settings-${w}x${h}.png` });
    await ctx.close();
  }

  // 6) 動かして離したときは長押しにならない（スクロール・スワイプの誤検出防止）
  { const { ctx, p } = await fresh({ viewport: { width: 844, height: 390 }, hasTouch: true });
    await p.goto(`${BASE}/board.html?station=${H}&demo=1`);
    await p.waitForFunction(() => window.__stationCoreBoard && window.__stationCoreBoard.store.state.trains.length > 100);
    await p.mouse.move(300, 200); await p.mouse.down(); await p.mouse.move(380, 240, { steps: 4 }); await p.waitForTimeout(1000); await p.mouse.up();
    await p.waitForTimeout(7000);
    ok(await p.evaluate(() => document.getElementById('ctrl').hidden), '動かした押下は長押しにならない（20 秒表示にならない）');
    await ctx.close(); }

  // 7) LED 表示・フラップ発車標でも長押しで操作部が出る
  { const { ctx, p } = await fresh({ viewport: { width: 844, height: 390 }, hasTouch: true });
    await p.goto(`${BASE}/display.html?station=${H}&demo=1`);
    await p.waitForFunction(() => window.__stationCoreDisplay && window.__stationCoreDisplay.store.state.trains.length > 100);
    await longPress(p, 400, 150, 1000);
    ok(await p.evaluate(() => !document.getElementById('ctrl').hidden), 'LED 表示：長押しで設定メニューが出る');
    await p.goto(`${BASE}/flap-board.html?hide=1`);
    await p.waitForFunction('window.__fb&&window.__fb.ready');
    ok(await p.evaluate(() => document.body.classList.contains('hide-ui')), 'フラップ：操作部は通常は非表示（hide=1）');
    await longPress(p, 400, 200, 1000);
    ok(await p.evaluate(() => !document.body.classList.contains('hide-ui')), 'フラップ：長押しで操作部が出る');
    await ctx.close(); }

  // 8) スマホ幅の操作卓：タブの切替ができ、F キーなしで設定画面を開ける
  for (const [w, h, name] of [[390, 844, 'スマホ縦'], [844, 390, 'スマホ横']]) {
    const { ctx, p } = await fresh({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
    await p.goto(`${BASE}/console.html?station=${H}`);
    await p.waitForTimeout(800);
    await p.tap('.tab[data-tab=cfg]');
    ok(await p.evaluate(() => !document.getElementById('tab-cfg').hidden), `操作卓 ${name}：タップで設定タブを開ける`);
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `操作卓 ${name}：横にはみ出さない`);
    await ctx.close();
  }

  // 9) 自動登録が終わるまで「列車がありません」と空の盤面を出さない（サンプルの読込を 1.5 秒遅らせて確認）
  for (const page of ['board', 'display']) {
    const { ctx, p } = await fresh();
    await p.addInitScript(() => {
      window.__seen = { box: false, emptyStage: false };
      setInterval(() => {
        const box = document.querySelector('.first-run');
        if (box && !box.hidden && getComputedStyle(box).display !== 'none') window.__seen.box = true;
        const st = document.querySelector('#stage, main#board');
        const h = window.__stationCoreBoard || window.__stationCoreDisplay;
        if (st && h && h.store.state.trains.length === 0 && getComputedStyle(st).visibility !== 'hidden') window.__seen.emptyStage = true;
      }, 20);
    });
    await p.route('**/data/sample-timetable.json', async (route) => { await new Promise((r) => setTimeout(r, 1500)); route.continue(); });
    await p.goto(`${BASE}/${page}.html?station=${H}`);
    await p.waitForTimeout(900);
    ok(await p.evaluate(() => document.body.classList.contains('seeding')), `${page}：登録の途中は盤面を隠している`);
    await p.waitForFunction(() => (window.__stationCoreBoard || window.__stationCoreDisplay).store.state.trains.length > 100, null, { timeout: 15000 });
    await p.waitForTimeout(400);
    const seen = await p.evaluate(() => window.__seen);
    ok(!seen.box, `${page}：登録が終わるまで「列車がありません」の案内を出さない`);
    ok(!seen.emptyStage, `${page}：列車が 0 本の空の盤面を見せない`);
    ok(await p.evaluate(() => !document.body.classList.contains('seeding')), `${page}：登録が終わると盤面が表示される`);
    await ctx.close();
  }
  // 9b) 読込に失敗したときは案内（理由つき）に切り替わり、盤面は隠れたままにならない
  { const { ctx, p } = await fresh();
    await p.route('**/data/sample-timetable.json', (r) => r.abort());
    await p.goto(`${BASE}/board.html?station=${H}`);
    await p.waitForSelector('.first-run:not([hidden])', { timeout: 12000 });
    ok(/読み込めませんでした/.test(await p.textContent('.first-run-err')) && await p.evaluate(() => !document.body.classList.contains('seeding')), '読込に失敗したときは案内と理由を出す（盤面は隠したままにしない）');
    await ctx.close(); }

  // 10) 既存端末：登録済みの音源・ダイヤ・設定を上書きしない（音源は IndexedDB）
  { const { ctx, p } = await fresh();
    await p.goto(`${BASE}/console.html?station=${H}`);
    await p.evaluate(async () => { localStorage.clear(); await new Promise((r) => { const q = indexedDB.deleteDatabase('stationcore-audio'); q.onsuccess = q.onerror = q.onblocked = r; }); });
    await p.goto(`${BASE}/console.html?station=${H}`);
    await p.click('[data-tab=audio]');
    await p.check('#au-rights');
    await p.setInputFiles('#au-file', { name: 'mine.wav', mimeType: 'audio/wav', buffer: makeWav() });
    await p.waitForFunction(() => document.querySelector('#au-lib').innerText.includes('mine.wav'), null, { timeout: 8000 });
    await p.evaluate(() => window.__stationCoreConsole.store.update((s) => { s.trains = [{ id:'mine', trainNo:'M1', type:'local', name:{ja:'',en:''}, number:null, dep:'12:34', dest:{ja:'自分の駅',en:'Mine'}, platform:'3', originalPlatform:null, delay:0, cancelled:false, status:'none', statusAt:null, remark:{ja:'',en:''}, line:'kagoshima_down', coupled:null, originalDest:null }]; s.audio.master = true; s.settings.dayStartHour = 5; }));
    const before = JSON.stringify(await state(p));
    const idb = () => p.evaluate(() => new Promise((res) => { const q = indexedDB.open('stationcore-audio'); q.onsuccess = () => { const db = q.result; const names = [...db.objectStoreNames]; if (!names.length) return res(0); const r = db.transaction(names[0]).objectStore(names[0]).count(); r.onsuccess = () => res(r.result); }; q.onerror = () => res(-1); }));
    const n0 = await idb();
    for (const page of ['board', 'display', 'flap-board']) { await p.goto(`${BASE}/${page}.html?station=${H}`); await p.waitForTimeout(1500); }
    ok(JSON.stringify(await state(p)) === before, '既存端末：発車標・LED・フラップを開いても、ダイヤ・音声設定・その他の設定は一切変わらない');
    ok(n0 >= 1 && (await idb()) === n0, '既存端末：登録済みの音源が残っている（' + n0 + ' 件）');
    await ctx.close(); }

  // 11) 向きの切替（縦⇄横）で崩れない：盤面・メニューが画面内に収まる
  { const { ctx, p } = await fresh({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await p.goto(`${BASE}/board.html?station=${H}`);
    await p.waitForFunction(() => window.__stationCoreBoard && window.__stationCoreBoard.store.state.trains.length > 100, null, { timeout: 15000 });
    const fits = () => p.evaluate(() => {
      const r = document.getElementById('stage').getBoundingClientRect();
      const c = document.getElementById('ctrl'); const cr = c.getBoundingClientRect();
      return { stage: r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1, ctrl: c.hidden || (cr.left >= 0 && cr.right <= innerWidth + 1 && cr.bottom <= innerHeight + 1), scroll: document.documentElement.scrollWidth <= innerWidth + 1 && document.documentElement.scrollHeight <= innerHeight + 1 };
    });
    await longPress(p, 195, 280, 900);
    for (const [w, h, n] of [[844, 390, '横'], [390, 844, '縦'], [820, 1180, 'タブレット縦'], [1180, 820, 'タブレット横'], [390, 844, '縦へ戻す']]) {
      await p.setViewportSize({ width: w, height: h });
      await p.waitForTimeout(900);
      const f = await fits();
      ok(f.stage && f.ctrl && f.scroll, `向きの切替（${n} ${w}x${h}）：盤面・メニューが画面内に収まる`);
    }
    await ctx.close(); }

  // 12) 設定画面から発車標へ戻れる
  { const { ctx, p } = await fresh({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await p.goto(`${BASE}/board.html?station=${H}`);
    await p.waitForFunction(() => window.__stationCoreBoard && window.__stationCoreBoard.store.state.trains.length > 100, null, { timeout: 15000 });
    await longPress(p, 195, 280, 900);
    await p.click('#lnk-settings');
    await p.waitForSelector('#tab-cfg:not([hidden])');
    ok(await p.isVisible('#lnk-back'), '設定画面に「発車標に戻る」が出る');
    const bb = await p.locator('#lnk-back').boundingBox();
    ok(bb && bb.height >= 44 && bb.x >= 0 && bb.x + bb.width <= 391, '「発車標に戻る」は 44px 以上で画面内');
    await p.click('#lnk-back');
    await p.waitForURL(/board\.html/);
    await p.waitForFunction(() => window.__stationCoreBoard);
    ok(await p.evaluate(() => document.querySelectorAll('.screen.active .lcd-screen').length) === 1 && await p.evaluate(() => document.getElementById('ctrl').hidden), '戻ると発車標が表示され、操作UIは出ていない');
    await p.goto(`${BASE}/console.html?station=${H}`);
    ok(await p.evaluate(() => document.getElementById('lnk-back').hidden), '直接開いた操作卓には「戻る」を出さない');
    await ctx.close(); }
  ok(errs.length === 0, 'ページエラーなし ' + errs.slice(0, 3).join(' | '));
  console.log(`\n${pass}/${pass + fail} passed`);
  await b.close();
  process.exit(fail ? 1 : 0);
})();
