/**
 * 反転フラップ式表示器 試作（Phase 4-0）描画方式の計測
 *   node tests/e2e/flap-bench.cjs            （既定：各 10 秒）
 *   BENCH_SEC=20 node tests/e2e/flap-bench.cjs
 * Canvas 2D と CSS 3D を、同じ機構・同じ負荷（全行の入れ替えを繰り返す）で比べる。結果は tests/e2e/output/flap-bench.json に保存。
 * ※ Chromium（ヘッドレス・ソフトウェア描画）での計測であり、iPad Safari の値ではない。CPU 4 倍低速化は端末の遅さの目安に過ぎない。
 */
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

const OUT = path.join(__dirname, 'output');
fs.mkdirSync(OUT, { recursive: true });
const SEC = Number(process.env.BENCH_SEC) || 10;

const CONFIGS = [
  { id: 'large-item', qs: 'profile=large&name=item&dest=item', label: '大型集合式 12行・項目単位' },
  { id: 'large-char16', qs: 'profile=large&name=char&dest=char&rows=16', label: '大型集合式 16行・文字単位（最大規模）' },
  { id: 'platform', qs: 'profile=platform&name=item&dest=item', label: 'ホーム設置型 3行' },
];

(async () => {
  const { startServer } = await import('../../tools/serve.mjs');
  const server = process.env.E2E_BASE ? null : await startServer(0);
  const base = process.env.E2E_BASE ? process.env.E2E_BASE.replace(/\/$/, '') : `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(process.env.E2E_BASE && process.env.https_proxy ? { proxy: { server: process.env.https_proxy } } : {});
  const rows = [];
  for (const cfg of CONFIGS) {
    for (const renderer of ['canvas', 'css']) {
      for (const throttle of [1, 4]) {
        const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2 });
        const p = await ctx.newPage();
        const cdp = await ctx.newCDPSession(p);
        await cdp.send('Performance.enable');
        await p.goto(`${base}/flap-proto.html?renderer=${renderer}&clean=1&${cfg.qs}`);
        await p.waitForFunction(() => window.__flap && window.__flap.board);
        await p.waitForTimeout(500);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
        await cdp.send('HeapProfiler.collectGarbage');
        const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
        const m0 = await metrics();
        const r = await p.evaluate((s) => window.__flap.bench(s), SEC);
        const m1 = await metrics();
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        await p.waitForFunction(() => !window.__flap.board.busy, null, { timeout: 60000 });
        await cdp.send('HeapProfiler.collectGarbage');
        const m2 = await metrics();
        const sec = r.seconds;
        const row = {
          config: cfg.id,
          renderer,
          throttle,
          units: r.units,
          fps: +r.fps.toFixed(1),
          frameMsAvg: +r.frameMsAvg.toFixed(1),
          frameMsP95: +r.frameMsP95.toFixed(1),
          cpuMsAvg: +r.cpuMsAvg.toFixed(2),
          cpuMsP95: +r.cpuMsP95.toFixed(2),
          cpuMsMax: +r.cpuMsMax.toFixed(2),
          drawnPerFrame: +r.drawnPerFrameAvg.toFixed(1),
          flipsPerSec: Math.round(r.flipsPerSec),
          taskPct: +(((m1.TaskDuration - m0.TaskDuration) / sec) * 100).toFixed(1),
          scriptPct: +(((m1.ScriptDuration - m0.ScriptDuration) / sec) * 100).toFixed(1),
          layoutPct: +(((m1.LayoutDuration - m0.LayoutDuration) / sec) * 100).toFixed(1),
          stylePct: +(((m1.RecalcStyleDuration - m0.RecalcStyleDuration) / sec) * 100).toFixed(1),
          heapStartMB: +(m0.JSHeapUsedSize / 1048576).toFixed(2),
          heapEndMB: +(m2.JSHeapUsedSize / 1048576).toFixed(2),
          nodes: m2.Nodes,
          domElements: r.domNodes,
        };
        rows.push(row);
        console.log(JSON.stringify(row));
        await ctx.close();
      }
    }
  }
  fs.writeFileSync(path.join(OUT, 'flap-bench.json'), JSON.stringify({ sec: SEC, note: 'Chromium ヘッドレス（ソフトウェア描画）。iPad Safari の値ではない', rows }, null, 2));
  await browser.close();
  if (server) server.close();
})();
