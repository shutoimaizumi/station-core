/**
 * 試験用ダイヤ（架空）の読込（DOM非依存。fetch を引数で差し替え可能）
 */
import { importTimetable } from './io.js';

export const SAMPLE_URL = 'data/sample-timetable.json';

export async function loadSampleTimetable(fetchImpl = globalThis.fetch, url = SAMPLE_URL) {
  const res = await fetchImpl(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return importTimetable(await res.text());
}

/** 列車が未登録の場合だけ試験用ダイヤを登録する。登録した本数を返す（登録しなかった場合は 0）。 */
export async function ensureDemoTimetable(store, fetchImpl, url) {
  if (store.state.trains.length) return 0;
  const r = await loadSampleTimetable(fetchImpl, url);
  if (store.state.trains.length) return 0;
  store.update((s) => {
    s.trains = r.trains;
  });
  return r.trains.length;
}

/* ---------- 初回アクセス時の自動登録 ---------- */

/** 「利用者が列車を全削除した」ことの記録キー（この印がある端末では自動登録しない） */
export const noAutoDemoKey = (storageKey) => `${storageKey}:no-auto-demo`;

/**
 * 試験用ダイヤを自動登録してよい状態か（純粋関数）。
 * 登録済みの列車・実ダイヤ・実ダイヤの選択・利用者の全削除の記録のどれかがあれば登録しない。
 */
export function shouldAutoSeed(state, declined = false) {
  if (declined) return false;
  if (state.trains.length > 0) return false;
  if (state.dataMode === 'real') return false;
  if (state.timetable && Array.isArray(state.timetable.entries) && state.timetable.entries.length > 0) return false;
  return true;
}

/**
 * 初回アクセス（ダイヤ未登録）のとき、試験用ダイヤ（架空）を登録する。時計・設定は変更しない（時刻は初期値の実時刻のまま）。
 * 読込の間に他の画面が登録していた場合は何もしない（書き込む直前に最新の保存内容で再確認する）。
 * @returns {Promise<number>} 登録した本数（登録しなかった場合は 0）
 */
export async function autoSeedDemo(store, { storage = null, storageKey = '', fetchImpl, url } = {}) {
  const declined = () => Boolean(storage && storageKey && storage.getItem(noAutoDemoKey(storageKey)));
  if (!shouldAutoSeed(store.state, declined())) return 0;
  const r = await loadSampleTimetable(fetchImpl, url);
  store.refresh();
  if (!shouldAutoSeed(store.state, declined())) return 0;
  let added = 0;
  store.update((s) => {
    if (!shouldAutoSeed(s, false)) return;
    s.trains = r.trains;
    added = r.trains.length;
  });
  return added;
}
