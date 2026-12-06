/**
 * 反転フラップ式表示器 試作ページ（Phase 4-0）：Canvas 2D と CSS 3D の比較用
 *
 * 機構（engine.js）・仕様（spec.js）・架空データ（sample.js）は共通で、描画器だけを切り替える。
 * 既存の LCD・LED の表示器・状態（LocalStorage）には触れない（このページは何も保存しない）。
 */
import { FlapBoard } from './engine.js';
import { buildSpec } from './spec.js';
import { sampleTrains, windowRows, SAMPLE_TYPES, SAMPLE_NAMES, SAMPLE_DESTS } from './sample.js';
import { CanvasFlapRenderer } from './render-canvas.js';
import { CssFlapRenderer } from './render-css.js';
import { FlapSound } from './sound.js';

const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const trains = sampleTrains(48, Number(q.get('seed')) || 3);
const sound = new FlapSound();

const state = {
  renderer: q.get('renderer') === 'css' ? 'css' : 'canvas',
  profile: q.get('profile') === 'platform' ? 'platform' : 'large',
  nameMode: q.get('name') === 'char' ? 'char' : 'item',
  destMode: q.get('dest') === 'char' ? 'char' : 'item',
  colorByType: q.get('color') !== 'mono',
  rows: Number(q.get('rows')) || 0,
  speed: Number(q.get('speed')) || 1,
  offset: 0,
  stress: false,
};

let board = null;
let renderer = null;
let raf = null;
let last = 0;
let stressTimer = null;
const stage = $('stage');

/* ---------- 計測 ---------- */
const frames = []; // { dt, cpu, drawn, flips }
let flipsTotal = 0;
let benchStart = 0;
function record(dt, cpu, drawn, flips) {
  frames.push({ dt, cpu, drawn, flips });
  if (frames.length > 600) frames.shift();
  flipsTotal += flips;
}
const pct = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};
function heapMB() {
  const m = performance.memory;
  return m ? m.usedJSHeapSize / 1048576 : null;
}
function summary() {
  const dts = frames.map((f) => f.dt * 1000);
  const cpus = frames.map((f) => f.cpu);
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const sec = frames.reduce((x, f) => x + f.dt, 0);
  return {
    renderer: state.renderer,
    profile: state.profile,
    units: board ? board.units.length : 0,
    frames: frames.length,
    fps: sec ? frames.length / sec : 0,
    frameMsAvg: avg(dts),
    frameMsP95: pct(dts, 0.95),
    cpuMsAvg: avg(cpus),
    cpuMsP95: pct(cpus, 0.95),
    cpuMsMax: cpus.length ? Math.max(...cpus) : 0,
    drawnPerFrameAvg: avg(frames.map((f) => f.drawn)),
    flipsPerSec: sec ? frames.reduce((x, f) => x + f.flips, 0) / sec : 0,
    heapMB: heapMB(),
    domNodes: document.getElementsByTagName('*').length,
    rendererNodes: renderer ? renderer.stats().nodes : 0,
    sound: sound.stats(),
  };
}
let statsTimer = null;
function paintStats() {
  const s = summary();
  const f = (v, d = 1) => (v === null || v === undefined ? '—' : v.toFixed(d));
  $('stats').innerHTML = [
    `描画 <b>${s.renderer === 'canvas' ? 'Canvas 2D' : 'CSS 3D'}</b>`,
    `ユニット <b>${s.units}</b>`,
    `動作中 <b>${board ? board.movingCount : 0}</b>`,
    `FPS <b>${f(s.fps)}</b>`,
    `コマ間隔 平均 <b>${f(s.frameMsAvg)}</b> / P95 <b>${f(s.frameMsP95)}</b> ms`,
    `処理時間 平均 <b>${f(s.cpuMsAvg, 2)}</b> / P95 <b>${f(s.cpuMsP95, 2)}</b> / 最大 <b>${f(s.cpuMsMax, 2)}</b> ms`,
    `描画ユニット/コマ <b>${f(s.drawnPerFrameAvg)}</b>`,
    `羽根/秒 <b>${f(s.flipsPerSec, 0)}</b>`,
    `JS ヒープ <b>${s.heapMB === null ? '非対応' : f(s.heapMB) + ' MB'}</b>`,
    `DOM 要素 <b>${s.domNodes}</b>（描画器 <b>${s.rendererNodes}</b>）`,
    `音 <b>${s.sound.state}</b> 再生 <b>${s.sound.played}</b> 省略 <b>${s.sound.skipped}</b>`,
  ]
    .map((t) => `<span>${t}</span>`)
    .join('');
}

/* ---------- 構築 ---------- */
function build() {
  cancelAnimationFrame(raf);
  raf = null;
  if (renderer) renderer.destroy();
  stage.textContent = '';
  const spec = buildSpec(state.profile, {
    types: SAMPLE_TYPES,
    names: SAMPLE_NAMES,
    dests: SAMPLE_DESTS,
    nameMode: state.nameMode,
    destMode: state.destMode,
    colorByType: state.colorByType,
    rows: state.rows || undefined,
  });
  state.rows = spec.rows;
  $('in-rows').value = spec.rows;
  board = new FlapBoard(spec, { seed: Number(q.get('seed')) || 1 });
  renderer = state.renderer === 'css' ? new CssFlapRenderer(stage, spec, board) : new CanvasFlapRenderer(stage, spec, board);
  // 初期表示は動かさずに表示（動作の確認は操作ボタンで）
  board.apply(windowRows(trains, state.offset, spec.rows), { stagger: 0 });
  board.settle();
  renderer.invalidateAll();
  renderer.render();
  frames.length = 0;
  flipsTotal = 0;
}

function fit() {
  if (renderer) {
    renderer.resize(stage.clientWidth, stage.clientHeight);
    renderer.render();
  }
}

/* ---------- 動作ループ ---------- */
function loop(ts) {
  raf = null;
  const dtReal = Math.min(0.1, (ts - last) / 1000);
  last = ts;
  const dt = dtReal * state.speed;
  const t0 = performance.now();
  const offsets = [];
  const flips = board.step(dt, (u, off) => offsets.push(off));
  const drawn = renderer.render();
  sound.play(offsets, dt);
  record(dtReal, performance.now() - t0, drawn, flips);
  if (board.busy) raf = requestAnimationFrame(loop);
}
function kick() {
  if (raf === null) {
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }
}

/* ---------- 操作 ---------- */
function showWindow(offset, opts) {
  state.offset = offset;
  const r = board.apply(windowRows(trains, offset, state.rows), opts);
  kick();
  return r;
}
const actions = {
  all: () => showWindow(state.offset + state.rows),
  next: () => showWindow(state.offset + 1),
  one: () => {
    const rows = windowRows(trains, state.offset, state.rows).map((t) => ({ ...t }));
    const i = Math.floor(Math.random() * rows.length);
    const other = trains[(state.offset + state.rows + 5 + i * 3) % trains.length];
    rows[i] = other;
    const r = board.apply(rows);
    kick();
    return r;
  },
};

function setStress(on) {
  state.stress = on;
  $('btn-stress').setAttribute('aria-pressed', String(on));
  clearInterval(stressTimer);
  if (on) {
    const tick = () => {
      if (!board.busy) actions.all();
    };
    tick();
    stressTimer = setInterval(tick, 400);
  }
}

/** 一定時間、全行の入れ替えを繰り返して負荷を計測する。結果の要約を返す */
function bench(sec = 20) {
  return new Promise((resolve) => {
    setStress(false);
    board.settle();
    frames.length = 0;
    flipsTotal = 0;
    const h0 = heapMB();
    benchStart = performance.now();
    $('btn-bench').disabled = true;
    setStress(true);
    setTimeout(() => {
      setStress(false);
      const s = summary();
      s.heapStartMB = h0;
      s.seconds = (performance.now() - benchStart) / 1000;
      $('btn-bench').disabled = false;
      window.__flapBenchResult = s;
      resolve(s);
    }, sec * 1000);
  });
}

/* ---------- UI ---------- */
function bind() {
  $('sel-renderer').value = state.renderer;
  $('sel-profile').value = state.profile;
  $('sel-name').value = state.nameMode;
  $('sel-dest').value = state.destMode;
  $('sel-color').value = state.colorByType ? 'type' : 'mono';
  $('in-speed').value = state.speed;
  $('out-speed').textContent = `${state.speed.toFixed(1)}×`;
  const rebuild = () => {
    state.renderer = $('sel-renderer').value;
    state.profile = $('sel-profile').value;
    state.nameMode = $('sel-name').value;
    state.destMode = $('sel-dest').value;
    state.colorByType = $('sel-color').value === 'type';
    build();
  };
  for (const id of ['sel-renderer', 'sel-name', 'sel-dest', 'sel-color']) $(id).addEventListener('change', rebuild);
  $('sel-profile').addEventListener('change', () => {
    state.rows = 0; // 型の既定の行数へ
    rebuild();
  });
  $('in-rows').addEventListener('change', () => {
    state.rows = Math.max(1, Math.min(16, Number($('in-rows').value) || 1));
    build();
  });
  $('in-speed').addEventListener('input', () => {
    state.speed = Number($('in-speed').value);
    $('out-speed').textContent = `${state.speed.toFixed(1)}×`;
  });
  $('btn-all').addEventListener('click', actions.all);
  $('btn-one').addEventListener('click', actions.one);
  $('btn-next').addEventListener('click', actions.next);
  $('btn-stress').addEventListener('click', () => setStress(!state.stress));
  $('btn-bench').addEventListener('click', () => bench(20));
  $('btn-sound').addEventListener('click', () => {
    const on = $('btn-sound').getAttribute('aria-pressed') !== 'true';
    if (on && !sound.enable()) {
      $('btn-sound').textContent = '音 非対応';
      return;
    }
    if (!on) sound.disable();
    $('btn-sound').setAttribute('aria-pressed', String(on));
    $('btn-sound').textContent = on ? '音 ON' : '音 OFF';
  });
  $('in-vol').addEventListener('input', () => (sound.volume = Number($('in-vol').value)));
  $('in-sync').addEventListener('input', () => {
    sound.syncMs = Number($('in-sync').value);
    $('out-sync').textContent = `${sound.syncMs} ms`;
  });
  $('in-dim').addEventListener('input', () => ($('dim').style.opacity = $('in-dim').value));
  $('btn-full').addEventListener('click', () => {
    const d = document.documentElement;
    const fn = d.requestFullscreen || d.webkitRequestFullscreen;
    if (fn) fn.call(d);
  });
  const hide = () => {
    for (const id of ['bar', 'bar2', 'stats']) $(id).classList.toggle('hidden');
    setTimeout(fit, 30);
  };
  $('btn-hide').addEventListener('click', hide);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'h' || e.key === 'H') hide();
  });
  window.addEventListener('resize', fit);
  window.addEventListener('orientationchange', () => setTimeout(fit, 200));
  if (q.get('clean') === '1') for (const id of ['bar', 'bar2', 'stats']) $(id).classList.add('hidden');
}

bind();
build();
statsTimer = setInterval(paintStats, 500);
paintStats();
window.addEventListener('load', () => setTimeout(fit, 50));
// 自動計測・自動操作（試験用）：?auto=bench&sec=20
if (q.get('auto') === 'bench') bench(Number(q.get('sec')) || 20);

window.__flap = {
  state,
  actions,
  bench,
  summary,
  sound,
  get board() {
    return board;
  },
  get renderer() {
    return renderer;
  },
  rebuild: build,
  setStress,
};
void statsTimer;
