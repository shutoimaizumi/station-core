/**
 * 簡易ランダム再生モード（DOM非依存）
 *
 * 利用者が登録した音源（MP3・WAV）だけを使う。標準の合成音・音声合成は使わない。音源がなければ無音。
 * 音源を「放送用」「チャイム用」の 2 つのグループに分けるだけで自動運用できる（番線・種別・行先ごとの割り当てはない）。
 *  - 放送用：各列車の発車の leadSec 秒前に、グループの音源から 1 つをランダムに鳴らす（chancePct の確率）。
 *  - チャイム用：intervalMin 分ごと（randomize のときは間隔を 0.5〜1.5 倍でばらつかせる）に、ランダムに 1 つ鳴らす。
 * 同じ音源の連続再生を避け（2 つ以上あるとき）、音源どうしは重ねない（鳴動中は鳴らさない）。
 * 時刻の基準は表示時刻（現在時刻連動・模擬時刻運転）。時刻モードごとの扱いは scheduler.js の autoPolicy に従う。
 */
import { expectedServiceSec } from '../core/schedule.js';
import { serviceDateOf, parseDate, jstMs } from '../core/time.js';

/** 営業日の 0 時（日本時間）の時刻（ms）。config.js ↔ scheduler.js の循環を避けるため、ここに持つ */
function serviceBaseMs(serviceDate) {
  const p = parseDate(serviceDate);
  return p ? jstMs(p.year, p.month, p.day) : NaN;
}

export const RANDOM_GROUPS = Object.freeze([
  Object.freeze({ id: 'announce', ja: '放送用' }),
  Object.freeze({ id: 'chime', ja: 'チャイム用' }),
]);
export const RANDOM_LIMITS = Object.freeze({
  volume: [0, 100],
  leadSec: [0, 300],
  chancePct: [0, 100],
  intervalMin: [1, 120],
});
export const MAX_GROUP_SOUNDS = 50;
export const RANDOM_PRIORITY = 5;

function clampInt(v, [min, max], def) {
  const n = Number(v);
  if (!Number.isFinite(n) || v === null || v === '') return def;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function defaultRandomConfig() {
  return {
    enabled: false,
    announce: { enabled: true, ids: [], volume: 70, leadSec: 30, chancePct: 100 },
    chime: { enabled: true, ids: [], volume: 70, intervalMin: 15, randomize: false },
  };
}

function ids(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    const s = String(x ?? '').slice(0, 64);
    // 標準の合成音（builtin:）は使わない
    if (s && !s.startsWith('builtin:') && !out.includes(s)) out.push(s);
    if (out.length >= MAX_GROUP_SOUNDS) break;
  }
  return out;
}

/** 保存データの正規化（不正な値は既定値へ。標準音の ID は取り除く。同じ音源は 2 つのグループに入れない） */
export function normalizeRandom(raw) {
  const def = defaultRandomConfig();
  const r = raw && typeof raw === 'object' ? raw : {};
  const a = r.announce && typeof r.announce === 'object' ? r.announce : {};
  const c = r.chime && typeof r.chime === 'object' ? r.chime : {};
  const announceIds = ids(a.ids);
  const chimeIds = ids(c.ids).filter((x) => !announceIds.includes(x));
  return {
    enabled: r.enabled === true,
    announce: {
      enabled: a.enabled !== false,
      ids: announceIds,
      volume: clampInt(a.volume, RANDOM_LIMITS.volume, def.announce.volume),
      leadSec: clampInt(a.leadSec, RANDOM_LIMITS.leadSec, def.announce.leadSec),
      chancePct: clampInt(a.chancePct, RANDOM_LIMITS.chancePct, def.announce.chancePct),
    },
    chime: {
      enabled: c.enabled !== false,
      ids: chimeIds,
      volume: clampInt(c.volume, RANDOM_LIMITS.volume, def.chime.volume),
      intervalMin: clampInt(c.intervalMin, RANDOM_LIMITS.intervalMin, def.chime.intervalMin),
      randomize: c.randomize === true,
    },
  };
}

/** グループの音源（登録済みのものだけ）から 1 つ選ぶ。2 つ以上あるときは直前と同じものを避ける。なければ null */
export function pickSound(groupIds, available, lastId, rng = Math.random) {
  const ok = (groupIds || []).filter((x) => !available || available.includes(x));
  if (!ok.length) return null;
  const pool = ok.length > 1 ? ok.filter((x) => x !== lastId) : ok;
  return pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
}

/** 次のチャイムまでの間（ms）。randomize のときは 0.5〜1.5 倍 */
export function chimeDelayMs(cfg, rng = Math.random) {
  const base = cfg.intervalMin * 60 * 1000;
  return cfg.randomize ? Math.round(base * (0.5 + rng())) : base;
}

/**
 * チャイムの進行。
 * @param {{nextAt:number|null}} st 状態（更新後を返す）
 * @param {number} displayMs 表示時刻
 * @param {boolean} hasWin 連続した時刻の進みがあるか（飛び・初回・停止中は false。その場合は予定を取り直し、鳴らさない）
 * @returns {{ fire:boolean, st:{nextAt:number|null} }}
 */
export function chimeStep(st, displayMs, hasWin, cfg, rng = Math.random) {
  if (!hasWin || st.nextAt === null || !Number.isFinite(st.nextAt)) return { fire: false, st: { nextAt: displayMs + chimeDelayMs(cfg, rng) } };
  if (displayMs >= st.nextAt) return { fire: true, st: { nextAt: displayMs + chimeDelayMs(cfg, rng) } };
  return { fire: false, st };
}

/**
 * 発車の leadSec 秒前に到来した列車の放送イベント。確認範囲が営業日の区切りをまたぐときは前後の営業日それぞれで求める。
 * @param {(ms:number)=>object[]} trainsAt その時刻の営業日の列車（timetable.activeTrains）
 */
export function randomDepartureEvents(random, trainsAt, win, dayStartSec) {
  if (!win || !random || !random.enabled || !random.announce.enabled) return [];
  const lead = random.announce.leadSec * 1000;
  const dFrom = serviceDateOf(win.from, dayStartSec);
  const dates = [...new Set([dFrom, serviceDateOf(win.to, dayStartSec)])];
  const out = [];
  for (const d of dates) {
    const base = serviceBaseMs(d);
    if (!Number.isFinite(base)) continue;
    for (const t of trainsAt(d === dFrom ? win.from : win.to)) {
      if (t.nextDay || t.cancelled || t.status === 'departed') continue;
      const exp = expectedServiceSec(t, dayStartSec);
      if (!Number.isFinite(exp)) continue;
      const at = base + exp * 1000 - lead;
      if (at > win.from && at <= win.to) out.push({ key: `${d}|${t.id}|random`, kind: 'random-announce', group: 'announce', channel: 'random', priority: RANDOM_PRIORITY, maxWaitSec: 0, atMs: at, train: { id: t.id, dep: t.dep, dest: t.dest } });
    }
  }
  return out.sort((x, y) => x.atMs - y.atMs);
}

/** 簡易モードで使える状態か（音源が 1 つもなければ無音）。操作卓の表示用 */
export function randomSummary(random, available) {
  const n = (g) => g.ids.filter((x) => !available || available.includes(x)).length;
  return { announce: n(random.announce), chime: n(random.chime) };
}
