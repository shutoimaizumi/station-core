/**
 * LCD発車標の表示内容を生成する（DOM非依存）。
 * 色はキー（'text' | 'rapid' | 'limited' | 'alert' | 'alertSub'）で返し、実際の色は spec で決める。
 */
import { findType, findLine, findLineStatus } from '../core/masters.js';
import { boardTrains } from '../core/timetable.js';
import { LCD_SPEC } from './spec.js';

const TYPE_COLOR = { local: 'text', rapid: 'rapid', section_rapid: 'rapid', ltd_exp: 'limited', special: 'limited' };

/** 英語の種別表記（暫定） */
const TYPE_EN = { local: 'Local', rapid: 'Rapid', section_rapid: 'Sec. Rapid', ltd_exp: 'Ltd. Exp.', special: 'Special' };

export function toFullWidthDigits(s) {
  return String(s).replace(/[0-9]/g, (d) => String.fromCharCode(d.charCodeAt(0) + 0xfee0));
}

function nameWithNumber(name, number, lang, fullWidth = false) {
  if (!name) return '';
  if (number === null || number === undefined || !Number.isFinite(number)) return name;
  if (lang === 'en') return `${name} ${number}`;
  return `${name}${fullWidth ? toFullWidthDigits(number) : number}号`;
}

/**
 * 1列車分の LCD 表示内容。
 * @returns {{
 *   id:string, type:{text:string,color:string,spread:boolean},
 *   name:{lines:string[],color:string}, time:string,
 *   dest:{lines:string[]}, platform:{pre:string,num:string,post:string,changed:boolean},
 *   remark:{text:string,color:string}|null, cancelled:boolean
 * }}
 */
export function lcdRow(train, lang) {
  const en = lang === 'en';
  const type = findType(train.type) || findType('local');
  const color = TYPE_COLOR[type.id] || 'text';
  const nm = en ? train.name.en || train.name.ja : train.name.ja;

  let nameLines = [];
  let destLines = [en ? train.dest.en || train.dest.ja : train.dest.ja];
  if (train.coupled) {
    const c = train.coupled;
    const cName = en ? c.name.en || c.name.ja : c.name.ja;
    const cDest = en ? c.dest.en || c.dest.ja : c.dest.ja;
    // 写真準拠：1段目「愛称＋号数（全角数字）」、2段目「(併結列車の愛称)」。行先も同様に2段。
    nameLines = [nameWithNumber(nm, train.number, lang, LCD_SPEC.coupled.fullWidthDigits && !en), cName ? `(${cName})` : ''];
    destLines = [destLines[0], cDest ? `(${cDest})` : ''];
  } else if (nm) {
    nameLines = [nameWithNumber(nm, train.number, lang)];
  }

  let remark = null;
  if (train.cancelled) remark = { text: en ? 'Cancelled' : '運休', color: 'alert' };
  else if (train.originalDest) remark = { text: en ? 'Dest. changed' : '行先変更', color: 'alertSub' };
  else if (train.delay > 0) remark = { text: en ? `${train.delay} min late` : `約${train.delay}分遅れ`, color: 'alert' };
  else if (train.originalPlatform) remark = { text: en ? 'Track changed' : 'のりば変更', color: 'alertSub' };

  return {
    id: train.id,
    type: { text: en ? TYPE_EN[type.id] || type.en : type.ja, color, spread: !en && Array.from(type.ja).length === 2 },
    name: { lines: nameLines.filter((l, i) => l || i === 0), color: 'limited' },
    time: train.dep,
    dest: { lines: destLines },
    // 番線が未確認（空）の列車は推測せず空欄にする
    platform: !train.platform
      ? { pre: '', num: '', post: '', changed: false }
      : en
      ? { pre: 'Track ', num: train.platform, post: '', changed: Boolean(train.originalPlatform) }
      : { pre: '', num: train.platform, post: 'のりば', changed: Boolean(train.originalPlatform) },
    remark,
    cancelled: train.cancelled,
  };
}

/** 見出し帯の内容（路線名・方面・運行状況） */
export function lcdHeading(lineId, operation, lang) {
  const line = findLine(lineId);
  const en = lang === 'en';
  const op = operation && operation.lines ? operation.lines[lineId] : null;
  const st = findLineStatus(op ? op.status : 'normal');
  let status = '';
  if (st.id !== 'normal') {
    status = en ? st.en : st.ja;
    if (op.resumeEta && st.id === 'suspended') status += en ? ` (resume ~${op.resumeEta})` : `（再開見込 ${op.resumeEta}頃）`;
  }
  return {
    line: lineId,
    name: en ? line.en : line.ja,
    dir: en ? line.dirEn : line.dirJa,
    status,
    statusId: st.id,
  };
}

/**
 * 画面（A / B）の表示内容。
 * @param {object} screen LCD_SPEC.screens の要素
 * @param {object} opts scheduleOptions
 */
export function lcdScreenContent(screen, state, nowMs, lang, opts) {
  const upcoming = boardTrains(state, nowMs, opts);
  return {
    id: screen.id,
    sections: screen.sections.map((sec) => {
      const lines = sec.lines || [sec.line];
      const trains = upcoming.filter((t) => lines.includes(t.line)).slice(0, sec.rows);
      const rows = [];
      for (let i = 0; i < sec.rows; i++) rows.push(trains[i] ? lcdRow(trains[i], lang) : null);
      return { heading: lcdHeading(sec.line, state.operation, lang), rows };
    }),
  };
}
