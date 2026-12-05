/**
 * 発車標の各LEDモジュールの内容（ビットマップ）を組み立てる。
 * グリフ生成器を引数で受け取るため、ブラウザ外（テスト）でも動作する。
 */
import { Bitmap } from '../led/bitmap.js';
import { drawText, composeLine } from '../led/font.js';
import { LED_COLORS } from '../core/masters.js';
import { upcomingTrains, rowContent, buildMessages } from '../core/schedule.js';
import { formatHHMM, secOfDayFromMs } from '../core/time.js';
import { BOARD_W, CLOCK_W, LINE_H, FIELDS, FIELD_ORDER } from './layout.js';

export function scheduleOptions(settings) {
  return {
    dayStartSec: (settings.dayStartHour ?? 4) * 3600,
    graceSec: settings.graceSec ?? 30,
    departedHoldSec: settings.departedHoldSec ?? 20,
  };
}

/** 現在時刻モジュール */
export function composeClock(raster, nowMs, lang) {
  const bmp = new Bitmap(CLOCK_W, LINE_H);
  const label = lang === 'en' ? 'Time' : '現在時刻';
  drawText(bmp, raster, label, { x: 0, y: 0, w: 66, h: LINE_H }, LED_COLORS.GREEN, { align: 'center' });
  drawText(bmp, raster, formatHHMM(secOfDayFromMs(nowMs)), { x: 70, y: 0, w: 42, h: LINE_H }, LED_COLORS.ORANGE, {
    align: 'center',
  });
  return bmp;
}

/** 列車 1 行分 */
export function composeRow(raster, content, lang, blinkOn) {
  const bmp = new Bitmap(BOARD_W, LINE_H);
  if (!content) return bmp;
  for (const key of FIELD_ORDER) {
    const f = FIELDS[key];
    const v = content[key];
    if (!v || !v.text) continue;
    if (v.blink && !blinkOn) continue;
    drawText(bmp, raster, v.text, { x: f.x, y: 0, w: f.w, h: LINE_H }, v.color, { align: f.align });
  }
  return bmp;
}

/** 表示する列車がないときの 1 行目 */
export function composeNotice(raster, text) {
  const bmp = new Bitmap(BOARD_W, LINE_H);
  drawText(bmp, raster, text, { x: 0, y: 0, w: BOARD_W, h: LINE_H }, LED_COLORS.GREEN, { align: 'center' });
  return bmp;
}

/**
 * 発車標全体の表示内容（スクロール行を除く）を求める。
 * @returns {{clock:Bitmap, rows:Bitmap[], trains:object[]}}
 */
export function composeBoard(raster, state, nowMs, lang, blinkOn) {
  const s = state.settings;
  const trains = upcomingTrains(state.trains, nowMs, scheduleOptions(s));
  const n = Math.max(1, Math.min(10, s.boardRows | 0));
  const shown = trains.slice(0, n);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const t = shown[i];
    rows.push(t ? composeRow(raster, rowContent(t, lang), lang, blinkOn) : new Bitmap(BOARD_W, LINE_H));
  }
  if (shown.length === 0) {
    rows[0] = composeNotice(raster, lang === 'en' ? 'No more departures shown' : 'ただいま表示する列車はありません');
  }
  return { clock: composeClock(raster, nowMs, lang), rows, trains: shown };
}

/** スクロール表示する案内文の横長ビットマップ。案内がなければ null。 */
export function composeMessage(raster, state, nowMs, lang) {
  const s = state.settings;
  const trains = upcomingTrains(state.trains, nowMs, scheduleOptions(s));
  const segs = buildMessages(trains, state.message, lang, { autoNotices: s.autoNotices });
  if (!segs.length) return null;
  return composeLine(Bitmap, raster, segs, LINE_H, { gap: 48 });
}
