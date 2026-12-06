/**
 * ダイヤ処理（DOM非依存）
 * - 発車時刻順の整列
 * - 発車済み列車の判定・除外
 * - 発車標に表示する行データ・案内文の生成
 */
import { runsOf, hasSpans } from './msgcolor.js';
import { parseHHMM, toServiceSec, secOfDayFromMs } from './time.js';
import { findType, findStatus, findLine, findLineStatus, LED_COLORS, TARGET_LINE_IDS } from './masters.js';

/** 既定の運用設定 */
export const DEFAULT_SCHEDULE_OPTIONS = Object.freeze({
  dayStartSec: 4 * 3600,
  /** 定刻（＋遅延）を過ぎてから表示を消すまでの猶予（秒） */
  graceSec: 30,
  /** 「発車」操作後に表示を消すまでの時間（秒） */
  departedHoldSec: 20,
});

/** 定刻の営業日秒数 */
export function scheduledServiceSec(train, dayStartSec = DEFAULT_SCHEDULE_OPTIONS.dayStartSec) {
  const s = parseHHMM(train.dep);
  if (Number.isNaN(s)) return Infinity;
  return toServiceSec(s, dayStartSec);
}

/** 遅延を加味した見込み発車の営業日秒数 */
export function expectedServiceSec(train, dayStartSec = DEFAULT_SCHEDULE_OPTIONS.dayStartSec) {
  return scheduledServiceSec(train, dayStartSec) + (train.delay || 0) * 60;
}

/** 発車時刻順（定刻順、同時刻は列車番号順）に並べた新しい配列を返す。 */
export function sortTrains(trains, dayStartSec = DEFAULT_SCHEDULE_OPTIONS.dayStartSec) {
  return [...trains].sort((a, b) => {
    const d = scheduledServiceSec(a, dayStartSec) - scheduledServiceSec(b, dayStartSec);
    if (d !== 0) return d;
    return String(a.trainNo).localeCompare(String(b.trainNo), 'ja', { numeric: true });
  });
}

/**
 * 発車済み（＝発車標から除外する）かどうか。
 * - 「発車」状態にしてから departedHoldSec 経過したもの
 * - 運休：定刻＋猶予を過ぎたもの
 * - 接近・入線・停車中は時刻を過ぎても除外しない（係員操作を優先）
 * - それ以外：見込み発車時刻＋猶予を過ぎたもの
 */
export function isDeparted(train, nowMs, opts = {}) {
  const o = { ...DEFAULT_SCHEDULE_OPTIONS, ...opts };
  if (train.status === 'departed') {
    if (!Number.isFinite(train.statusAt)) return true;
    return nowMs - train.statusAt >= o.departedHoldSec * 1000;
  }
  if (train.status === 'approach' || train.status === 'arriving' || train.status === 'stopped') return false;
  const nowSvc = toServiceSec(secOfDayFromMs(nowMs), o.dayStartSec);
  const limit = train.cancelled ? scheduledServiceSec(train, o.dayStartSec) : expectedServiceSec(train, o.dayStartSec);
  return nowSvc >= limit + o.graceSec;
}

/** 発車標に表示する列車（発車済み除外・整列済み）を返す。 */
export function upcomingTrains(trains, nowMs, opts = {}) {
  const o = { ...DEFAULT_SCHEDULE_OPTIONS, ...opts };
  return sortTrains(trains.filter((t) => !isDeparted(t, nowMs, o)), o.dayStartSec);
}

/**
 * 1列車分の表示内容を言語別に生成する。
 * 戻り値の各フィールドは { text, color, blink? } 。
 */
export function rowContent(train, lang) {
  const en = lang === 'en';
  const type = findType(train.type) || findType('local');
  const status = findStatus(train.status);
  const nameText = en ? train.name.en || train.name.ja : train.name.ja;
  let name = '';
  if (nameText) {
    if (train.number !== null && Number.isFinite(train.number)) {
      name = en ? `${nameText} ${train.number}` : `${nameText}${train.number}号`;
    } else {
      name = nameText;
    }
  }

  let remark = { text: '', color: LED_COLORS.ORANGE, blink: false };
  if (train.cancelled) {
    remark = { text: en ? 'Cancelled' : '運休', color: LED_COLORS.RED, blink: false };
  } else if (status.id !== 'none') {
    remark = {
      text: en ? status.en : status.id === 'stopped' ? '停車中' : status.id === 'arriving' ? '入線中' : status.ja,
      color: status.id === 'approach' ? LED_COLORS.RED : status.id === 'departed' ? LED_COLORS.ORANGE : LED_COLORS.GREEN,
      blink: status.id === 'approach',
    };
  } else if (train.delay > 0) {
    remark = { text: en ? `${train.delay}min late` : `${train.delay}分遅れ`, color: LED_COLORS.RED, blink: false };
  } else if (train.originalDest) {
    remark = { text: en ? 'Dest.chg' : '行先変更', color: LED_COLORS.ORANGE, blink: false };
  } else if (en ? train.remark.en : train.remark.ja) {
    remark = { text: en ? train.remark.en : train.remark.ja, color: LED_COLORS.ORANGE, blink: false };
  }

  return {
    id: train.id,
    type: { text: en ? type.en : type.ja, color: type.color },
    name: { text: name, color: type.color },
    time: { text: train.dep, color: LED_COLORS.GREEN },
    dest: { text: en ? train.dest.en || train.dest.ja : train.dest.ja, color: LED_COLORS.ORANGE },
    platform: {
      text: train.platform,
      color: train.originalPlatform ? LED_COLORS.RED : LED_COLORS.GREEN,
    },
    remark,
    cancelled: train.cancelled,
  };
}

/**
 * 案内メッセージ（スクロール表示）を言語別に生成する。
 * 自動案内（運休・番線変更・遅延）と任意の案内文を連結する。
 * 戻り値は { text, color } の配列（セグメント）。
 */
export function buildMessages(trains, manual, lang, { autoNotices = true, operation = null } = {}) {
  const en = lang === 'en';
  const segs = [];
  if (autoNotices && operation) segs.push(...lineStatusMessages(operation, lang));
  if (autoNotices) {
    for (const t of trains) {
      const label = trainLabel(t, lang);
      if (t.cancelled) {
        segs.push({
          text: en ? `The ${label} for ${t.dest.en || t.dest.ja} has been cancelled.` : `${t.dep}発 ${label} ${t.dest.ja}行きは運休となりました。`,
          color: LED_COLORS.RED,
        });
      } else if (t.originalPlatform) {
        segs.push({
          text: en
            ? `The ${label} for ${t.dest.en || t.dest.ja} will depart from track ${t.platform} instead of track ${t.originalPlatform}.`
            : `${t.dep}発 ${label} ${t.dest.ja}行きは、${t.originalPlatform}番のりばから${t.platform}番のりばに変更となりました。`,
          color: LED_COLORS.RED,
        });
      } else if (t.originalDest) {
        segs.push({
          text: en
            ? `The ${label} originally bound for ${t.originalDest.en || t.originalDest.ja} will now terminate at ${t.dest.en || t.dest.ja}.`
            : `${t.dep}発 ${label} ${t.originalDest.ja}行きは、行先を${t.dest.ja}に変更して運転します。`,
          color: LED_COLORS.RED,
        });
      } else if (t.delay >= 5) {
        segs.push({
          text: en
            ? `The ${label} for ${t.dest.en || t.dest.ja} is delayed about ${t.delay} minutes.`
            : `${t.dep}発 ${label} ${t.dest.ja}行きは、約${t.delay}分遅れて運転しています。`,
          color: LED_COLORS.ORANGE,
        });
      }
    }
  }
  const text = manual ? (en ? manual.en : manual.ja) : '';
  if (manual && manual.enabled !== false && text) {
    const color = manual.color || LED_COLORS.ORANGE;
    const spans = manual.spans && manual.spans[en ? 'en' : 'ja'];
    // 部分的な色指定がある場合は、全体を 1 本の文として配置し、文字ごとに色を付ける（位置・字間は 1 色のときと同じ）
    segs.push(hasSpans(spans) ? { text, color, runs: runsOf(text, spans, color) } : { text, color });
  }
  return segs;
}

/** 路線の運行状況の案内文（平常運転の路線は含めない） */
export function lineStatusMessages(operation, lang) {
  const en = lang === 'en';
  const out = [];
  if (!operation || !operation.lines) return out;
  for (const id of TARGET_LINE_IDS) {
    const op = operation.lines[id];
    if (!op || op.status === 'normal') continue;
    const line = findLine(id);
    const st = findLineStatus(op.status);
    const reason = en ? op.reason.en : op.reason.ja;
    let text;
    if (en) {
      text = `${line.en} (${line.dirEn}): ${st.en}${reason ? ` due to ${reason}` : ''}.`;
      if (op.status === 'suspended' && op.resumeEta) text += ` Service is expected to resume around ${op.resumeEta}.`;
    } else {
      text = `${line.ja}（${line.dirJa}）は、${reason ? `${reason}のため、` : ''}${st.id === 'delay' ? '列車に遅れが出ています' : st.id === 'resumed' ? '運転を再開しました' : '運転を見合わせています'}。`;
      if (op.status === 'suspended' && op.resumeEta) text += `運転再開は${op.resumeEta}頃の見込みです。`;
    }
    out.push({ text, color: op.status === 'resumed' ? LED_COLORS.GREEN : LED_COLORS.RED });
  }
  return out;
}

function trainLabel(t, lang) {
  const type = findType(t.type) || findType('local');
  if (lang === 'en') {
    const n = t.name.en || t.name.ja;
    if (n) return `${type.en} ${n}${t.number ? ` ${t.number}` : ''}`;
    return `${t.dep} ${type.en} train`;
  }
  if (t.name.ja) return `${type.ja} ${t.name.ja}${t.number ? `${t.number}号` : ''}`;
  return `${type.ja}列車`;
}

/**
 * 表示言語を求める。langMode：'ja' 日本語固定／'en' 英語固定／'auto' 日英自動切替。
 * langMode が未設定の場合は日本語固定（Phase 2 の初期設定）。
 */
export function langFor(settings, nowRealMs) {
  const mode = settings && settings.langMode;
  if (mode === 'en') return 'en';
  if (mode === 'auto') return langAt(nowRealMs, settings.langJaSec ?? 6, settings.langEnSec ?? 4);
  return 'ja';
}

/** 言語交互表示：経過時間から現在の言語を求める。 */
export function langAt(nowRealMs, jaSec, enSec) {
  const period = (jaSec + enSec) * 1000;
  if (period <= 0) return 'ja';
  const phase = ((nowRealMs % period) + period) % period;
  return phase < jaSec * 1000 ? 'ja' : 'en';
}
