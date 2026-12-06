/**
 * 案内文の部分的な色指定（DOM 非依存）
 *
 * 案内文（message.ja / message.en）は制御用のタグや記号を含まない通常の文字列のまま保存し、色の指定は別のデータ
 * message.spans = { ja: Span[], en: Span[] } に持つ。Span = { s, e, c }（文字単位の範囲 [s, e)、c は LED_COLORS の 1 赤・2 緑・3 橙）。
 * 文字の位置は Array.from(text)（コードポイント）の添字。範囲の外は、案内文全体の表示色（message.color）で表示する。
 *
 * - 旧版のデータ（spans なし）は全体 1 色の案内文として扱う。新しい版のデータを旧版が読んでも、文字列は欠けず全体 1 色で表示される。
 * - 範囲は常に正規化する（範囲外・重なり・空・不正な色は捨てる／直す。隣り合う同色は結合する）。
 * - HTML や任意の記述は扱わない（色は 1〜3 の整数のみ）。
 */
import { LED_COLORS } from './masters.js';

export const MSG_COLOR_IDS = Object.freeze([LED_COLORS.RED, LED_COLORS.GREEN, LED_COLORS.ORANGE]);
export const MAX_SPANS = 60;

const isColor = (c) => c === LED_COLORS.RED || c === LED_COLORS.GREEN || c === LED_COLORS.ORANGE;

export function cpLength(text) {
  return Array.from(String(text ?? '')).length;
}

/** 文字列中の UTF-16 の位置を、コードポイントの位置へ */
export function toCpIndex(text, utf16Index) {
  return Array.from(String(text ?? '').slice(0, Math.max(0, utf16Index))).length;
}

/** コードポイントの位置を、UTF-16 の位置へ（テキスト欄の選択範囲の設定用） */
export function toUtf16Index(text, cpIndex) {
  return Array.from(String(text ?? '')).slice(0, Math.max(0, cpIndex)).join('').length;
}

function merge(spans) {
  const sorted = spans.filter((x) => x.e > x.s).sort((a, b) => a.s - b.s);
  const out = [];
  for (const x of sorted) {
    const last = out[out.length - 1];
    if (last && last.c === x.c && last.e === x.s) last.e = x.e;
    else out.push({ ...x });
  }
  return out;
}

/** 範囲 [s, e) の色を c にする（c が 0 または不正なら解除）。既存の範囲は分割・結合される */
export function applyColor(spans, s, e, c) {
  if (!(e > s)) return merge(spans || []);
  const out = [];
  for (const x of spans || []) {
    if (x.e <= s || x.s >= e) {
      out.push({ ...x });
      continue;
    }
    if (x.s < s) out.push({ s: x.s, e: s, c: x.c });
    if (x.e > e) out.push({ s: e, e: x.e, c: x.c });
  }
  if (isColor(c)) out.push({ s, e, c });
  return merge(out);
}

/** 範囲を正規化する。text の長さの外は切り詰め、重なりは後の指定を優先する */
export function normalizeSpans(text, spans) {
  const len = cpLength(text);
  let out = [];
  if (!Array.isArray(spans)) return out;
  for (const raw of spans.slice(0, MAX_SPANS * 4)) {
    if (!raw || typeof raw !== 'object') continue;
    const s = Math.max(0, Math.trunc(Number(raw.s)));
    const e = Math.min(len, Math.trunc(Number(raw.e)));
    const c = Number(raw.c);
    if (!Number.isFinite(s) || !Number.isFinite(e) || !(e > s) || !isColor(c)) continue;
    out = applyColor(out, s, e, c);
  }
  return out.slice(0, MAX_SPANS);
}

export function emptySpans() {
  return { ja: [], en: [] };
}

/** message オブジェクトの spans を正規化する（旧版のデータ・不正なデータを含む） */
export function normalizeMessageSpans(message) {
  const m = message && typeof message === 'object' ? message : {};
  const raw = m.spans && typeof m.spans === 'object' ? m.spans : {};
  return { ja: normalizeSpans(m.ja, raw.ja), en: normalizeSpans(m.en, raw.en) };
}

/**
 * テキスト欄の編集（挿入・削除・置換）に合わせて範囲を動かす。
 * 変更された範囲だけを、共通の前後の文字から求める。色の付いた範囲の内側に文字を入力したときは同じ色が続き、
 * 範囲の端に入力したときは広がらない。
 */
export function adjustSpans(oldText, newText, spans) {
  const a = Array.from(String(oldText ?? ''));
  const b = Array.from(String(newText ?? ''));
  const la = a.length;
  const lb = b.length;
  let p = 0;
  while (p < la && p < lb && a[p] === b[p]) p++;
  let q = 0;
  while (q < la - p && q < lb - p && a[la - 1 - q] === b[lb - 1 - q]) q++;
  const delta = lb - la;
  const out = [];
  for (const x of spans || []) {
    if (x.e <= p) out.push({ ...x });
    else if (x.s >= la - q) out.push({ s: x.s + delta, e: x.e + delta, c: x.c });
    else if (x.s < p && x.e > la - q) out.push({ s: x.s, e: x.e + delta, c: x.c });
    else {
      if (x.s < p) out.push({ s: x.s, e: p, c: x.c });
      if (x.e > la - q) out.push({ s: Math.max(x.s, la - q) + delta, e: x.e + delta, c: x.c });
    }
  }
  return normalizeSpans(newText, out);
}

/**
 * 保存時の整形：改行（前後の空白を含む）を 1 つの区切り（日本語は全角空白、英語は半角空白）に置き換え、前後の空白を除く。
 * 範囲の位置も同じ規則で動かす。
 * @returns {{ text:string, spans:object[] }}
 */
export function normalizeText(text, spans, joiner) {
  const cps = Array.from(String(text ?? ''));
  const ws = (ch) => /\s/.test(ch);
  const out = [];
  const map = new Array(cps.length + 1);
  let i = 0;
  while (i < cps.length) {
    if (ws(cps[i])) {
      let j = i;
      let nl = false;
      while (j < cps.length && ws(cps[j])) {
        if (cps[j] === '\n' || cps[j] === '\r') nl = true;
        j++;
      }
      if (nl) {
        map[i] = out.length;
        out.push(joiner);
        for (let k = i + 1; k < j; k++) map[k] = out.length;
      } else {
        for (let k = i; k < j; k++) {
          map[k] = out.length;
          out.push(cps[k]);
        }
      }
      i = j;
    } else {
      map[i] = out.length;
      out.push(cps[i]);
      i++;
    }
  }
  map[cps.length] = out.length;
  let lead = 0;
  while (lead < out.length && ws(out[lead])) lead++;
  let trail = 0;
  while (trail < out.length - lead && ws(out[out.length - 1 - trail])) trail++;
  const len = out.length - lead - trail;
  const conv = (x) => Math.max(0, Math.min(len, map[Math.min(x, cps.length)] - lead));
  const moved = (spans || []).map((x) => ({ s: conv(x.s), e: conv(x.e), c: x.c }));
  const result = out.slice(lead, lead + len).join('');
  return { text: result, spans: normalizeSpans(result, moved) };
}

/**
 * 表示用の区間に分ける。範囲の外は baseColor。全体を隙間なく覆う（空の文字列は空の配列）。
 * @returns {{ text:string, color:number }[]}
 */
export function runsOf(text, spans, baseColor) {
  const cps = Array.from(String(text ?? ''));
  if (!cps.length) return [];
  const colorAt = new Array(cps.length).fill(baseColor);
  for (const x of normalizeSpans(text, spans)) for (let k = x.s; k < x.e; k++) colorAt[k] = x.c;
  const runs = [];
  for (let k = 0; k < cps.length; k++) {
    const last = runs[runs.length - 1];
    if (last && last.color === colorAt[k]) last.text += cps[k];
    else runs.push({ text: cps[k], color: colorAt[k] });
  }
  return runs;
}

/** 色を持つ範囲があるか */
export function hasSpans(spans) {
  return Array.isArray(spans) && spans.length > 0;
}
