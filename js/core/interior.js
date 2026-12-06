/**
 * 常設インテリア機能の設定と判定（DOM非依存）
 *
 * - 画面スリープ抑止（Screen Wake Lock API。非対応の端末では端末側の設定で対応する）
 * - 夜間輝度調整（指定した時刻帯に画面を暗くする。日本時間の実時刻で判定）
 * - 定時再読み込み（長時間連続稼働で、ブラウザのメモリ使用量の増加や更新の取り込み漏れを避ける）
 * - 起動時の自動復元（この端末で最後に「起動時に開く」に指定した表示画面を開く。端末ごとの設定）
 */
import { parseHHMM, jstMidnightMs } from './time.js';
import { inTimeWindow, validHHMM } from '../audio/config.js';

export function defaultInterior() {
  return {
    /** 画面スリープ抑止 */
    keepAwake: false,
    /** 夜間輝度調整：level は暗くする割合（%） */
    dim: { enabled: false, from: '22:00', to: '06:00', level: 50 },
    /** 定時再読み込み（日本時間） */
    dailyReload: { enabled: false, at: '03:30' },
  };
}

export const DIM_MAX = 90;

export function migrateInterior(raw) {
  const d = defaultInterior();
  if (!raw || typeof raw !== 'object') return d;
  d.keepAwake = raw.keepAwake === true;
  const dim = raw.dim && typeof raw.dim === 'object' ? raw.dim : {};
  d.dim.enabled = dim.enabled === true;
  if (validHHMM(dim.from)) d.dim.from = dim.from;
  if (validHHMM(dim.to)) d.dim.to = dim.to;
  const lv = Number(dim.level);
  if (Number.isFinite(lv)) d.dim.level = Math.max(0, Math.min(DIM_MAX, Math.round(lv)));
  const r = raw.dailyReload && typeof raw.dailyReload === 'object' ? raw.dailyReload : {};
  d.dailyReload.enabled = r.enabled === true;
  if (validHHMM(r.at)) d.dailyReload.at = r.at;
  return d;
}

/** 画面を暗くする割合（0〜0.9）。secOfDay は日本時間の 0 時起点秒 */
export function dimOpacity(interior, secOfDay) {
  if (!interior || !interior.dim || !interior.dim.enabled) return 0;
  if (!inTimeWindow(secOfDay, interior.dim.from, interior.dim.to)) return 0;
  return Math.max(0, Math.min(DIM_MAX, interior.dim.level)) / 100;
}

/** 再読み込みを繰り返さないための最短の稼働時間 */
export const RELOAD_MIN_UPTIME_MS = 10 * 60 * 1000;

/**
 * 定時再読み込みの時刻になったか。
 * 画面を読み込んだ時刻（loadedMs）より後に指定時刻（日本時間）を迎え、かつ一定時間以上稼働していれば true。
 */
export function reloadDue(interior, loadedMs, nowMs) {
  if (!interior || !interior.dailyReload || !interior.dailyReload.enabled) return false;
  const at = parseHHMM(interior.dailyReload.at);
  if (Number.isNaN(at)) return false;
  if (nowMs - loadedMs < RELOAD_MIN_UPTIME_MS) return false;
  let occ = jstMidnightMs(nowMs) + at * 1000;
  if (occ > nowMs) occ -= 24 * 3600 * 1000;
  return occ > loadedMs;
}

/* ---------- 起動時の自動復元（端末ごと） ---------- */

export const AUTOSTART_KEY = 'stationcore:autostart';
const RESTORABLE = /^(?:board|display|flap-board)\.html\?/;

/** 起動時に開く画面として保存できる URL（相対：board.html?… / display.html?…）に整える。保存できなければ null */
export function autostartUrl(pathname, search) {
  const page = String(pathname || '').split('/').pop();
  if (page !== 'board.html' && page !== 'display.html' && page !== 'flap-board.html') return null;
  const p = new URLSearchParams(search || '');
  p.delete('embed');
  p.delete('demo');
  const q = p.toString();
  return `${page}?${q}`;
}

export function parseAutostart(text) {
  try {
    const v = JSON.parse(text || 'null');
    return v && typeof v.url === 'string' && RESTORABLE.test(v.url) ? v : null;
  } catch {
    return null;
  }
}

/**
 * 起動時に別の画面へ移るか。URL に指定がない起動（ホーム画面のアイコンなど）で、再読み込みでないときだけ移る。
 * @returns {string|null} 移り先
 */
export function restoreTarget(saved, { pathname, search, navigationType }) {
  if (!saved) return null;
  if (search && search !== '?') return null;
  if (navigationType === 'reload' || navigationType === 'back_forward') return null;
  const here = autostartUrl(pathname, '');
  if (here && saved.url === here) return null;
  return saved.url;
}
