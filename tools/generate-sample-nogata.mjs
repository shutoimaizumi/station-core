/**
 * 直方駅（JR九州）の試験用ダイヤ（架空）生成スクリプト
 *   node tools/generate-sample-nogata.mjs > data/sample-timetable-nogata.json
 *
 * 発車時刻・列車番号・番線はすべて架空であり、実際のダイヤとは一切関係ない（動作確認用）。実ダイヤは含まない。
 */
import { exportTimetable } from '../js/core/io.js';
import { normalizeTrain } from '../js/core/model.js';

// [分, 種別, 行先（日本語, 英語）, 路線, 番線, 時間帯条件]
const pattern = [
  [7, 'local', ['博多', 'Hakata'], 'nogata_hakata', '1'],
  [26, 'rapid', ['博多', 'Hakata'], 'nogata_hakata', '2', (h) => h >= 6 && h <= 21],
  [47, 'local', ['新飯塚', 'Shin-Iizuka'], 'nogata_hakata', '1', (h) => h % 2 === 0],
  [14, 'local', ['折尾', 'Orio'], 'nogata_orio', '3'],
  [33, 'rapid', ['小倉', 'Kokura'], 'nogata_orio', '4', (h) => h >= 6 && h <= 21],
  [52, 'local', ['若松', 'Wakamatsu'], 'nogata_orio', '3', (h) => h % 2 === 1],
];
const trains = [];
let seq = 0;
for (let h = 5; h <= 23; h++) {
  for (const [m, type, dest, line, platform, cond] of pattern) {
    if (cond && !cond(h)) continue;
    seq += 1;
    trains.push(normalizeTrain({
      id: `n${String(seq).padStart(4, '0')}`,
      trainNo: `${(type === 'rapid' ? 2000 : 3000) + seq}M`,
      type,
      dep: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
      dest: { ja: dest[0], en: dest[1] },
      platform,
      line,
    }));
  }
}
const out = exportTimetable(trains, {
  station: '直方',
  note: '【架空データ】本サンプルダイヤは STATION CORE の動作確認用に作成した架空のものであり、実在の列車・時刻・番線とは関係ありません。',
  exportedAt: '2026-12-07T00:00:00.000Z',
});
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
