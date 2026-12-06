/* フラップ動作音：登録音源だけが羽根の動作に連動して鳴り、未登録・解除時は無音。登録は再読み込み後も残る */
const { chromium } = require('playwright');
const BASE = process.env.E2E_BASE || 'http://localhost:8123';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };
(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext({ viewport: { width: 1180, height: 820 } });
  await ctx.addInitScript(() => {
    window.__starts = 0;
    const o = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...a) { if (!this.buffer || this.buffer.length > 1) window.__starts++; return o.apply(this, a); };
  });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(`${BASE}/flap-board.html`);
  await p.evaluate(() => localStorage.clear());
  await p.goto(`${BASE}/flap-board.html`);
  await p.waitForFunction('window.__fb&&window.__fb.ready');
  const clock = (hhmm) => p.evaluate((h) => {
    const [hh, mm] = h.split(':').map(Number);
    const d = new Date(Date.now() + 9 * 3600e3);
    const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh - 9, mm, 0);
    window.__fb.store.update((s) => { s.clock = { mode: 'sim', anchorReal: Date.now(), anchorSim: ms, rate: 1, paused: false }; });
  }, hhmm);
  const settle = () => p.waitForFunction('!window.__fb.board.busy', null, { timeout: 60000 });
  await clock('08:00'); await settle();

  // 未登録：選択肢は「なし」のみ、動作音 ON でも無音
  ok(await p.$$eval('#in-snd option', (o) => o.length) === 1, '未登録時の選択肢は「なし（無音）」のみ');
  await p.click('#btn-sound');
  await p.evaluate(() => (window.__starts = 0));
  await clock('13:30'); await settle();
  ok(await p.evaluate(() => window.__starts) === 0, '未登録で羽根が動いても無音');
  ok(await p.evaluate(() => window.__fb.sound.stats().played) === 0, '未登録：再生数 0');

  // WAV を登録（ページ内で生成し、既存の登録処理で保存）
  await p.evaluate(async () => {
    const { addSound } = await import('./js/audio/library.js');
    const sr = 8000, n = 800, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i / 3) * 9000 * (1 - i / n), true);
    const ac = new AudioContext();
    await addSound(new File([buf], 'flap-test.wav', { type: 'audio/wav' }), async (d) => ({ duration: (await ac.decodeAudioData(d)).duration }));
  });
  await p.reload();
  await p.waitForFunction('window.__fb&&window.__fb.ready');
  const opts = await p.$$eval('#in-snd option', (o) => o.map((x) => x.value));
  ok(opts.length === 2 && opts[1].startsWith('usr_'), '登録音源が選択肢に出る');
  await clock('08:00'); await settle();
  await p.click('#btn-sound');
  await p.selectOption('#in-snd', opts[1]);
  await p.waitForTimeout(500);
  await p.evaluate(() => { window.__starts = 0; });
  const before = await p.evaluate(() => window.__fb.sound.stats().played);
  await clock('13:30'); await p.waitForTimeout(400);
  const mid = await p.evaluate(() => window.__fb.sound.stats().played);
  if (process.env.DBG) console.log(JSON.stringify(await p.evaluate(() => ({ st: window.__fb.sound.stats(), en: window.__fb.sound.enabled, buf: !!window.__fb.sound.buf, pol: window.__fb.store.state.audio, pref: window.__fb.prefs }))));
  ok(mid > before, '羽根が回っている間に登録音源が鳴る');
  await settle();
  const end = await p.evaluate(() => window.__fb.sound.stats().played);
  await p.waitForTimeout(800);
  ok(await p.evaluate(() => window.__fb.sound.stats().played) === end, '羽根が止まると鳴りやむ');
  ok(await p.evaluate(() => window.__starts) > 0, '実際に再生が始まった');

  // 「なし」に戻すと無音。登録は削除されない
  await p.selectOption('#in-snd', '');
  await p.waitForTimeout(300);
  const e2 = await p.evaluate(() => window.__fb.sound.stats().played);
  await clock('08:00'); await settle();
  ok(await p.evaluate(() => window.__fb.sound.stats().played) === e2, '「なし」にすると無音');
  ok(await p.$$eval('#in-snd option', (o) => o.length) === 2, '登録音源は残っている');
  ok(errs.length === 0, 'ページエラーなし ' + errs.join('|'));
  console.log(`${pass}/${pass + fail} passed`);
  await b.close();
  process.exit(fail ? 1 : 0);
})();
