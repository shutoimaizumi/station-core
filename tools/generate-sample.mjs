/**
 * サンプルダイヤ（架空）生成スクリプト
 *   node tools/generate-sample.mjs > data/sample-timetable.json
 *
 * 発車時刻・列車番号・号数・番線はすべて架空であり、実際のダイヤとは一切関係ない。
 * 番線と方面の対応も暫定（北九州・大分方面 1〜4番、鳥栖・佐賀方面 5〜8番）。
 */
import { exportTimetable } from '../js/core/io.js';
import { normalizeTrain } from '../js/core/model.js';
import { findDestination, findTrainName } from '../js/core/masters.js';

const pattern = [
  // [分, 種別, 愛称, 行先, 番線, 運転する時間帯条件]
  [3, 'local', '', '門司港', '1'],
  [8, 'ltd_exp', 'ソニック', '大分', '2', (h) => h >= 6 && h <= 21],
  [12, 'rapid', '', '荒尾', '6'],
  [18, 'section_rapid', '', '小倉', '3', (h) => h <= 22],
  [22, 'ltd_exp', 'リレーかもめ', '武雄温泉', '5', (h) => h >= 6 && h <= 22],
  [27, 'local', '', '鳥栖', '7'],
  [33, 'rapid', '', '門司港', '4', (h) => h <= 22],
  [38, 'ltd_exp', 'きらめき', '小倉', '2', (h) => h >= 7 && h <= 22 && h % 2 === 0],
  [38, 'ltd_exp', 'ソニック', '大分', '2', (h) => h >= 7 && h <= 20 && h % 2 === 1],
  [41, 'ltd_exp', 'みどり', '佐世保', '8', (h) => h >= 7 && h <= 20 && h % 2 === 1],
  [41, 'ltd_exp', 'ハウステンボス', 'ハウステンボス', '8', (h) => h === 10 || h === 14],
  [45, 'local', '', '大牟田', '6'],
  [50, 'local', '', '直方', '1'],
  [55, 'ltd_exp', 'リレーかもめ', '武雄温泉', '5', (h) => h >= 6 && h <= 21],
  [57, 'section_rapid', '', '久留米', '7', (h) => h >= 22],
];

const lateNight = [
  ['00:05', 'local', '', '二日市', '7'],
  ['00:18', 'rapid', '', '福間', '3'],
  ['00:31', 'local', '', '南福岡', '6'],
];

const counters = new Map();
let seq = 0;
const trains = [];

function add(dep, type, name, dest, platform) {
  seq += 1;
  const nm = name ? findTrainName(name) : null;
  let number = null;
  if (nm) {
    const n = (counters.get(name) || 0) + 1;
    counters.set(name, n);
    number = n * 2 - 1; // 架空の号数（奇数）
  }
  const d = findDestination(dest);
  const base = type === 'ltd_exp' ? 1000 : type === 'local' ? 3000 : 2000;
  trains.push(
    normalizeTrain({
      id: `s${String(seq).padStart(4, '0')}`,
      trainNo: `${base + seq}M`,
      type,
      name: nm ? { ja: nm.ja, en: nm.en } : { ja: '', en: '' },
      number,
      dep,
      dest: { ja: d.ja, en: d.en },
      platform,
    }),
  );
}

for (let h = 5; h <= 23; h++) {
  for (const [m, type, name, dest, platform, cond] of pattern) {
    if (cond && !cond(h)) continue;
    add(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`, type, name, dest, platform);
  }
}
for (const row of lateNight) add(...row);

const out = exportTimetable(trains, {
  station: '博多',
  note: '【架空データ】本サンプルダイヤは STATION CORE の動作確認用に作成した架空のものであり、実在の列車・時刻・番線とは関係ありません。',
  exportedAt: '2026-12-05T00:00:00.000Z',
});
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
