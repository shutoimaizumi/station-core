/**
 * 画面ごとの音響処理（発車標・発車案内表示・操作卓で共通）
 *
 * - 音を鳴らすのは、音声設定の output（'board' 発車標／'console' 操作卓）に当たる画面のうち 1 画面だけ（leader.js で調停）。
 *   操作卓のプレビュー枠（embed）では鳴らさない。
 * - 一定間隔で鳴動イベント（scheduler.js）を求め、まだ鳴らしていないものを engine.js の順番待ちに入れる。
 *   夜間消音中・音声出力が許可されていない間は、鳴らさずに鳴らしたものとして記録する（後からまとめて鳴らさない）。
 * - 操作卓と発車標は BroadcastChannel で連絡する（手動放送・停止・状態の通知）。同じブラウザ内に限る。
 * - 表示の更新は音声処理を待たない（このモジュールは表示処理と独立して動く）。
 */
import { AudioEngine } from './engine.js';
import { leaderKey, tryLead, releaseLead } from './leader.js';
import { scanWindow, timedEventsAcross, noticeEvents, autoPolicy, limitForFast, parseFiredLog, pruneFiredLog, unfired } from './scheduler.js';
import { isNightMuted, channelEnabled } from './config.js';
import { randomDepartureEvents, pickSound, chimeStep, RANDOM_PRIORITY } from './random.js';
import { listSounds } from './library.js';
import { stationStorageKey } from '../stations/registry.js';
import { displayNowMs, activeTrains, boardTrains } from '../core/timetable.js';
import { serviceDateOf, secOfDayFromMs, isRealClock } from '../core/time.js';
import { scheduleOptions } from '../display/board.js';

const TICK_MS = 500;
const HEARTBEAT_MS = 2000;
const KIND_LABEL = { approach: '接近放送', guidance: '発車案内放送', delay: '遅延放送', cancel: '運休放送', platform: '番線変更放送', departure: '発車音響', 'random-announce': '放送音源（ランダム）', 'random-chime': 'チャイム（ランダム）' };

export function channelName(storageKey) {
  return `stationcore-audio:${storageKey}`;
}

export function eventLabel(e) {
  const t = e.train;
  return `${KIND_LABEL[e.kind] || e.kind}${t ? ` ${t.dep} ${t.dest ? t.dest.ja : ''}` : ''}`;
}

/**
 * @param {{ store, station, role:'board'|'console', kiosk?:boolean, embed?:boolean, ui?:boolean }} opts
 */
export function startStationAudio({ store, station, role = 'board', kiosk = false, embed = false, ui = true }) {
  if (embed) return null;
  const storageKey = stationStorageKey(station.id, station.editionId);
  const myId = `${role}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const lKey = leaderKey(storageKey, role);
  const firedKeyReal = `stationcore:audio-fired:${storageKey}`;
  // 模擬・手動の時刻で鳴らした記録は別に持つ（実際の時刻での放送を妨げない）。時刻を変えたときは消す
  const firedKeySim = `${firedKeyReal}:sim`;
  let firedKey = firedKeyReal;
  const storage = window.localStorage;
  const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(channelName(storageKey)) : null;
  let leader = false;
  let lastBeat = 0;
  let prev = null;
  let seen = null;
  let flapSig = null;
  let lastPublish = '';
  let lastFlapAt = 0;
  // 簡易ランダム再生：直前に鳴らした音源（連続再生の防止）、次のチャイムの時刻、登録済み音源の ID（端末の音源ライブラリ）
  const lastPicked = { announce: null, chime: null };
  let chimeState = { nextAt: null };
  let soundIds = [];
  let soundIdsAt = 0;
  let soundIdsLoading = false;
  function refreshSoundIds(real) {
    if (soundIdsLoading || real - soundIdsAt < 5000) return;
    soundIdsLoading = true;
    soundIdsAt = real;
    listSounds()
      .then((l) => (soundIds = l.map((x) => x.id)))
      .catch(() => (soundIds = []))
      .finally(() => (soundIdsLoading = false));
  }
  const listeners = new Set();
  const peerStatus = new Map();

  const engine = new AudioEngine({ getAudio: () => store.state.audio, onStatus: () => publish() });

  function assigned() {
    const a = store.state.audio;
    return Boolean(a.master && a.output === role);
  }
  function active() {
    return assigned() && leader;
  }

  function statusObj() {
    const a = store.state.audio;
    return {
      type: 'status',
      role,
      id: myId,
      leader,
      assigned: assigned(),
      night: isNightMuted(a, secOfDayFromMs(Date.now())),
      at: Date.now(),
      ...engine.status(),
    };
  }

  function publish(force = false) {
    const s = statusObj();
    const sig = JSON.stringify({ ...s, at: 0 });
    for (const fn of listeners) fn(s);
    if (!force && sig === lastPublish) return;
    lastPublish = sig;
    if (bc) bc.postMessage(s);
    renderUi();
  }

  /* ---------- 音声出力の許可（自動再生制限への対応） ---------- */
  let btn = null;
  if (ui) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'audio-unlock';
    btn.hidden = true;
    btn.textContent = '音響を有効にする（タップ）';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      engine.unlock();
    });
    document.body.appendChild(btn);
  }
  function renderUi() {
    if (!btn) return;
    btn.hidden = !(active() && engine.supported && !engine.unlocked);
  }
  const gesture = () => {
    if (assigned()) engine.unlock();
  };
  document.addEventListener('pointerdown', gesture, true);
  document.addEventListener('keydown', gesture, true);

  /* ---------- 定期処理 ---------- */
  function readLog() {
    try {
      return parseFiredLog(storage.getItem(firedKey));
    } catch {
      return {};
    }
  }
  function writeLog(log) {
    try {
      storage.setItem(firedKey, JSON.stringify(log));
    } catch {
      /* 保存できなくても鳴動は続ける */
    }
  }

  function tick() {
    const real = Date.now();
    if (peerStatus.size > 8) for (const [id, p] of peerStatus) if (real - p.at >= 10000) peerStatus.delete(id);
    if (real - lastBeat >= HEARTBEAT_MS) {
      lastBeat = real;
      leader = assigned() ? tryLead(storage, lKey, myId, real) : false;
      if (!assigned()) releaseLead(storage, lKey, myId);
      publish(true); // 状態を定期的に通知する（操作卓の表示用）
    }
    const st = store.state;
    const audio = st.audio;
    const displayMs = displayNowMs(st, real, kiosk);
    const kioskOn = kiosk || st.settings.kiosk;
    const rate = kioskOn || st.clock.mode !== 'sim' ? 1 : st.clock.paused ? 0 : st.clock.rate;
    const cur = { displayMs, realMs: real, rate };
    const win = scanWindow(prev, cur);
    prev = cur;
    if (!active()) {
      seen = null;
      flapSig = null;
      return;
    }
    const opts = scheduleOptions(st.settings);
    const policy = autoPolicy(st.clock, kioskOn, audio);
    const nonReal = !kioskOn && !isRealClock(st.clock);
    firedKey = nonReal ? firedKeySim : firedKeyReal;
    // 時刻が飛んだ・休止から復帰した・止まっている（窓なし）：模擬の鳴動記録を消し、変更の基準を取り直す（さかのぼって鳴らさない）
    if (!win) {
      seen = null;
      if (nonReal) {
        try {
          storage.removeItem(firedKeySim);
        } catch {
          /* 無視 */
        }
      }
    }
    const quiet = isNightMuted(audio, secOfDayFromMs(real));
    const simple = audio.random && audio.random.enabled === true;
    if (policy === 'off' || policy === 'fast-off') {
      seen = null; // 自動放送は止める（手動放送・試聴は別経路で鳴らせる）。戻ったときに過去の分を鳴らさない
      chimeState = { nextAt: null };
    } else if (simple) {
      // 簡易ランダム再生：詳細設定の自動放送・発車音響は動かさない。鳴らすのは登録音源だけ（鳴動中は鳴らさない）
      seen = null;
      refreshSoundIds(real);
      const rnd = audio.random;
      const idle = () => {
        const q = engine.queueStats();
        return !q.playing && q.waiting === 0;
      };
      const fire = (group, e) => {
        const g = rnd[group];
        const soundId = pickSound(g.ids, soundIds, lastPicked[group]);
        if (!soundId || !idle() || quiet || !engine.unlocked) return;
        lastPicked[group] = soundId;
        engine.enqueue({ ...e, soundId, volume: g.volume, label: eventLabel(e) });
      };
      const events = win ? randomDepartureEvents(rnd, (ms) => activeTrains(st, ms), win, opts.dayStartSec) : [];
      if (events.length) {
        let log = readLog();
        const todo = unfired(events, log);
        for (const e of todo) log[e.key] = real;
        if (todo.length) writeLog(pruneFiredLog(log, real));
        for (const e of todo) if (Math.random() * 100 < rnd.announce.chancePct) fire('announce', e);
      }
      if (rnd.chime.enabled) {
        const r = chimeStep(chimeState, displayMs, Boolean(win), rnd.chime);
        chimeState = r.st;
        if (r.fire) fire('chime', { key: `random-chime|${real}`, kind: 'random-chime', group: 'chime', channel: 'random', priority: RANDOM_PRIORITY, maxWaitSec: 0, atMs: displayMs });
      } else chimeState = { nextAt: null };
    } else {
      chimeState = { nextAt: null };
      const trainsAt = (ms) => activeTrains(st, ms);
      const events = win ? timedEventsAcross(audio, trainsAt, win, opts.dayStartSec) : [];
      const ctx = { serviceDate: serviceDateOf(displayMs, opts.dayStartSec), dayStartSec: opts.dayStartSec };
      const notice = noticeEvents(audio, trainsAt(displayMs), displayMs, seen, ctx);
      seen = notice.seen;
      const all = [...notice.events, ...events];
      if (all.length) {
        let log = readLog();
        let todo = unfired(all, log);
        for (const e of todo) log[e.key] = real;
        if (todo.length) writeLog(pruneFiredLog(log, real));
        if (policy === 'fast-throttle') {
          const q = engine.queueStats();
          todo = limitForFast(todo, q.playing || q.waiting > 0);
        }
        if (!quiet && engine.unlocked) for (const e of todo) engine.enqueue({ ...e, label: eventLabel(e) });
      }
    }
    // 反転フラップ式の動作音：表示する列車（上位の行）や表示内容が変わったとき
    if (!simple && channelEnabled(audio, 'flapSound')) {
      const sig = boardTrains(st, displayMs, opts)
        .slice(0, 10)
        .map((t) => `${t.id}:${t.platform}:${t.delay}:${t.cancelled ? 1 : 0}:${t.dest.ja}`)
        .join('|');
      const fastFlap = policy === 'fast-off' || (policy === 'fast-throttle' && real - lastFlapAt < 3000);
      if (flapSig !== null && sig !== flapSig && !quiet && !fastFlap) {
        engine.flap();
        lastFlapAt = real;
      }
      flapSig = sig;
    } else flapSig = null;
  }

  const timer = setInterval(tick, TICK_MS);
  tick();
  // 鳴動記録を起動時に整理する（長時間稼働・再読み込みで増え続けないように）
  writeLog(pruneFiredLog(readLog(), Date.now()));

  /* ---------- 他画面との連絡 ---------- */
  if (bc) {
    bc.onmessage = (ev) => {
      const m = ev.data || {};
      if (m.type === 'status') {
        if (m.id !== myId) {
          peerStatus.set(m.id, m);
          for (const fn of listeners) fn(m);
        }
        return;
      }
      if (m.type === 'ping') {
        publish(true);
        return;
      }
      if (!active()) return;
      if (m.type === 'manual' && m.item) play(m.item);
      else if (m.type === 'stop') engine.stopAll();
    };
  }

  function play(item) {
    const a = store.state.audio;
    if (a.random && a.random.enabled) {
      // 簡易ランダム再生中は、登録音源（channel 'random'）以外を鳴らさない（標準音・音声合成・詳細設定の放送は動作しない）
      if (!a.master || item.channel !== 'random') return 'disabled';
      if (!engine.unlocked) return 'locked';
      return engine.enqueue(item);
    }
    if (!a.master || !channelEnabled(a, item.channel === 'melody' ? 'melody' : 'announcement')) return 'disabled';
    if (!engine.unlocked) return 'locked';
    return engine.enqueue(item);
  }

  document.addEventListener('visibilitychange', () => {
    prev = null; // 休止していた間のイベントはさかのぼって鳴らさない
    if (!document.hidden && engine.ctx && engine.ctx.state !== 'running' && assigned()) {
      const r = engine.ctx.resume();
      if (r && r.catch) r.catch(() => {});
    }
    publish(true);
  });
  window.addEventListener('pagehide', () => releaseLead(storage, lKey, myId));
  store.subscribe(() => {
    renderUi();
    publish();
  });
  publish(true);

  return {
    engine,
    role,
    get leader() {
      return leader;
    },
    active,
    /** 手動放送・試聴：この画面が音を出す担当ならここで鳴らし、そうでなければ担当の画面へ送る */
    manual(item) {
      const a = store.state.audio;
      if (a.output === role) {
        if (!leader) leader = tryLead(storage, lKey, myId, Date.now());
        return play(item);
      }
      if (bc) bc.postMessage({ type: 'manual', item });
      return 'sent';
    },
    stop() {
      engine.stopAll();
      if (bc) bc.postMessage({ type: 'stop' });
    },
    ping() {
      if (bc) bc.postMessage({ type: 'ping' });
    },
    peers: () => {
      // 古い通知（閉じた画面・再読み込み前の画面）は捨てる（長時間稼働で増え続けないように）
      const now = Date.now();
      for (const [id, p] of peerStatus) if (now - p.at >= 10000) peerStatus.delete(id);
      return [...peerStatus.values()];
    },
    stats: () => ({ ...engine.queueStats(), peers: peerStatus.size }),
    onStatus(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    destroy() {
      clearInterval(timer);
      releaseLead(storage, lKey, myId);
      if (bc) bc.close();
      engine.stopAll();
    },
  };
}
