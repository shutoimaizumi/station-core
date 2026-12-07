/**
 * 実ダイヤ（時刻表ベースの運転）モジュール（DOM非依存）
 *
 * - 時刻表（TimetableEntry の集合）と運転日の規則から、営業日ごとの列車を展開する。
 * - 曜日区分（平日・土曜・日曜・祝日）、運転日指定（臨時列車）、運休日、適用期間（ダイヤ改正）を扱う。
 * - 営業日は日本標準時の午前4時で切り替わる（settings.dayStartHour）。
 * - 係員操作（遅延・運休・番線変更・行先変更・状態）は、展開した列車に対する「上書き」として営業日ごとに保存する。
 * - 路線は行先から推定せず、データで明示する（line 必須）。
 *
 * 実ダイヤそのものはリポジトリに収録しない（docs/05_情報源と利用条件.md）。
 * 利用者が登録したデータは、駅・年代ごとの保存先（LocalStorage）にのみ保存される。
 */
import { normalizeHHMM, parseDate, serviceDateOf, addDays, weekdayOf, clockNow, SERVICE_DAY_START_SEC } from './time.js';
import { holidayName } from './holidays.js';
import { findType, findLine, findStatus, TRAIN_TYPES, ALL_LINE_IDS } from './masters.js';
import { blankTrain, normalizeCoupled } from './model.js';
import { upcomingTrains, sortTrains, DEFAULT_SCHEDULE_OPTIONS } from './schedule.js';

/** 曜日区分 */
export const DAY_TYPES = Object.freeze([
  Object.freeze({ id: 'weekday', ja: '平日', en: 'Weekdays' }),
  Object.freeze({ id: 'saturday', ja: '土曜', en: 'Saturdays' }),
  Object.freeze({ id: 'sunday', ja: '日曜', en: 'Sundays' }),
  Object.freeze({ id: 'holiday', ja: '祝日', en: 'Holidays' }),
]);
const DAY_TYPE_IDS = DAY_TYPES.map((d) => d.id);

/** 曜日区分の別名（CSV・JSON の入力用） */
const DAY_ALIASES = {
  daily: DAY_TYPE_IDS,
  毎日: DAY_TYPE_IDS,
  weekday: ['weekday'],
  平日: ['weekday'],
  saturday: ['saturday'],
  土曜: ['saturday'],
  土曜日: ['saturday'],
  sunday: ['sunday'],
  日曜: ['sunday'],
  日曜日: ['sunday'],
  holiday: ['holiday'],
  祝日: ['holiday'],
  休日: ['sunday', 'holiday'],
  sat_holiday: ['saturday', 'sunday', 'holiday'],
  土休日: ['saturday', 'sunday', 'holiday'],
  weekend: ['saturday', 'sunday', 'holiday'],
};

/** 列車種別の別名（日本語表記・英語表記からも指定できる） */
function resolveType(v) {
  const s = String(v ?? '').trim();
  if (findType(s)) return s;
  const t = TRAIN_TYPES.find((x) => x.ja === s || x.en.toLowerCase() === s.toLowerCase());
  return t ? t.id : null;
}

/** 使用中の表示ダイヤの区分 */
export const DATA_MODES = Object.freeze([
  Object.freeze({ id: 'sample', ja: '試験用・手動ダイヤ', en: 'Test / manual timetable' }),
  Object.freeze({ id: 'real', ja: '実ダイヤ（時刻表ベース）', en: 'Timetable-based' }),
]);

/** 終電後の表示方法 */
export const AFTER_LAST_MODES = Object.freeze([
  Object.freeze({ id: 'next', ja: '翌営業日の始発から続けて表示（暫定の既定）' }),
  Object.freeze({ id: 'blank', ja: '表示しない（列車行を空欄）' }),
]);

/** 係員操作として営業日ごとに保存する項目 */
export const OVERRIDE_FIELDS = Object.freeze(['delay', 'cancelled', 'platform', 'originalPlatform', 'dest', 'originalDest', 'status', 'statusAt']);

export function defaultTimetableMeta() {
  return {
    /** 駅 ID・年代 ID（登録先の確認用） */
    stationId: '',
    edition: '',
    /** このダイヤの改正日（適用開始日） "YYYY-MM-DD" */
    revisionDate: null,
    /** 適用期間（任意）。期間外の営業日には列車を展開しない */
    validFrom: null,
    validTo: null,
    /** 情報取得元（名称・URL・利用条件の確認結果） */
    sources: [],
    /** データ確認日 "YYYY-MM-DD" */
    confirmedAt: null,
    /** 架空データか（試験用） */
    fictional: false,
    notes: '',
    registeredAt: null,
  };
}

export function defaultTimetable() {
  return { meta: defaultTimetableMeta(), entries: [] };
}

/** 暦の個別指定（例：年末年始を「祝日」ダイヤで運転） */
export function defaultCalendar() {
  return { dayTypeOverrides: {} };
}

function str(v, max = 64) {
  if (v === null || v === undefined) return '';
  return String(v).trim().slice(0, max);
}

function bilingual(v, max = 24) {
  if (typeof v === 'string') return { ja: str(v, max), en: '' };
  if (!v || typeof v !== 'object') return { ja: '', en: '' };
  return { ja: str(v.ja, max), en: str(v.en, max) };
}

function dateOrNull(v) {
  const s = str(v, 10);
  return s && parseDate(s) ? s : null;
}

function dateList(v) {
  const arr = Array.isArray(v) ? v : String(v ?? '').split(/[;,\s|／]+/);
  return arr.map((x) => str(x, 10)).filter(Boolean);
}

/** 曜日区分の指定を正規化する。未知の語は invalid に入れる */
export function parseDays(v) {
  const words = Array.isArray(v) ? v : String(v ?? '').split(/[;,\s|・／+]+/);
  const set = new Set();
  const invalid = [];
  for (const w0 of words) {
    const w = String(w0).trim();
    if (!w) continue;
    const m = DAY_ALIASES[w] || DAY_ALIASES[w.toLowerCase()];
    if (m) m.forEach((x) => set.add(x));
    else invalid.push(w);
  }
  return { days: DAY_TYPE_IDS.filter((d) => set.has(d)), invalid };
}

/**
 * 時刻表の1列車（TimetableEntry）を正規化する。不正値はそのまま残し、validateEntry で検出する。
 * 番線が空欄の場合は null（未確認）とし、推測で補わない。
 */
export function normalizeEntry(src) {
  const s = src && typeof src === 'object' ? src : {};
  const days = parseDays(s.days);
  const type = resolveType(s.type);
  const number = s.number === null || s.number === undefined || s.number === '' ? null : Number(s.number);
  return {
    id: str(s.id, 40),
    trainNo: str(s.trainNo, 12).toUpperCase(),
    type: type || str(s.type, 16),
    name: bilingual(s.name),
    number,
    dep: normalizeHHMM(str(s.dep, 8)) || str(s.dep, 8),
    dest: bilingual(s.dest),
    platform: str(s.platform, 4) || null,
    line: str(s.line, 24),
    direction: bilingual(s.direction, 32),
    coupled: normalizeCoupled(s.coupled),
    days: days.days,
    daysInvalid: days.invalid,
    runDates: dateList(s.runDates),
    exceptDates: dateList(s.exceptDates),
    validFrom: str(s.validFrom, 10) || null,
    validTo: str(s.validTo, 10) || null,
    remark: bilingual(s.remark, 32),
    source: str(s.source, 200),
    confirmedAt: str(s.confirmedAt, 10) || null,
    /** 暫定（他の曜日区分のダイヤで代用・補完した）曜日区分。days の部分集合。実データと区別するための内部情報 */
    provDays: parseDays(s.provDays).days,
    /** 番線が提供データにない（路線・方面・種別から推定した）値か。表示は通常の番線と同じ */
    platformEst: s.platformEst === true || s.platformEst === 'true' || s.platformEst === '1' || s.platformEst === 1,
  };
}

/** 保存用（検証用の作業項目を除く） */
export function storableEntry(e) {
  const { daysInvalid, ...rest } = e;
  return rest;
}

/**
 * 1列車の検証。{ errors, warnings }（日本語）を返す。
 * 不明な値を推測で補わないため、必須項目の欠落はエラー、確認できていない任意項目は警告とする。
 */
export function validateEntry(e) {
  const errors = [];
  const warnings = [];
  if (!e.id) errors.push('列車ID がありません');
  else if (!/^[0-9A-Za-z_.:-]{1,40}$/.test(e.id)) errors.push('列車ID は英数字と _ . : - で40文字以内にしてください');
  if (!findType(e.type)) errors.push(`列車種別「${e.type}」が不正です`);
  if (!normalizeHHMM(e.dep || '')) errors.push('発車時刻は HH:MM 形式で入力してください');
  if (!e.dest.ja) errors.push('行先がありません');
  if (!e.line) errors.push('路線がありません（行先からは推定しません）');
  else if (!ALL_LINE_IDS.includes(e.line) && e.line !== 'other') errors.push(`路線「${e.line}」が不正です`);
  if (e.platform !== null && !/^[0-9]{1,2}[A-Za-z]?$/.test(e.platform)) errors.push('番線は数字（例：5）で入力してください');
  if (e.platform === null) warnings.push('番線が未確認です（空欄で表示します）');
  if (e.number !== null && (!Number.isInteger(e.number) || e.number < 1 || e.number > 999)) errors.push('号数は 1〜999 の整数で入力してください');
  if (e.trainNo && !/^[0-9A-Z]{1,8}$/.test(e.trainNo)) errors.push('列車番号は英数字8文字以内で入力してください');
  if (e.daysInvalid && e.daysInvalid.length) errors.push(`運転日区分「${e.daysInvalid.join('・')}」が不正です`);
  if (!e.days.length && !e.runDates.length) errors.push('運転日（曜日区分または運転日指定）がありません');
  for (const d of e.runDates) if (!parseDate(d)) errors.push(`運転日「${d}」の日付が不正です`);
  for (const d of e.exceptDates) if (!parseDate(d)) errors.push(`運休日「${d}」の日付が不正です`);
  if (e.validFrom && !parseDate(e.validFrom)) errors.push('適用開始日の日付が不正です');
  if (e.validTo && !parseDate(e.validTo)) errors.push('適用終了日の日付が不正です');
  if (e.validFrom && e.validTo && e.validFrom > e.validTo) errors.push('適用期間の開始日が終了日より後です');
  if (e.confirmedAt && !parseDate(e.confirmedAt)) errors.push('データ確認日の日付が不正です');
  if (e.coupled && !e.coupled.dest.ja) errors.push('併結列車の行先がありません');
  if ((e.provDays || []).some((d) => !e.days.includes(d))) errors.push('暫定の曜日区分（prov_days）は運転日区分（days）に含まれるものにしてください');
  if (!e.dest.en) warnings.push('行先の英語表記がありません（英語表示では日本語を表示します）');
  if (!e.source) warnings.push('情報取得元がありません');
  if (!e.confirmedAt) warnings.push('データ確認日がありません');
  return { errors, warnings };
}

/** 2列車の運転日が重なりうるか（曜日区分・運転日指定の重なり） */
function daysOverlap(a, b) {
  const ad = a.runDates.length ? null : new Set(a.days);
  const bd = b.runDates.length ? null : new Set(b.days);
  if (ad && bd) return [...ad].some((d) => bd.has(d));
  if (!ad && !bd) return a.runDates.some((d) => b.runDates.includes(d));
  return true; // 運転日指定と曜日区分の組み合わせは重なりうるものとして扱う
}

function periodsOverlap(a, b) {
  const af = a.validFrom || '0000-00-00';
  const at = a.validTo || '9999-99-99';
  const bf = b.validFrom || '0000-00-00';
  const bt = b.validTo || '9999-99-99';
  return af <= bt && bf <= at;
}

/**
 * 重複の検出。
 *   errors：同じ列車ID が複数ある
 *   warnings：列車番号と発車時刻が同じで、運転日・適用期間が重なる（重複登録の可能性）
 */
export function findDuplicates(entries) {
  const errors = [];
  const warnings = [];
  const byId = new Map();
  entries.forEach((e, i) => {
    if (!e.id) return;
    if (byId.has(e.id)) errors.push({ rows: [byId.get(e.id), i], message: `列車ID「${e.id}」が重複しています` });
    else byId.set(e.id, i);
  });
  const byKey = new Map();
  entries.forEach((e, i) => {
    if (!e.trainNo || !e.dep) return;
    const key = `${e.trainNo}|${e.dep}`;
    const prev = byKey.get(key) || [];
    for (const j of prev) {
      const o = entries[j];
      if (o.id !== e.id && daysOverlap(o, e) && periodsOverlap(o, e)) {
        warnings.push({ rows: [j, i], message: `列車番号 ${e.trainNo}・${e.dep} 発が重複している可能性があります（運転日が重なります）` });
      }
    }
    prev.push(i);
    byKey.set(key, prev);
  });
  return { errors, warnings };
}

/* ---------------- CSV ---------------- */

/** CSV の列（英語見出し）。docs/03_データ構造定義書.md に定義 */
export const CSV_COLUMNS = Object.freeze([
  'id', 'train_no', 'type', 'name_ja', 'name_en', 'number', 'dep', 'dest_ja', 'dest_en', 'platform', 'line',
  'direction_ja', 'direction_en', 'coupled_name_ja', 'coupled_name_en', 'coupled_number', 'coupled_dest_ja', 'coupled_dest_en',
  'days', 'run_dates', 'except_dates', 'valid_from', 'valid_to', 'remark_ja', 'remark_en', 'source', 'confirmed_at',
  'prov_days', 'platform_est',
]);

/** RFC 4180 形式の CSV を2次元配列にする（引用符・改行を含む欄に対応） */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  const s = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV の1行（見出し→値）を入力オブジェクトにする */
function csvRecordToInput(r) {
  const g = (k) => (r[k] === undefined ? '' : r[k]);
  const hasCoupled = g('coupled_name_ja') || g('coupled_dest_ja');
  return {
    id: g('id'),
    trainNo: g('train_no'),
    type: g('type'),
    name: { ja: g('name_ja'), en: g('name_en') },
    number: g('number'),
    dep: g('dep'),
    dest: { ja: g('dest_ja'), en: g('dest_en') },
    platform: g('platform'),
    line: g('line'),
    direction: { ja: g('direction_ja'), en: g('direction_en') },
    coupled: hasCoupled ? { name: { ja: g('coupled_name_ja'), en: g('coupled_name_en') }, number: g('coupled_number'), dest: { ja: g('coupled_dest_ja'), en: g('coupled_dest_en') } } : null,
    days: g('days'),
    runDates: g('run_dates'),
    exceptDates: g('except_dates'),
    validFrom: g('valid_from'),
    validTo: g('valid_to'),
    remark: { ja: g('remark_ja'), en: g('remark_en') },
    source: g('source'),
    confirmedAt: g('confirmed_at'),
    provDays: g('prov_days'),
    platformEst: g('platform_est'),
  };
}

/** 時刻表を CSV にする（バックアップ・編集用） */
export function entriesToCsv(entries) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const e of entries) {
    const c = e.coupled;
    const v = {
      id: e.id, train_no: e.trainNo, type: e.type, name_ja: e.name.ja, name_en: e.name.en, number: e.number ?? '', dep: e.dep,
      dest_ja: e.dest.ja, dest_en: e.dest.en, platform: e.platform ?? '', line: e.line,
      direction_ja: e.direction?.ja || '', direction_en: e.direction?.en || '',
      coupled_name_ja: c ? c.name.ja : '', coupled_name_en: c ? c.name.en : '', coupled_number: c && c.number !== null ? c.number : '',
      coupled_dest_ja: c ? c.dest.ja : '', coupled_dest_en: c ? c.dest.en : '',
      days: e.days.join(';'), run_dates: e.runDates.join(';'), except_dates: e.exceptDates.join(';'),
      valid_from: e.validFrom || '', valid_to: e.validTo || '', remark_ja: e.remark.ja, remark_en: e.remark.en,
      source: e.source, confirmed_at: e.confirmedAt || '',
      prov_days: (e.provDays || []).join(';'), platform_est: e.platformEst ? '1' : '',
    };
    lines.push(CSV_COLUMNS.map((k) => csvCell(v[k])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * 一括登録データ（CSV または JSON）を解析し、登録前のプレビュー情報を返す。
 * @returns {{ format, meta, rows:[{line:number, entry, errors, warnings}], fileErrors:string[], duplicates, summary }}
 */
export function parseTimetableImport(text) {
  const src = String(text || '').trim();
  const fileErrors = [];
  let format = 'csv';
  let meta = null;
  let inputs = [];
  let lineNos = [];
  if (!src) fileErrors.push('データが空です');
  else if (src.startsWith('{') || src.startsWith('[')) {
    format = 'json';
    try {
      const data = JSON.parse(src);
      const list = Array.isArray(data) ? data : data.entries;
      if (!Array.isArray(list)) fileErrors.push('JSON に entries（列車の配列）がありません');
      else inputs = list;
      if (!Array.isArray(data) && data.meta && typeof data.meta === 'object') meta = data.meta;
      if (!Array.isArray(data) && data.format && data.format !== 'stationcore-timetable') fileErrors.push(`形式「${data.format}」は時刻表データではありません`);
      lineNos = inputs.map((_, i) => i + 1);
    } catch (e) {
      fileErrors.push(`JSON の形式が正しくありません（${e.message}）`);
    }
  } else {
    const table = parseCsv(src);
    const head = (table[0] || []).map((h) => h.trim().toLowerCase());
    const missing = ['id', 'type', 'dep', 'dest_ja', 'line', 'days'].filter((k) => !head.includes(k));
    if (missing.length) fileErrors.push(`CSV の見出しに必要な列がありません：${missing.join(', ')}`);
    const unknown = head.filter((h) => h && !CSV_COLUMNS.includes(h));
    if (unknown.length) fileErrors.push(`CSV に未定義の列があります：${unknown.join(', ')}`);
    if (!missing.length) {
      for (let i = 1; i < table.length; i++) {
        const rec = {};
        head.forEach((h, j) => (rec[h] = table[i][j] ?? ''));
        inputs.push(csvRecordToInput(rec));
        lineNos.push(i + 1);
      }
    }
  }
  const rows = inputs.map((inp, i) => {
    const entry = normalizeEntry(inp);
    const v = validateEntry(entry);
    return { line: lineNos[i], entry, errors: v.errors, warnings: v.warnings };
  });
  const duplicates = findDuplicates(rows.map((r) => r.entry));
  for (const d of duplicates.errors) for (const i of d.rows) rows[i].errors.push(d.message);
  for (const d of duplicates.warnings) for (const i of d.rows) rows[i].warnings.push(d.message);
  const byLine = {};
  for (const r of rows) byLine[r.entry.line || '(なし)'] = (byLine[r.entry.line || '(なし)'] || 0) + 1;
  return {
    format,
    meta,
    rows,
    fileErrors,
    duplicates,
    summary: {
      total: rows.length,
      errorRows: rows.filter((r) => r.errors.length).length,
      warningRows: rows.filter((r) => !r.errors.length && r.warnings.length).length,
      byLine,
    },
  };
}

/** 既存の時刻表に統合する（同じ列車ID は置き換え、それ以外は追加）。{ entries, added, updated } */
export function mergeEntries(existing, incoming) {
  const map = new Map(existing.map((e) => [e.id, e]));
  let added = 0;
  let updated = 0;
  for (const e of incoming) {
    if (map.has(e.id)) updated++;
    else added++;
    map.set(e.id, e);
  }
  return { entries: [...map.values()], added, updated };
}

export function normalizeTimetable(raw) {
  const def = defaultTimetable();
  if (!raw || typeof raw !== 'object') return def;
  const m = raw.meta && typeof raw.meta === 'object' ? raw.meta : {};
  def.meta = {
    ...def.meta,
    stationId: str(m.stationId, 40),
    edition: str(m.edition, 40),
    revisionDate: dateOrNull(m.revisionDate),
    validFrom: dateOrNull(m.validFrom),
    validTo: dateOrNull(m.validTo),
    sources: Array.isArray(m.sources) ? m.sources.map((x) => ({ name: str(x && x.name, 120), url: str(x && x.url, 300), terms: str(x && x.terms, 300) })).filter((x) => x.name || x.url) : [],
    confirmedAt: dateOrNull(m.confirmedAt),
    fictional: Boolean(m.fictional),
    notes: str(m.notes, 500),
    registeredAt: Number.isFinite(m.registeredAt) ? m.registeredAt : null,
  };
  def.entries = Array.isArray(raw.entries) ? raw.entries.map((e) => storableEntry(normalizeEntry(e))) : [];
  return def;
}

/* ---------------- 暦・運転日 ---------------- */

/** 営業日の曜日区分（暦の個別指定 → 祝日 → 曜日） */
export function dayTypeOf(dateStr, calendar = null) {
  const o = calendar && calendar.dayTypeOverrides && calendar.dayTypeOverrides[dateStr];
  if (o && DAY_TYPE_IDS.includes(o)) return o;
  if (holidayName(dateStr)) return 'holiday';
  const w = weekdayOf(dateStr);
  if (w === 0) return 'sunday';
  if (w === 6) return 'saturday';
  return 'weekday';
}

/** その営業日に運転するか */
export function entryRunsOn(e, dateStr, calendar = null, meta = null) {
  if (meta) {
    if (meta.validFrom && dateStr < meta.validFrom) return false;
    if (meta.validTo && dateStr > meta.validTo) return false;
  }
  if (e.validFrom && dateStr < e.validFrom) return false;
  if (e.validTo && dateStr > e.validTo) return false;
  if (e.exceptDates.includes(dateStr)) return false;
  if (e.runDates.length) return e.runDates.includes(dateStr);
  return e.days.includes(dayTypeOf(dateStr, calendar));
}

/** 時刻表の1列車を、その営業日の列車（発車標・操作卓で扱う形）にする */
export function materialize(e, dateStr) {
  const t = blankTrain();
  return {
    ...t,
    id: `${e.id}@${dateStr}`,
    entryId: e.id,
    serviceDate: dateStr,
    timetable: true,
    trainNo: e.trainNo,
    type: e.type,
    name: { ...e.name },
    number: e.number,
    dep: e.dep,
    dest: { ...e.dest },
    platform: e.platform || '',
    line: e.line,
    coupled: e.coupled ? structuredClone(e.coupled) : null,
    remark: { ...e.remark },
  };
}

function applyOverride(t, o) {
  if (!o) return t;
  const r = { ...t };
  for (const k of OVERRIDE_FIELDS) if (o[k] !== undefined) r[k] = structuredClone(o[k]);
  r.status = findStatus(r.status).id;
  return r;
}

/** 営業日の列車一覧（運休日・期間外を除き、係員操作の上書きを反映） */
export function trainsForServiceDate(timetable, dateStr, calendar = null, overrides = null) {
  if (!timetable || !Array.isArray(timetable.entries)) return [];
  const out = [];
  for (const e of timetable.entries) {
    if (!entryRunsOn(e, dateStr, calendar, timetable.meta)) continue;
    const t = materialize(e, dateStr);
    out.push(applyOverride(t, overrides && overrides[t.id]));
  }
  return out;
}

function dayStartSecOf(state) {
  const h = state && state.settings && Number.isFinite(Number(state.settings.dayStartHour)) ? Number(state.settings.dayStartHour) : 4;
  return h * 3600;
}

/** 表示中のダイヤの「現在の営業日」の列車（実ダイヤ：時刻表から展開、試験用：登録済みの列車） */
export function activeTrains(state, nowMs) {
  if (state.dataMode !== 'real') return sampleTrainsFor(state, nowMs);
  const date = serviceDateOf(nowMs, dayStartSecOf(state));
  return trainsForServiceDate(state.timetable, date, state.calendar, state.overrides);
}

/** 列車の係員操作（遅延・運休・状態・番線変更・行先変更）を初期状態に戻した列車 */
export function resetTrainOps(t) {
  return {
    ...t,
    delay: 0,
    cancelled: false,
    status: 'none',
    statusAt: null,
    platform: t.originalPlatform || t.platform,
    originalPlatform: null,
    dest: t.originalDest || t.dest,
    originalDest: null,
  };
}

/** 試験用ダイヤの係員操作の営業日が、現在の営業日より前か（前の日の操作は表示・放送に持ち越さない） */
export function isOpDateStale(state, nowMs) {
  return Boolean(state.opDate) && state.opDate !== serviceDateOf(nowMs, dayStartSecOf(state));
}

const _resetCache = new WeakMap();
/** 試験用ダイヤの列車。前の営業日の操作が残っていれば、初期状態に戻したものを返す（状態は書き換えない） */
function sampleTrainsFor(state, nowMs) {
  if (!isOpDateStale(state, nowMs)) return state.trains;
  const hit = _resetCache.get(state.trains);
  if (hit) return hit;
  const list = state.trains.map(resetTrainOps);
  _resetCache.set(state.trains, list);
  return list;
}

/**
 * 営業日が変わったとき、試験用ダイヤの係員操作を初期状態に戻して opDate を更新する（操作卓の store.update の中で呼ぶ）。
 * opDate が未設定の旧データは、いまの営業日を記録するだけで内容は変えない。
 * @returns {boolean} 変更したか
 */
export function rolloverOps(s, nowMs) {
  const today = serviceDateOf(nowMs, dayStartSecOf(s));
  if (s.opDate === today) return false;
  if (s.opDate) s.trains = s.trains.map(resetTrainOps);
  s.opDate = today;
  return true;
}

/**
 * 発車標に表示する列車（発車済み除外・整列済み）。
 * 終電後の表示方法が 'next' の場合は（実ダイヤ・試験用ダイヤとも）、当日の残りの列車に続けて翌営業日の列車を並べる（暫定）。
 */
export function boardTrains(state, nowMs, opts = {}) {
  const o = { ...DEFAULT_SCHEDULE_OPTIONS, ...opts };
  const today = upcomingTrains(activeTrains(state, nowMs), nowMs, o);
  const mode = state.settings && state.settings.afterLastTrain;
  if (mode === 'blank') return today;
  const date = addDays(serviceDateOf(nowMs, dayStartSecOf(state)), 1);
  let next;
  if (state.dataMode !== 'real') {
    // 試験用ダイヤ（架空）は毎日同じ時刻で運転する：終電後は、翌営業日の始発から続けて表示する（係員操作は初期状態）
    next = state.trains.map((t) => ({ ...resetTrainOps(t), id: `${t.id}@${date}` }));
  } else next = trainsForServiceDate(state.timetable, date, state.calendar, state.overrides);
  next = sortTrains(next, o.dayStartSec).map((t) => ({ ...t, nextDay: true }));
  return [...today, ...next];
}

/**
 * 係員操作（遅延・運休・番線変更・行先変更・状態）の入口。
 * 実ダイヤでは営業日ごとの上書きとして保存し、試験用ダイヤでは列車データを直接更新する。
 * @param {object} s 下書きの状態（store.update の中で呼ぶ）
 * @param {string} id 列車 ID（実ダイヤは "列車ID@営業日"）
 * @param {(t:object)=>object} fn 変更後の列車を返す関数（model.setStatus など）
 */
export function updateActiveTrain(s, id, fn, nowMs) {
  if (s.dataMode !== 'real') {
    const i = s.trains.findIndex((t) => t.id === id);
    if (i >= 0) s.trains[i] = fn(s.trains[i]);
    return;
  }
  const at = id.lastIndexOf('@');
  const date = at > 0 ? id.slice(at + 1) : serviceDateOf(nowMs, dayStartSecOf(s));
  const t = trainsForServiceDate(s.timetable, date, s.calendar, s.overrides).find((x) => x.id === id);
  if (!t) return;
  const base = materialize(s.timetable.entries.find((e) => e.id === t.entryId), date);
  const n = fn(t);
  const o = {};
  for (const k of OVERRIDE_FIELDS) if (JSON.stringify(n[k]) !== JSON.stringify(base[k])) o[k] = structuredClone(n[k]);
  s.overrides = s.overrides || {};
  if (Object.keys(o).length) s.overrides[id] = o;
  else delete s.overrides[id];
  pruneOverrides(s, nowMs);
}

/** 前営業日より古い上書きを削除する（保存容量を抑える） */
export function pruneOverrides(s, nowMs) {
  if (!s.overrides) return;
  const keep = addDays(serviceDateOf(nowMs, dayStartSecOf(s)), -1);
  for (const k of Object.keys(s.overrides)) {
    const d = k.slice(k.lastIndexOf('@') + 1);
    if (parseDate(d) && d < keep) delete s.overrides[k];
  }
}

/** 時刻表の概要（操作卓の表示用） */
export function timetableSummary(timetable, dateStr, calendar) {
  const entries = (timetable && timetable.entries) || [];
  const byLine = {};
  for (const e of entries) byLine[e.line] = (byLine[e.line] || 0) + 1;
  const today = dateStr ? trainsForServiceDate(timetable, dateStr, calendar, null).length : 0;
  return { total: entries.length, byLine, today, dayType: dateStr ? dayTypeOf(dateStr, calendar) : null };
}

/**
 * 表示画面が使う現在時刻。常設表示（キオスク）では模擬時刻を使わず、常に実時刻（日本時間）で表示する。
 * @param {boolean} [forceKiosk] URL の kiosk=1 など、端末側の指定
 */
export function displayNowMs(state, realMs, forceKiosk = false) {
  if (forceKiosk || (state.settings && state.settings.kiosk)) return realMs;
  return clockNow(state.clock, realMs);
}

export function isKiosk(state, forceKiosk = false) {
  return Boolean(forceKiosk || (state.settings && state.settings.kiosk));
}

/** 表示しているダイヤの区分の注記（実際の運行情報ではないことを明示する） */
export function dataSourceNotice(state, lang = 'ja') {
  const en = lang === 'en';
  if (state.dataMode === 'real') return en ? 'Based on the timetable (not live service information)' : '時刻表に基づく表示（実際の運行状況ではありません）';
  return en ? 'Test timetable (fictional)' : '試験用ダイヤ（架空）';
}

export { SERVICE_DAY_START_SEC };
