/**
 * 状態保存モジュール（LocalStorage）
 *
 * - 状態全体を単一キーに JSON で保存する。revision を保存ごとに増やす。
 * - 別タブ・別ウィンドウ・iframe（発車案内表示画面）は storage イベントで変更を検知する。
 *   storage イベントが届かない環境に備え、revision のポーリングも併用する（subscribeExternal）。
 * - storage を引数で差し替えられるため、Node.js のテストでも利用できる。
 */
import { SCHEMA_VERSION, normalizeTrain } from './model.js';
import { defaultClockState } from './time.js';
import { LED_COLORS } from './masters.js';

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
  };
}

export function defaultState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    updatedAt: 0,
    trains: [],
    message: {
      enabled: true,
      ja: 'ご案内いたします。本システムは非公式の趣味用シミュレーターです。表示内容は架空のものです。',
      en: 'This is an unofficial hobby simulator. All information shown is fictional.',
      color: LED_COLORS.ORANGE,
    },
    settings: defaultSettings(),
    clock: defaultClockState(),
  };
}

/** 保存データを現行スキーマへ正規化する（欠落項目の補完、将来の移行処理の入口）。 */
export function migrateState(raw) {
  const def = defaultState();
  if (!raw || typeof raw !== 'object') return def;
  const s = {
    ...def,
    ...raw,
    schemaVersion: SCHEMA_VERSION,
    message: { ...def.message, ...(raw.message || {}) },
    settings: { ...def.settings, ...(raw.settings || {}) },
    clock: { ...def.clock, ...(raw.clock || {}) },
  };
  s.trains = Array.isArray(raw.trains) ? raw.trains.map((t) => normalizeTrain(t)) : [];
  s.revision = Number.isFinite(raw.revision) ? raw.revision : 0;
  return s;
}

export function createStore(storage, { key = STORAGE_KEY, now = () => Date.now() } = {}) {
  let state = load();
  const listeners = new Set();

  function load() {
    try {
      const text = storage.getItem(key);
      return text ? migrateState(JSON.parse(text)) : defaultState();
    } catch (e) {
      console.warn('[store] 保存データの読込に失敗したため初期状態で起動します', e);
      return defaultState();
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
      state = defaultState();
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
