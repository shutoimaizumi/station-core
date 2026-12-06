/**
 * 時刻表の収録状況の点検（DOM 非依存）
 *
 * 収録漏れ・確認不足を見つけるための集計。値を補う機能ではない（欠けている情報を推測で埋めない）。
 *   - 路線 × 曜日区分の本数（目安の本数と照合できる）
 *   - 時間帯ごとの本数と、始発〜終発の間で 1 本もない時間帯（入力漏れの疑い）
 *   - 番線・出典・確認日が未記入の本数
 *   - 運転日指定（臨時）・適用期間つき（季節・改正前後）の本数
 */
import { DAY_TYPES } from './timetable.js';

/**
 * @param {object[]} entries 正規化済みの時刻表エントリ
 * @param {{ expected?: Record<string, Record<string, number>> }} [opt] 目安の本数（路線ID → 曜日区分ID → 本数。出典つきで利用者が与える）
 */
export function coverageReport(entries, { expected = {} } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const byLineDay = {};
  const hours = {};
  let noPlatform = 0;
  let noSource = 0;
  let noConfirmed = 0;
  let dated = 0;
  let periodic = 0;
  for (const e of list) {
    const days = e.runDates && e.runDates.length ? ['dated'] : e.days || [];
    for (const d of days) {
      const row = (byLineDay[e.line] = byLineDay[e.line] || {});
      row[d] = (row[d] || 0) + 1;
      if (d !== 'dated') {
        const h = Number(String(e.dep).slice(0, 2));
        if (Number.isFinite(h)) {
          const k = `${e.line}|${d}`;
          (hours[k] = hours[k] || {})[h] = ((hours[k] || {})[h] || 0) + 1;
        }
      }
    }
    if (!e.platform) noPlatform++;
    if (!e.source) noSource++;
    if (!e.confirmedAt) noConfirmed++;
    if (e.runDates && e.runDates.length) dated++;
    if (e.validFrom || e.validTo) periodic++;
  }
  // 始発〜終発の間で 1 本もない時間（営業日の区切りは 4 時。0〜3 時台は 24〜27 時として並べる）
  const gaps = {};
  for (const [k, hs] of Object.entries(hours)) {
    const ns = Object.keys(hs).map((h) => (Number(h) < 4 ? Number(h) + 24 : Number(h)));
    const lo = Math.min(...ns);
    const hi = Math.max(...ns);
    const empty = [];
    for (let h = lo; h <= hi; h++) if (!ns.includes(h)) empty.push(h % 24);
    if (empty.length) gaps[k] = empty;
  }
  const diffs = [];
  for (const [line, days] of Object.entries(expected)) {
    for (const [d, n] of Object.entries(days)) {
      const have = (byLineDay[line] && byLineDay[line][d]) || 0;
      if (have !== n) diffs.push({ line, day: d, expected: n, have, missing: n - have });
    }
  }
  return { total: list.length, byLineDay, gaps, noPlatform, noSource, noConfirmed, dated, periodic, diffs, dayTypes: DAY_TYPES.map((d) => d.id) };
}
