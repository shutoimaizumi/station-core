/**
 * 試作用の架空ダイヤ（DOM 非依存）
 *
 * ★架空：時刻・番線・列車の組み合わせはすべて架空で、実在のダイヤ・編成ではない（実ダイヤは収録しない）。
 *   列車名・行先の名称は表示の確認のために使う文言で、特定の年代の運転を示すものではない。
 */
import { makeRng } from './engine.js';

export const SAMPLE_TYPES = ['寝台特急', '特急', '寝台急行', '急行', '快速', '普通'];
export const SAMPLE_NAMES = ['はやぶさ', 'みずほ', 'あかつき', 'かもめ', 'にちりん', 'ありあけ', 'ゆふ', 'さくら'];
export const SAMPLE_DESTS = ['東京', '西鹿児島', '長崎', '大分', '熊本', '門司港', '佐世保', '大牟田', '久留米', '荒尾', '鳥栖', '宮崎', '別府'];

const MIX = [
  ['寝台特急', 'はやぶさ', '東京'],
  ['特急', 'かもめ', '長崎'],
  ['普通', '', '久留米'],
  ['急行', '', '大分'],
  ['特急', 'にちりん', '宮崎'],
  ['快速', '', '門司港'],
  ['普通', '', '荒尾'],
  ['寝台急行', '', '佐世保'],
  ['特急', 'ありあけ', '熊本'],
  ['普通', '', '鳥栖'],
  ['寝台特急', 'みずほ', '西鹿児島'],
  ['急行', '', '別府'],
  ['特急', 'ゆふ', '大分'],
  ['快速', '', '大牟田'],
  ['普通', '', '門司港'],
  ['寝台特急', 'あかつき', '長崎'],
];

/** 架空の列車の一覧（発車順）。番線は 1〜9 の架空の割り当て */
export function sampleTrains(count = 40, seed = 3) {
  const rnd = makeRng(seed);
  const out = [];
  let min = 5 * 60 + 2;
  for (let i = 0; i < count; i++) {
    const [type, name, dest] = MIX[(i * 7 + Math.floor(rnd() * 3)) % MIX.length];
    out.push({
      type,
      name,
      dest,
      hh: String(Math.floor(min / 60) % 24),
      mm: String(min % 60).padStart(2, '0'),
      plat: String(1 + Math.floor(rnd() * 9)),
    });
    min += 3 + Math.floor(rnd() * 9);
  }
  return out;
}

/** 先頭から offset 番目以降の rows 行（表示盤の行データ） */
export function windowRows(trains, offset, rows) {
  return Array.from({ length: rows }, (_, i) => trains[(offset + i) % trains.length]);
}
