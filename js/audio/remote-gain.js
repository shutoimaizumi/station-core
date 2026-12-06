/**
 * 遠隔操作による端末ごとの消音・音量（DOM 非依存）
 *
 * 操作卓から届く mute / volume は、この端末の「全体の出力」にかける倍率として別に保持する。
 * 音声設定（state.audio：チャンネル音量・消音スイッチ・夜間消音）は書き換えない（遠隔の指示を解除すれば元の設定どおりに戻る）。
 * 再生するのは利用者が登録した音源だけという方針は変わらない（遠隔操作から音を鳴らす命令は存在しない）。
 */
export const REMOTE_KEY = 'stationcore:remote:v1';

export function normalizeRemote(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const v = Number(r.volume);
  return { mute: r.mute === true, volume: Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 100 };
}

export function loadRemote(storage) {
  try {
    return normalizeRemote(JSON.parse(storage.getItem(REMOTE_KEY) || 'null'));
  } catch {
    return normalizeRemote(null);
  }
}

/** 出力にかける倍率（0〜1） */
export function remoteFactor(r) {
  const n = normalizeRemote(r);
  return n.mute ? 0 : n.volume / 100;
}

const listeners = new Set();

export function saveRemote(storage, patch) {
  const next = normalizeRemote({ ...loadRemote(storage), ...patch });
  try {
    storage.setItem(REMOTE_KEY, JSON.stringify(next));
  } catch {
    /* 保存できなくても倍率は反映する */
  }
  for (const fn of listeners) fn(next);
  return next;
}

/** 変化の購読（同じページ内の変更。別タブの変更は storage イベント）。解除関数を返す */
export function watchRemote(fn, win = globalThis) {
  listeners.add(fn);
  const onStorage = (e) => {
    if (e.key === null || e.key === REMOTE_KEY) fn(loadRemote(win.localStorage));
  };
  if (win.addEventListener) win.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    if (win.removeEventListener) win.removeEventListener('storage', onStorage);
  };
}

export function currentFactor() {
  try {
    return remoteFactor(loadRemote(globalThis.localStorage));
  } catch {
    return 1;
  }
}
