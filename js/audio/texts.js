/**
 * 自動放送の文面（DOM非依存）
 *
 * 音声合成（ブラウザ内蔵の speechSynthesis）で読み上げる日本語の文を作る。
 * 文面は本プロジェクトで作成した一般的な案内文で、実在の駅放送の再現ではない。
 * 利用者は操作卓で文面（ひな形）を変更できる（駅・年代ごとの状態に保存される）。
 *
 * 表示用の文字列と読み上げ用の文字列は独立して扱う：
 *   announcementText … 放送文（表示・確認用）。列車データの表記のまま差し込む。
 *   spokenSegments   … 読み上げ用。読み仮名辞書（reading.js）で読みに置き換え、区切り（間）で分割する。
 * 区切り：文末の「。」では gapSec 秒、{pause}・｜ では gapSec 秒、{pause:秒} では指定の秒数の間を置く（音声合成の間は端末により異なるため、
 * 区切りごとに別の発話として読み上げ、その間に待ち時間を入れて調整する）。
 */
import { findType } from '../core/masters.js';
import { parseHHMM } from '../core/time.js';
import { DEFAULT_TEMPLATES } from './config.js';
import { applyReadings, effectiveReadings } from './reading.js';

export const MAX_SEGMENTS = 24;
export const MAX_PAUSE_SEC = 5;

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

/** ひな形の差し込み項目（列車データの表記のまま。読みへの置き換えは spokenSegments で行う） */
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

const PAUSE_RE = /\{pause(?::(\d+(?:\.\d+)?))?\}|｜/g;

/** 区切りの記号を除いた放送文（表示・確認用） */
export function stripMarkers(text) {
  return String(text || '').replace(PAUSE_RE, '').replace(/\s+/g, ' ').trim();
}

/**
 * 読み上げ用に分割する。
 * @returns {{text:string, gapSec:number}[]} gapSec はその発話の後に置く間（最後は 0）
 */
export function splitSegments(text, gapSec = 0.4) {
  const gap = Math.max(0, Math.min(MAX_PAUSE_SEC, Number(gapSec) || 0));
  const out = [];
  const push = (t, g) => {
    const s = t.replace(/\s+/g, ' ').trim();
    if (!s) {
      // 空の発話：直前の間に加算する（連続した区切り）
      if (out.length) out[out.length - 1].gapSec = Math.min(MAX_PAUSE_SEC, out[out.length - 1].gapSec + g);
      return;
    }
    out.push({ text: s, gapSec: g });
  };
  let last = 0;
  const src = String(text || '');
  const markers = [];
  for (const m of src.matchAll(PAUSE_RE)) markers.push({ at: m.index, len: m[0].length, gap: m[1] !== undefined ? Math.min(MAX_PAUSE_SEC, Number(m[1])) : gap });
  const pieces = [];
  for (const mk of markers) {
    pieces.push({ t: src.slice(last, mk.at), g: mk.gap });
    last = mk.at + mk.len;
  }
  pieces.push({ t: src.slice(last), g: 0 });
  for (const p of pieces) {
    // 文末（。）でも区切る。「。」は読み上げにも残す
    const parts = p.t.split(/(?<=。)/);
    parts.forEach((part, i) => push(part, i < parts.length - 1 ? gap : p.g));
  }
  if (out.length) out[out.length - 1].gapSec = 0;
  return out.slice(0, MAX_SEGMENTS);
}

/** 放送文（ひな形に列車データを差し込んだもの。区切りの記号は除く） */
export function announcementText(kind, train, templates = {}) {
  return stripMarkers(rawAnnouncement(kind, train, templates));
}

function rawAnnouncement(kind, train, templates) {
  const tpl = (templates && templates[kind] && templates[kind].trim()) || DEFAULT_TEMPLATES[kind] || '';
  return fillTemplate(tpl, templateFields(train)).trim();
}

/**
 * 読み上げ用の分割（読み仮名辞書を適用）。
 * @param {string} text 差し込み済みの文（区切りの記号を含んでよい）
 * @param {object} announce audio.announce（readings・useBuiltinReadings・gapSec）
 */
export function spokenSegments(text, announce = {}) {
  const dict = effectiveReadings(announce.readings, announce.useBuiltinReadings !== false);
  return splitSegments(text, announce.gapSec ?? 0.4).map((s) => ({ ...s, text: applyReadings(s.text, dict) }));
}

/**
 * 種類と列車から、表示用の文と読み上げ用の分割を作る。
 * @returns {{ text:string, segments:{text:string,gapSec:number}[] }}
 */
export function announcementPlan(kind, train, announce = {}) {
  const raw = rawAnnouncement(kind, train, announce.templates || {});
  return { text: stripMarkers(raw), segments: spokenSegments(raw, announce) };
}

/** 任意の文（手動放送）の表示用の文と読み上げ用の分割 */
export function textPlan(text, announce = {}) {
  return { text: stripMarkers(text), segments: spokenSegments(text, announce) };
}
