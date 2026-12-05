/**
 * 時刻処理モジュール（DOM非依存）
 *
 * - 列車の発車時刻は "HH:MM" 文字列で保持する。
 * - 営業日の区切り（SERVICE_DAY_START_SEC）より前の時刻は翌日扱い（+24h）として比較する。
 *   例：区切り 04:00 の場合、00:15 発は 24:15 として扱い、23:50 発より後に並ぶ。
 * - 時刻はすべて日本標準時（JST, UTC+9、夏時間なし）で扱う。端末のタイムゾーン設定に依存しない。
 * - 時計は「実時間モード」と「模擬時刻モード」を持つ。模擬時刻は
 *   基準となる実時刻と模擬時刻の組（アンカー）と速度倍率から算出する。
 */

export const SERVICE_DAY_START_SEC = 4 * 3600;
export const DAY_SEC = 24 * 3600;
/** 日本標準時の UTC からの差（ms） */
export const JST_OFFSET_MS = 9 * 3600 * 1000;

/** 時刻（ms）を日本標準時の年月日・時分秒に分解する */
export function jstParts(ms) {
  const d = new Date(ms + JST_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(), // 0=日 … 6=土
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    ms: d.getUTCMilliseconds(),
  };
}

/** 日本標準時の日時から時刻（ms）を得る（month は 1〜12） */
export function jstMs(year, month, day, hour = 0, minute = 0, second = 0) {
  return Date.UTC(year, month - 1, day, hour, minute, second) - JST_OFFSET_MS;
}

/** 日本標準時のその日の 0 時（ms） */
export function jstMidnightMs(ms) {
  const p = jstParts(ms);
  return jstMs(p.year, p.month, p.day);
}

/** "YYYY-MM-DD" */
export function formatDate(y, m, d) {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** "YYYY-MM-DD" を検証して { year, month, day } を返す。不正なら null */
export function parseDate(text) {
  const m = DATE_RE.exec(String(text || '').trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return { year: y, month: mo, day: d };
}

/** 日付文字列に日数を加える */
export function addDays(dateStr, n) {
  const p = parseDate(dateStr);
  const t = new Date(Date.UTC(p.year, p.month - 1, p.day + n));
  return formatDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** 曜日（0=日 … 6=土） */
export function weekdayOf(dateStr) {
  const p = parseDate(dateStr);
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
}

/**
 * 営業日（"YYYY-MM-DD"）。営業日区切り（既定 4 時）より前は前日の営業日とする。
 * 例：12月6日 01:30 → 営業日は 12月5日。
 */
export function serviceDateOf(ms, dayStartSec = SERVICE_DAY_START_SEC) {
  const p = jstParts(ms - dayStartSec * 1000);
  return formatDate(p.year, p.month, p.day);
}

const HHMM_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** "HH:MM" または "HH:MM:SS" を 0 時起点の秒数に変換する。24時以降（例 "25:10"）も許容。不正なら NaN。 */
export function parseHHMM(text) {
  if (typeof text !== 'string') return NaN;
  const m = HHMM_RE.exec(text.trim());
  if (!m) return NaN;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  const s = m[3] ? Number(m[3]) : 0;
  if (h > 29 || mi > 59 || s > 59) return NaN;
  return h * 3600 + mi * 60 + s;
}

/** 秒数を "HH:MM" に整形する（24時以降は 0 時起点に丸める）。 */
export function formatHHMM(sec) {
  const s = ((Math.floor(sec) % DAY_SEC) + DAY_SEC) % DAY_SEC;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** 秒数を "HH:MM:SS" に整形する。 */
export function formatHHMMSS(sec) {
  const s = ((Math.floor(sec) % DAY_SEC) + DAY_SEC) % DAY_SEC;
  return `${formatHHMM(s)}:${String(s % 60).padStart(2, '0')}`;
}

/** "HH:MM" を正規化（"5:3" 等は不可、"5:03" → "05:03"、24時以降は 0 時起点へ）。不正なら null。 */
export function normalizeHHMM(text) {
  const sec = parseHHMM(text);
  if (Number.isNaN(sec)) return null;
  return formatHHMM(sec);
}

/** 0 時起点の秒数を営業日起点の比較用秒数に変換する。 */
export function toServiceSec(secOfDay, dayStart = SERVICE_DAY_START_SEC) {
  const s = ((secOfDay % DAY_SEC) + DAY_SEC) % DAY_SEC;
  return s < dayStart ? s + DAY_SEC : s;
}

/** 時刻（ms）から日本標準時の 0 時起点秒数を得る。 */
export function secOfDayFromMs(ms) {
  const p = jstParts(ms);
  return p.hour * 3600 + p.minute * 60 + p.second + p.ms / 1000;
}

/** 時計設定の既定値 */
export function defaultClockState() {
  return {
    mode: 'real', // 'real' | 'sim'
    anchorReal: 0, // 模擬時刻を設定した時点の実時刻（ms）
    anchorSim: 0, // その時点の模擬時刻（ms）
    rate: 1, // 速度倍率
    paused: false,
  };
}

/** 時計状態と実時刻から現在時刻（ms）を求める。 */
export function clockNow(clock, realNowMs) {
  if (!clock || clock.mode !== 'sim') return realNowMs;
  if (clock.paused) return clock.anchorSim;
  const rate = Number(clock.rate) > 0 ? Number(clock.rate) : 1;
  return clock.anchorSim + (realNowMs - clock.anchorReal) * rate;
}

/**
 * 模擬時刻を指定時刻に設定した新しい時計状態を返す。
 * @param {object} clock 現在の時計状態
 * @param {number} realNowMs 実時刻
 * @param {string} hhmm 設定する模擬時刻（"HH:MM" または "HH:MM:SS"）
 */
export function setSimTime(clock, realNowMs, hhmm) {
  const sec = parseHHMM(hhmm);
  if (Number.isNaN(sec)) throw new Error(`時刻の形式が正しくありません: ${hhmm}`);
  const base = jstMidnightMs(realNowMs);
  // 営業日区切りより前の実時刻帯で、区切り以降の時刻を指定された場合は前日扱いにしない（単純化）
  return { ...clock, mode: 'sim', anchorReal: realNowMs, anchorSim: base + (sec % DAY_SEC) * 1000 };
}

/** 現在の模擬時刻を保持したまま、倍率・一時停止などを変更する（時刻が飛ばないようアンカーを付け替える）。 */
export function rebaseClock(clock, realNowMs, patch) {
  const now = clockNow(clock, realNowMs);
  return { ...clock, ...patch, anchorReal: realNowMs, anchorSim: now };
}
