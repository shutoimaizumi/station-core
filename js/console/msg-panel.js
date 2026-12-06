/**
 * 案内文（スクロール表示）の編集：部分的な色指定と発車標の表示プレビュー
 *
 * - テキスト欄で文字列を範囲選択（マウス・タッチ）し、赤・緑・橙のボタンで色を付ける／解除する。1 つの文に複数の色を混在できる。
 * - 色の指定は文字列には含めず、別の範囲データ（message.spans、js/core/msgcolor.js）として持つ。タグや記号は文字列に入らない。
 * - 編集中は下書き（draft）を保持し、設定色の確認欄と、実際の発車標と同じ LED 描画のプレビュー（スクロール）に反映する。
 *   「反映」で保存する（state の変更は store.update を通す）。
 * - HTML は組み立てない（textContent だけを使う）。
 */
import { adjustSpans, applyColor, normalizeText, runsOf, toCpIndex, MAX_SPANS } from '../core/msgcolor.js';
import { createCanvasRasterizer } from '../led/font.js';
import { LedPanel } from '../led/renderer.js';
import { Bitmap } from '../led/bitmap.js';
import { BOARD_W, LINE_H } from '../display/layout.js';
import { composeMessage } from '../display/board.js';
import { displayNowMs } from '../core/timetable.js';

const LANGS = ['ja', 'en'];
const JOINER = { ja: '　', en: ' ' };

export function initMessagePanel({ store, $, nowMs }) {
  const draft = { ja: { text: '', spans: [] }, en: { text: '', spans: [] } };
  let baseColor = 3;
  let pvLang = 'ja';
  let pvAuto = false;
  let playing = true;
  let bmp = null;
  let dirty = true;
  let start = 0;
  let timer = null;
  let active = false;

  const raster = createCanvasRasterizer(() => document.createElement('canvas'), {
    weight: store.state.settings.fontWeight,
    threshold: store.state.settings.glyphThreshold,
  });
  const panel = new LedPanel($('msg-led'), BOARD_W, LINE_H);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { raster.clearCache(); dirty = true; });

  const ta = (lang) => $(`msg-${lang}`);
  const hint = (lang, text, err = false) => {
    const h = $(`msg-hint-${lang}`);
    h.textContent = text;
    h.dataset.err = String(err);
  };

  /* ---------- 設定色の確認欄 ---------- */
  function renderView(lang) {
    const view = $(`msg-view-${lang}`);
    view.textContent = '';
    const d = draft[lang];
    const runs = runsOf(d.text, d.spans, baseColor);
    if (!runs.length) {
      const e = document.createElement('span');
      e.className = 'msg-view-empty';
      e.textContent = '（案内文なし）';
      view.appendChild(e);
      return;
    }
    for (const r of runs) {
      const sp = document.createElement('span');
      sp.className = `mc mc-${r.color}`;
      sp.textContent = r.text.replace(/\n/g, '↵');
      view.appendChild(sp);
    }
    const n = d.spans.length;
    $(`msg-count-${lang}`).textContent = n ? `色の指定 ${n} か所` : '色の指定なし（全体を表示色で表示）';
  }

  function selectionOf(lang) {
    const t = ta(lang);
    const s = toCpIndex(t.value, t.selectionStart);
    const e = toCpIndex(t.value, t.selectionEnd);
    return { s: Math.min(s, e), e: Math.max(s, e) };
  }

  function showSelection(lang) {
    const { s, e } = selectionOf(lang);
    $(`msg-sel-${lang}`).textContent = e > s ? `選択中 ${e - s} 文字` : '文字列を選択してください';
  }

  function touch(lang) {
    renderView(lang);
    dirty = true;
  }

  /* ---------- 操作 ---------- */
  function onInput(lang) {
    const t = ta(lang);
    const d = draft[lang];
    d.spans = adjustSpans(d.text, t.value, d.spans);
    d.text = t.value;
    touch(lang);
    showSelection(lang);
  }

  function setColor(lang, color) {
    const { s, e } = selectionOf(lang);
    if (!(e > s)) {
      hint(lang, '先に、色を変えたい文字列を選択してください（ドラッグ、または長押し）。', true);
      return;
    }
    const d = draft[lang];
    const next = applyColor(d.spans, s, e, color);
    if (next.length > MAX_SPANS) {
      hint(lang, `色の指定が多すぎます（${MAX_SPANS} か所まで）。`, true);
      return;
    }
    d.spans = next;
    hint(lang, color ? '選択範囲に色を設定しました（「反映」で発車標に保存されます）。' : '選択範囲の色の指定を解除しました。', false);
    touch(lang);
  }

  for (const lang of LANGS) {
    ta(lang).addEventListener('input', () => onInput(lang));
    for (const ev of ['select', 'keyup', 'mouseup', 'touchend', 'focus']) ta(lang).addEventListener(ev, () => showSelection(lang));
    $(`msg-tools-${lang}`).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-color]');
      if (b) setColor(lang, Number(b.dataset.color));
      const all = e.target.closest('button[data-clear-all]');
      if (all) {
        draft[lang].spans = [];
        hint(lang, 'この言語の色の指定をすべて解除しました。', false);
        touch(lang);
      }
    });
  }
  $('msg-color').addEventListener('change', () => {
    baseColor = Number($('msg-color').value);
    for (const lang of LANGS) renderView(lang);
    dirty = true;
  });

  /* ---------- 保存 ---------- */
  $('btn-msg-save').addEventListener('click', () => {
    const out = {};
    for (const lang of LANGS) out[lang] = normalizeText(draft[lang].text, draft[lang].spans, JOINER[lang]);
    store.update((s) => {
      s.message = {
        ...s.message,
        ja: out.ja.text,
        en: out.en.text,
        spans: { ja: out.ja.spans, en: out.en.spans },
        color: Number($('msg-color').value),
        enabled: $('msg-enabled').checked,
      };
      s.settings.autoNotices = $('msg-auto').checked;
    });
    fill();
  });

  /* ---------- 読み込み ---------- */
  function fill() {
    const m = store.state.message;
    for (const lang of LANGS) {
      ta(lang).value = m[lang];
      draft[lang] = { text: m[lang], spans: (m.spans && m.spans[lang]) || [] };
      hint(lang, '', false);
    }
    baseColor = Number(m.color) || 3;
    $('msg-color').value = String(m.color);
    $('msg-enabled').checked = m.enabled !== false;
    $('msg-auto').checked = store.state.settings.autoNotices;
    for (const lang of LANGS) {
      renderView(lang);
      showSelection(lang);
    }
    dirty = true;
  }

  /* ---------- 発車標の表示プレビュー（実際の発車標と同じ LED 描画・スクロール） ---------- */
  function fitPanel() {
    const box = $('msg-led-box');
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = box.clientWidth || BOARD_W;
    const pitchDev = Math.max(2, Math.floor((w * dpr) / BOARD_W));
    panel.setPitch(pitchDev, dpr, pitchDev / dpr);
  }

  function compose() {
    const st = store.state;
    raster.configure({ weight: st.settings.fontWeight, threshold: st.settings.glyphThreshold });
    const spans = { ja: draft.ja.spans, en: draft.en.spans };
    const message = { ...st.message, ja: draft.ja.text, en: draft.en.text, spans, color: baseColor, enabled: true };
    // 既定は編集中の案内文だけ。「自動案内も含める」では実際の表示と同じ（自動案内・実ダイヤの注記を含む）
    const state = pvAuto ? { ...st, message } : { ...st, message, settings: { ...st.settings, autoNotices: false }, dataMode: 'sample' };
    bmp = composeMessage(raster, state, displayNowMs(state, Date.now(), false), pvLang);
    start = Date.now();
    dirty = false;
    $('msg-led-note').textContent = bmp ? '' : '表示する案内文がありません。';
  }

  function frame() {
    if (!active) return;
    if (dirty || !panel.pitch) {
      fitPanel();
      compose();
      panel.last = null;
    }
    const speed = Math.max(8, store.state.settings.scrollDotsPerSec || 48);
    if (bmp) {
      const elapsed = playing ? Date.now() - start : 0;
      let offset = -BOARD_W + Math.floor((elapsed / 1000) * speed);
      if (offset > bmp.w) {
        start = Date.now();
        offset = -BOARD_W;
      }
      if (!playing) offset = Math.min(0, -BOARD_W + Math.floor(BOARD_W * 0.15));
      panel.render(bmp, offset);
    } else panel.render(new Bitmap(BOARD_W, LINE_H), 0);
  }

  $('msg-pv-lang').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-lang]');
    if (!b) return;
    pvLang = b.dataset.lang;
    for (const x of $('msg-pv-lang').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
    dirty = true;
  });
  $('msg-pv-auto').addEventListener('change', () => {
    pvAuto = $('msg-pv-auto').checked;
    dirty = true;
  });
  $('msg-pv-play').addEventListener('click', () => {
    playing = !playing;
    $('msg-pv-play').textContent = playing ? '一時停止' : 'スクロール再生';
    if (playing) start = Date.now();
  });
  window.addEventListener('resize', () => {
    if (active) dirty = true;
  });

  return {
    /** 案内文のタブを開いたとき（編集中の下書きは、開き直すと保存済みの内容に戻る） */
    show() {
      fill();
      active = true;
      clearInterval(timer);
      timer = setInterval(frame, 60);
      frame();
    },
    /** 別のタブへ移ったとき（プレビューの描画を止める） */
    hide() {
      active = false;
      clearInterval(timer);
    },
    draft,
  };
}
