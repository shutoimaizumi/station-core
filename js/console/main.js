/**
 * 旅客案内操作卓（console.html）
 * すべての操作は store.update() を通して LocalStorage に保存され、
 * 発車案内表示画面へは storage イベントで即時に反映される。
 */
import { openStation, haltIfUnavailable, applyStationLinks, fillStationSelect, fillEditionSelect, isFlapEdition } from '../common/station.js';
import { initFlapPanel } from './flap-panel.js';
import { seedHakata1974, resetHakata1974Trains } from '../flap/seed.js';
import { DESTS_1974, sectionOf, HAKATA_1974 } from '../flap/hakata1974.js';
import { clockNow, setSimTime, rebaseClock, switchClockMode, clockLabel, isRealClock, CLOCK_MODE_LABELS, formatHHMMSS, secOfDayFromMs, normalizeHHMM, jstParts } from '../core/time.js';
import { TRAIN_TYPES, TRAIN_NAMES, DESTINATIONS, PLATFORMS, LINES, LINE_STATUS, lineIdsInUse, findType, findStatus, findTrainName, findDestination, findLine, inferLine } from '../core/masters.js';
import { trains1974 } from '../flap/hakata1974.js';
import { normalizeTrain, validateTrain, changePlatform, changeDestination, setStatus } from '../core/model.js';
import { sortTrains, isDeparted, expectedServiceSec } from '../core/schedule.js';
import { exportTimetableText, importTimetable, mergeTrains } from '../core/io.js';
import { scheduleOptions } from '../display/board.js';
import { currentScreen, isDisrupted, clampInterval } from '../board/rotation.js';
import { loadSampleTimetable, noAutoDemoKey } from '../core/demo.js';
import { initAudioPanel } from './audio-panel.js';
import { interiorStatusKey } from '../common/interior.js';
import { stationStorageKey } from '../stations/registry.js';
import { validHHMM } from '../audio/config.js';
import { activeTrains, updateActiveTrain, rolloverOps, isOpDateStale } from '../core/timetable.js';
import { initTimetablePanel } from './timetable-panel.js';
import { initMessagePanel } from './msg-panel.js';

// 駅ごとの保存先を使う（準備中の駅が指定された場合は案内のみを表示して停止）
const station = openStation();
await haltIfUnavailable(station);
const store = station.store;
store.subscribeExternal(window);
applyStationLinks(station);

const $ = (id) => document.getElementById(id);
fillStationSelect($('station-select'), station);
fillEditionSelect($('edition-select'), station);
/** 反転フラップ式の年代（1974年）：LCD・LED 用の画面を隠し、フラップ発車標の管理を出す */
const FLAP = isFlapEdition(station);
if (FLAP) {
  document.body.classList.add('ed-flap');
  seedHakata1974(store, localStorage);
  $('lnk-board').setAttribute('href', 'flap-board.html');
  $('lnk-board').textContent = 'フラップ発車標を開く';
  $('lnk-board').target = 'stationcore-flap';
  $('screen-ind').hidden = true;
}
let selectedId = null;
let editingId = null; // null = 新規
let lineFilter = 'all';

/* ======================= 共通 ======================= */
function nowMs() {
  return clockNow(store.state.clock, Date.now());
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function log(elId, text, kind = 'ok') {
  const el = $(elId);
  el.textContent = text;
  el.dataset.kind = kind;
}

// 係員操作の入口。実ダイヤでは営業日ごとの上書き、試験用ダイヤでは列車データを更新する
function updateTrain(id, fn) {
  const now = nowMs();
  store.update((s) => updateActiveTrain(s, id, fn, now));
}

function isReal() {
  return store.state.dataMode === 'real';
}

/** 操作卓で扱う列車（実ダイヤは当営業日に運転する列車） */
function currentTrains() {
  return activeTrains(store.state, nowMs());
}

function selectedTrain() {
  return currentTrains().find((t) => t.id === selectedId) || null;
}

/* ======================= タブ ======================= */
const tabs = [...document.querySelectorAll('.tab')];
const flapPanel = FLAP ? initFlapPanel({ store, log, esc }) : null;
function showTab(name) {
  for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.tab === name));
  for (const p of document.querySelectorAll('.tabpanel')) p.hidden = p.id !== `tab-${name}`;
  if (name === 'dia') renderClockControls();
  if (name === 'opinfo') fillOperationForm();
  if (name === 'view') renderViewControls();
  if (name === 'preview' || name === 'flap') loadLazyPreviews();
  if (name === 'flap' && flapPanel) flapPanel.render();
  layoutPreviews();
  if (name === 'msg') msgPanel.show();
  else msgPanel.hide();
  if (name === 'cfg') fillSettingsForm();
  if (name === 'tt') ttPanel.render();
  if (name === 'audio') {
    audioPanel.render();
    audioPanel.refreshSounds();
  }
}
tabs.forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
document.addEventListener('keydown', (e) => {
  const map = { F1: 'ops', F2: 'opinfo', F3: 'view', F4: 'preview', F5: 'dia', F6: 'msg', F7: 'cfg', F8: 'tt', F9: 'audio', F10: 'flap' };
  const btn = map[e.key] && document.querySelector(`.tab[data-tab="${map[e.key]}"]`);
  if (btn && btn.offsetParent !== null && !$('edit-dialog').open) {
    e.preventDefault();
    showTab(map[e.key]);
  }
});

/* ======================= システムバー ======================= */
function renderSysbar() {
  const st = store.state;
  const c = st.clock;
  $('clock-time').textContent = formatHHMMSS(secOfDayFromMs(nowMs()));
  const modeEl = $('clock-mode');
  modeEl.textContent = clockLabel(c);
  modeEl.dataset.mode = isRealClock(c) ? 'real' : c.mode;
  const eff = isRealClock(c) ? 'real' : c.mode;
  for (const b of $('sys-clock-seg').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.mode === eff));
  $('sys-station').textContent = FLAP ? HAKATA_1974.label : `${st.settings.stationName.ja}駅 在来線`;
  const dm = $('data-mode');
  dm.textContent = st.dataMode === 'real' ? '実ダイヤ' : '試験ダイヤ';
  dm.title = st.dataMode === 'real' ? '発車標は実ダイヤ（時刻表ベース）で表示中' : '発車標は試験用・手動ダイヤ（架空）で表示中';
  dm.dataset.mode = st.dataMode;
  $('save-state').textContent = st.revision ? `保存済 #${st.revision}` : '未保存';
  const cur = currentScreen(st, Date.now());
  $('screen-ind').textContent = `画面 ${cur.id}（${cur.sequence.join('→')}）`;
  $('screen-ind').dataset.alert = String(isDisrupted(st));
  $('tab-flag-op').hidden = !isDisrupted(st);
}

/* ======================= 列車一覧 ======================= */
function statusLabel(t, departed) {
  if (t.cancelled) return { text: '運休', cls: 's-cancel' };
  if (departed) return { text: '発車済', cls: 's-gone' };
  const s = findStatus(t.status);
  if (s.id === 'none') return { text: '', cls: '' };
  return { text: s.ja, cls: `s-${s.id}` };
}

function renderTable() {
  const st = store.state;
  const opts = scheduleOptions(st.settings);
  const now = nowMs();
  const hide = st.settings.hideDepartedInConsole;
  $('chk-hide-departed').checked = hide;
  const all = activeTrains(st, now);
  const sorted = sortTrains(all, opts.dayStartSec);
  const rows = [];
  let shown = 0;
  let nextMarked = false;
  for (const t of sorted) {
    if (lineFilter !== 'all' && t.line !== lineFilter) continue;
    const departed = isDeparted(t, now, opts);
    if (hide && departed) continue;
    shown += 1;
    const type = findType(t.type);
    const s = statusLabel(t, departed);
    const cls = [
      t.id === selectedId ? 'sel' : '',
      departed ? 'gone' : '',
      t.cancelled ? 'cancel' : '',
      !departed && !nextMarked ? 'next' : '',
    ].join(' ');
    if (!departed) nextMarked = true;
    let name = t.name.ja ? `${esc(t.name.ja)}${t.number ? `<span class="num">${t.number}</span>号` : ''}` : '';
    if (t.coupled) name += `<span class="coupled">＋${esc(t.coupled.name.ja)}</span>`;
    const plat = t.originalPlatform
      ? `<span class="plat-chg">${esc(t.platform)}</span><span class="plat-orig">${esc(t.originalPlatform)}</span>`
      : t.platform
        ? esc(t.platform)
        : '<span class="plat-unk" title="番線未確認">－</span>';
    rows.push(
      `<tr data-id="${esc(t.id)}" class="${cls}">` +
        `<td class="c-time num">${esc(t.dep)}</td>` +
        `<td class="c-line"><span class="line-tag line-${esc(t.line)}">${esc((findLine(t.line) || {}).short || '')}</span></td>` +
        `<td class="c-type"><span class="type-tag type-${esc(t.type)}">${esc(type ? type.ja : t.type)}</span></td>` +
        `<td class="c-no num">${esc(t.trainNo)}</td>` +
        `<td class="c-name">${name}</td>` +
        `<td class="c-dest">${esc(t.dest.ja)}${t.originalDest ? `<span class="plat-orig">${esc(t.originalDest.ja)}</span>` : ''}</td>` +
        `<td class="c-plat num">${plat}</td>` +
        `<td class="c-delay num">${t.delay ? `${t.delay}分` : ''}</td>` +
        `<td class="c-state"><span class="state ${s.cls}">${s.text}</span></td>` +
        `</tr>`,
    );
  }
  $('train-tbody').innerHTML = rows.join('');
  $('table-empty').hidden = all.length > 0 || isReal();
  $('table-empty-real').hidden = all.length > 0 || !isReal();
  $('train-count').textContent = `${shown} 本表示／全 ${all.length} 本${isReal() ? '（本日運転分）' : ''}`;
  // 実ダイヤでは時刻表そのものは操作卓から編集しない（一括登録で管理）
  $('btn-new').disabled = isReal();
  for (const b of $('line-filter').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.line === lineFilter));
}

$('train-tbody').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (!tr) return;
  selectedId = tr.dataset.id;
  renderAll();
});
$('train-tbody').addEventListener('dblclick', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (tr && !isReal()) openEditor(tr.dataset.id);
});
// 路線の絞り込みボタン：この駅で管理する路線から作る（博多駅は従来と同じ内容）
$('line-filter').innerHTML = [['all', '全線'], ...lineIdsInUse().map((id) => [id, findLine(id).short]), ['other', '対象外']]
  .map(([id, label]) => `<button type="button" data-line="${id}" aria-pressed="${id === 'all'}">${esc(label)}</button>`).join('');
$('line-filter').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-line]');
  if (!b) return;
  lineFilter = b.dataset.line;
  renderTable();
});
$('btn-empty-demo').addEventListener('click', () => applySample(true));
$('chk-hide-departed').addEventListener('change', (e) => {
  store.update((s) => {
    s.settings.hideDepartedInConsole = e.target.checked;
  });
});

/* ======================= 個別操作 ======================= */
function renderOps() {
  const t = selectedTrain();
  const body = $('op-body');
  body.classList.toggle('disabled', !t);
  for (const b of body.querySelectorAll('button')) b.disabled = !t;
  if (!t) {
    selectedId = null;
    $('sel-no').textContent = '未選択';
    $('op-summary').textContent = '一覧から列車を選択してください。';
    $('delay-out').textContent = '—';
    renderPlatformButtons(null);
    for (const b of $('status-seg').querySelectorAll('button')) b.setAttribute('aria-pressed', 'false');
    return;
  }
  const type = findType(t.type);
  $('sel-no').textContent = t.trainNo || '（列番なし）';
  const name = t.name.ja ? ` ${t.name.ja}${t.number ? `${t.number}号` : ''}` : '';
  const svc = expectedServiceSec(t, scheduleOptions(store.state.settings).dayStartSec);
  const expected = t.delay ? `（見込 ${formatHHMMSS(svc).slice(0, 5)}）` : '';
  $('op-summary').innerHTML =
    `<span class="sum-time num">${esc(t.dep)}</span>${expected ? `<span class="sum-exp">${esc(expected)}</span>` : ''}` +
    `<span class="type-tag type-${esc(t.type)}">${esc(type.ja)}</span>` +
    `<span class="sum-name">${esc(name)}</span><span class="sum-dest">${esc(t.dest.ja)}行</span>` +
    `<span class="sum-plat">${t.platform ? `${esc(t.platform)}番線` : '番線未確認'}${t.originalPlatform ? `（変更前 ${esc(t.originalPlatform)}）` : ''}</span>` +
    (t.originalDest ? `<span class="sum-exp">行先変更（元 ${esc(t.originalDest.ja)}）</span>` : '') +
    (t.coupled ? `<span class="sum-plat">併結 ${esc(t.coupled.name.ja)} ${esc(t.coupled.dest.ja)}行</span>` : '') +
    `<span class="line-tag line-${esc(t.line)}">${esc(findLine(t.line).short)}</span>` +
    (t.cancelled ? '<span class="sum-cancel">運休</span>' : '');
  $('delay-out').textContent = `${t.delay}分`;
  for (const b of $('status-seg').querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String(b.dataset.status === t.status));
    b.disabled = t.cancelled && b.dataset.status !== 'none';
  }
  $('btn-dest-restore').disabled = !t.originalDest;
  $('btn-edit').disabled = isReal();
  $('btn-delete').disabled = isReal();
  $('btn-cancel-toggle').textContent = t.cancelled ? '運休解除' : '運休設定';
  $('btn-cancel-toggle').classList.toggle('on', t.cancelled);
  renderPlatformButtons(t);
}

function renderPlatformButtons(t) {
  const set = new Set(PLATFORMS);
  if (t && t.platform) set.add(t.platform);
  const list = [...set].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
  $('plat-ctl').innerHTML =
    list
      .map((p) => {
        const cur = t && p === t.platform;
        const orig = t && p === t.originalPlatform;
        return `<button type="button" class="btn plat${cur ? ' cur' : ''}${orig ? ' orig' : ''}" data-plat="${esc(p)}" ${t ? '' : 'disabled'} aria-pressed="${cur}">${esc(p)}</button>`;
      })
      .join('') + `<button type="button" class="btn" id="btn-plat-restore" ${t && t.originalPlatform ? '' : 'disabled'}>元に戻す</button>`;
}

$('status-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-status]');
  if (!b || !selectedId) return;
  updateTrain(selectedId, (t) => setStatus(t, b.dataset.status, nowMs()));
});

document.querySelector('.delay-ctl').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-delay]');
  if (!b || !selectedId) return;
  const d = Number(b.dataset.delay);
  updateTrain(selectedId, (t) => ({ ...t, delay: d === 0 ? 0 : Math.min(999, Math.max(0, t.delay + d)) }));
});

$('plat-ctl').addEventListener('click', (e) => {
  if (!selectedId) return;
  if (e.target.id === 'btn-plat-restore') {
    updateTrain(selectedId, (t) => (t.originalPlatform ? { ...t, platform: t.originalPlatform, originalPlatform: null } : t));
    return;
  }
  const b = e.target.closest('button[data-plat]');
  if (b) updateTrain(selectedId, (t) => changePlatform(t, b.dataset.plat));
});

$('btn-cancel-toggle').addEventListener('click', () => {
  const t = selectedTrain();
  if (!t) return;
  if (!t.cancelled && !confirm(`${t.dep} ${t.dest.ja}行（${t.trainNo || '列番なし'}）を運休にします。よろしいですか。`)) return;
  updateTrain(t.id, (x) => ({ ...x, cancelled: !x.cancelled, status: 'none', statusAt: null }));
});

$('btn-edit').addEventListener('click', () => selectedId && !isReal() && openEditor(selectedId));

$('btn-dest-change').addEventListener('click', () => {
  const t = selectedTrain();
  const ja = $('op-dest').value.trim();
  if (!t || !ja) return;
  if (FLAP) {
    const sec = sectionOf(t);
    if (!sec || !(DESTS_1974[sec] || []).includes(ja)) {
      log('ops-log', `「${ja}」の羽根はこの区画にありません（変更できる行先：${(DESTS_1974[sec] || []).join('・')}）。`, 'err');
      return;
    }
  }
  const m = findDestination(ja);
  updateTrain(t.id, (x) => changeDestination(x, { ja, en: m ? m.en : '' }));
  $('op-dest').value = '';
});
$('btn-dest-restore').addEventListener('click', () => {
  const t = selectedTrain();
  if (t && t.originalDest) updateTrain(t.id, (x) => ({ ...x, dest: x.originalDest, originalDest: null }));
});

$('btn-delete').addEventListener('click', () => {
  const t = selectedTrain();
  if (!t || isReal()) return;
  if (!confirm(`${t.dep} ${t.dest.ja}行（${t.trainNo || '列番なし'}）を削除します。よろしいですか。`)) return;
  store.update((s) => {
    s.trains = s.trains.filter((x) => x.id !== t.id);
  });
  selectedId = null;
  renderAll();
});

/* ======================= 登録・編集ダイアログ ======================= */
function fillMasters() {
  $('f-type').innerHTML = TRAIN_TYPES.map((t) => `<option value="${t.id}">${esc(t.ja)}</option>`).join('');
  $('dl-names').innerHTML = TRAIN_NAMES.map((n) => `<option value="${esc(n.ja)}">`).join('');
  $('dl-dests').innerHTML = (FLAP ? [...new Set(Object.values(DESTS_1974).flat())].map((ja) => ({ ja, en: '' })) : DESTINATIONS).map((d) => `<option value="${esc(d.ja)}">${esc(d.en)}</option>`).join('');
  $('dl-platforms').innerHTML = PLATFORMS.map((p) => `<option value="${p}">`).join('');
  $('f-line').innerHTML = `<option value="">自動判定</option>` + LINES.filter((l) => l.id === 'other' || lineIdsInUse().includes(l.id)).map((l) => `<option value="${l.id}">${esc(l.ja)}</option>`).join('');
}

const form = $('edit-form');

function openEditor(id) {
  const t = id ? store.state.trains.find((x) => x.id === id) : null;
  editingId = t ? t.id : null;
  $('edit-title').textContent = t ? `列車 編集（${t.trainNo || t.dep}）` : '列車 新規登録';
  $('btn-edit-save').textContent = t ? '更新' : '登録';
  const v = t || normalizeTrain({}, { assignId: false });
  form.dep.value = v.dep;
  form.type.value = v.type;
  form.trainNo.value = v.trainNo;
  form.nameJa.value = v.name.ja;
  form.nameEn.value = v.name.en;
  form.number.value = v.number ?? '';
  form.destJa.value = v.dest.ja;
  form.destEn.value = v.dest.en;
  form.platform.value = v.platform;
  form.delay.value = v.delay;
  form.remarkJa.value = v.remark.ja;
  form.remarkEn.value = v.remark.en;
  form.cancelled.checked = v.cancelled;
  form.line.value = t ? v.line : '';
  form.cNameJa.value = v.coupled ? v.coupled.name.ja : '';
  form.cNumber.value = v.coupled && v.coupled.number !== null ? v.coupled.number : '';
  form.cDestJa.value = v.coupled ? v.coupled.dest.ja : '';
  $('edit-errors').innerHTML = '';
  const dlg = $('edit-dialog');
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', '');
  setTimeout(() => form.dep.focus(), 0);
}

function closeEditor() {
  const dlg = $('edit-dialog');
  if (typeof dlg.close === 'function') dlg.close();
  else dlg.removeAttribute('open');
}

// 愛称・行先を選んだら英語表記と種別を補完
form.nameJa.addEventListener('change', () => {
  const n = findTrainName(form.nameJa.value.trim());
  if (n) {
    if (!form.nameEn.value) form.nameEn.value = n.en;
    form.type.value = n.defaultType;
  } else if (!form.nameJa.value.trim()) {
    form.nameEn.value = '';
    form.number.value = '';
  }
});
form.destJa.addEventListener('change', () => {
  const d = findDestination(form.destJa.value.trim());
  if (d) form.destEn.value = d.en;
});
// "815" → "08:15" のような簡易入力
form.dep.addEventListener('blur', () => {
  const raw = form.dep.value.trim();
  if (/^\d{3,4}$/.test(raw)) {
    const s = raw.padStart(4, '0');
    form.dep.value = `${s.slice(0, 2)}:${s.slice(2)}`;
  }
  const n = normalizeHHMM(form.dep.value);
  if (n) form.dep.value = n;
});

$('btn-edit-cancel').addEventListener('click', closeEditor);

function coupledFromForm() {
  const name = form.cNameJa.value.trim();
  const dest = form.cDestJa.value.trim();
  if (!name && !dest) return null;
  const n = findTrainName(name);
  const d = findDestination(dest);
  return { name: { ja: name, en: n ? n.en : '' }, number: form.cNumber.value, dest: { ja: dest, en: d ? d.en : '' } };
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  form.dep.dispatchEvent(new Event('blur'));
  const base = editingId ? store.state.trains.find((x) => x.id === editingId) : null;
  const t = normalizeTrain(
    {
      ...(base || {}),
      id: editingId || '',
      dep: form.dep.value,
      type: form.type.value,
      trainNo: form.trainNo.value,
      name: { ja: form.nameJa.value, en: form.nameEn.value },
      number: form.nameJa.value.trim() ? form.number.value : null,
      dest: { ja: form.destJa.value, en: form.destEn.value },
      platform: form.platform.value,
      delay: form.delay.value || 0,
      remark: { ja: form.remarkJa.value, en: form.remarkEn.value },
      cancelled: form.cancelled.checked,
      line: form.line.value || '',
      coupled: coupledFromForm(),
    },
    { assignId: true },
  );
  if (!form.line.value) t.line = inferLine(t);
  // 編集で行先を変えた場合は行先変更として扱う（元の行先を保持）
  if (base && base.dest.ja !== t.dest.ja) {
    Object.assign(t, changeDestination({ ...t, dest: base.dest, originalDest: base.originalDest }, t.dest));
  }
  // 編集で番線を変えた場合は番線変更として扱う（元番線を保持）
  if (base && base.platform !== t.platform) {
    Object.assign(t, changePlatform({ ...t, platform: base.platform, originalPlatform: base.originalPlatform }, t.platform));
  }
  const errors = validateTrain(t);
  if (errors.length) {
    $('edit-errors').innerHTML = errors.map((x) => `<li>${esc(x)}</li>`).join('');
    return;
  }
  store.update((s) => {
    const i = s.trains.findIndex((x) => x.id === t.id);
    if (i >= 0) s.trains[i] = t;
    else s.trains.push(t);
    s.trains = sortTrains(s.trains, scheduleOptions(s.settings).dayStartSec);
  });
  selectedId = t.id;
  closeEditor();
  renderAll();
  scrollToSelected();
});

$('btn-new').addEventListener('click', () => !isReal() && openEditor(null));

function scrollToSelected() {
  const tr = document.querySelector(`#train-tbody tr[data-id="${CSS.escape(selectedId || '')}"]`);
  if (tr) tr.scrollIntoView({ block: 'nearest' });
}

/* ======================= ダイヤ管理：時計 ======================= */
const MODE_DESC = {
  real: '端末の実時刻を日本標準時（JST）として使います（初期設定。再読み込み・再起動後も保持されます）。端末のタイムゾーンには依存しません。',
  manual: '設定した時刻で止めます（確認・撮影用）。時刻の設定で時刻を変えられます。',
  sim: '設定した時刻から、倍率つきで進めます（動作確認・訓練用）。',
};

function renderClockControls() {
  const c = store.state.clock;
  const eff = isRealClock(c) ? 'real' : c.mode;
  for (const b of $('mode-seg').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.mode === eff));
  $('mode-desc').textContent = MODE_DESC[eff];
  $('sim-rate').value = String(c.rate);
  $('btn-sim-pause').textContent = c.paused ? '再開' : '一時停止';
  $('btn-sim-now').disabled = eff === 'real';
  $('sim-rate').disabled = eff !== 'sim';
  $('btn-sim-pause').disabled = eff !== 'sim';
  for (const el of document.querySelectorAll('[data-skip]')) el.disabled = eff === 'real';
  if (document.activeElement !== $('sim-time') && !$('sim-time').value) {
    $('sim-time').value = formatHHMMSS(secOfDayFromMs(nowMs()));
  }
}

function setClockMode(mode) {
  store.update((s) => {
    s.clock = switchClockMode(s.clock, Date.now(), mode);
  });
}
$('mode-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (b) setClockMode(b.dataset.mode);
});
$('sys-clock-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (b) setClockMode(b.dataset.mode);
});

function parseSimInput() {
  const raw = $('sim-time').value.trim();
  if (/^\d{3,4}$/.test(raw)) {
    const s = raw.padStart(4, '0');
    return `${s.slice(0, 2)}:${s.slice(2)}`;
  }
  return raw;
}

$('btn-sim-set').addEventListener('click', () => {
  const v = parseSimInput();
  try {
    // 現在時刻連動中に時刻を設定したときは、その時刻で止める（手動時刻設定）。手動・模擬はモードを保つ
    const mode = store.state.clock.mode === 'sim' ? 'sim' : 'manual';
    store.update((s) => {
      s.clock = setSimTime(s.clock, Date.now(), v, mode);
    });
    $('sim-time').value = formatHHMMSS(secOfDayFromMs(nowMs()));
    log('dia-log', `${CLOCK_MODE_LABELS[mode]}：時刻を ${v} に設定しました。`);
  } catch (err) {
    log('dia-log', '時刻は HH:MM または HH:MM:SS で入力してください。', 'err');
  }
});

// 現在時刻連動に戻す（模擬時刻・倍率は解除。ダイヤの選択は変わらない）
$('btn-sim-now').addEventListener('click', () => {
  setClockMode('real');
  $('sim-time').value = formatHHMMSS(secOfDayFromMs(Date.now()));
});

$('sim-rate').addEventListener('change', (e) => {
  store.update((s) => {
    s.clock = rebaseClock(s.clock, Date.now(), { rate: Number(e.target.value) });
  });
});

$('btn-sim-pause').addEventListener('click', () => {
  store.update((s) => {
    s.clock = rebaseClock(s.clock, Date.now(), { paused: !s.clock.paused });
  });
});

for (const b of document.querySelectorAll('[data-skip]')) {
  b.addEventListener('click', () => {
    const sec = Number(b.dataset.skip);
    store.update((s) => {
      const c = rebaseClock(s.clock, Date.now(), {});
      s.clock = { ...c, anchorSim: c.anchorSim + sec * 1000 };
    });
  });
}

/* ======================= ダイヤ管理：データ ======================= */
async function loadSample() {
  if (FLAP) return { trains: trains1974() }; // 1974年の暫定ダイヤ（時刻は架空）
  return loadSampleTimetable(undefined, station.profile.sampleUrl);
}

async function applySample(merge) {
  if (!merge && store.state.trains.length && !confirm('現在の列車をすべて削除し、サンプルダイヤ（架空）に置き換えます。よろしいですか。')) return;
  try {
    const r = await loadSample();
    store.update((s) => {
      s.trains = merge ? mergeTrains(s.trains, r.trains) : r.trains;
    });
    localStorage.removeItem(noAutoDemoKey(stationStorageKey(station.id, station.editionId)));
    selectedId = null;
    log('dia-log', `サンプルダイヤ（架空）を${merge ? '追加' : '置き換えて'}登録しました：${r.trains.length} 本`);
  } catch (err) {
    log('dia-log', `サンプルダイヤを読み込めませんでした（${err.message}）。ローカルファイルとして開いている場合は、Webサーバー経由で開いてください。`, 'err');
  }
}

$('btn-sample-replace').addEventListener('click', () => applySample(false));
$('btn-sample-merge').addEventListener('click', () => applySample(true));

function exportText() {
  return exportTimetableText(store.state.trains, { station: store.state.settings.stationName.ja });
}

$('btn-export').addEventListener('click', () => {
  const blob = new Blob([exportText()], { type: 'application/json' });
  const a = document.createElement('a');
  const d = jstParts(Date.now()); // 端末のタイムゾーンに依存せず日本標準時
  const stamp = `${d.year}${String(d.month).padStart(2, '0')}${String(d.day).padStart(2, '0')}-${String(d.hour).padStart(2, '0')}${String(d.minute).padStart(2, '0')}`;
  a.href = URL.createObjectURL(blob);
  a.download = `station-core-timetable-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  log('dia-log', `JSON を出力しました：${store.state.trains.length} 本`);
});

$('btn-export-text').addEventListener('click', () => {
  $('json-area').value = exportText();
  log('dia-log', '下欄に JSON を表示しました。全選択してコピーできます。');
});

function applyImport(text, sourceLabel) {
  const r = importTimetable(text);
  if (!r.trains.length) {
    log('dia-log', `読み込める列車がありません。${r.errors.slice(0, 5).join(' ／ ')}`, 'err');
    return;
  }
  const merge = $('chk-import-merge').checked;
  if (!merge && store.state.trains.length && !confirm(`現在の列車を ${sourceLabel} の内容（${r.trains.length} 本）に置き換えます。よろしいですか。`)) return;
  store.update((s) => {
    s.trains = merge ? mergeTrains(s.trains, r.trains) : r.trains;
  });
  selectedId = null;
  const warn = r.errors.length ? `／スキップ ${r.errors.length} 件：${r.errors.slice(0, 3).join(' ／ ')}` : '';
  log('dia-log', `${sourceLabel}から ${r.trains.length} 本を読み込みました${warn}`, r.errors.length ? 'warn' : 'ok');
}

$('file-import').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  applyImport(await f.text(), `ファイル「${f.name}」`);
  e.target.value = '';
});
$('btn-import-text').addEventListener('click', () => applyImport($('json-area').value, '入力欄'));

$('btn-clear-status').addEventListener('click', () => {
  store.update((s) => {
    s.trains = s.trains.map((t) => ({ ...t, status: 'none', statusAt: null }));
    // 実ダイヤの係員操作（状態）も解除する
    for (const [k, o] of Object.entries(s.overrides || {})) {
      delete o.status;
      delete o.statusAt;
      if (!Object.keys(o).length) delete s.overrides[k];
    }
  });
  log('dia-log', '全列車の状態を解除しました。');
});

$('btn-purge-departed').addEventListener('click', () => {
  const opts = scheduleOptions(store.state.settings);
  const now = nowMs();
  const n = store.state.trains.filter((t) => isDeparted(t, now, opts)).length;
  if (!n) {
    log('dia-log', '発車済みの列車はありません。');
    return;
  }
  if (!confirm(`発車済みの列車 ${n} 本を削除します。よろしいですか。`)) return;
  store.update((s) => {
    s.trains = s.trains.filter((t) => !isDeparted(t, now, opts));
  });
  log('dia-log', `発車済みの列車 ${n} 本を削除しました。`);
});

$('btn-clear-all').addEventListener('click', () => {
  if (!confirm('全列車を削除します。よろしいですか。')) return;
  store.update((s) => {
    s.trains = [];
  });
  // 利用者が意図して全削除した端末では、表示画面が試験用ダイヤを自動登録しない
  localStorage.setItem(noAutoDemoKey(stationStorageKey(station.id, station.editionId)), '1');
  selectedId = null;
  log('dia-log', '全列車を削除しました。');
});

/* ======================= 案内文 ======================= */
const msgPanel = initMessagePanel({ store, $, nowMs });

/* ======================= 設定 ======================= */
const cfg = $('cfg-form');
const intForm = $('int-form');
function fillInteriorForm() {
  const i = store.state.interior;
  intForm.keepAwake.checked = i.keepAwake;
  intForm.dimEnabled.checked = i.dim.enabled;
  if (document.activeElement !== intForm.dimFrom) intForm.dimFrom.value = i.dim.from;
  if (document.activeElement !== intForm.dimTo) intForm.dimTo.value = i.dim.to;
  if (document.activeElement !== intForm.dimLevel) intForm.dimLevel.value = i.dim.level;
  intForm.reloadEnabled.checked = i.dailyReload.enabled;
  if (document.activeElement !== intForm.reloadAt) intForm.reloadAt.value = i.dailyReload.at;
}
const WAKE_JA = {
  active: '有効（画面を消灯させません）',
  released: '解除されました（画面に触れると取り直します）',
  denied: 'ブラウザに拒否されました（省電力モード・電池残量などが原因のことがあります）',
  unsupported: '非対応のブラウザです（端末の自動ロックを「なし」にしてください）',
  off: '使用していません（設定が OFF）',
};
function renderCompat() {
  const yn = (b) => (b ? '対応' : '非対応');
  const rows = [];
  rows.push(['このブラウザ：画面スリープ抑止（Wake Lock）', yn('wakeLock' in navigator)]);
  rows.push(['このブラウザ：全画面表示', yn(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen)]);
  rows.push(['このブラウザ：音声出力（Web Audio）', yn(globalThis.AudioContext || globalThis.webkitAudioContext)]);
  rows.push(['このブラウザ：音源の保存（IndexedDB）', yn('indexedDB' in window)]);
  rows.push(['このブラウザ：オフライン（Service Worker）', yn('serviceWorker' in navigator)]);
  let board = null;
  try {
    board = JSON.parse(localStorage.getItem(interiorStatusKey(stationStorageKey(station.id, station.editionId))) || 'null');
  } catch {
    board = null;
  }
  if (board && Date.now() - board.at < 90000) {
    rows.push([`発車標の画面（${board.page}）：画面スリープ抑止`, board.wakeSupported ? WAKE_JA[board.wake] || board.wake : WAKE_JA.unsupported]);
  } else {
    rows.push(['発車標の画面：画面スリープ抑止', '発車標の画面が開かれていないため確認できません（同じ端末のブラウザで発車標を開くと表示されます）']);
  }
  $('int-compat').innerHTML = rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
  $('int-compat-note').textContent = '非対応の端末でも、表示は通常どおり続きます（機能だけが働きません）';
}
setInterval(() => {
  if (!$('tab-cfg').hidden) renderCompat();
}, 3000);

intForm.addEventListener('change', (ev) => {
  if (ev && ev.target === intForm.reloadEnabled && intForm.reloadEnabled.checked && store.state.audio.master) {
    if (!confirm('定時再読み込みを ON にします。再読み込みのたびにブラウザの仕様で音声再生の許可が失われ、発車標の画面を一度タップするまで音響が鳴らなくなります（表示は続きます）。よろしいですか。')) {
      intForm.reloadEnabled.checked = false;
      return;
    }
  }
  store.update((s) => {
    const i = s.interior;
    i.keepAwake = intForm.keepAwake.checked;
    i.dim.enabled = intForm.dimEnabled.checked;
    if (validHHMM(intForm.dimFrom.value)) i.dim.from = intForm.dimFrom.value;
    if (validHHMM(intForm.dimTo.value)) i.dim.to = intForm.dimTo.value;
    i.dim.level = Math.round(clampNum(intForm.dimLevel.value, 0, 90, i.dim.level));
    i.dailyReload.enabled = intForm.reloadEnabled.checked;
    if (validHHMM(intForm.reloadAt.value)) i.dailyReload.at = intForm.reloadAt.value;
  });
  log('int-log', '常設表示の設定を保存しました。');
});

function fillSettingsForm() {
  fillInteriorForm();
  renderCompat();
  const s = store.state.settings;
  cfg.stationJa.value = s.stationName.ja;
  cfg.stationEn.value = s.stationName.en;
  for (const k of ['boardRows', 'graceSec', 'departedHoldSec', 'dayStartHour', 'scrollDotsPerSec', 'glyphThreshold']) {
    cfg[k].value = s[k];
  }
  cfg.fontWeight.value = s.fontWeight;
  cfg.afterLastTrain.value = s.afterLastTrain;
  cfg.kiosk.checked = s.kiosk;
  cfg.hideStatus.checked = s.hideStatus === true;
}

function clampNum(v, min, max, def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function saveSettings() {
  const d = store.state.settings;
  store.update((s) => {
    s.settings = {
      ...s.settings,
      stationName: { ja: cfg.stationJa.value.trim() || d.stationName.ja, en: cfg.stationEn.value.trim() || d.stationName.en },
      boardRows: Math.round(clampNum(cfg.boardRows.value, 1, 10, d.boardRows)),
      graceSec: Math.round(clampNum(cfg.graceSec.value, 0, 600, d.graceSec)),
      departedHoldSec: Math.round(clampNum(cfg.departedHoldSec.value, 0, 600, d.departedHoldSec)),
      dayStartHour: Math.round(clampNum(cfg.dayStartHour.value, 0, 6, d.dayStartHour)),
      scrollDotsPerSec: Math.round(clampNum(cfg.scrollDotsPerSec.value, 8, 200, d.scrollDotsPerSec)),
      fontWeight: cfg.fontWeight.value === '400' ? '400' : '700',
      glyphThreshold: clampNum(cfg.glyphThreshold.value, 0.2, 0.7, d.glyphThreshold),
      afterLastTrain: cfg.afterLastTrain.value === 'blank' ? 'blank' : 'next',
      kiosk: cfg.kiosk.checked,
      hideStatus: cfg.hideStatus.checked,
    };
  });
}

$('btn-cfg-save').addEventListener('click', () => {
  saveSettings();
  fillSettingsForm();
  log('cfg-log', '設定を保存しました。');
});
// 設定は変更した時点で自動保存する（常設利用で保存忘れを防ぐ）
cfg.addEventListener('change', () => {
  saveSettings();
  log('cfg-log', '設定を自動保存しました。');
});

$('btn-reset-all').addEventListener('click', () => {
  if (!confirm('この駅の列車・運行情報・案内文・設定・時計をすべて初期状態に戻します（他の駅のデータは変わりません）。よろしいですか。')) return;
  store.reset();
  localStorage.removeItem(noAutoDemoKey(stationStorageKey(station.id, station.editionId)));
  selectedId = null;
  fillSettingsForm();
  log('cfg-log', '初期化しました。');
});

/* ======================= 表示確認（プレビュー） ======================= */
// 各画面を仮想解像度（data-vw × data-vh）で描かせ、枠の大きさに合わせて縮小表示する。
// 枠は残りの高さに追従して縮むため、操作ボタンを押し出さない。
function layoutPreviews() {
  for (const box of document.querySelectorAll('.preview-fit')) {
    const frame = box.querySelector('iframe');
    if (!frame || box.offsetParent === null) continue;
    const vw = Number(frame.dataset.vw);
    const vh = Number(frame.dataset.vh);
    const s = Math.min(box.clientWidth / vw, (box.clientHeight || Infinity) / vh);
    frame.style.width = `${vw}px`;
    frame.style.height = `${vh}px`;
    frame.style.transform = `scale(${s})`;
    frame.style.left = `${Math.max(0, (box.clientWidth - vw * s) / 2)}px`;
  }
}
window.addEventListener('resize', layoutPreviews);
if (window.ResizeObserver) {
  const ro = new ResizeObserver(() => layoutPreviews());
  for (const box of document.querySelectorAll('.preview-fit')) ro.observe(box);
}

function loadLazyPreviews() {
  for (const f of document.querySelectorAll('iframe[data-lazy]')) {
    if (!f.getAttribute('src')) f.setAttribute('src', f.dataset.lazy);
  }
}

$('mini-preview-sel').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-src]');
  if (!b) return;
  for (const x of $('mini-preview-sel').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
  $('preview').src = b.dataset.src;
});

/* ======================= 表示設定 ======================= */
function renderViewControls() {
  const st = store.state;
  for (const b of $('board-mode-seg').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.mode === st.board.mode));
  for (const b of $('lang-seg').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.lang === st.settings.langMode));
  if (document.activeElement !== $('board-interval')) $('board-interval').value = st.board.intervalSec;
  $('board-force-info').checked = st.board.forceInfo;
  if (document.activeElement !== $('lang-ja-sec')) $('lang-ja-sec').value = st.settings.langJaSec;
  if (document.activeElement !== $('lang-en-sec')) $('lang-en-sec').value = st.settings.langEnSec;
  const cur = currentScreen(st, Date.now());
  $('view-now').textContent = `表示中：画面${cur.id}　巡回：${cur.sequence.join(' → ')}　次の切替まで ${Math.ceil(cur.remainMs / 1000)} 秒`;
}

$('board-mode-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (b) store.update((s) => void (s.board.mode = b.dataset.mode));
});
$('btn-interval-save').addEventListener('click', () => {
  const v = clampInterval($('board-interval').value);
  store.update((s) => void (s.board.intervalSec = v));
  $('board-interval').value = v;
  log('view-log', `切替間隔を ${v} 秒にしました。`);
});
$('board-force-info').addEventListener('change', (e) => store.update((s) => void (s.board.forceInfo = e.target.checked)));
$('lang-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-lang]');
  if (b) store.update((s) => void (s.settings.langMode = b.dataset.lang));
});
$('btn-lang-save').addEventListener('click', () => {
  const ja = Math.round(clampNum($('lang-ja-sec').value, 1, 60, 6));
  const en = Math.round(clampNum($('lang-en-sec').value, 1, 60, 4));
  store.update((s) => {
    s.settings.langJaSec = ja;
    s.settings.langEnSec = en;
  });
  log('view-log', `日英自動切替を 日本語${ja}秒／英語${en}秒 にしました。`);
});

/* ======================= 運行情報 ======================= */
function buildOperationForm() {
  $('opline-grid').innerHTML = lineIdsInUse().map((id) => {
    const l = findLine(id);
    return `<div class="opline" data-line="${id}">
      <h3>${esc(l.ja)}<span class="hint">${esc(l.dirJa)}</span></h3>
      <div class="seg opline-status" role="group" aria-label="${esc(l.ja)} 運行状況">
        ${LINE_STATUS.map((s) => `<button type="button" data-status="${s.id}">${esc(s.ja)}</button>`).join('')}
      </div>
      <div class="opline-fields">
        <label class="field"><span class="field-label">原因（日本語）</span><input type="text" data-k="reasonJa" maxlength="20" placeholder="例：大雨"></label>
        <label class="field"><span class="field-label">原因（英語）</span><input type="text" data-k="reasonEn" maxlength="40" placeholder="e.g. heavy rain"></label>
        <label class="field"><span class="field-label">運転再開見込み</span><input type="text" data-k="eta" maxlength="5" inputmode="numeric" placeholder="15:30"></label>
      </div>
    </div>`;
  }).join('');
  for (const seg of document.querySelectorAll('.opline-status')) {
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-status]');
      if (!b) return;
      for (const x of seg.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
    });
  }
}

function fillOperationForm() {
  const op = store.state.operation;
  for (const box of document.querySelectorAll('.opline')) {
    const l = op.lines[box.dataset.line];
    for (const b of box.querySelectorAll('.opline-status button')) b.setAttribute('aria-pressed', String(b.dataset.status === l.status));
    box.querySelector('[data-k=reasonJa]').value = l.reason.ja;
    box.querySelector('[data-k=reasonEn]').value = l.reason.en;
    box.querySelector('[data-k=eta]').value = l.resumeEta;
  }
}

$('btn-op-save').addEventListener('click', () => {
  const lines = {};
  for (const box of document.querySelectorAll('.opline')) {
    const pressed = box.querySelector('.opline-status button[aria-pressed="true"]');
    const eta = box.querySelector('[data-k=eta]').value.trim();
    lines[box.dataset.line] = {
      status: pressed ? pressed.dataset.status : 'normal',
      reason: { ja: box.querySelector('[data-k=reasonJa]').value.trim(), en: box.querySelector('[data-k=reasonEn]').value.trim() },
      resumeEta: normalizeHHMM(eta) || '',
    };
  }
  store.update((s) => {
    s.operation.lines = lines;
  });
  fillOperationForm();
  log('op-log', '運行状況を反映しました。');
});

$('btn-op-normal').addEventListener('click', () => {
  store.update((s) => {
    for (const id of lineIdsInUse()) s.operation.lines[id] = { status: 'normal', reason: { ja: '', en: '' }, resumeEta: '' };
    s.operation.simulated = false;
  });
  fillOperationForm();
  log('op-log', '全線を平常運転に戻しました。');
});

// 模擬輸送障害で変更した列車の元の遅延時分は operation.simDelays に保持し、解除時に戻す
$('btn-sim-disrupt').addEventListener('click', () => {
  const now = nowMs();
  const eta = formatHHMMSS(secOfDayFromMs(now + 60 * 60 * 1000)).slice(0, 5);
  const opts = scheduleOptions(store.state.settings);
  store.update((s) => {
    s.operation.simulated = true;
    s.operation.lines.kagoshima_down = { status: 'suspended', reason: { ja: '架空の設備点検', en: 'a simulated inspection' }, resumeEta: eta };
    const saved = s.operation.simDelays || {};
    let n = 0;
    const targets = sortTrains(activeTrains(s, now), opts.dayStartSec).filter((t) => t.line === 'kagoshima_down' && !isDeparted(t, now, opts)).slice(0, 6);
    for (const t of targets) {
      n += 1;
      if (!(t.id in saved)) saved[t.id] = t.delay;
      const d = Math.max(t.delay, 15 + n * 5);
      updateActiveTrain(s, t.id, (x) => ({ ...x, delay: d }), now);
    }
    s.operation.simDelays = saved;
  });
  fillOperationForm();
  log('op-log', `模擬輸送障害を発生させました（鹿児島本線下り 運転見合わせ、再開見込 ${eta}）。`, 'warn');
});

$('btn-sim-clear').addEventListener('click', () => {
  store.update((s) => {
    const saved = s.operation.simDelays || {};
    s.operation.simulated = false;
    s.operation.simDelays = {};
    for (const id of lineIdsInUse()) s.operation.lines[id] = { status: 'normal', reason: { ja: '', en: '' }, resumeEta: '' };
    const now = nowMs();
    for (const [id, d] of Object.entries(saved)) updateActiveTrain(s, id, (x) => ({ ...x, delay: d }), now);
  });
  fillOperationForm();
  log('op-log', '模擬輸送障害を解除しました。');
});

/* ======================= 描画 ======================= */
function renderAll() {
  layoutPreviews();
  renderSysbar();
  $('dia-count').textContent = `試験用ダイヤ 登録 ${store.state.trains.length} 本${isReal() ? '（現在は実ダイヤを表示中）' : ''}`;
  if (!$('tab-tt').hidden) ttPanel.render();
  if (!$('tab-audio').hidden) audioPanel.render();
  renderTable();
  renderOps();
  if (!$('tab-dia').hidden) renderClockControls();
  if (!$('tab-view').hidden) renderViewControls();
}

const audioPanel = initAudioPanel({ store, station, currentTrains, log, esc });
const ttPanel = initTimetablePanel({ store, station, nowMs, log, esc, onModeChange: () => (selectedId = null) });
store.subscribe(() => renderAll());
fillMasters();
buildOperationForm();
renderAll();

// 時計表示は毎秒、一覧（発車済み判定）は 5 秒ごとに更新
let lastTableMinute = -1;
// 営業日が変わったら、試験用ダイヤの係員操作（遅延・運休・状態）を初期状態に戻す（表示画面は状態を書き込まないため操作卓が行う）
function rolloverCheck() {
  if (!store.state.opDate || isOpDateStale(store.state, nowMs())) store.update((s) => rolloverOps(s, nowMs()));
}
rolloverCheck();
setInterval(() => {
  rolloverCheck();
  renderSysbar();
  if (!$('tab-view').hidden) renderViewControls();
  const m = Math.floor(nowMs() / 5000);
  if (m !== lastTableMinute) {
    lastTableMinute = m;
    renderTable();
  }
}, 250);

// 発車標・LED表示のメニューから開いたとき（?from=board|display）は、同じ端末で元の画面へ戻れるリンクを出す
{
  const from = new URLSearchParams(location.search).get('from');
  const back = $('lnk-back');
  if (back && (from === 'board' || from === 'display')) {
    back.setAttribute('href', station.link(`${from}.html`));
    back.hidden = false;
  }
}
// ?tab=cfg などで開いたときは、そのタブを表示する（F キーのない端末から設定画面を開くため）
{
  const want = new URLSearchParams(location.search).get('tab');
  if (want && tabs.some((t) => t.dataset.tab === want && t.offsetParent !== null)) showTab(want);
}
window.__stationCoreConsole = { store, audioPanel };
