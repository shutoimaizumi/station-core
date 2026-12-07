/**
 * 発車案内表示画面（display.html）
 */
import { openStation, haltIfUnavailable, haltIfFlapEdition, applyStationLinks } from '../common/station.js';
import { displayNowMs, isKiosk, dataSourceNotice } from '../core/timetable.js';
import { isRealClock, clockLabel } from '../core/time.js';
import { langFor } from '../core/schedule.js';
import { createCanvasRasterizer } from '../led/font.js';
import { LedPanel } from '../led/renderer.js';
import { Bitmap } from '../led/bitmap.js';
import { setupFirstRun } from '../common/first-run.js';
import { onLongPress } from '../common/longpress.js';
import { BOARD_W, CLOCK_W, LINE_H, FIELDS, FIELD_ORDER } from './layout.js';
import { composeBoard, composeMessage, composeInfoBoard } from './board.js';
import { applyInterior, restoreOnLaunch, toggleAutostart, autostartState } from '../common/interior.js';
import { startStationAudio } from '../audio/station-audio.js';
import { interiorStatusKey } from '../common/interior.js';
import { stationStorageKey } from '../stations/registry.js';

if (restoreOnLaunch()) await new Promise(() => {});

const params = new URLSearchParams(location.search);
const EMBED = params.has('embed');
const KIOSK = params.get('kiosk') === '1';
if (EMBED) document.body.classList.add('embed');
/** view=info：運行情報表示（発車標の画面C）。既定は Phase 1 の発車案内表示。 */
const INFO_VIEW = params.get('view') === 'info';
if (INFO_VIEW) document.body.classList.add('view-info');

const station = openStation();
await haltIfUnavailable(station);
await haltIfFlapEdition(station);
const store = station.store;
store.subscribeExternal(window);
applyStationLinks(station);

const raster = createCanvasRasterizer(() => document.createElement('canvas'), {
  weight: store.state.settings.fontWeight,
  threshold: store.state.settings.glyphThreshold,
});

const el = {
  board: document.getElementById('board'),
  title: document.getElementById('station-title'),
  cols: document.getElementById('cols'),
  rows: document.getElementById('rows'),
  clock: document.getElementById('led-clock'),
  msg: document.getElementById('led-msg'),
  ctrl: document.getElementById('ctrl'),
  sim: document.getElementById('sim-badge'),
  src: document.getElementById('source-badge'),
};

const clockPanel = new LedPanel(el.clock, CLOCK_W, LINE_H);
const msgPanel = new LedPanel(el.msg, BOARD_W, LINE_H);
let rowPanels = [];

/* ---------- 欄見出し（印刷銘板） ---------- */
function buildColumnPlate() {
  el.cols.innerHTML = '';
  for (const key of FIELD_ORDER) {
    const f = FIELDS[key];
    const d = document.createElement('div');
    d.className = 'col';
    d.style.left = `calc(var(--p) * ${f.x})`;
    d.style.width = `calc(var(--p) * ${f.w})`;
    d.innerHTML = `<span class="ja"></span><span class="en"></span>`;
    d.querySelector('.ja').textContent = f.label.ja;
    d.querySelector('.en').textContent = f.label.en;
    el.cols.appendChild(d);
  }
}

function buildRows(n) {
  el.rows.innerHTML = '';
  rowPanels = [];
  for (let i = 0; i < n; i++) {
    const c = document.createElement('canvas');
    c.className = 'led-row';
    c.setAttribute('aria-hidden', 'true');
    el.rows.appendChild(c);
    rowPanels.push(new LedPanel(c, BOARD_W, LINE_H));
  }
  layout();
}

/* ---------- 寸法計算 ---------- */
// 盤面全体の高さ（ドット換算）：見出し 16+6、欄見出し 12、行 n×(16+3)、案内 16+6、余白
function totalDotsH(n) {
  return 22 + 12 + n * 19 + 6 + 22 + (EMBED ? 4 : 14);
}

function layout() {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const n = rowPanels.length;
  const availW = window.innerWidth - (EMBED ? 4 : 24);
  const availH = window.innerHeight - (EMBED ? 4 : 24);
  const pitchCss = Math.min(availW / (BOARD_W + 16), availH / totalDotsH(n));
  // 通常は装置ピクセルの整数ピッチに揃える。2px 未満になる小画面では縮小表示する。
  const fitDev = Math.floor(pitchCss * dpr);
  const pitchDev = Math.max(2, fitDev);
  const p = fitDev >= 2 ? pitchDev / dpr : pitchCss;
  document.documentElement.style.setProperty('--p', `${p}px`);
  document.body.classList.toggle('small-screen', fitDev < 2);
  for (const panel of [clockPanel, msgPanel, ...rowPanels]) panel.setPitch(pitchDev, dpr, p);
  tick(true);
  scroll.reset = true;
}

/* ---------- 盤面更新 ---------- */
let lastRowsSetting = -1;
let lastTitle = '';

function tick(force = false) {
  const st = store.state;
  const s = st.settings;
  if ((s.boardRows | 0) !== lastRowsSetting) {
    lastRowsSetting = s.boardRows | 0;
    buildRows(Math.max(1, Math.min(10, lastRowsSetting)));
    return;
  }
  const real = Date.now();
  const now = displayNowMs(st, real, KIOSK);
  const lang = langFor(s, real);
  const blinkOn = Math.floor(real / 500) % 2 === 0;
  const b = (INFO_VIEW ? composeInfoBoard : composeBoard)(raster, st, now, lang, blinkOn);
  clockPanel.render(b.clock, 0, { force });
  b.rows.forEach((bmp, i) => rowPanels[i] && rowPanels[i].render(bmp, 0, { force }));

  const title = INFO_VIEW ? `${s.stationName.ja}駅 在来線 運行情報` : `${s.stationName.ja}駅 在来線 発車案内`;
  if (title !== lastTitle) {
    lastTitle = title;
    el.title.querySelector('.ja').textContent = title;
    el.title.querySelector('.en').textContent = INFO_VIEW ? `${s.stationName.en} Station  Service Information` : `${s.stationName.en} Station  Departures`;
  }
  const showClockBadge = !(isKiosk(st, KIOSK) || s.hideStatus || isRealClock(st.clock));
  el.sim.hidden = !showClockBadge;
  const notice = dataSourceNotice(st, 'ja');
  if (el.src.textContent !== notice) el.src.textContent = notice;
  el.src.hidden = EMBED || (s.hideStatus === true && st.dataMode === 'real');
  if (showClockBadge) el.sim.textContent = clockLabel(st.clock);
}

/* ---------- 案内文スクロール ---------- */
const scroll = { bmp: null, lang: 'ja', start: 0, reset: true, lastOffset: null };

function nextMessage(real) {
  const st = store.state;
  const now = displayNowMs(st, real, KIOSK);
  // 表示言語が固定ならその言語のみ。日英自動切替では 日本語 → 英語 → … の順（片方が空なら他方のみ）。
  const mode = st.settings.langMode;
  let order;
  if (mode === 'en') order = ['en'];
  else if (mode !== 'auto') order = ['ja'];
  else {
    order = scroll.lang === 'ja' ? ['en', 'ja'] : ['ja', 'en'];
    if (scroll.reset) order = ['ja', 'en'];
  }
  scroll.bmp = null;
  for (const lang of order) {
    const bmp = composeMessage(raster, st, now, lang);
    if (bmp) {
      scroll.bmp = bmp;
      scroll.lang = lang;
      break;
    }
  }
  scroll.start = real;
  scroll.reset = false;
  scroll.langMode = mode;
}

let frameRunning = false;
function startFrames() {
  if (frameRunning) return;
  frameRunning = true;
  requestAnimationFrame(frame);
}

function frame() {
  if (document.hidden) {
    frameRunning = false;
    return;
  }
  const real = Date.now();
  const speed = Math.max(8, store.state.settings.scrollDotsPerSec || 48);
  if (scroll.reset) nextMessage(real);
  if (scroll.bmp) {
    const offset = -BOARD_W + Math.floor(((real - scroll.start) / 1000) * speed);
    if (offset > scroll.bmp.w) {
      nextMessage(real);
    } else if (offset !== scroll.lastOffset) {
      msgPanel.render(scroll.bmp, offset);
      scroll.lastOffset = offset;
    }
  } else {
    if (scroll.lastOffset !== 'blank') {
      msgPanel.render(new Bitmap(BOARD_W, LINE_H), 0, { force: true });
      scroll.lastOffset = 'blank';
    }
    // 案内がない間も定期的に再確認する
    if (real - scroll.start > 2000) nextMessage(real);
  }
  requestAnimationFrame(frame);
}


/* ---------- 操作（全画面・メニュー） ---------- */
let ctrlTimer = 0;
function showCtrl(holdMs = 6000) {
  if (EMBED) return;
  el.ctrl.hidden = false;
  clearTimeout(ctrlTimer);
  ctrlTimer = setTimeout(() => (el.ctrl.hidden = true), holdMs);
}

function isFullscreen() {
  return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
}

function toggleFullscreen() {
  const root = document.documentElement;
  if (isFullscreen()) {
    (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    return;
  }
  const req = root.requestFullscreen || root.webkitRequestFullscreen;
  if (req) {
    const r = req.call(root);
    if (r && r.catch) r.catch(() => alert('この端末では全画面表示を開始できませんでした。ホーム画面に追加して起動すると全画面で表示できます。'));
  } else {
    alert('この端末のブラウザは全画面表示に対応していません。共有メニューから「ホーム画面に追加」して起動すると、アドレスバーなしで表示できます。');
  }
}

/* ---------- 常設インテリア機能・音響（表示処理とは独立） ---------- */
const interior = applyInterior(store, { embed: EMBED, statusKey: interiorStatusKey(stationStorageKey(station.id, station.editionId)) });
const audio = startStationAudio({ store, station, role: 'board', kiosk: KIOSK, embed: EMBED });

document.getElementById('btn-fullscreen').addEventListener('click', (e) => {
  e.stopPropagation();
  toggleFullscreen();
  interior.wakeNow();
});
const autoBtn = document.getElementById('btn-autostart');
function renderAuto() {
  const on = autostartState().isThis;
  autoBtn.textContent = on ? '起動時に開く：この画面（解除）' : '起動時にこの画面を開く';
  autoBtn.setAttribute('aria-pressed', String(on));
}
autoBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleAutostart();
  renderAuto();
});
renderAuto();
document.getElementById('btn-close-ctrl').addEventListener('click', (e) => {
  e.stopPropagation();
  el.ctrl.hidden = true;
});
el.board.addEventListener('click', () => showCtrl());
// F キーのない端末：画面を長押しすると設定メニューを開く（20 秒表示）
if (!EMBED) onLongPress(document.body, () => showCtrl(20000));
document.addEventListener('keydown', (e) => {
  if (e.key === 'f' || e.key === 'F') toggleFullscreen();
});

/* ---------- 起動 ---------- */
store.subscribe((st, source) => {
  raster.configure({ weight: st.settings.fontWeight, threshold: st.settings.glyphThreshold });
  tick(true);
  // 案内文が無くなった場合は即時に消す。新しい内容は現在のスクロールが終わってから反映する。
  if (!scroll.bmp || st.settings.langMode !== scroll.langMode) scroll.reset = true;
  else if (!composeMessage(raster, st, displayNowMs(st, Date.now(), KIOSK), scroll.lang)) scroll.reset = true;
});

buildColumnPlate();
if (!INFO_VIEW) setupFirstRun(store, { station, embed: EMBED, kiosk: KIOSK });
window.addEventListener('resize', () => layout());
window.addEventListener('orientationchange', () => { setTimeout(layout, 150); setTimeout(layout, 600); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    tick(true);
    startFrames();
  }
});
tick(true);
setInterval(() => tick(false), 200);
startFrames();

// テスト用フック
window.__stationCoreDisplay = { store, rowPanels: () => rowPanels, scroll, audio, interior };
