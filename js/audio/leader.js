/**
 * 音を鳴らす画面の調停（DOM非依存、Storage を引数で受け取る）
 *
 * 同じ端末で発車標を複数開いても、音を鳴らすのは 1 画面だけにする。
 * 最初に担当になった画面が一定間隔で記録を更新し続ける限り担当を続ける。記録が途絶えたら（画面を閉じた・休止した）
 * 他の画面が引き継ぐ。駅・年代ごと（保存キーごと）に調停する。
 */
export const LEADER_TTL_MS = 6000;

export function leaderKey(storageKey, role = 'board') {
  return `stationcore:audio-leader:${role}:${storageKey}`;
}

function read(storage, key) {
  try {
    const v = JSON.parse(storage.getItem(key) || 'null');
    return v && typeof v.id === 'string' && Number.isFinite(v.at) ? v : null;
  } catch {
    return null;
  }
}

/** 担当になれるか試す（担当中なら記録を更新する）。担当なら true */
export function tryLead(storage, key, myId, nowMs, ttlMs = LEADER_TTL_MS) {
  try {
    const cur = read(storage, key);
    if (cur && cur.id !== myId && nowMs - cur.at <= ttlMs && cur.at <= nowMs + ttlMs) return false;
    storage.setItem(key, JSON.stringify({ id: myId, at: nowMs }));
    const after = read(storage, key);
    return Boolean(after && after.id === myId);
  } catch {
    return true; // 保存できない環境では調停せずに鳴らす
  }
}

export function releaseLead(storage, key, myId) {
  try {
    const cur = read(storage, key);
    if (cur && cur.id === myId) storage.removeItem(key);
  } catch {
    /* 何もしない */
  }
}
