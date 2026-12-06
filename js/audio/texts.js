/**
 * 自動放送の文面（DOM非依存）
 *
 * 音声合成（ブラウザ内蔵の speechSynthesis）で読み上げる日本語の文を作る。
 * 文面は本プロジェクトで作成した一般的な案内文で、実在の駅放送の再現ではない。
 * 利用者は操作卓で文面（ひな形）を変更できる。
 */
import { findType } from '../core/masters.js';
import { parseHHMM } from '../core/time.js';
import { DEFAULT_TEMPLATES } from './config.js';

/** "HH:MM" を読み上げ用に（"10:05" → "10時5分"、"10:00" → "10時"、24時以降は 0 時起点） */
export function spokenTime(hhmm) {
  const s = parseHHMM(hhmm);
  if (Number.isNaN(s)) return String(hhmm || '');
  const h = Math.floor(s / 3600) % 24;
  const m = Math.floor((s % 3600) / 60);
  return m === 0 ? `${h}時` : `${h}時${m}分`;
}

/** 列車の呼び方（「普通列車」「快速」「特急 ソニック12号」） */
export function spokenTrain(train) {
  const type = findType(train && train.type) || findType('local');
  const name = train && train.name && train.name.ja ? train.name.ja : '';
  if (!name) return type.id === 'local' ? '普通列車' : type.ja;
  const num = train.number !== null && train.number !== undefined && Number.isFinite(Number(train.number)) ? `${Number(train.number)}号` : '';
  return `${type.ja}、${name}${num}`;
}

/** ひな形の差し込み項目 */
export function templateFields(train) {
  return {
    platform: String(train.platform || ''),
    origPlatform: String(train.originalPlatform || ''),
    train: spokenTrain(train),
    dest: train.dest && train.dest.ja ? train.dest.ja : '',
    time: spokenTime(train.dep),
    delay: String(train.delay || 0),
  };
}

export function fillTemplate(template, fields) {
  return String(template || '').replace(/\{(\w+)\}/g, (m, k) => (k in fields ? fields[k] : m));
}

/** 放送文（kind：approach／guidance／delay／cancel／platform） */
export function announcementText(kind, train, templates = {}) {
  const tpl = (templates && templates[kind] && templates[kind].trim()) || DEFAULT_TEMPLATES[kind] || '';
  return fillTemplate(tpl, templateFields(train)).trim();
}
