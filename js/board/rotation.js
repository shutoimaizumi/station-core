/**
 * 発車標の画面切替（DOM非依存）
 *
 * 画面A：鹿児島本線上り（LCD）／画面B：鹿児島本線下り・長崎本線（LCD）／画面C：運行情報（LED）
 * 通常時 A→B、輸送障害時 A→B→C。切替は実時刻（端末時計）を周期で割って決めるため、
 * 複数の表示端末で同じ画面がそろい、画面切替によって時刻や列車状態がリセットされない。
 */
import { TARGET_LINE_IDS } from '../core/masters.js';

export const SCREEN_IDS = Object.freeze(['A', 'B', 'C']);

/** 輸送障害が発生しているか（いずれかの対象路線が平常運転以外、または模擬輸送障害中） */
export function isDisrupted(state) {
  const op = state.operation;
  if (!op) return false;
  if (op.simulated) return true;
  return TARGET_LINE_IDS.some((id) => op.lines[id] && op.lines[id].status !== 'normal');
}

/** 巡回する画面の並び */
export function screenSequence(state) {
  const b = state.board || {};
  if (b.mode === 'A' || b.mode === 'B' || b.mode === 'C') return [b.mode];
  if (b.forceInfo || isDisrupted(state)) return ['A', 'B', 'C'];
  return ['A', 'B'];
}

export function clampInterval(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n)) return 30;
  return Math.min(120, Math.max(10, Math.round(n)));
}

/**
 * 現在表示すべき画面と、次の切替までの残り時間。
 * @param {number} realMs 端末の実時刻（模擬時刻ではない）
 */
export function currentScreen(state, realMs) {
  const seq = screenSequence(state);
  const period = clampInterval(state.board && state.board.intervalSec) * 1000;
  const slot = Math.floor(realMs / period);
  return { id: seq[((slot % seq.length) + seq.length) % seq.length], sequence: seq, remainMs: period - (realMs - slot * period) };
}
