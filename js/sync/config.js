/**
 * 同期の端末内設定（DOM 非依存。storage を引数に取る）
 *
 * 初期は OFF。この端末の保存領域（localStorage）にだけ置き、状態の書き出し・バックアップ・同期には載せない。
 *   表示端末：stationcore:sync:v1          { enabled, relay, id, name, room, aes, signPub, dk }
 *   操作卓　：stationcore:sync:console:v1  { enabled, relay, keys:{room,aes,signPriv,signPub}, devices:[{id,name,role,dk,pairedAt}], hbSec }
 * 鍵は端末内だけ。GitHub・ログ・URL・QR には載せない（QR・URL には会合用の一時情報だけを載せる）。
 */
export const DISPLAY_KEY = 'stationcore:sync:v1';
export const CONSOLE_KEY = 'stationcore:sync:console:v1';

/** 生存通知の間隔（秒）の範囲。通信量との兼ね合い（既定 30 秒） */
export const HB_MIN = 10;
export const HB_MAX = 300;
export const HB_DEFAULT = 30;

function read(storage, key) {
  try {
    const v = JSON.parse(storage.getItem(key) || 'null');
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

export function validRelay(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) return false; // 通常は https のみ。試験用に localhost の http を許可
    return !u.username && !u.password;
  } catch {
    return false;
  }
}

/** 店舗内 LAN の中継（店舗 PC のサーバー）として許す URL：http／https で、宛先が LAN 内（私的アドレス・localhost・.local・ホスト名のみ） */
export function validLanRelay(url) {
  try {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return false;
    const h = u.hostname;
    if (/^(localhost|\[::1\]|127\.\d+\.\d+\.\d+)$/.test(h) || /\.local$/i.test(h) || !h.includes('.')) return true;
    const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  } catch {
    return false;
  }
}

export function loadDisplayConfig(storage) {
  const c = read(storage, DISPLAY_KEY);
  if (c && c.enabled === true && c.mode === 'lan') {
    if (!c.room || !c.token || !c.id || !validLanRelay(c.relay)) return null;
    return { ...c, name: String(c.name || c.id).slice(0, 40) };
  }
  if (!c || c.enabled !== true || !c.room || !c.aes || !c.signPub || !c.id || !validRelay(c.relay)) return null;
  return { ...c, name: String(c.name || c.id).slice(0, 40) };
}
export function rawDisplayConfig(storage) {
  return read(storage, DISPLAY_KEY);
}
export function saveDisplayConfig(storage, cfg) {
  storage.setItem(DISPLAY_KEY, JSON.stringify(cfg));
}
export function clearDisplayConfig(storage) {
  storage.removeItem(DISPLAY_KEY);
}

export function loadConsoleConfig(storage) {
  const c = read(storage, CONSOLE_KEY) || {};
  const hb = Number(c.hbSec);
  return {
    mode: c.mode === 'lan' ? 'lan' : 'e2e', // lan：店舗 PC のサーバー（既定の運用）／e2e：暗号化した封筒を外部の中継経由（将来用・試験）
    enabled: c.enabled === true,
    relay: typeof c.relay === 'string' ? c.relay : '',
    keys: c.mode === 'lan' ? null : c.keys && c.keys.room && c.keys.aes && c.keys.signPriv && c.keys.signPub ? c.keys : null,
    devices: Array.isArray(c.devices) ? c.devices.filter((d) => d && d.id && d.dk) : [],
    legacy: Array.isArray(c.legacy) ? c.legacy.filter((l) => l && l.keys && Array.isArray(l.pending)) : [],
    hbSec: Number.isFinite(hb) ? Math.max(HB_MIN, Math.min(HB_MAX, Math.round(hb))) : HB_DEFAULT,
  };
}
export function saveConsoleConfig(storage, cfg) {
  storage.setItem(CONSOLE_KEY, JSON.stringify(cfg));
}

/** 駅×年代の系列名（同期で混在させない単位） */
export function ctxOf(stationId, editionId) {
  return `${stationId}@${editionId}`;
}
