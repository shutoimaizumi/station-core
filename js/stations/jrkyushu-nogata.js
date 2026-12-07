/**
 * 駅プロファイル：JR九州 直方駅（福北ゆたか線）。暫定仕様。
 *
 * 直方駅の発車標の実物資料が不足しているため、表示は博多駅と同じ表示エンジン・デザイン仕様（js/lcd/spec.js）を使い、
 * 画面構成だけを方面別（A：博多方面、B：折尾方面）にしている。見出し・方面表記・番線の運用は暫定（docs/12）。
 * 平成筑豊鉄道の直方駅は別の駅として登録していない（準備中）。
 * 試験用ダイヤは架空（data/sample-timetable-nogata.json、meta.fictional: true）。
 * 実ダイヤは端末内に取り込んで使う（リポジトリには収録しない。docs/05・docs/13）。
 */
import { NOGATA_LCD_SPEC } from '../lcd/spec.js';
import { NOGATA_LINE_IDS } from '../core/masters.js';

const CURRENT = Object.freeze({
  id: 'current',
  label: Object.freeze({ ja: '現代', en: 'Present' }),
  revisionDate: null,
  available: true,
  provisional: true,
  lines: NOGATA_LINE_IDS,
  /** 運行情報で管理する路線（駅ごと。js/core/masters.js の setActiveLineIds） */
  operationLines: NOGATA_LINE_IDS,
  lcd: NOGATA_LCD_SPEC,
  sampleUrl: 'data/sample-timetable-nogata.json',
});

export const NOGATA = Object.freeze({
  id: 'jrkyushu-nogata',
  name: Object.freeze({ ja: '直方', en: 'Nogata' }),
  operator: Object.freeze({ ja: 'JR九州', en: 'JR Kyushu' }),
  available: true,
  stationName: Object.freeze({ ja: '直方', en: 'Nogata' }),
  /** 発車標（LED）の既定の行数。博多駅より列車数が少ないため 5 のまま */
  editions: Object.freeze([CURRENT]),
  defaultEdition: CURRENT.id,
  lines: CURRENT.lines,
  lcd: CURRENT.lcd,
  sampleUrl: CURRENT.sampleUrl,
});
