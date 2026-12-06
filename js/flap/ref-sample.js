/**
 * 参考写真に近い区画式の静止表示用の架空データ（DOM 非依存）
 *
 * ★架空：時刻・番線・列車の組み合わせはすべて架空で、実在のダイヤ・編成ではない（実ダイヤは収録しない）。
 *   区画の見出し・種別・愛称・行先は、表示の確認のための文言であり、特定の駅・年代の運転を示すものではない。
 */
import { buildRefSpec } from './ref-spec.js';

export const REF_SECTIONS = [
  {
    id: 's0',
    title: '鹿児島線 下り',
    note: '特急・急行',
    entries: [
      { type: '特急', name: 'あかつき' },
      { type: '急行', name: 'ありあけ' },
      { type: '特急', name: 'かもめ' },
      { type: '急行', name: '' },
    ],
    dests: ['西鹿児島', '熊本', '長崎', '荒尾', '大牟田'],
  },
  {
    id: 's1',
    title: '鹿児島線 下り',
    note: '普通・快速',
    entries: [
      { type: '普通', name: '' },
      { type: '快速', name: '' },
    ],
    dests: ['荒尾', '直方', '南福岡', '久留米', '大牟田'],
  },
  {
    id: 's2',
    title: '鹿児島線 上り',
    note: '特急・急行',
    entries: [
      { type: '特急', name: 'あかつき' },
      { type: '急行', name: 'ありあけ' },
      { type: '特急', name: 'かもめ' },
      { type: '急行', name: '' },
    ],
    dests: ['博多', '大阪', '門司港', '小倉', '東京'],
  },
];

/** 架空の列車（区画ごと）。dep は 'H:MM'、num は号数（任意） */
export const REF_TRAINS = {
  s0: [
    { type: '特急', name: 'あかつき', num: 1, dep: '5:23', dest: '西鹿児島', plat: 3 },
    { type: '急行', name: 'ありあけ', num: 2, dep: '5:41', dest: '熊本', plat: 4 },
    { type: '特急', name: 'かもめ', num: 3, dep: '6:05', dest: '長崎', plat: 5 },
    { type: '急行', name: '', num: 0, dep: '6:32', dest: '荒尾', plat: 4 },
  ],
  s1: [
    { type: '普通', name: '', num: 0, dep: '5:12', dest: '荒尾', plat: 2 },
    { type: '快速', name: '', num: 0, dep: '5:30', dest: '直方', plat: 6 },
    { type: '普通', name: '', num: 0, dep: '5:46', dest: '南福岡', plat: 2 },
    { type: '快速', name: '', num: 0, dep: '6:02', dest: '大牟田', plat: 6 },
  ],
  s2: [
    { type: '特急', name: 'あかつき', num: 2, dep: '5:18', dest: '大阪', plat: 7 },
    { type: '急行', name: 'ありあけ', num: 1, dep: '5:50', dest: '博多', plat: 8 },
    { type: '特急', name: 'かもめ', num: 4, dep: '6:14', dest: '門司港', plat: 7 },
    { type: '急行', name: '', num: 0, dep: '6:40', dest: '小倉', plat: 8 },
  ],
};

export function buildRefSample(rows = 4) {
  return buildRefSpec({ sections: REF_SECTIONS, rows });
}
