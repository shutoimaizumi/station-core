/**
 * サンプルダイヤ（架空）生成スクリプト
 *   node tools/generate-sample.mjs > data/sample-timetable.json
 *
 * 発車時刻・列車番号・号数・番線はすべて架空であり、実際のダイヤとは一切関係ない。
 * 番線：鹿児島本線下り 5〜7、長崎本線 4 は実物写真に見られる番線に合わせ、上り 2〜3・福北ゆたか線 1 は暫定。
 * 併結列車（みどり＋リレーかもめ）の2段表示を確認できるよう、架空の併結列車を含める。
 */
import { exportTimetable } from '../js/core/io.js';
import { normalizeTrain } from '../js/core/model.js';
import { findDestination, findTrainName } from '../js/core/masters.js';

const pattern = [
  // [分, 種別, 愛称, 行先, 番線, 運転する時間帯条件, 併結（愛称・行先）]
  // 鹿児島本線上り（番線は暫定）
  [3, 'local', '', '門司港', '3'],
  [8, 'ltd_exp', 'ソニック', '大分', '2', (h) => h >= 6 && h <= 21],
  [18, 'section_rapid', '', '小倉', '3', (h) => h <= 22],
  [33, 'rapid', '', '門司港', '2', (h) => h <= 22],
  [38, 'ltd_exp', 'きらめき', '小倉', '2', (h) => h >= 7 && h <= 22 && h % 2 === 0],
  [38, 'ltd_exp', 'ソニック', '大分', '2', (h) => h >= 7 && h <= 20 && h % 2 === 1],
  [48, 'local', '', '福間', '3'],
  // 鹿児島本線下り
  [6, 'rapid', '', '二日市', '6'],
  [21, 'local', '', '二日市', '5'],
  [27, 'section_rapid', '', '荒木', '6', (h) => h <= 22],
  [37, 'local', '', '大牟田', '7', (h) => h >= 6 && h <= 21],
  [44, 'ltd_exp', 'ゆふ', '由布院', '5', (h) => h === 9 || h === 15],
  [46, 'rapid', '', '羽犬塚', '6'],
  [57, 'local', '', '荒木', '7', (h) => h <= 22],
  // 長崎本線
  [11, 'ltd_exp', 'みどり', '佐世保', '4', (h) => h >= 7 && h <= 21 && h % 2 === 1, { name: 'リレーかもめ', dest: '長崎' }],
  [24, 'ltd_exp', 'リレーかもめ', '長崎', '4', (h) => h >= 6 && h <= 21],
  [52, 'ltd_exp', 'リレーかもめ', '長崎', '4', (h) => h >= 6 && h <= 20 && h % 2 === 0],
  [52, 'ltd_exp', 'ハウステンボス', 'ハウステンボス', '4', (h) => h === 11 || h === 15],
  // 対象外（福北ゆたか線：LCD発車標には表示しない）
  [15, 'local', '', '直方', '1'],
];

const lateNight = [
  ['00:05', 'local', '', '二日市', '5'],
  ['00:18', 'rapid', '', '福間', '3'],
  ['00:31', 'local', '', '南福岡', '6'],
];

const counters = new Map();
let seq = 0;
const trains = [];

function add(dep, type, name, dest, platform, coupledSpec = null) {
  seq += 1;
  const nm = name ? findTrainName(name) : null;
  let number = null;
  if (nm) {
    const n = (counters.get(name) || 0) + 1;
    counters.set(name, n);
    number = n * 2 - 1; // 架空の号数（奇数）
  }
  const d = findDestination(dest);
  let coupled = null;
  if (coupledSpec) {
    const cn = findTrainName(coupledSpec.name);
    const cd = findDestination(coupledSpec.dest);
    const n = (counters.get(cn.ja) || 0) + 1;
    counters.set(cn.ja, n);
    coupled = { name: { ja: cn.ja, en: cn.en }, number: n * 2 - 1, dest: { ja: cd.ja, en: cd.en } };
  }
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
      coupled,
    }),
  );
}

for (let h = 5; h <= 23; h++) {
  for (const [m, type, name, dest, platform, cond, coupledSpec] of pattern) {
    if (cond && !cond(h)) continue;
    add(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`, type, name, dest, platform, coupledSpec);
  }
}
for (const row of lateNight) add(...row);

const out = exportTimetable(trains, {
  station: '博多',
  note: '【架空データ】本サンプルダイヤは STATION CORE の動作確認用に作成した架空のものであり、実在の列車・時刻・番線とは関係ありません。',
  exportedAt: '2026-12-05T00:00:00.000Z',
});
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
