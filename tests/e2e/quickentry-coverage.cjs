/* クイック入力（時の範囲）と収録状況の点検（操作卓 F8）。すべて架空のデータ。E2E_BASE で公開サイトにも実行可 */
const { chromium } = require('playwright');
const BASE = process.env.E2E_BASE || 'http://localhost:8123';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };

(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1180, height: 820 } })).newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('dialog', (d) => d.accept());
  await p.goto(`${BASE}/console.html`);
  await p.evaluate(() => localStorage.clear());
  await p.goto(`${BASE}/console.html`);
  await p.waitForSelector('#train-tbody', { state: 'attached' });
  await p.click('[data-tab=tt]');
  const text = [
    '@line=kagoshima_down type=普通 dest=試験駅A days=平日 source=E2E架空データ confirmed=2026-12-01',
    '5: 10',
    '7-9: 05 35/3',
    '@days=土曜',
    '8-9: 20',
    '@days=- line=kagoshima_up dest=試験駅B days=平日',
    '12: 00',
  ].join('\n');
  await p.fill('#qe-area', text);
  await p.click('#btn-qe-convert');
  ok(/9 ?本|\d+ 本に変換/.test(await p.textContent('#qe-log')), '変換できる（' + (await p.textContent('#qe-log')).slice(0, 60) + '）');
  await p.fill('#tt-revision', '2026-03-14');
  await p.fill('#tt-confirmed', '2026-12-01');
  await p.fill('#tt-source', 'E2E 架空データ');
  await p.click('#btn-tt-replace');
  await p.waitForFunction(() => window.__stationCoreConsole.store.state.timetable.entries.length > 0);
  const n = await p.evaluate(() => window.__stationCoreConsole.store.state.timetable.entries.length);
  ok(n === 1 + 6 + 2 + 1, `時の範囲が展開されて登録される（${n} 本）`);
  const sum = await p.textContent('#tt-summary');
  ok(/路線×曜日の本数/.test(sum) && /平日 7/.test(sum) && /土曜 2/.test(sum), '路線×曜日の本数が出る：' + sum.replace(/\s+/g, ' ').slice(0, 160));
  ok(/本数 0 の時間帯/.test(sum) && /6 時/.test(sum), '5 時台と 7 時台の間の 6 時台が「本数 0」として出る');
  ok(/番線 \d+ 本/.test(sum), '番線の未記入数が出る');
  ok(errs.length === 0, 'ページエラーなし ' + errs.join('|'));
  console.log(`${pass}/${pass + fail} passed`);
  await b.close();
  process.exit(fail ? 1 : 0);
})();
