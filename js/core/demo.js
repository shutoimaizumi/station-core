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
