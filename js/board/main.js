/**
 * 発車標（board.html）：画面A・B（LCD）と画面C（運行情報、既存LED発車標）の自動切替
 *
 * URL パラメータ
 *   screen=A|B|C  この端末では指定画面に固定（プレビュー・複数台運用向け）
 *   embed=1       操作卓プレビュー用（メニュー・初回案内を出さない）
 *   demo=1        列車が未登録なら試験用ダイヤ（架空）を自動登録
 *   station=<id>  表示する駅（js/stations/registry.js）。端末ごとに別の駅を表示できる
 *   kiosk=1       常設表示：常に実時刻（日本時間）で表示し、初回案内を出さない（操作卓の設定でも指定可）
 *
 * 音響（js/audio/station-audio.js）と常設インテリア機能（js/common/interior.js）は表示処理と独立して動く。
 * URL の指定なしで起動した場合は、この端末で「起動時に開く」に指定した画面を開く（自動復元）。
 */
import { openStation, haltIfUnavailable, haltIfFlapEdition, applyStationLinks } from '../common/station.js';
import { displayNowMs, isKiosk, dataSourceNotice } from '../core/timetable.js';
import { isRealClock, clockLabel } from '../core/time.js';
import { langFor } from '../core/schedule.js';
import { LcdScreen } from '../lcd/render.js';
import { lcdScreenContent } from '../lcd/content.js';
import { currentScreen, SCREEN_IDS } from './rotation.js';
import { scheduleOptions } from '../display/board.js';
import { setupFirstRun } from '../common/first-run.js';
import { onLongPress } from '../common/longpress.js';
import { applyInterior, restoreOnLaunch, toggleAutostart, autostartState } from '../common/interior.js';
import { startStationAudio } from '../audio/station-audio.js';
import { interiorStatusKey } from '../common/interior.js';
import { stationStorageKey } from '../stations/registry.js';

if (restoreOnLaunch()) await new Promise(() => {});

const params = new URLSearchParams(location.search);
const EMBED = params.has('embed');
const KIOSK = params.get('kiosk') === '1';
const FIXED = SCREEN_IDS.includes(params.get('screen')) ? params.get('screen') : null;
if (EMBED) document.body.classList.add('embed');

const station = openStation();
await haltIfUnavailable(station);
await haltIfFlapEdition(station);
const store = station.store;
store.subscribeExternal(window);
applyStationLinks(station);
/** 駅ごとの発車標デザイン仕様・画面構成 */
const LCD_SPEC = station.profile.lcd;

const stage = document.getElementById('stage');
stage.style.width = `${LCD_SPEC.width}px`;
stage.style.height = `${LCD_SPEC.height}px`;

const holders = {};
for (const id of SCREEN_IDS) {
  const h = document.createElement('div');
  h.className = 'screen';
  h.dataset.screen = id;
  stage.appendChild(h);
  holders[id] = h;
}
const lcd = {
  A: new LcdScreen(holders.A, LCD_SPEC.screens.A, LCD_SPEC),
  B: new LcdScreen(holders.B, LCD_SPEC.screens.B, LCD_SPEC),
};
// 画面C：Phase 1 の LED 発車標を運行情報表示として転用（別文書として常時動作させ、切替でリセットしない）
const ledFrame = document.createElement('iframe');
ledFrame.className = 'led-frame-c';
ledFrame.title = '運行情報表示（LED）';
ledFrame.tabIndex = -1;
ledFrame.src = station.link(`display.html?embed=1&view=info${KIOSK ? '&kiosk=1' : ''}`);
holders.C.appendChild(ledFrame);

/* ---------- 拡大縮小：論理解像度の盤面を画面に合わせて相似拡縮 ---------- */
function fitStage() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const s = Math.min(vw / LCD_SPEC.width, vh / LCD_SPEC.height);
  stage.style.transform = `scale(${s})`;
  stage.style.left = `${Math.round((vw - LCD_SPEC.width * s) / 2)}px`;
  stage.style.top = `${Math.round((vh - LCD_SPEC.height * s) / 2)}px`;
}
window.addEventListener('resize', fitStage);
// iOS Safari は向きを変えた直後に resize が古い寸法で届くことがあるため、少し待って測り直す
window.addEventListener('orientationchange', () => { setTimeout(fitStage, 150); setTimeout(fitStage, 600); });
fitStage();

/* ---------- 更新 ---------- */
let shown = null;
function tick() {
  const st = store.state;
  const real = Date.now();
  const now = displayNowMs(st, real, KIOSK);
  const lang = langFor(st.settings, real);
  const opts = scheduleOptions(st.settings);
  lcd.A.update(lcdScreenContent(LCD_SPEC.screens.A, st, now, lang, opts));
  lcd.B.update(lcdScreenContent(LCD_SPEC.screens.B, st, now, lang, opts));
  const cur = FIXED ? { id: FIXED, sequence: [FIXED] } : currentScreen(st, real);
  if (cur.id !== shown) {
    shown = cur.id;
    // 切替演出なし：表示・非表示を即時に切り替える（非表示画面もレイアウトを保持し更新を続ける）
    for (const id of SCREEN_IDS) holders[id].classList.toggle('active', id === cur.id);
    document.body.dataset.screen = cur.id;
  }
  document.body.dataset.lang = lang;
  document.body.dataset.sequence = cur.sequence.join('');
  const sim = document.getElementById('sim-badge');
  sim.hidden = EMBED || isKiosk(st, KIOSK) || st.settings.hideStatus === true || isRealClock(st.clock);
  if (!sim.hidden) sim.textContent = clockLabel(st.clock);
  const src = document.getElementById('source-badge');
  const notice = dataSourceNotice(st, 'ja');
  if (src.textContent !== notice) src.textContent = notice;
  src.hidden = EMBED || (st.settings.hideStatus === true && st.dataMode === 'real');
  src.dataset.mode = st.dataMode;
}

store.subscribe(() => tick());
setInterval(tick, 250);
tick();
// 書体の読込が済んだら文字幅を測り直す（読込前の代替書体で測った幅のままにしない）
function refit() {
  lcd.A.invalidate();
  lcd.B.invalidate();
  tick();
}
if (document.fonts) {
  if (document.fonts.ready) document.fonts.ready.then(refit);
  if (document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', refit);
}

/* ---------- 常設インテリア機能・音響 ---------- */
const interior = applyInterior(store, { embed: EMBED, statusKey: interiorStatusKey(stationStorageKey(station.id, station.editionId)) });
const audio = startStationAudio({ store, station, role: 'board', kiosk: KIOSK, embed: EMBED });

/* ---------- メニュー・全画面・スリープ防止 ---------- */
const ctrl = document.getElementById('ctrl');
let ctrlTimer = 0;

function toggleFullscreen() {
  const root = document.documentElement;
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    return;
  }
  const req = root.requestFullscreen || root.webkitRequestFullscreen;
  if (req) {
    const r = req.call(root);
    if (r && r.catch) r.catch(() => {});
  } else {
    alert('この端末のブラウザは全画面表示に対応していません。共有メニューから「ホーム画面に追加」して起動すると、アドレスバーなしで表示できます。');
  }
}

if (!EMBED) {
  document.body.addEventListener('click', () => {
    ctrl.hidden = false;
    clearTimeout(ctrlTimer);
    ctrlTimer = setTimeout(() => (ctrl.hidden = true), 6000);
  });
  ctrl.addEventListener('click', (e) => e.stopPropagation());
  // F キーのない端末（スマートフォン・タブレット）：画面を長押しすると設定メニューを開く（20 秒表示）
  onLongPress(document.body, () => {
    ctrl.hidden = false;
    clearTimeout(ctrlTimer);
    ctrlTimer = setTimeout(() => (ctrl.hidden = true), 20000);
  });
  document.getElementById('btn-fullscreen').addEventListener('click', () => {
    toggleFullscreen();
    interior.wakeNow();
  });
  const autoBtn = document.getElementById('btn-autostart');
  const renderAuto = () => {
    const on = autostartState().isThis;
    autoBtn.textContent = on ? '起動時に開く：この画面（解除）' : '起動時にこの画面を開く';
    autoBtn.setAttribute('aria-pressed', String(on));
  };
  autoBtn.addEventListener('click', () => {
    toggleAutostart();
    renderAuto();
  });
  renderAuto();
  document.getElementById('btn-close-ctrl').addEventListener('click', () => (ctrl.hidden = true));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'f' || e.key === 'F') toggleFullscreen();
  });
  setupFirstRun(store, { station, kiosk: KIOSK });
}

document.body.dataset.station = station.id;
window.__stationCoreBoard = { store, station: station.id, lcd, currentScreen: () => shown, audio, interior };
