/**
 * 操作卓「F9 音響」タブ
 *
 * 音声設定の変更（store.update 経由で保存し、発車標へ反映）、音源ライブラリ（IndexedDB）の管理、
 * 音源の割り当て、手動放送・試聴、発車標側の音響の状態表示を行う。
 */
import {
  ANNOUNCE_MODES,
  AUDIO_CHANNELS,
  ANNOUNCE_KINDS,
  DEPARTURE_MODES,
  SOUND_KINDS,
  BUILTIN_SOUNDS,
  DEFAULT_TEMPLATES,
  TIMING_LIMITS,
  normalizeRule,
  validHHMM,
  resolveSound,
  migrateAudioConfig,
} from '../audio/config.js';
import { MANUAL_PRIORITY, PREEMPTIBLE_FROM } from '../audio/queue.js';
import { DEPARTURE_PRIORITY, DEPARTURE_MAX_WAIT_SEC, autoPolicy, POLICY_LABELS } from '../audio/scheduler.js';
import { announcementPlan, textPlan } from '../audio/texts.js';
import { BUILTIN_READINGS, effectiveReadings, normalizeReadings, validReading, READING_LIMITS } from '../audio/reading.js';
import { listSounds, addSound, removeSound } from '../audio/library.js';
import { startStationAudio } from '../audio/station-audio.js';
import { initRandomPanel } from './random-panel.js';
import { TRAIN_TYPES, findLine, findType, TARGET_LINE_IDS } from '../core/masters.js';
import { sortTrains } from '../core/schedule.js';
import { jstParts, clockLabel } from '../core/time.js';

/** 試聴用の架空の列車（実在の列車・ダイヤではない） */
const EXAMPLE_TRAINS = [
  { id: 'example:local', label: '架空の例：普通 試験駅行き 3番', t: { type: 'local', name: { ja: '' }, number: null, dep: '09:10', dest: { ja: '久留米' }, platform: '3', originalPlatform: null, delay: 0, cancelled: false } },
  { id: 'example:ltd', label: '架空の例：特急 ソニック12号 大分行き 5番', t: { type: 'ltd_exp', name: { ja: 'ソニック' }, number: 12, dep: '09:20', dest: { ja: '大分' }, platform: '5', originalPlatform: null, delay: 0, cancelled: false } },
  { id: 'example:rapid', label: '架空の例：快速 直方行き 2番', t: { type: 'rapid', name: { ja: '' }, number: null, dep: '09:30', dest: { ja: '直方' }, platform: '2', originalPlatform: null, delay: 0, cancelled: false } },
];

const RESULT_JA = {
  play: '鳴らしています',
  queued: '順番待ちに入れました',
  preempt: '割り込んで鳴らしています',
  duplicate: 'すでに鳴動中・順番待ちです',
  dropped: '順番待ちがいっぱいのため省略しました',
  sent: '発車標へ送りました（発車標側で音響が有効な場合に鳴ります）',
  locked: 'この画面ではまだ音を出せません。「この操作卓で音を出せるようにする」を押してください',
  disabled: '音響全体または該当する区分が OFF です',
};

export function initAudioPanel({ store, station, currentTrains, log, esc }) {
  const $ = (id) => document.getElementById(id);
  const audio = startStationAudio({ store, station, role: 'console', ui: false });
  const engine = audio.engine;
  const randomPanel = initRandomPanel({ store, audio, log });
  let sounds = [];
  let peerTimer = 0;

  const patch = (fn) => store.update((s) => void fn(s.audio));
  const splitList = (v) => String(v || '').split(/[\s,、，]+/).map((x) => x.trim()).filter(Boolean);

  /* ---------- 構築 ---------- */
  $('au-mode').innerHTML = ANNOUNCE_MODES.map((m) => `<button type="button" data-v="${m.id}">${esc(m.ja)}</button>`).join('');
  $('au-dep-mode').innerHTML = DEPARTURE_MODES.map((m) => `<button type="button" data-v="${m.id}">${esc(m.ja)}</button>`).join('');
  $('au-f-types').innerHTML = TRAIN_TYPES.map((t) => `<label class="chk"><input type="checkbox" data-type="${t.id}">${esc(t.ja)}</label>`).join('');
  $('au-f-lines').innerHTML = TARGET_LINE_IDS.map((id) => `<label class="chk"><input type="checkbox" data-line="${id}">${esc(findLine(id).ja)}</label>`).join('');
  $('au-kinds').innerHTML = ANNOUNCE_KINDS.map((k) => `<label class="chk"><input type="checkbox" data-kind="${k.id}">${esc(k.ja)}</label>`).join('');
  $('au-channels').innerHTML = AUDIO_CHANNELS.map(
    (c) => `<div class="au-ch" data-ch="${c.id}">
      <span class="au-ch-name">${esc(c.ja)}</span>
      <div class="seg"><button type="button" data-v="off">OFF</button><button type="button" data-v="on">ON</button></div>
      <label class="au-vol"><span class="field-label">音量</span><input type="range" min="0" max="100" step="5" data-vol="${c.id}"><output class="num"></output></label>
    </div>`,
  ).join('');
  $('au-templates').innerHTML = ANNOUNCE_KINDS.map(
    (k) => `<div class="au-tpl"><label class="field"><span class="field-label">${esc(k.ja)}</span><textarea rows="2" maxlength="300" data-tpl="${k.id}" placeholder="${esc(DEFAULT_TEMPLATES[k.id])}"></textarea></label>
      <div class="inline"><button type="button" class="btn" data-tpl-preview="${k.id}">試聴</button><button type="button" class="btn" data-tpl-reset="${k.id}">標準の文面に戻す</button></div></div>`,
  ).join('');
  $('au-r-kind').innerHTML = SOUND_KINDS.map((k) => `<option value="${k.id}">${esc(k.ja)}</option>`).join('');
  $('au-r-type').innerHTML = `<option value="">すべて</option>${TRAIN_TYPES.map((t) => `<option value="${t.id}">${esc(t.ja)}</option>`).join('')}`;
  $('au-tpl-scope').textContent = `保存先：${station.station ? station.station.name.ja : ''}駅・${station.edition ? station.edition.label.ja : ''}`;
  $('au-rules-scope').textContent = `保存先：${station.station ? station.station.name.ja : ''}駅・${station.edition ? station.edition.label.ja : ''}`;
  const manualButtons = [
    ...ANNOUNCE_KINDS.map((k) => ({ id: k.id, ja: k.ja })),
    { id: 'bell', ja: '発車ベル' },
    { id: 'melody', ja: '発車メロディー' },
  ];
  $('au-m-actions').innerHTML = manualButtons.map((b) => `<button type="button" class="btn" data-manual="${b.id}">${esc(b.ja)}</button>`).join('');
  $('au-priority').innerHTML = [
    ['0（最優先・割り込み）', '手動放送'],
    ...ANNOUNCE_KINDS.filter((k) => k.priority < DEPARTURE_PRIORITY).map((k) => [`${k.priority}`, `${k.ja}（待ち ${k.maxWaitSec} 秒まで）`]),
    [`${DEPARTURE_PRIORITY}`, `発車メロディー・発車ベル（待ち ${DEPARTURE_MAX_WAIT_SEC} 秒まで）`],
    ...ANNOUNCE_KINDS.filter((k) => k.priority > DEPARTURE_PRIORITY).map((k) => [`${k.priority}`, `${k.ja}（待ち ${k.maxWaitSec} 秒まで${k.priority >= PREEMPTIBLE_FROM ? '・割り込まれる' : ''}）`]),
    ['対象外', 'フラップ動作音（重ねて鳴らす）'],
  ]
    .map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`)
    .join('');
  void MANUAL_PRIORITY;

  /* ---------- 状態の表示 ---------- */
  function setSeg(id, v) {
    for (const b of $(id).querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === v));
  }

  function renderVoices() {
    const sel = $('au-voice');
    const want = store.state.audio.announce.voice;
    const voices = engine.japaneseVoices();
    const opts = [`<option value="">端末の既定（日本語）${voices.length ? '' : '：日本語の声が見つかりません'}</option>`];
    for (const v of voices) opts.push(`<option value="${esc(v.voiceURI)}">${esc(v.name)}${v.localService ? '' : '（オンライン）'}</option>`);
    if (want && !voices.some((v) => v.voiceURI === want)) opts.push(`<option value="${esc(want)}">${esc(want)}（この端末にありません）</option>`);
    const html = opts.join('');
    if (sel.dataset.html !== html) {
      sel.innerHTML = html;
      sel.dataset.html = html;
    }
    sel.value = want;
  }

  function fillIfIdle(el, v) {
    if (document.activeElement !== el) el.value = v;
  }

  function render() {
    const a = store.state.audio;
    randomPanel.render();
    renderLibrary();
    setSeg('au-master', a.master ? 'on' : 'off');
    setSeg('au-output', a.output);
    setSeg('au-mode', a.announce.mode);
    setSeg('au-dep-mode', a.departure.mode);
    $('au-night').checked = a.night.enabled;
    $('au-fast-sim').checked = a.fastSim === true;
    fillIfIdle($('au-night-from'), a.night.from);
    fillIfIdle($('au-night-to'), a.night.to);
    for (const c of AUDIO_CHANNELS) {
      const row = $('au-channels').querySelector(`[data-ch="${c.id}"]`);
      for (const b of row.querySelectorAll('.seg button')) b.setAttribute('aria-pressed', String((b.dataset.v === 'on') === a.channels[c.id].enabled));
      const r = row.querySelector('input[type=range]');
      fillIfIdle(r, a.channels[c.id].volume);
      row.querySelector('output').textContent = String(a.channels[c.id].volume);
    }
    $('au-filter').hidden = a.announce.mode !== 'custom';
    for (const el of $('au-f-types').querySelectorAll('input')) el.checked = a.announce.filter.types.includes(el.dataset.type);
    for (const el of $('au-f-lines').querySelectorAll('input')) el.checked = a.announce.filter.lines.includes(el.dataset.line);
    fillIfIdle($('au-f-platforms'), a.announce.filter.platforms.join(' '));
    fillIfIdle($('au-f-trainnos'), a.announce.filter.trainNos.join(' '));
    for (const el of $('au-kinds').querySelectorAll('input')) el.checked = a.announce.kinds[el.dataset.kind];
    fillIfIdle($('au-t-approach'), a.announce.timing.approachSec);
    fillIfIdle($('au-t-guidance'), a.announce.timing.guidanceSec);
    fillIfIdle($('au-t-notice'), a.announce.timing.noticeLeadSec);
    fillIfIdle($('au-delaymin'), a.announce.delayMin);
    $('au-chime').checked = a.announce.chime;
    fillIfIdle($('au-rate'), a.announce.rate);
    fillIfIdle($('au-pitch'), a.announce.pitch);
    fillIfIdle($('au-gap'), a.announce.gapSec);
    $('au-builtin-readings').checked = a.announce.useBuiltinReadings;
    for (const el of $('au-templates').querySelectorAll('textarea')) fillIfIdle(el, a.announce.templates[el.dataset.tpl]);
    fillIfIdle($('au-dep-offset'), a.departure.startOffsetSec);
    fillIfIdle($('au-dep-bell'), a.departure.bellDurationSec);
    $('au-dep-filter').checked = a.departure.useFilter;
    renderVoices();
    renderRules();
    renderManualTrains();
    renderReadings();
    renderState();
  }

  function soundName(id) {
    const b = BUILTIN_SOUNDS.find((x) => x.id === id);
    if (b) return b.ja;
    const s = sounds.find((x) => x.id === id);
    return s ? s.name : `${id}（この端末にありません：標準音で代替）`;
  }

  function renderState() {
    const a = store.state.audio;
    const own = engine.status();
    const peers = audio.peers().filter((p) => p.role === 'board');
    const lead = peers.find((p) => p.leader);
    const rows = [['音響全体', a.master ? 'ON' : 'OFF（消音）']];
    rows.push(['時刻モードと自動放送', `${clockLabel(store.state.clock)}：${POLICY_LABELS[autoPolicy(store.state.clock, store.state.settings.kiosk, a)]}`]);
    if (a.output === 'board') {
      if (!lead) rows.push(['発車標側', peers.length ? '音を鳴らす担当の画面を決めています' : '音を鳴らす発車標の画面が開かれていません（この端末のブラウザ内）']);
      else rows.push(['発車標側', `${lead.unlocked ? '音声出力 有効' : '音声出力 未許可（発車標の画面に一度触れてください）'}${lead.night ? '・夜間消音中' : ''}${lead.playing ? `・鳴動中：${lead.playing}` : ''}${lead.waiting ? `・順番待ち ${lead.waiting}` : ''}`]);
      if (lead) rows.push(['発車標側の音声合成', lead.tts ? lead.voice || '日本語の声なし' : '非対応']);
    } else {
      rows.push(['この操作卓', `${own.unlocked ? '音声出力 有効' : '音声出力 未許可（下のボタンを押してください）'}${own.playing ? `・鳴動中：${own.playing}` : ''}`]);
    }
    rows.push(['この操作卓の音声合成', own.tts ? own.voice || '日本語の声なし' : '非対応']);
    if (own.lastError) rows.push(['最後の警告', own.lastError]);
    const html = rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
    if ($('au-state').innerHTML !== html) $('au-state').innerHTML = html;
  }

  async function refreshSounds() {
    try {
      sounds = await listSounds();
    } catch (e) {
      sounds = [];
      log('au-log', `音源の一覧を読めませんでした（${e.message}）`, 'error');
    }
    renderLibrary();
    renderRuleSoundOptions();
    renderRules();
    randomPanel.setSounds(sounds);
  }

  function renderLibrary() {
    const rows = [
      ...(store.state.audio.random.enabled ? [] : BUILTIN_SOUNDS).map((b) => ({ id: b.id, name: b.ja, kind: b.kind, dur: '-', size: '-', builtin: true })),
      ...sounds.map((s) => ({ id: s.id, name: s.name, kind: '', dur: `${s.duration} 秒`, size: `${(s.size / 1024 / 1024).toFixed(2)}MB`, builtin: false })),
    ];
    $('au-lib').innerHTML = `<thead><tr><th>音源</th><th>長さ</th><th>大きさ</th><th></th></tr></thead><tbody>${rows
      .map(
        (r) => `<tr data-id="${esc(r.id)}"><td>${esc(r.name)}</td><td class="num">${esc(r.dur)}</td><td class="num">${esc(r.size)}</td>
        <td class="au-act"><button type="button" class="btn" data-preview="${esc(r.id)}" data-kind="${esc(r.kind || 'melody')}">試聴</button>${r.builtin ? '' : `<button type="button" class="btn btn-danger" data-remove="${esc(r.id)}">削除</button>`}</td></tr>`,
      )
      .join('')}</tbody>`;
  }

  function renderRuleSoundOptions() {
    const kind = $('au-r-kind').value;
    const b = BUILTIN_SOUNDS.filter((x) => x.kind === kind);
    $('au-r-sound').innerHTML = [...b.map((x) => `<option value="${x.id}">${esc(x.ja)}</option>`), ...sounds.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`)].join('');
  }

  function renderRules() {
    const rules = store.state.audio.rules;
    const kindJa = (k) => (SOUND_KINDS.find((x) => x.id === k) || {}).ja || k;
    $('au-rules').innerHTML = rules.length
      ? `<thead><tr><th>用途</th><th>番線</th><th>種別</th><th>音源</th><th>範囲</th><th></th></tr></thead><tbody>${rules
          .map(
            (r) => `<tr><td>${esc(kindJa(r.kind))}</td><td>${esc(r.platform || 'すべて')}</td><td>${esc(r.type ? findType(r.type).ja : 'すべて')}</td><td>${esc(soundName(r.soundId))}</td>
            <td class="num">${r.startSec || r.endSec ? `${r.startSec}〜${r.endSec || '最後'} 秒` : '全体'}</td>
            <td class="au-act"><button type="button" class="btn" data-preview="${esc(r.soundId)}" data-kind="${r.kind}" data-start="${r.startSec}" data-end="${r.endSec}">試聴</button><button type="button" class="btn btn-danger" data-rule-del="${esc(r.id)}">削除</button></td></tr>`,
          )
          .join('')}</tbody>`
      : '<tbody><tr><td class="empty">割り当てはありません（すべて標準音で鳴らします）</td></tr></tbody>';
  }

  function trainOptions() {
    const list = sortTrains(currentTrains().filter((t) => t.status !== 'departed'));
    const real = list.map(
      (t) => `<option value="${esc(t.id)}">${esc(t.dep)} ${esc(findType(t.type).ja)}${t.name.ja ? ` ${esc(t.name.ja)}${t.number ? `${t.number}号` : ''}` : ''} ${esc(t.dest.ja)}行 ${esc(t.platform)}番${t.cancelled ? '（運休）' : ''}${t.delay ? `（${t.delay}分遅れ）` : ''}</option>`,
    );
    const ex = EXAMPLE_TRAINS.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`);
    return { real, ex };
  }
  function renderManualTrains() {
    const { real, ex } = trainOptions();
    for (const [id, withExamples] of [['au-m-train', false], ['au-p-train', true], ['au-dep-train', true]]) {
      const sel = $(id);
      const keep = sel.value;
      const html = [...real, ...(withExamples ? ex : [])].join('') || '<option value="">列車がありません</option>';
      if (sel.dataset.html !== html) {
        sel.innerHTML = html;
        sel.dataset.html = html;
        if (keep) sel.value = keep;
      }
    }
  }

  /** 試聴・手動放送に使う列車（架空の例を含む） */
  function pickTrain(selectId, kind = '') {
    const v = $(selectId).value;
    const ex = EXAMPLE_TRAINS.find((x) => x.id === v);
    const base = ex ? structuredClone(ex.t) : currentTrains().find((x) => x.id === v);
    if (!base) return null;
    const t = structuredClone(base);
    t.id = t.id || v;
    t.trainNo = t.trainNo || '';
    t.line = t.line || 'kagoshima_down';
    let note = '';
    if (kind === 'platform' && !t.originalPlatform) {
      t.originalPlatform = String((Number(t.platform) || 1) % 8 + 1);
      note = `（番線変更の例として、変更前の番線を仮に ${t.originalPlatform} 番としています）`;
    }
    if (kind === 'delay' && !(t.delay > 0)) {
      t.delay = 10;
      note = '（遅延の例として、遅れを仮に 10 分としています）';
    }
    return { train: t, note };
  }

  /** 読み仮名辞書 */
  function renderReadings() {
    const a = store.state.audio.announce;
    const ent = Object.entries(a.readings);
    $('au-readings').innerHTML = ent.length
      ? `<thead><tr><th>表記</th><th>読み</th><th></th></tr></thead><tbody>${ent
          .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td><td class="au-act"><button type="button" class="btn btn-danger" data-rd-del="${esc(k)}">削除</button></td></tr>`)
          .join('')}</tbody>`
      : '<tbody><tr><td class="empty">利用者辞書は空です（標準辞書だけを使います）</td></tr></tbody>';
    const html = `<thead><tr><th>表記</th><th>読み</th></tr></thead><tbody>${Object.entries(BUILTIN_READINGS)
      .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`)
      .join('')}</tbody>`;
    if ($('au-builtin-list').dataset.html !== html) {
      $('au-builtin-list').innerHTML = html;
      $('au-builtin-list').dataset.html = html;
    }
  }

  /* ---------- 操作 ---------- */
  $('au-master').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const on = b.dataset.v === 'on';
    if (on && !store.state.audio.master && !confirm('音響を ON にします。区分ごとの ON/OFF・放送対象の設定に従って音が鳴ります。よろしいですか。')) return;
    patch((a) => (a.master = on));
    if (on) engine.unlock();
    log('au-log', on ? '音響を ON にしました。' : '音響を OFF（消音）にしました。');
  });
  $('au-output').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    patch((a) => (a.output = b.dataset.v === 'console' ? 'console' : 'board'));
    if (b.dataset.v === 'console') engine.unlock();
  });
  $('au-mode').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) patch((a) => (a.announce.mode = b.dataset.v));
  });
  $('au-dep-mode').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) patch((a) => (a.departure.mode = b.dataset.v));
  });
  $('au-channels').addEventListener('click', (e) => {
    const b = e.target.closest('.seg button');
    if (!b) return;
    const id = b.closest('[data-ch]').dataset.ch;
    patch((a) => (a.channels[id].enabled = b.dataset.v === 'on'));
  });
  $('au-channels').addEventListener('input', (e) => {
    const r = e.target.closest('input[type=range]');
    if (r) r.parentElement.querySelector('output').textContent = r.value;
  });
  $('au-channels').addEventListener('change', (e) => {
    const r = e.target.closest('input[type=range]');
    if (r) patch((a) => (a.channels[r.dataset.vol].volume = Math.max(0, Math.min(100, Number(r.value) || 0))));
  });

  const num = (el, [min, max], def) => {
    const n = Number(el.value);
    return Number.isFinite(n) && el.value !== '' ? Math.max(min, Math.min(max, Math.round(n))) : def;
  };
  const bind = (id, fn, ev = 'change') => $(id).addEventListener(ev, () => fn($(id)));
  bind('au-night', (el) => patch((a) => (a.night.enabled = el.checked)));
  bind('au-fast-sim', (el) => patch((a) => (a.fastSim = el.checked)));
  bind('au-night-from', (el) => validHHMM(el.value) && patch((a) => (a.night.from = el.value)));
  bind('au-night-to', (el) => validHHMM(el.value) && patch((a) => (a.night.to = el.value)));
  bind('au-t-approach', (el) => patch((a) => (a.announce.timing.approachSec = num(el, TIMING_LIMITS.approachSec, a.announce.timing.approachSec))));
  bind('au-t-guidance', (el) => patch((a) => (a.announce.timing.guidanceSec = num(el, TIMING_LIMITS.guidanceSec, a.announce.timing.guidanceSec))));
  bind('au-t-notice', (el) => patch((a) => (a.announce.timing.noticeLeadSec = num(el, TIMING_LIMITS.noticeLeadSec, a.announce.timing.noticeLeadSec))));
  bind('au-delaymin', (el) => patch((a) => (a.announce.delayMin = num(el, TIMING_LIMITS.delayMin, a.announce.delayMin))));
  bind('au-dep-offset', (el) => patch((a) => (a.departure.startOffsetSec = num(el, TIMING_LIMITS.startOffsetSec, a.departure.startOffsetSec))));
  bind('au-dep-bell', (el) => patch((a) => (a.departure.bellDurationSec = num(el, TIMING_LIMITS.bellDurationSec, a.departure.bellDurationSec))));
  bind('au-dep-filter', (el) => patch((a) => (a.departure.useFilter = el.checked)));
  bind('au-chime', (el) => patch((a) => (a.announce.chime = el.checked)));
  bind('au-voice', (el) => patch((a) => (a.announce.voice = el.value)));
  bind('au-rate', (el) => {
    const n = Number(el.value);
    if (Number.isFinite(n)) patch((a) => (a.announce.rate = Math.max(0.5, Math.min(2, Math.round(n * 10) / 10))));
  });
  bind('au-f-platforms', (el) => patch((a) => (a.announce.filter.platforms = splitList(el.value).map((x) => x.slice(0, 4)))));
  bind('au-f-trainnos', (el) => patch((a) => (a.announce.filter.trainNos = splitList(el.value).map((x) => x.slice(0, 8).toUpperCase()))));
  $('au-f-types').addEventListener('change', () =>
    patch((a) => (a.announce.filter.types = [...$('au-f-types').querySelectorAll('input:checked')].map((x) => x.dataset.type))),
  );
  $('au-f-lines').addEventListener('change', () =>
    patch((a) => (a.announce.filter.lines = [...$('au-f-lines').querySelectorAll('input:checked')].map((x) => x.dataset.line))),
  );
  $('au-kinds').addEventListener('change', (e) => {
    const el = e.target.closest('input[data-kind]');
    if (el) patch((a) => (a.announce.kinds[el.dataset.kind] = el.checked));
  });
  $('au-templates').addEventListener('change', (e) => {
    const el = e.target.closest('textarea[data-tpl]');
    if (el) patch((a) => (a.announce.templates[el.dataset.tpl] = el.value.replace(/\s*\n\s*/g, '').slice(0, 300)));
  });

  $('btn-au-unlock').addEventListener('click', () => {
    engine.unlock();
    log('au-log', engine.supported ? 'この操作卓で音を出せるようにしました。' : 'この端末のブラウザは Web Audio API に対応していません。', engine.supported ? 'ok' : 'error');
  });
  $('btn-au-stop').addEventListener('click', () => {
    audio.stop();
    log('au-log', '鳴動中の音を止めました（発車標側にも停止を送りました）。');
  });

  /* ---------- 音源ライブラリ ---------- */
  $('au-rights').addEventListener('change', () => ($('au-file').disabled = !$('au-rights').checked));
  $('au-file').addEventListener('change', async () => {
    const f = $('au-file').files[0];
    $('au-file').value = '';
    if (!f) return;
    if (!$('au-rights').checked) return;
    engine.unlock();
    log('au-log', `${f.name} を確認しています…`);
    try {
      const meta = await addSound(f, (buf) => engine.decodeCheck(buf));
      log('au-log', `${meta.name}（${meta.duration} 秒）を登録しました。`);
      await refreshSounds();
    } catch (e) {
      log('au-log', `登録できませんでした：${e.message}`, 'error');
    }
  });

  function preview(soundId, kind, startSec = 0, endSec = 0) {
    engine.unlock();
    engine.enqueue({
      key: `test|${Date.now()}`,
      kind: kind === 'chime' || kind === 'flap' ? 'test' : 'test',
      channel: 'melody',
      soundId,
      soundKind: kind,
      startSec,
      endSec,
      priority: MANUAL_PRIORITY,
      maxWaitSec: 10,
      label: `試聴 ${soundName(soundId)}`,
    });
    log('au-log', `試聴：${soundName(soundId)}（この操作卓で再生。音量は「発車メロディー・発車ベル」の設定）`);
  }

  document.getElementById('tab-audio').addEventListener('click', async (e) => {
    const p = e.target.closest('[data-preview]');
    if (p) {
      if (store.state.audio.random.enabled) {
        randomPanel.playTrial(p.dataset.preview, 70, soundName(p.dataset.preview)); // 簡易モードでは標準音を鳴らさない
        return;
      }
      preview(p.dataset.preview, p.dataset.kind, Number(p.dataset.start) || 0, Number(p.dataset.end) || 0);
      return;
    }
    const rm = e.target.closest('[data-remove]');
    if (rm) {
      const id = rm.dataset.remove;
      const used = store.state.audio.rules.filter((r) => r.soundId === id).length;
      if (!confirm(`音源「${soundName(id)}」をこの端末から削除します。${used ? `割り当て ${used} 件は標準音で代替されます。` : ''}よろしいですか。`)) return;
      try {
        await removeSound(id);
        randomPanel.forget(id);
        log('au-log', '音源を削除しました。');
      } catch (err) {
        log('au-log', `削除できませんでした（${err.message}）`, 'error');
      }
      await refreshSounds();
      return;
    }
    const rd = e.target.closest('[data-rule-del]');
    if (rd) {
      if (!confirm('この割り当てを削除します。よろしいですか。')) return;
      patch((a) => (a.rules = a.rules.filter((r) => r.id !== rd.dataset.ruleDel)));
      return;
    }
    const m = e.target.closest('[data-manual]');
    if (m) manual(m.dataset.manual);
  });

  /* ---------- 割り当て ---------- */
  $('au-r-kind').addEventListener('change', renderRuleSoundOptions);
  $('btn-au-rule-add').addEventListener('click', () => {
    const r = normalizeRule({
      kind: $('au-r-kind').value,
      platform: $('au-r-platform').value,
      type: $('au-r-type').value,
      soundId: $('au-r-sound').value,
      startSec: $('au-r-start').value,
      endSec: $('au-r-end').value,
    });
    if (!r) {
      log('au-rule-log', '用途と音源を選んでください。', 'error');
      return;
    }
    if (r.platform && !/^[0-9]{1,2}[A-Za-z]?$/.test(r.platform)) {
      log('au-rule-log', '番線は数字（例：3）で入力してください。', 'error');
      return;
    }
    if (r.endSec && r.endSec <= r.startSec) {
      log('au-rule-log', '終了は開始より後にしてください。', 'error');
      return;
    }
    const dup = store.state.audio.rules.find((x) => x.kind === r.kind && x.platform === r.platform && x.type === r.type);
    if (dup && !confirm('同じ条件の割り当てがあります。置き換えますか。')) return;
    patch((a) => (a.rules = [...a.rules.filter((x) => !(x.kind === r.kind && x.platform === r.platform && x.type === r.type)), r]));
    log('au-rule-log', '割り当てを追加しました。');
  });

  /* ---------- 手動放送 ---------- */
  function manual(kind) {
    const pk = pickTrain('au-m-train', kind);
    if (!pk) {
      log('au-m-log', '列車を選んでください。', 'error');
      return;
    }
    const t = pk.train;
    if (kind === 'platform' && !t.originalPlatform) {
      log('au-m-log', 'この列車は番線変更されていません。', 'warn');
      return;
    }
    const item =
      kind === 'bell' || kind === 'melody'
        ? { key: `manual|${Date.now()}`, kind: 'departure', mode: kind, channel: 'melody', priority: MANUAL_PRIORITY, maxWaitSec: 30, train: t, label: `手動 ${kind === 'bell' ? '発車ベル' : '発車メロディー'} ${t.dep}` }
        : { key: `manual|${Date.now()}`, kind, channel: 'announcement', priority: MANUAL_PRIORITY, maxWaitSec: 30, train: t, label: `手動 ${t.dep} ${t.dest.ja}` };
    send(item, kind === 'bell' || kind === 'melody' ? '' : announcementPlan(kind, t, store.state.audio.announce).text);
  }
  function send(item, shown = '') {
    if (store.state.audio.output === 'console') engine.unlock();
    const r = audio.manual(item);
    log('au-m-log', `${shown ? `「${shown}」` : item.label}：${RESULT_JA[r] || r}`, r === 'disabled' || r === 'locked' ? 'warn' : 'ok');
  }
  $('btn-au-m-text').addEventListener('click', () => {
    const text = $('au-m-text').value.trim();
    if (!text) return;
    const plan = textPlan(text, store.state.audio.announce);
    send({ key: `manual|${Date.now()}`, kind: 'text', channel: 'announcement', priority: MANUAL_PRIORITY, maxWaitSec: 30, segments: plan.segments, label: '手動 任意の文' }, plan.text);
  });

  /* ---------- 放送文の試聴・辞書・書き出し ---------- */
  function showPreview(plan, note = '') {
    const spoken = plan.segments.map((g) => `${g.text}${g.gapSec > 0 ? `　〔間 ${g.gapSec} 秒〕` : ''}`).join('\n');
    $('au-preview').innerHTML = `<div><b>表示用の文</b>：${esc(plan.text)} ${esc(note)}</div><div><b>読み上げ用の文</b>（読み仮名辞書・間を適用）：<br>${esc(spoken).replace(/\n/g, '<br>')}</div>`;
  }

  function previewTemplate(kind) {
    const pk = pickTrain('au-p-train', kind);
    if (!pk) {
      log('au-tpl-log', '試聴に使う列車を選んでください。', 'error');
      return;
    }
    const plan = announcementPlan(kind, pk.train, store.state.audio.announce);
    showPreview(plan, pk.note);
    if (!engine.supported) {
      log('au-tpl-log', 'この端末のブラウザは Web Audio API に対応していません。', 'error');
      return;
    }
    engine.unlock();
    engine.enqueue({ key: `preview|${Date.now()}`, kind, channel: 'announcement', priority: MANUAL_PRIORITY, maxWaitSec: 10, train: pk.train, label: `試聴 ${kind}` });
    log('au-tpl-log', `試聴：${(ANNOUNCE_KINDS.find((k) => k.id === kind) || {}).ja}（この操作卓で再生${engine.status().voice ? `、声：${engine.status().voice}` : '、日本語の声が見つかりません'}）`, engine.status().voice ? 'ok' : 'warn');
  }

  $('au-templates').addEventListener('click', (e) => {
    const pv = e.target.closest('[data-tpl-preview]');
    if (pv) previewTemplate(pv.dataset.tplPreview);
    const rs = e.target.closest('[data-tpl-reset]');
    if (rs) {
      patch((a) => (a.announce.templates[rs.dataset.tplReset] = ''));
      log('au-tpl-log', '標準の文面に戻しました。');
    }
  });

  bind('au-pitch', (el) => {
    const n = Number(el.value);
    if (Number.isFinite(n) && el.value !== '') patch((a) => (a.announce.pitch = Math.max(0.5, Math.min(2, Math.round(n * 10) / 10))));
  });
  bind('au-gap', (el) => {
    const n = Number(el.value);
    if (Number.isFinite(n) && el.value !== '') patch((a) => (a.announce.gapSec = Math.max(0, Math.min(3, Math.round(n * 10) / 10))));
  });
  bind('au-builtin-readings', (el) => patch((a) => (a.announce.useBuiltinReadings = el.checked)));

  $('btn-au-rd-add').addEventListener('click', () => {
    const surface = $('au-rd-surface').value.trim();
    const reading = $('au-rd-reading').value.trim();
    if (!surface || !reading) {
      log('au-rd-log', '表記と読みを入力してください。', 'error');
      return;
    }
    if (surface.length > READING_LIMITS.surface || reading.length > READING_LIMITS.reading) {
      log('au-rd-log', `長すぎます（表記 ${READING_LIMITS.surface} 文字、読み ${READING_LIMITS.reading} 文字まで）。`, 'error');
      return;
    }
    if (!validReading(reading)) {
      log('au-rd-log', '読みはひらがな・カタカナで入力してください。', 'error');
      return;
    }
    if (Object.keys(store.state.audio.announce.readings).length >= READING_LIMITS.entries && !(surface in store.state.audio.announce.readings)) {
      log('au-rd-log', `登録は ${READING_LIMITS.entries} 件までです。`, 'error');
      return;
    }
    patch((a) => (a.announce.readings[surface] = reading));
    $('au-rd-surface').value = '';
    $('au-rd-reading').value = '';
    log('au-rd-log', `「${surface}」を「${reading}」と読むよう登録しました（表示は変わりません）。`);
  });
  $('btn-au-rd-test').addEventListener('click', () => {
    const reading = $('au-rd-reading').value.trim() || Object.values(store.state.audio.announce.readings)[0] || '';
    if (!reading) {
      log('au-rd-log', '試聴する読みを入力してください。', 'error');
      return;
    }
    engine.unlock();
    engine.enqueue({ key: `preview|${Date.now()}`, kind: 'text', channel: 'announcement', priority: MANUAL_PRIORITY, maxWaitSec: 10, segments: [{ text: reading, gapSec: 0 }], label: '試聴 読み' });
    log('au-rd-log', `「${reading}」を読み上げます（この操作卓で再生）。`);
  });
  $('au-readings').addEventListener('click', (e) => {
    const d = e.target.closest('[data-rd-del]');
    if (d) patch((a) => delete a.announce.readings[d.dataset.rdDel]);
  });

  $('btn-au-tpl-export').addEventListener('click', () => {
    const a = store.state.audio.announce;
    const data = {
      format: 'stationcore-announce',
      version: 1,
      stationId: station.id || '',
      edition: station.editionId || '',
      exportedAt: new Date().toISOString(),
      announce: { templates: a.templates, readings: a.readings, useBuiltinReadings: a.useBuiltinReadings, rate: a.rate, pitch: a.pitch, gapSec: a.gapSec, chime: a.chime, kinds: a.kinds, timing: a.timing, delayMin: a.delayMin },
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `stationcore-announce-${station.id || 'station'}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    log('au-tpl-log', '放送文・読み仮名を書き出しました（声は端末ごとに異なるため含みません）。');
  });
  $('au-tpl-file').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!data || data.format !== 'stationcore-announce' || !data.announce) throw new Error('放送文・読み仮名の書き出しファイルではありません');
      const n = migrateAudioConfig({ announce: data.announce }).announce;
      const label = `${data.stationId || '不明な駅'}${data.edition ? `（${data.edition}）` : ''}`;
      if (!confirm(`「${label}」の放送文・読み仮名・タイミングを、この駅・年代へ読み込みます（現在の放送文・読み仮名辞書は置き換わります）。よろしいですか。`)) return;
      patch((a) => {
        a.announce.templates = n.templates;
        a.announce.readings = n.readings;
        a.announce.useBuiltinReadings = n.useBuiltinReadings;
        a.announce.rate = n.rate;
        a.announce.pitch = n.pitch;
        a.announce.gapSec = n.gapSec;
        a.announce.chime = n.chime;
        a.announce.kinds = n.kinds;
        a.announce.timing = n.timing;
        a.announce.delayMin = n.delayMin;
      });
      log('au-tpl-log', '読み込みました。');
    } catch (err) {
      log('au-tpl-log', `読み込めませんでした（${err.message}）`, 'error');
    }
  });

  function previewDeparture(mode) {
    const pk = pickTrain('au-dep-train');
    const train = pk ? pk.train : null;
    const sound = resolveSound(store.state.audio.rules, mode, train);
    preview(sound.soundId, mode, sound.startSec, sound.endSec);
    log('au-dep-log', `${mode === 'bell' ? '発車ベル' : '発車メロディー'}を試聴：${soundName(sound.soundId)}${train ? `（${train.platform}番・${findType(train.type).ja}の割り当てを反映）` : ''}`);
  }
  $('btn-au-dep-bell').addEventListener('click', () => previewDeparture('bell'));
  $('btn-au-dep-melody').addEventListener('click', () => previewDeparture('melody'));
  void jstParts;
  void effectiveReadings;
  void normalizeReadings;

  audio.onStatus(() => {
    if (!document.getElementById('tab-audio').hidden) renderState();
  });

  return {
    render() {
      render();
      audio.ping();
      clearInterval(peerTimer);
      peerTimer = setInterval(() => {
        if (document.getElementById('tab-audio').hidden) clearInterval(peerTimer);
        else {
          renderState();
          renderVoices();
          renderManualTrains();
        }
      }, 2000);
    },
    refreshSounds,
    audio,
  };
}
