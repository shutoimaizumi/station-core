/**
 * 反転フラップ式発車標の表示内容の生成（DOM 非依存）
 *
 * 既存の仕組みを再利用する：表示する列車は timetable.js の boardTrains()（営業日区切り・終電後の翌営業日・係員操作を含む）、
 * 時刻は time.js の clockNow（現在時刻連動・手動・模擬）。ここでは、区画ごとの行データ（refRowData の入力）に並べ替えるだけ。
 * 描画（render-ref.js）・機構（engine.js）には依存しない。
 */
import { boardTrains } from '../core/timetable.js';
import { displayNowMs } from '../core/timetable.js';
import { parseHHMM, formatHHMM, DAY_SEC } from '../core/time.js';
import { sectionOf, TYPE_LABEL, CANCEL_LABEL } from './hakata1974.js';

/** 表示する時刻（遅延を加味した見込み。24 時以降は 0 時台に戻す）。'H:MM' */
export function shownTime(train) {
  const s = parseHHMM(train.dep);
  if (Number.isNaN(s)) return '';
  const sec = (((s + (train.delay || 0) * 60) % DAY_SEC) + DAY_SEC) % DAY_SEC;
  const [h, m] = formatHHMM(sec).split(':');
  return `${Number(h)}:${m}`;
}

/** 列車 → 行データ（refRowData の 1 列車分） */
export function rowOfTrain(t) {
  return {
    type: TYPE_LABEL[t.type] || '普通',
    name: (t.name && t.name.ja) || '',
    dep: shownTime(t),
    dest: t.cancelled ? CANCEL_LABEL : t.dest.ja,
    plat: t.platform,
    num: t.number || 0,
    id: t.id,
    cancelled: Boolean(t.cancelled),
    delay: t.delay || 0,
    status: t.status,
  };
}

/**
 * 区画ごとの表示列車。
 * @param {object} state store の状態
 * @param {number} nowMs 表示に使う時刻（displayNowMs の結果）
 * @param {string[]} secIds 表示する区画
 * @param {number} rows 1 区画の行数
 */
export function trainsBySection(state, nowMs, secIds, rows) {
  const all = boardTrains(state, nowMs, {
    graceSec: state.settings.graceSec,
    departedHoldSec: state.settings.departedHoldSec,
    dayStartSec: (Number(state.settings.dayStartHour) || 4) * 3600,
  });
  const out = {};
  for (const id of secIds) out[id] = [];
  for (const t of all) {
    const sec = sectionOf(t);
    if (!sec || !out[sec] || out[sec].length >= rows) continue;
    out[sec].push(rowOfTrain(t));
  }
  return out;
}

export { displayNowMs };
