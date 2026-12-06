/**
 * 同期する状態（共有スライス）の抽出・差分・適用 — DOM 非依存
 *
 * 操作卓の状態（store.state）のうち、全表示端末で同じにする部分だけを共有する。
 * 端末ごとに独立の設定（音響・常設機能・表示の選択など）は共有しない（命令で端末ごとに設定する）。
 */
export const SHARED_KEYS = Object.freeze(['trains', 'message', 'clock', 'board', 'operation', 'overrides', 'dataMode', 'opDate', 'timetable', 'calendar', 'settings']);
/** settings のうち端末ごとの項目（共有しない） */
export const LOCAL_SETTINGS = Object.freeze(['kiosk', 'hideStatus']);

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** store.state から共有スライスを取り出す（複製） */
export function extractShared(state) {
  const out = {};
  for (const k of SHARED_KEYS) {
    if (state[k] === undefined) continue;
    if (k === 'settings') {
      out.settings = clone(Object.fromEntries(Object.entries(state.settings).filter(([n]) => !LOCAL_SETTINGS.includes(n))));
    } else out[k] = clone(state[k]);
  }
  return out;
}

/**
 * 共有スライスの差分（操作の列）。trains は列車 ID ごとの追加・更新・削除、その他は丸ごと置き換え。
 * @returns {Array<{ k: string, v?: any, up?: object[], rm?: string[] }>}
 */
export function diffShared(prev, next) {
  const ops = [];
  for (const k of SHARED_KEYS) {
    const a = prev ? prev[k] : undefined;
    const b = next[k];
    if (b === undefined || same(a, b)) continue;
    if (k === 'trains' && Array.isArray(a) && Array.isArray(b)) {
      const byId = new Map(a.map((t) => [t.id, t]));
      const up = b.filter((t) => !byId.has(t.id) || !same(byId.get(t.id), t));
      const ids = new Set(b.map((t) => t.id));
      const rm = a.filter((t) => !ids.has(t.id)).map((t) => t.id);
      // 並び順が変わった場合は丸ごと置き換える（順序は表示に影響しうるため）
      const order = (arr) => arr.map((t) => t.id).join('\u0000');
      const kept = a.filter((t) => ids.has(t.id));
      if (order(kept) !== order(b.filter((t) => byId.has(t.id)))) ops.push({ k, v: b });
      else ops.push({ k, up, rm });
    } else ops.push({ k, v: b });
  }
  return ops;
}

/** 差分を共有スライスへ適用する（新しいオブジェクトを返す） */
export function applyOps(shared, ops) {
  const out = { ...shared };
  for (const op of ops) {
    if (!SHARED_KEYS.includes(op.k)) continue; // 未知のスライスは無視
    if (op.k === 'trains' && op.up) {
      const cur = Array.isArray(out.trains) ? out.trains.filter((t) => !(op.rm || []).includes(t.id)) : [];
      const idx = new Map(cur.map((t, i) => [t.id, i]));
      for (const t of op.up) {
        if (idx.has(t.id)) cur[idx.get(t.id)] = t;
        else cur.push(t);
      }
      out.trains = cur;
    } else out[op.k] = op.v;
  }
  return out;
}

/** 共有スライスを、端末の保存状態（store.state）へ重ねる。端末ごとの項目は保つ */
export function mergeShared(localState, shared) {
  const out = { ...localState };
  for (const k of SHARED_KEYS) {
    if (shared[k] === undefined) continue;
    if (k === 'settings') {
      const keep = Object.fromEntries(Object.entries(localState.settings || {}).filter(([n]) => LOCAL_SETTINGS.includes(n)));
      out.settings = { ...shared.settings, ...keep };
    } else out[k] = shared[k];
  }
  return out;
}

/**
 * 端末と操作卓の時計のずれの補正。offsetMs = 端末の時刻 − 操作卓の時刻（端末が進んでいれば正）。
 * 操作卓の時計状態の anchorReal（操作卓の実時刻）を、端末の実時刻へ読み替える。
 */
export function adjustClock(clock, offsetMs) {
  if (!clock || !Number.isFinite(offsetMs) || typeof clock.anchorReal !== 'number') return clock;
  return { ...clock, anchorReal: clock.anchorReal + offsetMs };
}

/** NTP 方式の時刻差の推定：t0 端末送信、t1 操作卓受信、t2 操作卓返信、t3 端末受信（いずれもその機器の実時刻 ms） */
export function estimateOffset(t0, t1, t2, t3) {
  return { offsetMs: (t0 - t1 + (t3 - t2)) / 2, rttMs: t3 - t0 - (t2 - t1) };
}
