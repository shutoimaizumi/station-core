/**
 * 実ダイヤ変換ツール：提供された時刻表 CSV を、STATION CORE の統合インポート用データ（JSON・CSV）へ変換する。
 *
 *   node tools/build-real-timetable.mjs --in <CSVのあるフォルダ> --out <出力フォルダ>
 *
 * 入力（フォルダ内の次の 4 ファイル。UTF-8（BOM あり可））：
 *   hakata_weekday.csv / hakata_saturday.csv / nogata_weekday.csv / nogata_saturday_partial.csv
 *   列：station,line,direction,departure,type,name,destination,platform,observed_service_date,source[,operating_days,platform_status]
 *
 * 出力（--out）：
 *   hakata-timetable.json / .csv、nogata-timetable.json / .csv（端末の操作卓「ダイヤ管理 → 一括登録」へ読み込む統合データ）
 *   build-report.json（駅別・曜日別の本数、暫定補完・推定番線の件数）
 *
 * ★ 入力 CSV と出力データは、公開再配布の許諾範囲が確認されるまで公開リポジトリにコミットしない（docs/05・docs/13）。
 *    --in/--out には、リポジトリ外（または .gitignore 済みの local-data/）を指定すること。
 *
 * 処理方針（所有者の指示）：
 *   ・発車時刻・種別・愛称・行先は提供 CSV を基本とする。平日と土曜で同じ列車は 1 本にまとめる（days に平日・土曜）。
 *   ・未取得の日曜・祝日は土曜ダイヤで暫定代用（prov_days = 日曜;祝日）。
 *   ・直方駅の土曜ダイヤの未取得の時間帯（方面ごとの最終取得時刻より後）は平日ダイヤで暫定補完（prov_days に土曜を含む）。重複列車は作らない。
 *   ・番線：CSV にあれば尊重。空欄は路線・方面・種別から推定（platform_est=1）。同一番線・近接時刻の競合は避ける。空欄は残さない。
 *   ・直方駅の「土曜の番線（estimated）」は提供元の推定値のため採用せず、本ツールの方針（下り＝1・2番、上り＝3・4番。docs/12）で割り当てる。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseCsv, normalizeEntry, entriesToCsv, storableEntry, validateEntry, findDuplicates } from '../js/core/timetable.js';
import { findDestination, findTrainName } from '../js/core/masters.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
if (!args.in || !args.out) {
  console.error('使い方: node tools/build-real-timetable.mjs --in <CSVフォルダ> --out <出力フォルダ>');
  process.exit(2);
}

const TYPE = { 普通: 'local', 快速: 'rapid', 区間快速: 'section_rapid', 特急: 'ltd_exp' };
const EN_DEST = {
  福間: 'Fukuma', 鳥栖: 'Tosu', 小倉: 'Kokura', 二日市: 'Futsukaichi', 武雄温泉: 'Takeo-Onsen', 篠栗: 'Sasaguri', 久留米: 'Kurume', 佐世保: 'Sasebo',
  羽犬塚: 'Hainuzuka', 南福岡: 'Minami-Fukuoka', 折尾: 'Orio', 新飯塚: 'Shin-Iizuka', 荒尾: 'Arao', 海老津: 'Ebitsu', 肥前鹿島: 'Hizen-Kashima',
  ハウステンボス: 'Huis Ten Bosch', 大牟田: 'Omuta', 吉塚: 'Yoshizuka', 荒木: 'Araki', 別府: 'Beppu', 江北: 'Kohoku', 早岐: 'Haiki', 宮崎空港: 'Miyazaki Airport',
  長者原: 'Chojabaru', 佐伯: 'Saiki', 中津: 'Nakatsu', 赤間: 'Akama', 佐賀: 'Saga', 長崎: 'Nagasaki', 大分: 'Oita', 由布院: 'Yufuin', 直方: 'Nogata',
  門司港: 'Mojiko', 博多: 'Hakata', 若松: 'Wakamatsu', 香椎: 'Kashii', 桂川: 'Keisen',
};
const EN_NAME = {
  ソニック: 'Sonic', きらめき: 'Kirameki', リレーかもめ: 'Relay Kamome', かもめ: 'Kamome', みどり: 'Midori', ハウステンボス: 'Huis Ten Bosch', かささぎ: 'Kasasagi',
  にちりんシーガイア: 'Nichirin Seagaia', ゆふ: 'Yufu', ゆふいんの森: 'Yufuin no Mori', かいおう: 'Kaiou', '３６ぷらす３': '36+3',
};
const enDest = (ja) => EN_DEST[ja] || (findDestination(ja) || {}).en || '';
const enName = (ja) => EN_NAME[ja] || (findTrainName(ja) || {}).en || '';

const norm = (s) => String(s || '').replace(/[\s　]+/g, '').trim();
const readCsv = (file) => {
  const text = readFileSync(join(args.in, file), 'utf8').replace(/^﻿/, '');
  const t = parseCsv(text);
  const head = t[0].map((h) => h.trim());
  return t.slice(1).filter((r) => r.length > 1 && r.some((c) => c)).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
};

/** 愛称（「リレーかもめ 1号（＆かもめ）」「みどり（リレーかもめ） 49号（＆かもめ）」など）と行先（「武雄温泉（長崎）」）を分解する */
function parseTrain(r) {
  const nm = norm(r.name);
  let base = '', number = null, paren = '', and = '';
  if (nm) {
    const m = /^(.+?)(?:（(.+?)）)?(\d+)号(?:（＆(.+?)）)?$/.exec(nm);
    if (m) [, base, paren, number, and] = [null, m[1], m[2] || '', Number(m[3]), m[4] || ''];
    else base = nm;
  }
  const dm = /^(.+?)（(.+?)）$/.exec(norm(r.destination));
  const dest = dm ? dm[1] : norm(r.destination);
  const destParen = dm ? dm[2] : '';
  let coupled = null;
  if (destParen || paren) {
    const cname = paren || and || (base === 'リレーかもめ' ? 'かもめ' : '');
    coupled = { name: cname, number: null, dest: destParen || dest };
  }
  return { base, number, dest, coupled, type: TYPE[r.type], dep: r.departure };
}

/* ------------------------------------------------------------------ 博多駅 */
const HAKATA_NAGASAKI_DEST = new Set(['武雄温泉', 'ハウステンボス', '佐世保', '肥前鹿島', '江北', '早岐', '佐賀', '長崎']);
function hakataLine(r, t) {
  if (/篠栗|福北/.test(r.line)) return 'fukuhoku';
  if (r.direction === '上り') return 'kagoshima_up';
  if (t.base === 'ゆふ' || t.base === 'ゆふいんの森' || t.dest === '由布院') return 'kyudai';
  if (HAKATA_NAGASAKI_DEST.has(t.dest) || ['リレーかもめ', 'みどり', 'ハウステンボス', 'かささぎ'].includes(t.base) || t.base === '３６ぷらす３') return 'nagasaki';
  return 'kagoshima_down';
}
/** 上り（小倉・福北方面）か下り（久留米・長崎・久大方面）かの区分（番線の推定用） */
const hakataDir = (line) => (line === 'kagoshima_up' ? 'U' : line === 'fukuhoku' ? 'F' : 'D');

/* ------------------------------------------------------------------ 直方駅 */
const nogataLine = (r) => (r.direction === '下り' ? 'nogata_hakata' : 'nogata_orio');

/** 行 → 内部レコード */
function toRec(r, day, lineFn) {
  const t = parseTrain(r);
  const line = lineFn(r, t);
  return { ...t, line, day, csvPlatform: (r.platform || '').trim(), platformStatus: r.platform_status || '', date: r.observed_service_date, sourceUrl: r.source };
}
const keyOf = (x) => [x.line, x.dep, x.type, x.dest, x.base, x.number ?? ''].join('|');

/** 平日・土曜の統合（同じ列車は 1 本）。同一時刻の「みどり＋ハウステンボス」は併結 1 本にまとめる */
function mergeCoupledPairs(list) {
  const out = [];
  const used = new Set();
  list.forEach((a, i) => {
    if (used.has(i)) return;
    if (a.base === 'みどり' && !a.coupled) {
      const j = list.findIndex((b, k) => k !== i && !used.has(k) && b.base === 'ハウステンボス' && b.dep === a.dep && b.line === a.line);
      if (j >= 0) {
        used.add(j);
        out.push({ ...a, coupled: { name: 'ハウステンボス', number: list[j].number, dest: list[j].dest } });
        return;
      }
    }
    out.push(a);
  });
  return out.filter((_, i) => true);
}

const min = (dep) => Number(dep.slice(0, 2)) * 60 + Number(dep.slice(3, 5));

/** 番線の割当（競合回避）。候補の順に、同じ曜日区分で ±gap 分以内に同じ番線がない番線を選ぶ */
function assignPlatforms(entries, candidatesOf, gap) {
  const byPlat = new Map();
  const sorted = [...entries].sort((a, b) => a.dep.localeCompare(b.dep));
  let conflicts = 0;
  for (const e of sorted) {
    const cands = candidatesOf(e);
    const usedBy = (p) => (byPlat.get(p) || []).filter((o) => o.days.some((d) => e.days.includes(d)) && Math.abs(min(o.dep) - min(e.dep)) < gap);
    // 競合しない番線のうち、最後に使ってから最も時間が経っている番線（交互に使う）
    const lastUse = (p) => Math.max(-1, ...(byPlat.get(p) || []).map((o) => min(o.dep)));
    let pick = cands.filter((p) => usedBy(p).length === 0).sort((x, y) => lastUse(x) - lastUse(y))[0];
    if (!pick) {
      pick = cands[0];
      conflicts += 1;
    }
    e.platform = pick;
    if (!byPlat.has(pick)) byPlat.set(pick, []);
    byPlat.get(pick).push(e);
  }
  return conflicts;
}

function build({ stationId, stationJa, rowsByDay, lineFn, satCutoff, platformMode }) {
  // 1) レコード化（曜日ごと）
  const recs = { weekday: [], saturday: [] };
  for (const day of ['weekday', 'saturday']) recs[day] = mergeCoupledPairs((rowsByDay[day] || []).map((r) => toRec(r, day, lineFn)));
  // 2) 統合：キーが同じ列車は 1 本
  const map = new Map();
  for (const day of ['weekday', 'saturday']) {
    for (const r of recs[day]) {
      const k = keyOf(r);
      if (!map.has(k)) map.set(k, { rec: r, days: [], provDays: [], csvPlatforms: {}, platformStatus: {} });
      const m = map.get(k);
      if (m.days.includes(day)) m.dupInput = true;
      m.days.push(day);
      if (r.csvPlatform) m.csvPlatforms[day] = r.csvPlatform;
      if (r.platformStatus) m.platformStatus[day] = r.platformStatus;
      m[`${day}Date`] = r.date;
    }
  }
  const dayRows = (d) => (rowsByDay[d] || []).length > 0;
  let filledSaturday = 0;
  const entries = [];
  const cutoffs = {};
  if (satCutoff) for (const r of recs.saturday) cutoffs[r.line] = cutoffs[r.line] && cutoffs[r.line] > r.dep ? cutoffs[r.line] : r.dep;
  for (const m of map.values()) {
    const r = m.rec;
    const days = [...m.days];
    const prov = [];
    // 直方駅：土曜の未取得の時間帯は平日ダイヤで補完
    if (satCutoff && days.includes('weekday') && !days.includes('saturday') && r.dep > (cutoffs[r.line] || '00:00')) {
      days.push('saturday');
      prov.push('saturday');
      filledSaturday += 1;
    }
    // 未取得の日曜・祝日は土曜ダイヤで暫定代用
    if (days.includes('saturday')) {
      days.push('sunday', 'holiday');
      prov.push('sunday', 'holiday');
    }
    entries.push({ m, r, days, prov });
  }
  // 3) 番線
  const platTargets = entries.map((x) => ({ x, dep: x.r.dep, days: x.days, line: x.r.line, ltd: x.r.type === 'ltd_exp' }));
  const stats = {};
  const csvKeyOf = (t) => (platformMode === 'hakata' ? `${t.line}|${t.ltd ? 'L' : 'N'}` : '');
  if (platformMode === 'hakata') {
    for (const t of platTargets) {
      const p = t.x.m.csvPlatforms.saturday || t.x.m.csvPlatforms.weekday;
      if (p) (stats[csvKeyOf(t)] ||= {})[p] = ((stats[csvKeyOf(t)] || {})[p] || 0) + 1;
    }
  }
  const top = (k) => Object.entries(stats[k] || {}).sort((a, b) => b[1] - a[1])[0]?.[0];
  const fixed = [];
  const est = [];
  for (const t of platTargets) {
    const real = platformMode === 'hakata' ? t.x.m.csvPlatforms.saturday || t.x.m.csvPlatforms.weekday : '';
    if (real) {
      t.platform = real;
      t.estimated = !t.x.m.csvPlatforms.weekday && t.x.days.includes('weekday'); // 平日の番線は提供データにない（土曜の番線を流用）
      fixed.push(t);
    } else {
      t.estimated = true;
      est.push(t);
    }
  }
  let conflicts = 0;
  if (platformMode === 'hakata') {
    const base = (t) => top(csvKeyOf(t)) || top(`${t.line}|N`) || { U: '2', F: '8', D: '6' }[hakataDir(t.line)];
    const ALT = { 2: ['1', '3'], 4: ['3', '5'], 6: ['5', '7'], 8: ['7'] };
    // 実データの番線を先に占有として登録し、推定分だけ競合を避ける
    const occ = fixed.map((t) => ({ dep: t.dep, days: t.days, platform: t.platform }));
    for (const t of est.sort((a, b) => a.dep.localeCompare(b.dep))) {
      const b = base(t);
      const cands = [b, ...(ALT[b] || [])];
      const clash = (p) => occ.some((o) => o.platform === p && o.days.some((d) => t.days.includes(d)) && Math.abs(min(o.dep) - min(t.dep)) < 2);
      let pick = cands.find((p) => !clash(p));
      if (!pick) {
        pick = b;
        conflicts += 1;
      }
      t.platform = pick;
      occ.push({ dep: t.dep, days: t.days, platform: pick });
    }
  } else {
    // 直方駅：下り（博多方面）＝1・2番、上り（折尾方面）＝3・4番。交互に使い、近接する発車を同じ番線にしない
    const items = est.map((t) => ({ dep: t.dep, days: t.days, t }));
    const hk = items.filter((i) => i.t.line === 'nogata_hakata');
    const or = items.filter((i) => i.t.line === 'nogata_orio');
    conflicts += assignPlatforms(hk, () => ['1', '2'], 4);
    conflicts += assignPlatforms(or, () => ['3', '4'], 4);
    // assignPlatforms は渡した要素に platform を書く → t に反映
    for (const i of [...hk, ...or]) i.t.platform = i.platform;
  }
  // 4) 列車 ID と entry
  const idCount = new Map();
  const out = entries.map((x, i) => {
    const t = platTargets[i];
    const r = x.r;
    const dirCode = { hakata: hakataDir(r.line), nogata: r.line === 'nogata_hakata' ? 'D' : 'U' }[stationId.endsWith('hakata') ? 'hakata' : 'nogata'];
    const base = `${stationId.endsWith('hakata') ? 'HK' : 'NG'}${dirCode}${r.dep.replace(':', '')}`;
    const n = (idCount.get(base) || 0) + 1;
    idCount.set(base, n);
    const srcParts = [];
    const real = x.m.days.map((d) => ({ weekday: '平日', saturday: '土曜' }[d])).join('・');
    srcParts.push(`提供CSV（${real}）`);
    if (x.prov.includes('saturday')) srcParts.push('土曜は平日で暫定補完');
    if (x.prov.includes('sunday')) srcParts.push('日曜・祝日は土曜で暫定代用');
    const raw = {
      id: n === 1 ? base : `${base}-${n}`,
      trainNo: '',
      type: r.type,
      name: r.base ? { ja: r.base, en: enName(r.base) } : { ja: '', en: '' },
      number: r.number,
      dep: r.dep,
      dest: { ja: r.dest, en: enDest(r.dest) },
      platform: t.platform,
      line: r.line,
      coupled: r.coupled ? { name: { ja: r.coupled.name, en: enName(r.coupled.name) }, number: r.coupled.number, dest: { ja: r.coupled.dest, en: enDest(r.coupled.dest) } } : null,
      days: [...new Set(x.days)],
      provDays: x.prov,
      platformEst: t.estimated,
      source: srcParts.join('／').slice(0, 200),
      confirmedAt: x.m.weekdayDate || x.m.saturdayDate || null,
    };
    return storableEntry(normalizeEntry(raw));
  });
  // 5) 検証
  const problems = [];
  out.forEach((e, i) => {
    const v = validateEntry(normalizeEntry(e));
    v.errors.forEach((m) => problems.push(`${e.id}: ${m}`));
    if (!e.platform) problems.push(`${e.id}: 番線が空欄`);
  });
  const dup = findDuplicates(out.map((e) => normalizeEntry(e)));
  dup.errors.forEach((d) => problems.push(d.message));
  // 同じ曜日区分での完全重複（時刻・路線・種別・行先・愛称・号数）
  const seen = new Map();
  for (const e of out) for (const d of e.days) {
    const k = [d, e.line, e.dep, e.type, e.dest.ja, e.name.ja, e.number ?? ''].join('|');
    if (seen.has(k)) problems.push(`重複列車（${d}）: ${seen.get(k)} と ${e.id}`);
    else seen.set(k, e.id);
  }
  const count = (d) => out.filter((e) => e.days.includes(d)).length;
  const countReal = (d) => out.filter((e) => e.days.includes(d) && !e.provDays.includes(d)).length;
  const report = {
    station: stationJa,
    entries: out.length,
    byDay: Object.fromEntries(['weekday', 'saturday', 'sunday', 'holiday'].map((d) => [d, { 運行本数: count(d), うち提供データ: countReal(d), うち暫定: count(d) - countReal(d) }])),
    inputRows: Object.fromEntries(['weekday', 'saturday'].map((d) => [d, (rowsByDay[d] || []).length])),
    // 注意：次の 2 つは別の概念。曜日の統合（同じ列車が平日・土曜の両方にある）と、併結列車（1 本の発車標行に 2 列車を表示）
    sameTrainOnWeekdayAndSaturday: out.filter((e) => e.days.includes('weekday') && e.days.includes('saturday') && !e.provDays.includes('saturday')).length,
    coupledTrains: out.filter((e) => e.coupled).length,
    provisionalSaturdayFilledFromWeekday: filledSaturday,
    provisionalSundayHolidayFromSaturday: out.filter((e) => e.provDays.includes('sunday')).length,
    platformEstimatedEntries: out.filter((e) => e.platformEst).length,
    platformFromCsvEntries: out.filter((e) => !e.platformEst).length,
    platformConflictsUnresolved: conflicts,
    byLine: out.reduce((a, e) => ((a[e.line] = (a[e.line] || 0) + 1), a), {}),
    problems,
  };
  return { entries: out.sort((a, b) => a.dep.localeCompare(b.dep) || a.id.localeCompare(b.id)), report };
}

const meta = (stationId, report, confirmedAt, note) => ({
  stationId,
  edition: 'current',
  revisionDate: null,
  confirmedAt,
  fictional: false,
  sources: [{
    name: '提供CSV（JR九州の時刻表サイト等の観測データ。所有者提供）',
    url: '',
    terms: '非営利・JRのロゴ不使用の条件で口頭許諾あり（JR九州エージェンシー）。公開再配布の許諾範囲は未確認のため、公開リポジトリには収録しない。',
  }],
  notes: note,
});

mkdirSync(args.out, { recursive: true });
const hk = build({
  stationId: 'jrkyushu-hakata',
  stationJa: '博多',
  rowsByDay: { weekday: readCsv('hakata_weekday.csv'), saturday: readCsv('hakata_saturday.csv') },
  lineFn: hakataLine,
  satCutoff: false,
  platformMode: 'hakata',
});
const ng = build({
  stationId: 'jrkyushu-nogata',
  stationJa: '直方',
  rowsByDay: { weekday: readCsv('nogata_weekday.csv'), saturday: readCsv('nogata_saturday_partial.csv') },
  lineFn: (r) => nogataLine(r),
  satCutoff: true,
  platformMode: 'nogata',
});
for (const [name, b, id, dateNote] of [['hakata', hk, 'jrkyushu-hakata', '平日 2026-12-07・土曜 2026-12-12 の観測'], ['nogata', ng, 'jrkyushu-nogata', '平日 2026-12-07/12-03・土曜 2026-12-05（部分）の観測']]) {
  const note = `${dateNote}。暫定：日曜・祝日は土曜で代用${name === 'nogata' ? '、土曜の未取得時間帯は平日で補完' : ''}。番線は提供データの値を優先し、空欄は推定（platform_est=1）。時刻は観測日のダイヤであり、実際の運行とは異なる場合があります。`;
  const data = { format: 'stationcore-timetable', version: 1, meta: meta(id, b.report, '2026-12-07', note), entries: b.entries };
  writeFileSync(join(args.out, `${name}-timetable.json`), `${JSON.stringify(data)}\n`);
  writeFileSync(join(args.out, `${name}-timetable.csv`), `﻿${entriesToCsv(b.entries.map((e) => normalizeEntry(e)))}`);
}
writeFileSync(join(args.out, 'build-report.json'), `${JSON.stringify({ hakata: hk.report, nogata: ng.report }, null, 2)}\n`);
console.log(JSON.stringify({ hakata: hk.report, nogata: ng.report }, null, 2));
if (hk.report.problems.length || ng.report.problems.length) process.exitCode = 1;
