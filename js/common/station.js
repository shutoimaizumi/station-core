/**
 * 画面ごとの駅の決定と、駅ごとの保存先を使うストアの作成（ブラウザ用）
 *
 * - 旧保存先のデータを博多駅へ引き継ぐ（旧データは残す）。
 * - URL の ?station= → この端末で最後に選択した駅 → 既定の駅 の順に決める。
 * - 画面内の他画面へのリンク・プレビュー枠に同じ駅を引き継ぐ。
 * - 準備中・未登録の駅が指定された場合は案内だけを表示し、画面の処理を止める。
 */
import { createStore } from '../core/store.js';
import { setActiveLineIds } from '../core/masters.js';
import {
  resolveStation,
  migrateLegacyStorage,
  stationStorageKey,
  stationLabel,
  withStation,
  STATIONS,
  saveSelectedStation,
  DEFAULT_STATION_ID,
} from '../stations/registry.js';

import { registerOffline } from './offline.js';

const PAGE_RE = /^(?:\.\/)?(?:index|console|board|display|flap-board)\.html(?:[?#]|$)/;

export function openStation(win = window) {
  registerOffline(win);
  const storage = win.localStorage;
  migrateLegacyStorage(storage);
  const ctx = resolveStation(win.location.search, storage);
  ctx.ok = !ctx.unknown && !ctx.unavailable && !ctx.unknownEdition;
  // 駅ごとの管理路線（運行情報）と初期の駅名。保存データを読む前に設定する
  setActiveLineIds(ctx.ok && ctx.edition && ctx.edition.operationLines ? ctx.edition.operationLines : null);
  const initial = ctx.ok && ctx.station && ctx.station.stationName && ctx.id !== DEFAULT_STATION_ID
    ? (d) => { d.settings.stationName = { ...ctx.station.stationName }; if (ctx.station.boardRows) d.settings.boardRows = ctx.station.boardRows; }
    : null;
  ctx.store = ctx.ok ? createStore(storage, { key: stationStorageKey(ctx.id, ctx.editionId), initial }) : null;
  /** この画面で使う年代の設定（発車標仕様・路線・試験用ダイヤ） */
  ctx.profile = ctx.ok ? ctx.edition : null;
  ctx.link = (href) => (ctx.ok ? withStation(href, ctx.id, ctx.editionId) : href);
  return ctx;
}

/** 文書内の他画面へのリンク・iframe に駅を引き継ぐ */
export function applyStationLinks(ctx, root = document) {
  if (!ctx.ok) return;
  for (const a of root.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (PAGE_RE.test(href)) a.setAttribute('href', ctx.link(href));
  }
  for (const f of root.querySelectorAll('iframe')) {
    for (const attr of ['src', 'data-lazy']) {
      const v = f.getAttribute(attr);
      if (v && PAGE_RE.test(v)) f.setAttribute(attr, ctx.link(v));
    }
  }
  for (const b of root.querySelectorAll('[data-src]')) {
    const v = b.getAttribute('data-src');
    if (PAGE_RE.test(v)) b.setAttribute('data-src', ctx.link(v));
  }
}

/** 駅選択欄（<select>）を作る。選択すると同じ画面をその駅で開き直す。 */
export function fillStationSelect(select, ctx, win = window) {
  select.textContent = '';
  for (const st of STATIONS) {
    const o = document.createElement('option');
    o.value = st.id;
    o.textContent = st.available ? stationLabel(st) : `${stationLabel(st)}（準備中）`;
    o.disabled = !st.available;
    o.selected = st.id === ctx.id;
    select.appendChild(o);
  }
  select.addEventListener('change', () => {
    const id = select.value;
    if (!saveSelectedStation(win.localStorage, id)) return;
    const url = new URL(win.location.href);
    url.searchParams.set('station', id);
    url.searchParams.delete('edition'); // 年代は駅ごとに異なるため、駅を変えたら既定の年代に戻す
    win.location.href = url.toString();
  });
}

/** 年代選択欄（<select>）を作る。選択すると同じ画面をその年代で開き直す。年代が 1 つだけの駅では隠す */
export function fillEditionSelect(select, ctx, win = window) {
  select.textContent = '';
  const eds = ctx.station && Array.isArray(ctx.station.editions) ? ctx.station.editions : [];
  select.hidden = eds.length < 2;
  if (select.parentElement && select.parentElement.tagName === 'LABEL') select.parentElement.hidden = select.hidden;
  for (const ed of eds) {
    const o = document.createElement('option');
    o.value = ed.id;
    o.textContent = ed.label.ja;
    o.selected = ed.id === ctx.editionId;
    select.appendChild(o);
  }
  select.addEventListener('change', () => {
    const url = new URL(win.location.href);
    url.searchParams.set('station', ctx.id);
    if (select.value === ctx.station.defaultEdition) url.searchParams.delete('edition');
    else url.searchParams.set('edition', select.value);
    win.location.href = url.toString();
  });
}

/** この年代が反転フラップ式（LCD・LED の発車標を持たない）か */
export function isFlapEdition(ctx) {
  return Boolean(ctx && ctx.ok && ctx.profile && ctx.profile.display === 'flap');
}

/** LCD・LED 画面（board.html・display.html）でフラップ式の年代が指定されたときは案内を出して止める */
export function haltIfFlapEdition(ctx) {
  if (!isFlapEdition(ctx)) return null;
  renderStationUnavailable({ ...ctx, ok: false, flap: true });
  return new Promise(() => {});
}

/** 準備中・未登録の駅が指定されたときの案内 */
export function renderStationUnavailable(ctx, doc = document) {
  const box = doc.createElement('div');
  box.className = 'station-unavailable';
  box.setAttribute('role', 'alert');
  const title = doc.createElement('p');
  title.className = 'station-unavailable-title';
  title.textContent = ctx.flap
    ? `${stationLabel(ctx.station)}（${ctx.edition.label.ja}）の発車標は反転フラップ式です`
    : ctx.unknown
    ? `指定された駅（${ctx.id}）は登録されていません`
    : ctx.unknownEdition
      ? `${stationLabel(ctx.station)}の年代「${ctx.editionId}」は登録されていません`
      : `${stationLabel(ctx.station)}${ctx.edition ? `（${ctx.edition.label.ja}）` : ''}は準備中です`;
  const text = doc.createElement('p');
  text.textContent = ctx.flap
    ? 'この年代には LCD 発車標・LED 表示はありません。反転フラップ式発車標のページを開いてください。'
    : ctx.unknown || ctx.unknownEdition
    ? '駅・年代の指定（URL の station= / edition=）を確認してください。'
    : 'この駅の発車標・路線・ダイヤは、確認できる資料が得られてから実装します。現在利用できるのは JR九州 博多駅のみです。';
  const a = doc.createElement('a');
  a.href = 'index.html';
  a.textContent = 'メニューへ戻る';
  box.append(title, text);
  if (ctx.flap) {
    const f = doc.createElement('a');
    f.href = 'flap-board.html';
    f.textContent = '反転フラップ式発車標を開く';
    Object.assign(f.style, { display: 'inline-flex', alignItems: 'center', minHeight: '44px', color: '#1d5fa8', marginRight: '24px' });
    box.append(f);
  }
  box.append(a);
  Object.assign(box.style, {
    maxWidth: '640px',
    margin: '10vh auto',
    padding: '16px 20px',
    background: '#e7e8e5',
    color: '#111417',
    border: '1px solid #23313c',
    borderTop: '6px solid #23313c',
    font: '16px/1.7 "Hiragino Sans","Noto Sans JP","IPAGothic",sans-serif',
  });
  Object.assign(title.style, { fontWeight: '700', fontSize: '18px', margin: '0 0 6px' });
  Object.assign(a.style, { display: 'inline-flex', alignItems: 'center', minHeight: '44px', color: '#1d5fa8' });
  doc.body.textContent = '';
  doc.body.style.overflow = 'auto';
  doc.body.style.height = 'auto';
  doc.body.appendChild(box);
  doc.body.classList.add('station-unavailable-page');
}

/**
 * 準備中の駅なら案内を出して、呼び出し元モジュールの評価をここで止める。
 * （トップレベル await で解決しない Promise を待つ。以降の画面処理は実行されない。）
 */
export function haltIfUnavailable(ctx) {
  if (ctx.ok) return null;
  renderStationUnavailable(ctx);
  return new Promise(() => {});
}
