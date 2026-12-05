/**
 * 列車データモデル（DOM非依存）
 * データ構造の詳細は docs/03_データ構造定義書.md を参照。
 */
import { findType, findStatus, PLATFORMS } from './masters.js';
import { normalizeHHMM } from './time.js';

export const SCHEMA_VERSION = 1;

let idSeq = 0;
export function generateId(now = Date.now()) {
  idSeq = (idSeq + 1) % 1296;
  return `t${now.toString(36)}${idSeq.toString(36).padStart(2, '0')}${Math.floor(Math.random() * 1296).toString(36).padStart(2, '0')}`;
}

/** 列車の空テンプレート */
export function blankTrain() {
  return {
    id: '',
    trainNo: '',
    type: 'local',
    name: { ja: '', en: '' },
    number: null,
    dep: '',
    dest: { ja: '', en: '' },
    platform: '1',
    originalPlatform: null,
    delay: 0,
    cancelled: false,
    status: 'none',
    statusAt: null,
    remark: { ja: '', en: '' },
  };
}

function str(v, max = 64) {
  if (v === null || v === undefined) return '';
  return String(v).trim().slice(0, max);
}

function bilingual(v, max) {
  if (typeof v === 'string') return { ja: str(v, max), en: '' };
  if (!v || typeof v !== 'object') return { ja: '', en: '' };
  return { ja: str(v.ja, max), en: str(v.en, max) };
}

/**
 * 任意の入力を列車オブジェクトへ正規化する（不足項目は既定値で補完）。
 * 不正値の検出は validateTrain で行う。
 */
export function normalizeTrain(input, { assignId = true } = {}) {
  const base = blankTrain();
  const src = input && typeof input === 'object' ? input : {};
  const t = {
    ...base,
    id: str(src.id, 40),
    trainNo: str(src.trainNo, 12).toUpperCase(),
    type: findType(src.type) ? src.type : base.type,
    name: bilingual(src.name, 24),
    number: src.number === null || src.number === undefined || src.number === '' ? null : Number(src.number),
    dep: normalizeHHMM(str(src.dep, 8)) || str(src.dep, 8),
    dest: bilingual(src.dest, 24),
    platform: str(src.platform, 4) || base.platform,
    originalPlatform: src.originalPlatform ? str(src.originalPlatform, 4) : null,
    delay: Number.isFinite(Number(src.delay)) ? Math.max(0, Math.round(Number(src.delay))) : 0,
    cancelled: Boolean(src.cancelled),
    status: findStatus(src.status).id,
    statusAt: Number.isFinite(src.statusAt) ? src.statusAt : null,
    remark: bilingual(src.remark, 32),
  };
  if (t.number !== null && !Number.isFinite(t.number)) t.number = NaN;
  if (t.originalPlatform === t.platform) t.originalPlatform = null;
  if (!t.id && assignId) t.id = generateId();
  return t;
}

/** 列車の検証。エラーメッセージ（日本語）の配列を返す。空配列なら妥当。 */
export function validateTrain(t) {
  const errors = [];
  if (!t || typeof t !== 'object') return ['列車データが不正です'];
  if (!normalizeHHMM(t.dep || '')) errors.push('発車時刻は HH:MM 形式で入力してください');
  if (!findType(t.type)) errors.push('列車種別が不正です');
  if (!t.dest || !t.dest.ja) errors.push('行先を入力してください');
  if (!t.platform || !/^[0-9]{1,2}[A-Za-z]?$/.test(t.platform)) errors.push('番線は数字（例：3）で入力してください');
  if (t.number !== null && (!Number.isInteger(t.number) || t.number < 1 || t.number > 999)) {
    errors.push('号数は 1〜999 の整数で入力してください');
  }
  if (!Number.isInteger(t.delay) || t.delay < 0 || t.delay > 999) errors.push('遅延時分は 0〜999 分で入力してください');
  if (t.trainNo && !/^[0-9A-Z]{1,8}$/.test(t.trainNo)) errors.push('列車番号は英数字8文字以内で入力してください');
  return errors;
}

/** 既定ののりば一覧に含まれるか（警告用、エラーにはしない） */
export function isKnownPlatform(p) {
  return PLATFORMS.includes(String(p));
}

/**
 * 番線変更：元の番線を originalPlatform に保持する。
 * 元の番線へ戻した場合は変更扱いを解除する。
 */
export function changePlatform(t, newPlatform) {
  const p = str(newPlatform, 4);
  if (!p || p === t.platform) return { ...t };
  const original = t.originalPlatform || t.platform;
  return { ...t, platform: p, originalPlatform: original === p ? null : original };
}

/** 状態変更（変更時刻を記録） */
export function setStatus(t, status, nowMs) {
  const s = findStatus(status).id;
  return { ...t, status: s, statusAt: s === 'none' ? null : nowMs };
}
