/**
 * 状態保存モジュール（LocalStorage）
 *
 * - 状態全体を単一キーに JSON で保存する。revision を保存ごとに増やす。
 * - 別タブ・別ウィンドウ・iframe（発車案内表示画面）は storage イベントで変更を検知する。
 *   storage イベントが届かない環境に備え、revision のポーリングも併用する（subscribeExternal）。
 * - storage を引数で差し替えられるため、Node.js のテストでも利用できる。
 */
import { defaultAudioConfig, migrateAudioConfig } from '../audio/config.js';
import { SCHEMA_VERSION, normalizeTrain } from './model.js';
import { normalizeMessageSpans } from './msgcolor.js';
import { defaultClockState, normalizeClock, parseDate } from './time.js';
import { LED_COLORS, lineIdsInUse, findLineStatus } from './masters.js';
import { defaultInterior, migrateInterior } from './interior.js';
import { defaultTimetable, normalizeTimetable, defaultCalendar, AFTER_LAST_MODES } from './timetable.js';

/** 旧保存先（Ver.0.1.0）。現在は各画面が駅ごとのキー（js/stations/registry.js の stationStorageKey）を指定する。 */
export const STORAGE_KEY = 'stationcore:v1:state';

export function defaultSettings() {
  return {
    stationName: { ja: '博多', en: 'Hakata' },
    boardRows: 5,
    langJaSec: 6,
    langEnSec: 4,
    graceSec: 30,
    departedHoldSec: 20,
    dayStartHour: 4,
    scrollDotsPerSec: 48,
    autoNotices: true,
    fontWeight: '400',
    glyphThreshold: 0.36,
    hideDepartedInConsole: true,
    /** 表示言語：'ja' 日本語固定（初期設定）／'en' 英語固定／'auto' 日英自動切替 */
    langMode: 'ja',
    /** 終電後の表示：'next' 翌営業日の始発から続けて表示（暫定の既定）／'blank' 表示しない */
    afterLastTrain: 'next',
    /** 常設運転：発車標・LED表示は模擬時刻を使わず常に実時刻（日本標準時）で動作し、初回案内を出さない */
    kiosk: false,
    /** 発車標・LED表示の操作用ステータス（模擬時刻・手動時刻の表示、実ダイヤの出典表示）を隠す。試験用ダイヤ（架空）の注記は隠さない */
    hideStatus: false,
  };
}

/** 発車標の画面切替設定 */
export function defaultBoardConfig() {
  return {
    /** 'auto' 自動切替／'A' 画面A固定／'B' 画面B固定／'C' 画面C固定 */
    mode: 'auto',
    intervalSec: 30,
    /** 運行情報画面（C）を輸送障害の有無に関係なく巡回に含める */
    forceInfo: false,
  };
}

function defaultLineOperation() {
  return { status: 'normal', reason: { ja: '', en: '' }, resumeEta: '' };
}

/** 運行情報（路線ごとの運行状況）。手動入力・模擬輸送障害で設定する。 */
export function defaultOperation() {
  const lines = {};
  for (const id of lineIdsInUse()) lines[id] = defaultLineOperation();
  return { lines, simulated: false, simDelays: {} };
}

function migrateOperation(raw) {
  const def = defaultOperation();
  if (!raw || typeof raw !== 'object' || !raw.lines) return def;
  for (const id of lineIdsInUse()) {
    const l = raw.lines[id] || {};
    def.lines[id] = {
      status: findLineStatus(l.status).id,
      reason: { ja: String(l.reason?.ja ?? ''), en: String(l.reason?.en ?? '') },
      resumeEta: typeof l.resumeEta === 'string' ? l.resumeEta : '',
    };
  }
  def.simulated = Boolean(raw.simulated);
  if (raw.simDelays && typeof raw.simDelays === 'object') {
    for (const [k, v] of Object.entries(raw.simDelays)) if (Number.isFinite(v)) def.simDelays[k] = v;
  }
  return def;
}

export function defaultState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    updatedAt: 0,
    trains: [],
    message: {
      enabled: true,
      /** 案内文の部分的な色指定（js/core/msgcolor.js）。範囲の外は color で表示する */
      spans: { ja: [], en: [] },
      ja: 'ご案内いたします。本システムは非公式の趣味用シミュレーターです。表示内容は架空のものです。',
      en: 'This is an unofficial hobby simulator. All information shown is fictional.',
      color: LED_COLORS.ORANGE,
    },
    settings: defaultSettings(),
    clock: defaultClockState(),
    /** 試験用ダイヤの係員操作（遅延・運休・状態など）を最後に整理した営業日。日をまたぐと翌営業日の分は初期状態に戻る（timetable.js） */
    opDate: null,
    board: defaultBoardConfig(),
    operation: defaultOperation(),
    /** 音声設定（初期設定はすべて OFF。表示更新とは独立） */
    audio: defaultAudioConfig(),
    /** 常設インテリア機能（画面スリープ抑止・夜間輝度調整・定時再読み込み。初期設定はすべて OFF） */
    interior: defaultInterior(),
    /** 表示に使うダイヤ：'sample' 試験用・手動ダイヤ（trains）／'real' 実ダイヤ（timetable から営業日ごとに展開） */
    dataMode: 'sample',
    /** 実ダイヤ（時刻表）。試験用ダイヤ（trains）とは別に保持し、切り替えても互いに消えない */
    timetable: defaultTimetable(),
    /** 実ダイヤに対する係員操作（"列車ID@営業日" → 変更項目） */
    overrides: {},
    /** 暦の個別指定 */
    calendar: defaultCalendar(),
  };
}

/**
 * 保存データを現行スキーマへ正規化する（欠落項目の補完、将来の移行処理の入口）。
 * v1 → v2：列車に line / coupled / originalDest、状態に board / operation、設定に langMode を追加。
 * v2 → v3：dataMode / timetable / overrides / calendar、設定に afterLastTrain / kiosk を追加（既定値で補完）。
 * v3 → v4：音声設定を拡張（放送の種類・タイミング・対象・文面・発車音響・音源の割り当て・夜間消音）、interior を追加。
 *          旧版の master・announce.mode・channels の値は引き継ぐ（いずれも初期値は OFF）。
 * v4 → v5：message.spans（案内文の部分色）。v5 → v6：時刻モード manual・opDate を追加（時計の不正な値は現在時刻連動に戻す）。
 */
export function migrateState(raw) {
  const def = defaultState();
  if (!raw || typeof raw !== 'object') return def;
  const s = {
    ...def,
    ...raw,
    schemaVersion: SCHEMA_VERSION,
    message: { ...def.message, ...(raw.message || {}) },
    settings: { ...def.settings, ...(raw.settings || {}) },
    clock: normalizeClock(raw.clock),
    opDate: typeof raw.opDate === 'string' && parseDate(raw.opDate) ? raw.opDate : null,
    board: { ...def.board, ...(raw.board || {}) },
    operation: migrateOperation(raw.operation),
    audio: migrateAudioConfig(raw.audio),
    interior: migrateInterior(raw.interior),
    dataMode: raw.dataMode === 'real' ? 'real' : 'sample',
    timetable: normalizeTimetable(raw.timetable),
    overrides: raw.overrides && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides) ? raw.overrides : {},
    calendar: {
      dayTypeOverrides:
        raw.calendar && raw.calendar.dayTypeOverrides && typeof raw.calendar.dayTypeOverrides === 'object' ? { ...raw.calendar.dayTypeOverrides } : {},
    },
  };
  s.message.spans = normalizeMessageSpans(s.message); // schemaVersion 4 → 5：旧版の案内文は色の範囲なし（全体 1 色）
  if (!AFTER_LAST_MODES.some((m) => m.id === s.settings.afterLastTrain)) s.settings.afterLastTrain = 'next';
  s.settings.kiosk = s.settings.kiosk === true;
  s.settings.hideStatus = s.settings.hideStatus === true;
  // schemaVersion 1 → 2：路線区分・併結・行先変更は normalizeTrain で補完される
  s.trains = Array.isArray(raw.trains) ? raw.trains.map((t) => normalizeTrain(t)) : [];
  s.revision = Number.isFinite(raw.revision) ? raw.revision : 0;
  return s;
}

/**
 * @param {object} [opts.initial] 保存データがないときの初期状態を駅ごとに整える関数（下書きを直接変更する。駅名の既定など）
 */
export function createStore(storage, { key = STORAGE_KEY, now = () => Date.now(), initial = null } = {}) {
  const fresh = () => {
    const d = defaultState();
    if (typeof initial === 'function') initial(d);
    return d;
  };
  let state = load();
  const listeners = new Set();

  function load() {
    try {
      const text = storage.getItem(key);
      return text ? migrateState(JSON.parse(text)) : fresh();
    } catch (e) {
      console.warn('[store] 保存データの読込に失敗したため初期状態で起動します', e);
      return fresh();
    }
  }

  function emit(source) {
    for (const fn of listeners) {
      try {
        fn(state, source);
      } catch (e) {
        console.error(e);
      }
    }
  }

  return {
    get state() {
      return state;
    },
    /**
     * 状態を更新して保存する。mutator は新しい状態を返すか、渡された下書きを直接変更する。
     * 保存直前に最新の保存内容を読み直し、他タブでの変更を取り込んでから適用する。
     */
    update(mutator) {
      const latest = load();
      if (latest.revision > state.revision) state = latest;
      const draft = structuredClone(state);
      const result = mutator(draft);
      const next = result && typeof result === 'object' ? result : draft;
      next.revision = state.revision + 1;
      next.updatedAt = now();
      storage.setItem(key, JSON.stringify(next));
      state = next;
      emit('local');
      return state;
    },
    /** 他の画面で保存された変更を確認し、新しければ取り込む。 */
    refresh() {
      const latest = load();
      if (latest.revision !== state.revision || latest.updatedAt !== state.updatedAt) {
        state = latest;
        emit('external');
        return true;
      }
      return false;
    },
    reset() {
      storage.removeItem(key);
      state = fresh();
      emit('local');
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** ブラウザ環境で他画面の変更を監視する（storage イベント＋ポーリング）。 */
    subscribeExternal(win, intervalMs = 1500) {
      const onStorage = (e) => {
        if (e.key === null || e.key === key) this.refresh();
      };
      win.addEventListener('storage', onStorage);
      const timer = win.setInterval(() => this.refresh(), intervalMs);
      return () => {
        win.removeEventListener('storage', onStorage);
        win.clearInterval(timer);
      };
    },
  };
}

/** テスト用の簡易 Storage */
export function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}
