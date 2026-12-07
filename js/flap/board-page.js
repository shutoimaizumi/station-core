/**
 * 反転フラップ式発車標（国鉄博多駅 1974年・暫定）の運転ページ
 *
 * 既存の仕組みを再利用する：
 *   - 状態の保存：core/store.js（駅×年代ごとのキー。博多駅の 'jnr1974' 年代）。状態の変更は store.update() だけ。
 *   - 時刻：core/time.js の時刻モード（現在時刻連動・手動・模擬）、core/timetable.js の boardTrains（営業日区切り・終電後の翌営業日）
 *   - 係員操作：timetable.updateActiveTrain と model の changePlatform / changeDestination / setStatus
 *   - 音響：audio/station-audio.js（自動放送・発車メロディー・簡易ランダム再生・夜間消音）。登録音源は端末の音源ライブラリを共用
 * このページ固有なのは、区画の選択・フラップの機構（engine.js）と描画（render-ref.js）・動作音の同期だけ。
 */
import { createStore } from '../core/store.js';
import { isNightMuted } from '../audio/config.js';
import { stationStorageKey } from '../stations/registry.js';
import { startStationAudio } from '../audio/station-audio.js';
import { autoPolicy } from '../audio/scheduler.js';
import { listSounds, getSoundData } from '../audio/library.js';
import { registerOffline } from '../common/offline.js';
import { applyInterior, interiorStatusKey, restoreOnLaunch } from '../common/interior.js';
import { PREFS_KEY, loadPrefs, savePrefs as writePrefs, normalizePrefs } from './prefs.js';
import { seedHakata1974 } from './seed.js';
import { clockLabel, isRealClock, rebaseClock, setSimTime, switchClockMode, secOfDayFromMs, formatHHMMSS, serviceDateOf } from '../core/time.js';
import { displayNowMs, updateActiveTrain, rolloverOps } from '../core/timetable.js';
import { changePlatform, changeDestination, setStatus } from '../core/model.js';
import { PLATFORMS } from '../core/masters.js';
import { FlapBoard } from './engine.js';
import { buildRefSpec, refRowData } from './ref-spec.js';
import { RefCanvasRenderer } from './render-ref.js';
import { FlapSound } from './sound.js';
import { HAKATA_1974, SECTIONS_1974, DESTS_1974, flapSectionDefs } from './hakata1974.js';
import { trainsBySection } from './board-model.js';
import { onLongPress } from '../common/longpress.js';

const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const KIOSK = q.get('kiosk') === '1';
const EMBED = q.has('embed');
const STATION = { id: HAKATA_1974.stationId, editionId: HAKATA_1974.editionId };

if (restoreOnLaunch()) await new Promise(() => {});

registerOffline(window);
const storage = window.localStorage;
const store = createStore(storage, { key: stationStorageKey(STATION.id, STATION.editionId) });
store.subscribeExternal(window);

/* ---------- 端末ごとの表示設定（状態ではない。操作卓と共用：js/flap/prefs.js） ---------- */
const prefs = loadPrefs(storage, location.search);
function savePrefs() {
  writePrefs(storage, prefs);
}

/* ---------- 初回：1974年の暫定ダイヤを試験用ダイヤとして登録 ---------- */
seedHakata1974(store, storage);
const interior = applyInterior(store, { embed: EMBED, statusKey: interiorStatusKey(stationStorageKey(STATION.id, STATION.editionId)) });

const nowMs = () => displayNowMs(store.state, Date.now(), KIOSK);

/* ---------- 盤の構築 ---------- */
const stage = $('stage');
let board = null;
let renderer = null;
let lastSig = '';
let curDefs = [];

function rebuild() {
  if (renderer) renderer.destroy();
  curDefs = flapSectionDefs(prefs.sections);
  const spec = buildRefSpec({ sections: curDefs, rows: prefs.rows, mech: { flipSec: 0.05 / prefs.speed } });
  board = new FlapBoard(spec, { seed: 1 });
  renderer = new RefCanvasRenderer(stage, spec, board);
  lastSig = '';
  refresh(true);
  renderer.render();
  fitSoon();
}

function currentRows() {
  return trainsBySection(store.state, nowMs(), prefs.sections, prefs.rows);
}

/** 表示内容を更新する。変更のあるユニットだけが回転する。instant：回転せずに置き換える（初回・復帰直後） */
function refresh(instant = false) {
  const rows = currentRows();
  const sig = JSON.stringify(rows);
  if (sig === lastSig && !instant) return rows;
  board.apply(refRowData(board.spec, rows), { stagger: instant ? 0 : undefined });
  lastSig = sig; // 適用に成功してから記録する（失敗したら次の周期で再試行）
  if (instant) {
    board.settle();
    renderer.invalidateAll();
    renderer.render();
  } else kick();
  return rows;
}

/* ---------- 回転の進行・動作音 ---------- */
const sound = new FlapSound();
let errTotal = 0;
let raf = 0;
let last = 0;
function kick() {
  if (!raf) {
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }
}
function soundAllowed() {
  const st = store.state;
  if (!sound.enabled) return false;
  if (isNightMuted(st.audio, secOfDayFromMs(Date.now()))) return false;
  const pol = autoPolicy(st.clock, KIOSK || st.settings.kiosk, st.audio);
  return pol === 'normal' || pol === 'fast-throttle';
}
function loop(ts) {
  raf = 0;
  const dt = Math.min(0.1, Math.max(0, (ts - last) / 1000));
  last = ts;
  try {
    const offs = [];
    board.step(dt, (u, off) => offs.push(off));
    renderer.render();
    if (offs.length && soundAllowed()) sound.play(offs, dt);
  } catch (e) {
    errTotal++; // 1 コマの失敗で止めない（続けば周期処理が盤を作り直す）
    console.error('flap frame', e);
  }
  if (board.busy) raf = requestAnimationFrame(loop);
}

/* ---------- 時刻・ステータス ---------- */
function syncClockUi() {
  const c = store.state.clock;
  const eff = KIOSK || store.state.settings.kiosk ? { ...c, mode: 'real' } : c;
  for (const b of document.querySelectorAll('#mode-seg button')) b.classList.toggle('on', b.dataset.mode === eff.mode);
  $('sim-rate').value = String(c.rate);
  $('btn-pause').setAttribute('aria-pressed', String(c.paused));
  const hide = store.state.settings.hideStatus;
  $('clock-label').textContent = `${hide ? '' : clockLabel(eff) + '　'}${formatHHMMSS(secOfDayFromMs(nowMs()))}`;
}
function setMode(mode) {
  store.update((s) => {
    s.clock = switchClockMode(s.clock, Date.now(), mode);
  });
}
$('mode-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (b) setMode(b.dataset.mode);
});
function parseTime() {
  const raw = $('sim-time').value.trim();
  return /^\d{3,4}$/.test(raw) ? `${raw.padStart(4, '0').slice(0, 2)}:${raw.padStart(4, '0').slice(2)}` : raw;
}
$('btn-set').addEventListener('click', () => {
  try {
    const mode = store.state.clock.mode === 'sim' ? 'sim' : 'manual';
    store.update((s) => {
      s.clock = setSimTime(s.clock, Date.now(), parseTime(), mode);
    });
    $('op-msg').textContent = '';
  } catch {
    $('op-msg').textContent = '時刻は HH:MM または HH:MM:SS で入力してください。';
  }
});
$('sim-rate').addEventListener('change', (e) => {
  store.update((s) => {
    s.clock = rebaseClock(s.clock, Date.now(), { rate: Number(e.target.value) });
  });
});
$('btn-pause').addEventListener('click', () => {
  store.update((s) => {
    s.clock = rebaseClock(s.clock, Date.now(), { paused: !s.clock.paused });
  });
});

/* ---------- 区画の選択・行数・速度 ---------- */
$('sec-sel').innerHTML = SECTIONS_1974.map((s) => `<label><input type="checkbox" data-sec="${s.id}"> ${s.title.replace('鹿児島線', '鹿児島')}${s.dir === 'sas' ? '' : ' ' + s.note}</label>`).join('');
function syncSecUi() {
  for (const c of document.querySelectorAll('#sec-sel input')) c.checked = prefs.sections.includes(c.dataset.sec);
  $('in-rows').value = String(prefs.rows);
  $('in-speed').value = String(prefs.speed);
}
$('sec-sel').addEventListener('change', () => {
  const ids = [...document.querySelectorAll('#sec-sel input')].filter((c) => c.checked).map((c) => c.dataset.sec);
  if (!ids.length) return syncSecUi();
  prefs.sections = SECTIONS_1974.map((s) => s.id).filter((x) => ids.includes(x));
  savePrefs();
  rebuild();
  fillOps();
});
$('in-rows').addEventListener('change', (e) => {
  prefs.rows = Number(e.target.value);
  savePrefs();
  rebuild();
  fillOps();
});
$('in-speed').addEventListener('change', (e) => {
  prefs.speed = Number(e.target.value);
  savePrefs();
  rebuild();
});

/* ---------- 係員操作（遅延・運休・番線変更・行先変更・接近・発車） ---------- */
let opRows = [];
function fillOps() {
  const rows = currentRows();
  opRows = [];
  const sel = $('op-train');
  const keep = sel.value;
  sel.innerHTML = '';
  for (const id of prefs.sections) {
    const sec = SECTIONS_1974.find((s) => s.id === id);
    for (const r of rows[id] || []) {
      opRows.push({ ...r, sec: id });
      const o = document.createElement('option');
      o.value = r.id;
      o.textContent = `${sec.title.replace('鹿児島線', '鹿児島')} ${r.dep} ${r.type}${r.name ? ' ' + r.name : ''} ${r.dest} ${r.plat}番`;
      sel.appendChild(o);
    }
  }
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
  syncOpFields(false);
}
/** 係員操作欄に最後に反映した列車の内容。定期更新（4 秒ごと）で、係員が選びかけの番線・行先を元に戻さないための照合用 */
let opSig = '';
function syncOpFields(force = true) {
  const r = opRows.find((x) => x.id === $('op-train').value);
  const sig = r ? [r.id, r.sec, r.plat, r.dest, r.cancelled].join('|') : '';
  if (!force && sig === opSig) return; // 列車・番線・行先が変わっていなければ、選択中の値をそのままにする
  opSig = sig;
  const plat = $('op-plat');
  const dest = $('op-dest');
  if (!plat.options.length) plat.innerHTML = PLATFORMS.map((p) => `<option>${p}</option>`).join('');
  dest.innerHTML = r ? DESTS_1974[r.sec].map((d) => `<option>${d}</option>`).join('') : '';
  if (r) {
    plat.value = r.plat;
    if (!r.cancelled) dest.value = r.dest;
  }
}
$('op-train').addEventListener('change', () => syncOpFields(true));
function op(fn) {
  const id = $('op-train').value;
  if (!id) return;
  const t = nowMs();
  store.update((s) => updateActiveTrain(s, id, (x) => fn(x, t), t));
  fillOps();
  refresh();
}
$('op-d5').addEventListener('click', () => op((t) => ({ ...t, delay: t.delay + 5 })));
$('op-d0').addEventListener('click', () => op((t) => ({ ...t, delay: 0 })));
$('op-cx').addEventListener('click', () => op((t) => ({ ...t, cancelled: !t.cancelled })));
$('op-plat-set').addEventListener('click', () => op((t) => changePlatform(t, $('op-plat').value)));
$('op-dest-set').addEventListener('click', () => op((t) => changeDestination(t, { ja: $('op-dest').value, en: '' })));
$('op-app').addEventListener('click', () => op((t, ms) => setStatus(t, 'approach', ms)));
$('op-dep').addEventListener('click', () => op((t, ms) => setStatus(t, 'departed', ms)));

/* ---------- 動作音（登録音源・標準の合成音）---------- */
const cache = new Map();
async function loadSoundList() {
  let list = [];
  try {
    list = await listSounds();
  } catch {
    list = [];
  }
  const sel = $('in-snd');
  sel.innerHTML = `<option value="">なし（無音）</option>${list.map((s) => `<option value="${s.id}">${String(s.name || s.id).replace(/</g, '&lt;')}</option>`).join('')}`;
  if (prefs.sound === 'builtin') prefs.sound = ''; // 旧版の標準の合成音の選択は無効（無音）
  sel.value = [...sel.options].some((o) => o.value === prefs.sound) ? prefs.sound : '';
}
async function applySoundSource() {
  if (!sound.ctx) return;
  let buf = null;
  if (prefs.sound && prefs.sound !== 'builtin') { // 登録音源だけ（読込に失敗したときは無音）
    if (cache.has(prefs.sound)) buf = cache.get(prefs.sound);
    else {
      try {
        const data = await getSoundData(prefs.sound);
        if (data) buf = await sound.ctx.decodeAudioData(data.slice(0));
      } catch {
        buf = null;
      }
      if (buf) cache.set(prefs.sound, buf);
    }
  }
  sound.setUserBuffer(buf);
  sound.enable();
}
$('in-snd').addEventListener('change', (e) => {
  prefs.sound = e.target.value;
  savePrefs();
  applySoundSource();
});
$('btn-sound').addEventListener('click', async () => {
  const on = $('btn-sound').getAttribute('aria-pressed') !== 'true';
  if (on) {
    if (!sound.enable()) return;
    await applySoundSource();
  } else sound.disable();
  prefs.soundOn = on;
  savePrefs();
  $('btn-sound').setAttribute('aria-pressed', String(on));
  $('btn-sound').textContent = on ? '動作音 ON' : '動作音 OFF';
});

/* ---------- 画面（全画面・操作部の非表示・寸法） ---------- */
function fit() {
  if (stage.clientWidth < 80 || stage.clientHeight < 80) return; // 非表示・読み込み直後などで大きさがないときは描かない
  renderer.resize(stage.clientWidth - 12, stage.clientHeight - 12);
  renderer.invalidateAll();
  renderer.render();
}
let fitTimer = 0;
function fitSoon() {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(fit, 30);
}
addEventListener('resize', fitSoon);
addEventListener('orientationchange', () => { setTimeout(fitSoon, 150); setTimeout(fitSoon, 600); });
$('btn-full').addEventListener('click', () => {
  interior.wakeNow(); // 全画面にしたときも画面を消灯させない（対応端末）
  const el = document.documentElement;
  const on = document.fullscreenElement || document.webkitFullscreenElement;
  if (on) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else (el.requestFullscreen || el.webkitRequestFullscreen || (() => {})).call(el);
});
function setHidden(h) {
  document.body.classList.toggle('hide-ui', h);
  fitSoon();
}
$('btn-hide').addEventListener('click', () => setHidden(true));
addEventListener('keydown', (e) => {
  if ((e.key === 'h' || e.key === 'H') && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) setHidden(!document.body.classList.contains('hide-ui'));
});
// 全画面にしたら操作部を隠し、全画面を終えたら元に戻す（隠した後は、ダブルクリック／タップまたは H キーで出せる）
let hiddenByFullscreen = false;
function onFullscreenChange() {
  const on = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  if (on && !document.body.classList.contains('hide-ui')) {
    hiddenByFullscreen = true;
    setHidden(true);
  } else if (!on && hiddenByFullscreen) {
    hiddenByFullscreen = false;
    setHidden(false);
  }
}
document.addEventListener('fullscreenchange', onFullscreenChange);
document.addEventListener('webkitfullscreenchange', onFullscreenChange);
// F・H キーのない端末：画面を長押しして操作部の表示・非表示を切り替える
onLongPress(document.body, () => setHidden(!document.body.classList.contains('hide-ui')));
stage.addEventListener('dblclick', () => setHidden(!document.body.classList.contains('hide-ui')));
if (KIOSK) document.body.classList.add('kiosk');
if (EMBED) document.body.classList.add('embed');
if (q.get('hide') === '1') document.body.classList.add('hide-ui');

/* ---------- 起動・周期処理 ---------- */
syncSecUi();
rebuild();
fillOps();
syncClockUi();
loadSoundList();
startStationAudio({ store, station: STATION, role: 'board', kiosk: KIOSK });

let lastTick = Date.now();
let errStreak = 0;
function tickBody() {
  const real = Date.now();
  const gap = real - lastTick;
  lastTick = real;
  // 営業日の切替：試験用ダイヤの係員操作を初期状態へ戻す
  if (store.state.opDate !== serviceDateOf(nowMs(), (Number(store.state.settings.dayStartHour) || 4) * 3600)) {
    store.update((s) => rolloverOps(s, nowMs()));
  }
  refresh(gap > 5000); // スリープ復帰・休止からの復帰：回転せずに現在の表示へ置き換える
  syncClockUi();
}
/** 常設運用：周期処理で例外が出ても止めない。続けて失敗したら盤を作り直す（回復できなければ再読み込み） */
function tick() {
  try {
    tickBody();
    errStreak = 0;
  } catch (e) {
    errTotal++;
    errStreak++;
    console.error('flap tick', e);
    try {
      if (errStreak === 3) rebuild();
      if (errStreak >= 12) location.reload();
    } catch {
      /* 次の周期で再試行 */
    }
  }
}
setInterval(tick, 500);
setInterval(fillOps, 4000);
store.subscribe((s, source) => {
  if (source === 'external') {
    refresh();
    fillOps();
    syncClockUi();
  }
});
/** 画面に戻ったとき（タブ切替・スリープ復帰・戻る進む）：描画を作り直して現在の表示へ置き換える */
function resumeView() {
  if (document.hidden) return;
  lastTick = 0; // 休止からの復帰として扱い、回転せずに置き換える
  tick();
  fitSoon();
  if (renderer) {
    renderer.invalidateAll();
    renderer.render();
  }
}
document.addEventListener('visibilitychange', resumeView);
addEventListener('pageshow', (e) => e.persisted && resumeView());
if (prefs.soundOn) {
  $('btn-sound').textContent = '動作音：ボタンを押して有効化';
}

/* ---------- 操作卓からの設定変更（同じブラウザ内。storage イベント） ---------- */
addEventListener('storage', (e) => {
  if (e.key !== PREFS_KEY) return;
  let raw = {};
  try {
    raw = JSON.parse(e.newValue || '{}');
  } catch {
    raw = {};
  }
  const n = normalizePrefs(raw);
  const layoutChanged = n.rows !== prefs.rows || n.speed !== prefs.speed || n.sections.join() !== prefs.sections.join();
  const soundChanged = n.sound !== prefs.sound;
  Object.assign(prefs, n);
  syncSecUi();
  if (soundChanged) {
    $('in-snd').value = [...$('in-snd').options].some((o) => o.value === prefs.sound) ? prefs.sound : '';
    applySoundSource();
  }
  if (layoutChanged) {
    rebuild();
    fillOps();
  }
});

window.__fb = { store, get board() { return board; }, get renderer() { return renderer; }, sound, prefs, interior, refresh, get errors() { return errTotal; }, rebuild, nowMs, ready: true };
