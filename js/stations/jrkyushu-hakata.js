/**
 * 駅プロファイル：JR九州 博多駅（在来線）
 *
 * 発車標のデザイン仕様は js/lcd/spec.js（実物写真準拠、未確認部分は provisional）。
 * 路線は鹿児島本線上り・鹿児島本線下り・長崎本線のみ（新幹線・福北ゆたか線・地下鉄は対象外）。
 * 試験用ダイヤは架空（data/sample-timetable.json、meta.fictional: true）。
 */
import { LCD_SPEC } from '../lcd/spec.js';
import { LCD_LINE_IDS } from '../core/masters.js';

export const HAKATA = Object.freeze({
  id: 'jrkyushu-hakata',
  name: Object.freeze({ ja: '博多', en: 'Hakata' }),
  operator: Object.freeze({ ja: 'JR九州', en: 'JR Kyushu' }),
  available: true,
  /** 表示対象の路線（js/core/masters.js の LINES の id） */
  lines: LCD_LINE_IDS,
  /** 発車標（LCD）のデザイン仕様と画面構成 */
  lcd: LCD_SPEC,
  /** 試験用ダイヤ（架空） */
  sampleUrl: 'data/sample-timetable.json',
  /** 初期の駅名表示（設定画面で変更可能） */
  stationName: Object.freeze({ ja: '博多', en: 'Hakata' }),
});
