/**
 * 日本の国民の祝日・休日（DOM非依存、外部 API を使わず計算する）
 *
 * 「国民の祝日に関する法律」に基づき、1973年以降の祝日・振替休日・国民の休日を求める。
 * 年代別の再現（例：1978年・1986年）に備え、祝日の名称・日付の変遷を年ごとに扱う。
 * 春分日・秋分日は天文計算による近似式（1900〜2099年）で求める。正式には前年の官報で公表されるため、
 * 将来の年は公表値と異なる可能性がある（その場合は暦の個別指定で補正する）。
 */
import { formatDate, parseDate, weekdayOf, addDays } from './time.js';

/** n 回目の月曜日 */
function nthMonday(y, m, n) {
  const first = weekdayOf(formatDate(y, m, 1));
  const day = 1 + ((8 - first) % 7) + (n - 1) * 7;
  return formatDate(y, m, day);
}

export function vernalEquinoxDay(y) {
  if (y <= 1979) return Math.floor(20.8357 + 0.242194 * (y - 1980) - Math.floor((y - 1983) / 4));
  return Math.floor(20.8431 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
}

export function autumnalEquinoxDay(y) {
  if (y <= 1979) return Math.floor(23.2588 + 0.242194 * (y - 1980) - Math.floor((y - 1983) / 4));
  return Math.floor(23.2488 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
}

/** 祝日法による「国民の祝日」（振替休日・国民の休日を除く） */
function baseHolidays(y) {
  const h = new Map();
  const add = (date, name) => h.set(date, name);
  add(formatDate(y, 1, 1), '元日');
  add(y <= 1999 ? formatDate(y, 1, 15) : nthMonday(y, 1, 2), '成人の日');
  if (y >= 1967) add(formatDate(y, 2, 11), '建国記念の日');
  if (y >= 2020) add(formatDate(y, 2, 23), '天皇誕生日');
  add(formatDate(y, 3, vernalEquinoxDay(y)), '春分の日');
  if (y <= 1988) add(formatDate(y, 4, 29), '天皇誕生日');
  else if (y <= 2006) add(formatDate(y, 4, 29), 'みどりの日');
  else add(formatDate(y, 4, 29), '昭和の日');
  add(formatDate(y, 5, 3), '憲法記念日');
  if (y >= 2007) add(formatDate(y, 5, 4), 'みどりの日');
  add(formatDate(y, 5, 5), 'こどもの日');
  if (y === 2020) add('2020-07-23', '海の日');
  else if (y === 2021) add('2021-07-22', '海の日');
  else if (y >= 2003) add(nthMonday(y, 7, 3), '海の日');
  else if (y >= 1996) add(formatDate(y, 7, 20), '海の日');
  if (y === 2020) add('2020-08-10', '山の日');
  else if (y === 2021) add('2021-08-08', '山の日');
  else if (y >= 2016) add(formatDate(y, 8, 11), '山の日');
  if (y >= 2003) add(nthMonday(y, 9, 3), '敬老の日');
  else if (y >= 1966) add(formatDate(y, 9, 15), '敬老の日');
  add(formatDate(y, 9, autumnalEquinoxDay(y)), '秋分の日');
  if (y === 2020) add('2020-07-24', 'スポーツの日');
  else if (y === 2021) add('2021-07-23', 'スポーツの日');
  else if (y >= 2020) add(nthMonday(y, 10, 2), 'スポーツの日');
  else if (y >= 2000) add(nthMonday(y, 10, 2), '体育の日');
  else if (y >= 1966) add(formatDate(y, 10, 10), '体育の日');
  add(formatDate(y, 11, 3), '文化の日');
  add(formatDate(y, 11, 23), '勤労感謝の日');
  if (y >= 1989 && y <= 2018) add(formatDate(y, 12, 23), '天皇誕生日');
  // 一度限りの祝日
  const once = {
    1989: [['1989-02-24', '昭和天皇の大喪の礼']],
    1990: [['1990-11-12', '即位礼正殿の儀']],
    1993: [['1993-06-09', '皇太子徳仁親王の結婚の儀']],
    2019: [['2019-05-01', '天皇の即位の日'], ['2019-10-22', '即位礼正殿の儀']],
  };
  for (const [d, n] of once[y] || []) add(d, n);
  return h;
}

const cache = new Map();

/** その年の祝日・休日の一覧（"YYYY-MM-DD" → 名称） */
export function holidaysOfYear(y) {
  if (cache.has(y)) return cache.get(y);
  const base = baseHolidays(y);
  const all = new Map(base);
  // 国民の休日（1985年12月27日施行）：祝日に挟まれた平日
  if (y >= 1986) {
    for (const d of base.keys()) {
      const mid = addDays(d, 1);
      const next = addDays(d, 2);
      if (base.has(next) && !base.has(mid) && weekdayOf(mid) !== 0) all.set(mid, '国民の休日');
    }
  }
  // 振替休日（1973年4月12日施行）：日曜の祝日の後の最初の平日（2006年までは翌月曜のみ）
  for (const d of [...base.keys()].sort()) {
    if (weekdayOf(d) !== 0 || d < '1973-04-12') continue;
    let n = addDays(d, 1);
    if (y >= 2007) while (all.has(n)) n = addDays(n, 1);
    if (!all.has(n)) all.set(n, '振替休日');
  }
  const sorted = new Map([...all.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  cache.set(y, sorted);
  return sorted;
}

/** 祝日・休日なら名称、そうでなければ null */
export function holidayName(dateStr) {
  const p = parseDate(dateStr);
  if (!p) return null;
  return holidaysOfYear(p.year).get(dateStr) || null;
}
