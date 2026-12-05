/**
 * ダイヤデータの JSON 入出力（DOM非依存）
 * 形式の定義は docs/03_データ構造定義書.md を参照。
 */
import { normalizeTrain, validateTrain, SCHEMA_VERSION } from './model.js';
import { sortTrains } from './schedule.js';

export const TIMETABLE_FORMAT = 'station-core/timetable';

/** 列車一覧をダイヤファイル形式のオブジェクトにする。 */
export function exportTimetable(trains, { station = '博多', note = '', exportedAt = new Date().toISOString() } = {}) {
  return {
    format: TIMETABLE_FORMAT,
    version: SCHEMA_VERSION,
    meta: {
      station,
      fictional: true,
      note: note || '本データは STATION CORE（非公式の趣味用シミュレーター）のダイヤデータです。',
      exportedAt,
    },
    trains: sortTrains(trains).map((t) => {
      // 運用状態（状態・状態時刻）はダイヤデータに含めない
      const { status, statusAt, ...rest } = t;
      return rest;
    }),
  };
}

export function exportTimetableText(trains, opts) {
  return JSON.stringify(exportTimetable(trains, opts), null, 2);
}

/**
 * JSON（文字列またはオブジェクト）を読み込み、正規化した列車一覧を返す。
 * 不正な列車はスキップし、errors に「n件目: 理由」を入れる。
 * 列車IDが重複する場合は新しいIDを割り当てる。
 */
export function importTimetable(input) {
  let data = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch (e) {
      return { trains: [], errors: [`JSONの構文エラー: ${e.message}`], meta: null };
    }
  }
  let list;
  if (Array.isArray(data)) list = data;
  else if (data && Array.isArray(data.trains)) list = data.trains;
  else return { trains: [], errors: ['trains 配列が見つかりません'], meta: null };

  if (data && data.format && data.format !== TIMETABLE_FORMAT) {
    return { trains: [], errors: [`未対応のファイル形式です: ${data.format}`], meta: null };
  }

  const trains = [];
  const errors = [];
  const ids = new Set();
  list.forEach((raw, i) => {
    const t = normalizeTrain({ ...raw, status: 'none', statusAt: null });
    const errs = validateTrain(t);
    if (errs.length) {
      errors.push(`${i + 1}件目: ${errs.join(' / ')}`);
      return;
    }
    if (ids.has(t.id)) t.id = normalizeTrain({ ...t, id: '' }).id;
    ids.add(t.id);
    trains.push(t);
  });
  return { trains: sortTrains(trains), errors, meta: data && data.meta ? data.meta : null };
}

/** 既存列車と取り込み列車を統合する（同じ列車番号＋発車時刻は置き換え）。 */
export function mergeTrains(existing, incoming) {
  const keyOf = (t) => `${t.trainNo}|${t.dep}`;
  const map = new Map(existing.map((t) => [keyOf(t), t]));
  for (const t of incoming) {
    const k = keyOf(t);
    if (t.trainNo && map.has(k)) map.set(k, { ...t, id: map.get(k).id });
    else map.set(t.trainNo ? k : `${t.id}|`, t);
  }
  return sortTrains([...map.values()]);
}
