/**
 * 音声の順番待ちと優先順位（DOM非依存）
 *
 * - 放送・発車音響は同時に 1 つだけ鳴らす（重ねない）。フラップ動作音はこの順番待ちに入れない。
 * - 鳴動中に新しい音が来たら、優先度（小さいほど優先）の順に待たせる。
 * - 待ち時間の上限（maxWaitSec）を過ぎた音は鳴らさずに省略する（時機を外した放送をしない）。
 * - 同じキーの音がすでに鳴動中・順番待ちなら追加しない。
 * - 割り込み：優先度 PREEMPTIBLE_FROM 以上（遅延・発車案内）の放送の鳴動中に、それより優先度の高い音が来たら、
 *   鳴動中の放送を止めて先に鳴らす。手動放送（priority 0）は常に割り込む。
 * 優先順位の値は暫定（js/audio/config.js ANNOUNCE_KINDS）。
 */

export const MANUAL_PRIORITY = 0;
/** この優先度以上の音は、より優先度の高い音に割り込まれる */
export const PREEMPTIBLE_FROM = 4;
export const MAX_QUEUE = 20;

export function createQueue() {
  return { current: null, waiting: [] };
}

function expiresAt(item, nowMs) {
  return nowMs + (Number.isFinite(item.maxWaitSec) ? item.maxWaitSec : 30) * 1000;
}

/**
 * 音を受け付ける。
 * @returns {'play'|'preempt'|'queued'|'duplicate'|'dropped'}
 *   play：すぐ鳴らす（current に入る）。preempt：鳴動中の音を止めて鳴らす（呼び出し側で停止する）。
 */
export function admit(q, item, nowMs) {
  if (q.current && q.current.key === item.key) return 'duplicate';
  if (q.waiting.some((w) => w.key === item.key)) return 'duplicate';
  const it = { ...item, queuedAt: nowMs, expiresAt: expiresAt(item, nowMs) };
  if (!q.current) {
    q.current = it;
    return 'play';
  }
  const cur = q.current;
  const manual = it.priority === MANUAL_PRIORITY;
  if (manual || (it.priority < cur.priority && cur.priority >= PREEMPTIBLE_FROM)) {
    q.current = it;
    return 'preempt';
  }
  if (q.waiting.length >= MAX_QUEUE) {
    // 最も優先度の低いものより低ければ受け付けない
    const worst = q.waiting.reduce((a, b) => (b.priority > a.priority ? b : a));
    if (worst.priority <= it.priority) return 'dropped';
    q.waiting.splice(q.waiting.indexOf(worst), 1);
  }
  q.waiting.push(it);
  q.waiting.sort((a, b) => a.priority - b.priority || a.queuedAt - b.queuedAt);
  return 'queued';
}

/**
 * 鳴動が終わった。次に鳴らす音を current に入れて返す（なければ null）。
 * @returns {{ next: object|null, expired: object[] }}
 */
export function finish(q, nowMs, key = null) {
  if (key && q.current && q.current.key !== key) return { next: q.current, expired: [] };
  q.current = null;
  const expired = [];
  while (q.waiting.length) {
    const it = q.waiting.shift();
    if (it.expiresAt < nowMs) {
      expired.push(it);
      continue;
    }
    q.current = it;
    break;
  }
  return { next: q.current, expired };
}

/** すべて止める */
export function clear(q) {
  const all = [q.current, ...q.waiting].filter(Boolean);
  q.current = null;
  q.waiting = [];
  return all;
}
