/**
 * 反転フラップ式発車標の表示設定（端末ごと。状態ではない）— DOM 非依存
 *
 * 区画・行数・回転速度・動作音の音源と ON/OFF。発車標の画面（flap-board.html）と操作卓が同じキーを読み書きし、
 * 操作卓での変更は storage イベントで発車標へ届く（同じブラウザ内）。
 */
import { SECTIONS_1974 } from './hakata1974.js';

export const PREFS_KEY = 'stationcore:flap:prefs:v1';
export const SPEEDS = Object.freeze([0.5, 1, 1.6]);
export const ROWS_MIN = 3;
export const ROWS_MAX = 6;
export const DEFAULT_SECTIONS = Object.freeze(['kdx', 'kdl', 'kux']);

/** 保存値・URL 指定を正規化する（不正な値は既定へ）。search は URL の ?sections=・?rows= */
export function normalizePrefs(raw, search = '') {
  const p = raw && typeof raw === 'object' ? raw : {};
  const q = new URLSearchParams(search || '');
  const ids = SECTIONS_1974.map((s) => s.id);
  const fromUrl = (q.get('sections') || '').split(',').filter((x) => ids.includes(x));
  const stored = Array.isArray(p.sections) ? p.sections.filter((x) => ids.includes(x)) : [];
  const picked = fromUrl.length ? fromUrl : stored;
  const sections = ids.filter((x) => picked.includes(x)).slice(0, 5);
  const rows = Number(q.get('rows')) || Number(p.rows) || 4;
  return {
    sections: sections.length ? sections : [...DEFAULT_SECTIONS],
    rows: Math.min(ROWS_MAX, Math.max(ROWS_MIN, Math.round(rows))),
    speed: SPEEDS.includes(Number(p.speed)) ? Number(p.speed) : 1,
    sound: typeof p.sound === 'string' && !p.sound.startsWith('builtin') ? p.sound : '',
    soundOn: p.soundOn === true,
  };
}

export function loadPrefs(storage, search = '') {
  let raw = {};
  try {
    raw = JSON.parse(storage.getItem(PREFS_KEY) || '{}') || {};
  } catch {
    raw = {};
  }
  return normalizePrefs(raw, search);
}

export function savePrefs(storage, prefs) {
  try {
    storage.setItem(PREFS_KEY, JSON.stringify(normalizePrefs(prefs)));
    return true;
  } catch {
    return false; // 保存できなくても表示は続ける
  }
}
