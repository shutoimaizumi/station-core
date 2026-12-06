/**
 * 鳴動イベントの生成と重複防止（DOM非依存）
 *
 * 「いつ・何を鳴らすか」だけを決める。再生は js/audio/engine.js が行う。
 * - 時刻の基準は発車標と同じ表示時刻（模擬時刻・常設表示の扱いを含む）。
 * - 前回の確認時刻から今回の確認時刻までの間（from, to] に到来したイベントだけを返す。
 *   画面を開いた時点・画面が休止していた間・模擬時刻を飛ばしたときに過ぎたイベントはさかのぼって鳴らさない。
 * - 遅延・運休・番線変更は、発車前の一定時間内（noticeLeadSec）で変更を検知したときに 1 回放送する。
 *   画面を開いた時点ですでにあった変更は放送しない（基準として記録するだけ）。
 * - 鳴らしたイベントはキー（営業日＋列車ID＋種類）で記録し、再読み込みしても同じキーは鳴らさない。
 */
import { expectedServiceSec, scheduledServiceSec } from '../core/schedule.js';
import { parseDate, jstMs } from '../core/time.js';
import { ANNOUNCE_KINDS, findAnnounceKind, shouldAnnounceTrain, shouldPlayDeparture } from './config.js';

/** 実時間でこれ以上あいた場合は、休止からの復帰とみなして間のイベントを鳴らさない */
export const MAX_REAL_GAP_MS = 5000;
/** 表示時刻の進みが実時間×倍率をこれ以上超えた場合は、時刻の変更（飛び）とみなす */
export const JUMP_TOLERANCE_MS = 2000;

/** 発車音響（メロディー・ベル）の優先度と待ち時間 */
export const DEPARTURE_PRIORITY = 3;
export const DEPARTURE_MAX_WAIT_SEC = 5;

/**
 * 今回確認する表示時刻の範囲を求める。
 * @param {{displayMs:number, realMs:number}|null} prev 前回
 * @param {{displayMs:number, realMs:number, rate?:number}} cur 今回（rate：模擬時刻の倍率、停止中は 0）
 * @returns {{from:number, to:number}|null} null は確認しない（初回・休止復帰・時刻の飛び）
 */
export function scanWindow(prev, cur) {
  if (!prev) return null;
  const realGap = cur.realMs - prev.realMs;
  if (!(realGap > 0) || realGap > MAX_REAL_GAP_MS) return null;
  const dispGap = cur.displayMs - prev.displayMs;
  const rate = Number.isFinite(cur.rate) ? Math.max(0, cur.rate) : 1;
  if (dispGap <= 0) return null;
  if (dispGap > realGap * rate + JUMP_TOLERANCE_MS) return null;
  return { from: prev.displayMs, to: cur.displayMs };
}

/** 営業日の 0 時（日本時間）の時刻（ms）。営業日秒（24時以降を含む）に足して実際の時刻を得る */
export function serviceBaseMs(serviceDate) {
  const p = parseDate(serviceDate);
  return p ? jstMs(p.year, p.month, p.day) : NaN;
}

function trainCopy(t) {
  return {
    id: t.id,
    trainNo: t.trainNo,
    type: t.type,
    name: { ...t.name },
    number: t.number,
    dep: t.dep,
    dest: { ...t.dest },
    platform: t.platform,
    originalPlatform: t.originalPlatform,
    delay: t.delay,
    cancelled: t.cancelled,
    line: t.line,
  };
}

function makeEvent(kind, t, date, atMs, keySuffix = kind) {
  if (kind === 'departure') {
    return { key: `${date}|${t.id}|departure`, kind, channel: 'melody', priority: DEPARTURE_PRIORITY, maxWaitSec: DEPARTURE_MAX_WAIT_SEC, atMs, train: trainCopy(t) };
  }
  const k = findAnnounceKind(kind);
  return { key: `${date}|${t.id}|${keySuffix}`, kind, channel: 'announcement', priority: k.priority, maxWaitSec: k.maxWaitSec, atMs, train: trainCopy(t) };
}

const inWin = (at, w) => at > w.from && at <= w.to;

/**
 * 時刻で決まるイベント（発車案内放送・接近放送・発車メロディー／ベル）。
 * 接近放送は「接近」操作（status='approach'）でも鳴らす（同じキーのため 1 回だけ）。
 * @param {object} audio 音声設定
 * @param {object[]} trains 当営業日の列車（timetable.activeTrains）
 * @param {{from:number,to:number}} win 表示時刻の範囲
 * @param {{serviceDate:string, dayStartSec:number}} ctx
 */
export function timedEvents(audio, trains, win, { serviceDate, dayStartSec }) {
  const out = [];
  if (!audio || !audio.master || !win) return out;
  const base = serviceBaseMs(serviceDate);
  if (!Number.isFinite(base)) return out;
  const a = audio.announce;
  for (const t of trains) {
    if (t.nextDay || t.status === 'departed') continue;
    const expSec = expectedServiceSec(t, dayStartSec);
    if (!Number.isFinite(expSec)) continue;
    const depMs = base + expSec * 1000;
    if (!t.cancelled && shouldAnnounceTrain(audio, t)) {
      if (a.kinds.guidance && a.timing.guidanceSec > 0 && t.status === 'none') {
        const at = depMs - a.timing.guidanceSec * 1000;
        if (inWin(at, win)) out.push(makeEvent('guidance', t, serviceDate, at));
      }
      if (a.kinds.approach) {
        const at = a.timing.approachSec > 0 ? depMs - a.timing.approachSec * 1000 : NaN;
        if (inWin(at, win)) out.push(makeEvent('approach', t, serviceDate, at));
        else if (t.status === 'approach' && Number.isFinite(t.statusAt) && inWin(t.statusAt, win)) out.push(makeEvent('approach', t, serviceDate, t.statusAt));
      }
    }
    if (shouldPlayDeparture(audio, t)) {
      const at = depMs + audio.departure.startOffsetSec * 1000;
      if (inWin(at, win)) out.push(makeEvent('departure', t, serviceDate, at));
    }
  }
  return out.sort((x, y) => x.atMs - y.atMs || x.priority - y.priority);
}

/** 列車の変更（遅延・運休・番線変更）の印。放送の対象になるものだけ */
function changeSignatures(audio, t) {
  const a = audio.announce;
  const out = [];
  if (t.cancelled) {
    if (a.kinds.cancel) out.push({ kind: 'cancel', sig: 'cancel' });
    return out;
  }
  if (t.originalPlatform && a.kinds.platform) out.push({ kind: 'platform', sig: `platform:${t.platform}` });
  if (t.delay >= a.delayMin && a.kinds.delay) out.push({ kind: 'delay', sig: `delay:${t.delay}` });
  return out;
}

/**
 * 遅延・運休・番線変更の放送イベント。
 * @param {Set<string>|null} seen 前回までに確認した変更の印（null は初回：基準として記録し、放送しない）
 * @returns {{ events: object[], seen: Set<string> }}
 */
export function noticeEvents(audio, trains, nowMs, seen, { serviceDate, dayStartSec }) {
  const next = new Set();
  const events = [];
  if (!audio || !audio.master || audio.announce.mode === 'off' || audio.announce.mode === 'manual') return { events, seen: next };
  const base = serviceBaseMs(serviceDate);
  if (!Number.isFinite(base)) return { events, seen: next };
  const lead = audio.announce.timing.noticeLeadSec * 1000;
  for (const t of trains) {
    if (t.nextDay || t.status === 'departed' || !shouldAnnounceTrain(audio, t)) continue;
    const depMs = base + (t.cancelled ? scheduledServiceSec(t, dayStartSec) : expectedServiceSec(t, dayStartSec)) * 1000;
    if (!Number.isFinite(depMs) || nowMs > depMs || nowMs < depMs - lead) continue;
    for (const c of changeSignatures(audio, t)) {
      const id = `${t.id}|${c.sig}`;
      next.add(id);
      if (seen && !seen.has(id)) events.push(makeEvent(c.kind, t, serviceDate, nowMs, c.sig));
    }
  }
  events.sort((x, y) => x.priority - y.priority || String(x.train.dep).localeCompare(String(y.train.dep)));
  return { events, seen: next };
}

/* ---------- 鳴動記録（再読み込み時の重複防止） ---------- */

/** 記録を残す期間（営業日をまたいだ確認に足りる長さ） */
export const FIRED_KEEP_MS = 36 * 3600 * 1000;
/** 記録の上限件数（長時間稼働で記録が増え続けないように） */
export const FIRED_MAX = 2000;

export function parseFiredLog(text) {
  try {
    const o = JSON.parse(text || '{}');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

/** 古い記録を削除した新しい記録を返す */
export function pruneFiredLog(log, nowRealMs) {
  const entries = Object.entries(log || {}).filter(([, at]) => Number.isFinite(at) && nowRealMs - at < FIRED_KEEP_MS);
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, FIRED_MAX));
}

/** まだ鳴らしていないイベントだけを残す */
export function unfired(events, log) {
  return events.filter((e) => !(log && e.key in log));
}

export { ANNOUNCE_KINDS };
