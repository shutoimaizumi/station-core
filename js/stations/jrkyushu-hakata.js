/**
 * 駅プロファイル：JR九州 博多駅（在来線）
 *
 * 発車標のデザイン仕様は js/lcd/spec.js（実物写真準拠、未確認部分は provisional）。
 * 路線は鹿児島本線上り・鹿児島本線下り・長崎本線のみ（新幹線・福北ゆたか線・地下鉄は対象外）。
 * 試験用ダイヤは架空（data/sample-timetable.json、meta.fictional: true）。
 *
 * 年代（edition）：同じ駅の異なる年代・ダイヤ改正を、ダイヤ・発車標・番線・音響仕様ごと独立して持つ。
 * 現在登録しているのは「現代」のみ。過去の年代は、確認できる資料が得られてから追加する
 * （改正日・設備仕様を推測で登録しない）。追加方法は docs/01_基本設計書.md 8.5 を参照。
 */
import { LCD_SPEC } from '../lcd/spec.js';
import { TARGET_LINE_IDS } from '../core/masters.js';

/** 年代：現代（Phase 2 の LCD発車標） */
const CURRENT = Object.freeze({
  id: 'current',
  label: Object.freeze({ ja: '現代', en: 'Present' }),
  /** ダイヤ改正日 "YYYY-MM-DD"。現代は特定の改正に対応させていないため null（推測で埋めない） */
  revisionDate: null,
  available: true,
  /** 表示対象の路線（js/core/masters.js の LINES の id） */
  lines: TARGET_LINE_IDS,
  /** 発車標（LCD）のデザイン仕様と画面構成 */
  lcd: LCD_SPEC,
  /** 試験用ダイヤ（架空） */
  sampleUrl: 'data/sample-timetable.json',
});

export const HAKATA = Object.freeze({
  id: 'jrkyushu-hakata',
  name: Object.freeze({ ja: '博多', en: 'Hakata' }),
  operator: Object.freeze({ ja: 'JR九州', en: 'JR Kyushu' }),
  available: true,
  /** 初期の駅名表示（設定画面で変更可能） */
  stationName: Object.freeze({ ja: '博多', en: 'Hakata' }),
  /** 年代。先頭が既定（URL で ?edition= を指定しない場合） */
  editions: Object.freeze([CURRENT]),
  defaultEdition: CURRENT.id,
  // 互換：既定の年代の設定を駅から直接参照できるようにする
  lines: CURRENT.lines,
  lcd: CURRENT.lcd,
  sampleUrl: CURRENT.sampleUrl,
});
