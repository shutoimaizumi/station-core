/**
 * 国鉄博多駅 1974年（昭和49年）の暫定データ（DOM 非依存）
 *
 * 想定：山陽新幹線博多開業（1975年3月10日）の前年。在来線のみの博多駅。
 * 歴史考証は docs/08_国鉄博多駅1974年_歴史考証.md（出典・確認区分つき）。
 *
 * 区分：
 *   - 種別・愛称・運転区間・上下方向：docs/08 の「確認」項目（二次資料）に基づく。basis:'A'
 *   - 資料で確認できなかった列車：basis:'U'（暫定。史実として扱わない）。画面・文書で明示する。
 *   - 時刻：すべて架空（暫定）。実在のダイヤではない。
 *   - 番線：未確認（1974年の番線割当は資料なし）。PLATFORM_PROVISIONAL に暫定の割当を置き、後から差し替えられる。
 *   - 博多駅での停車：多くが資料に記載なし。時刻表で要確認。
 * 発車標は博多から発車する列車だけを示す。行先は必ず博多から離れた駅（上りに博多行きは存在しない）。
 * 一般則：鹿児島本線は門司港起点。起点から離れる方向が下り。
 */
import { normalizeTrain } from '../core/model.js';

export const HAKATA_1974 = Object.freeze({
  stationId: 'jrkyushu-hakata',
  editionId: 'jnr1974',
  year: 1974,
  label: '国鉄博多駅 1974年（暫定）',
  notice: '1974年・国鉄博多駅を想定した再現（暫定）。時刻は架空、番線は未確認の暫定割当、発車標の方式・外観は未確認。',
});

/** 区画（発車標の 1 区画）。dir：down 下り／up 上り／sas 篠栗線 */
export const SECTIONS_1974 = Object.freeze([
  { id: 'kdx', title: '鹿児島線 下り', note: '特急・急行', dir: 'down' },
  { id: 'kdl', title: '鹿児島線 下り', note: '普通・快速', dir: 'down' },
  { id: 'kux', title: '鹿児島線 上り', note: '特急・急行', dir: 'up' },
  { id: 'kul', title: '鹿児島線 上り', note: '普通・快速', dir: 'up' },
  { id: 'sas', title: '篠栗線', note: '桂川方面', dir: 'sas' },
]);

/** 種別 id（js/core/masters.js）と表示名 */
export const TYPE_LABEL = Object.freeze({
  night_exp: '寝台特急',
  ltd_exp: '特急',
  exp: '急行',
  special_rapid: '特別快速',
  rapid: '快速',
  local: '普通',
});

/** 運休の列車は行先の羽根を「運休」にする（暫定。当時の表示方法は未確認） */
export const CANCEL_LABEL = '運休';

/** 区画ごとの行先（博多から離れた駅のみ）。ここに無い行先へは変更できない（羽根にないため） */
export const DESTS_1974 = Object.freeze({
  kdx: ['西鹿児島', '熊本', '長崎', '佐世保', '大牟田', '久留米'],
  kdl: ['鳥栖', '二日市', '久留米', '大牟田', '荒尾', '熊本'],
  kux: ['東京', '大阪', '京都', '岡山', '門司港', '小倉', '宮崎'],
  kul: ['小倉', '門司港', '折尾', '黒崎', '戸畑', '赤間'],
  sas: ['篠栗', '桂川', '新飯塚', '直方', '飯塚'],
});

/** 暫定の番線割当（1974年の実際の番線は未確認）。区画 id → 番線の候補。差し替えは setPlatformTable で */
export const PLATFORM_PROVISIONAL = Object.freeze({
  kdx: ['3', '4', '5'],
  kdl: ['1', '2', '6'],
  kux: ['7', '8', '6'],
  kul: ['7', '8', '1'],
  sas: ['2', '1'],
});

/**
 * 列車（基本）。dep は架空。basis：A 資料で確認（種別・愛称・区間）／U 資料で確認できず暫定。
 * note：画面の考証メモ。博多停車は全般に未確認。
 */
const EXPRESS = {
  kdx: [
    ['06:10', 'night_exp', 'はやぶさ', '西鹿児島', 'A', '東京–西鹿児島（はやぶさ(列車)沿革）'],
    ['07:05', 'night_exp', 'みずほ', '熊本', 'A', '東京–熊本（1968年10月〜）'],
    ['07:48', 'night_exp', 'さくら', '長崎', 'A', '東京–長崎・佐世保'],
    ['08:20', 'night_exp', 'あかつき', '長崎', 'A', '京阪神–長崎・佐世保（1974年4月25日に7往復）'],
    ['09:12', 'ltd_exp', '有明', '西鹿児島', 'A', '門司港–西鹿児島（581・583系）'],
    ['10:05', 'ltd_exp', 'かもめ', '長崎', 'A', '京都・大阪–長崎（長崎本線）'],
    ['11:30', 'ltd_exp', 'つばめ', '西鹿児島', 'A', '岡山–西鹿児島（1973年10月〜）'],
    ['13:12', 'ltd_exp', '有明', '西鹿児島', 'A', '門司港–西鹿児島'],
    ['14:05', 'ltd_exp', 'かもめ', '長崎', 'A', '京都・大阪–長崎'],
    ['15:20', 'ltd_exp', '有明', '西鹿児島', 'A', '門司港–西鹿児島'],
    ['16:34', 'ltd_exp', 'つばめ', '西鹿児島', 'A', '岡山–西鹿児島'],
    ['18:15', 'exp', 'いなさ', '長崎', 'U', '種別・区間は資料で未確認（暫定）'],
    ['19:10', 'ltd_exp', '有明', '西鹿児島', 'A', '門司港–西鹿児島'],
    ['20:25', 'ltd_exp', 'かもめ', '長崎', 'A', '京都・大阪–長崎'],
    ['21:40', 'night_exp', 'あかつき', '長崎', 'A', '京阪神–長崎・佐世保'],
    ['22:30', 'night_exp', 'さくら', '長崎', 'A', '東京–長崎・佐世保'],
    ['23:20', 'night_exp', 'はやぶさ', '西鹿児島', 'A', '東京–西鹿児島'],
  ],
  kux: [
    ['05:30', 'night_exp', 'あかつき', '大阪', 'A', '京阪神–長崎・佐世保（表記は暫定）'],
    ['06:40', 'ltd_exp', 'つばめ', '岡山', 'A', '岡山–西鹿児島（上り）'],
    ['07:15', 'night_exp', 'はやぶさ', '東京', 'A', '東京–西鹿児島（上り）'],
    ['08:05', 'ltd_exp', 'かもめ', '京都', 'A', '京都・大阪–長崎（上り）'],
    ['08:50', 'ltd_exp', 'にちりん', '宮崎', 'A', '博多–宮崎（1974年4月25日〜。博多→小倉→日豊本線）'],
    ['09:35', 'ltd_exp', '有明', '門司港', 'A', '門司港–西鹿児島（上り）'],
    ['11:10', 'ltd_exp', 'つばめ', '岡山', 'A', '岡山–西鹿児島（上り）'],
    ['12:45', 'ltd_exp', 'にちりん', '宮崎', 'A', '博多–宮崎'],
    ['14:20', 'ltd_exp', '有明', '門司港', 'A', '門司港–西鹿児島（上り）'],
    ['16:05', 'ltd_exp', 'かもめ', '京都', 'A', '京都・大阪–長崎（上り）'],
    ['17:30', 'ltd_exp', 'つばめ', '岡山', 'A', '岡山–西鹿児島（上り）'],
    ['18:50', 'ltd_exp', 'にちりん', '宮崎', 'A', '博多–宮崎'],
    ['19:35', 'night_exp', 'みずほ', '東京', 'A', '東京–熊本（上り）'],
    ['20:20', 'night_exp', 'さくら', '東京', 'A', '東京–長崎・佐世保（上り）'],
    ['21:05', 'night_exp', 'あかつき', '大阪', 'A', '京阪神–長崎・佐世保（上り）'],
  ],
};

/** 普通・快速などは架空の時刻で規則的に生成する（種別・行先は資料の範囲。運転本数・区間は未確認） */
function genLocal(secId, start, end, step, pattern) {
  const out = [];
  let m = start;
  let i = 0;
  while (m <= end) {
    const [type, dest, basis] = pattern[i % pattern.length];
    out.push([`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, type, '', dest, basis, '時刻・区間は暫定（普通・快速の1974年の運転は資料で未確認）']);
    m += step + ((i * 7) % 5);
    i++;
  }
  return out;
}

const LOCAL = {
  kdl: genLocal('kdl', 5 * 60 + 8, 23 * 60 + 40, 14, [
    ['local', '二日市', 'U'], ['rapid', '鳥栖', 'A'], ['local', '久留米', 'U'], ['local', '二日市', 'U'], ['rapid', '鳥栖', 'A'], ['local', '大牟田', 'U'],
  ]),
  kul: genLocal('kul', 5 * 60 + 2, 23 * 60 + 50, 13, [
    ['local', '折尾', 'U'], ['rapid', '門司港', 'A'], ['special_rapid', '小倉', 'A'], ['local', '赤間', 'U'], ['rapid', '折尾', 'A'], ['local', '門司港', 'U'],
  ]),
  sas: genLocal('sas', 5 * 60 + 20, 23 * 60 + 10, 36, [
    ['local', '篠栗', 'U'], ['local', '桂川', 'U'], ['local', '新飯塚', 'U'], ['local', '直方', 'U'],
  ]),
};

/** 列車の一覧（基本。{ id, sec, hhmm, type, name, dest, plat, basis, note }）。番線は platformTable に従う */
export function baseTrains1974(platformTable = PLATFORM_PROVISIONAL) {
  const out = [];
  const add = (sec, rows) => {
    rows.forEach((r, i) => {
      const cand = platformTable[sec] || ['1'];
      out.push({
        id: `h74-${sec}-${String(i + 1).padStart(2, '0')}`,
        sec,
        hhmm: r[0],
        type: r[1],
        name: r[2],
        dest: r[3],
        plat: cand[i % cand.length],
        basis: r[4],
        note: r[5],
      });
    });
  };
  add('kdx', EXPRESS.kdx);
  add('kux', EXPRESS.kux);
  add('kdl', LOCAL.kdl);
  add('kul', LOCAL.kul);
  add('sas', LOCAL.sas);
  return out;
}

const LINE_OF = { down: 'kagoshima_down', up: 'kagoshima_up', sas: 'fukuhoku' };

/** 保存用の列車（js/core/model.js の normalizeTrain 済み）。試験用ダイヤ（state.trains）に入れる */
export function trains1974(platformTable = PLATFORM_PROVISIONAL) {
  return baseTrains1974(platformTable).map((b) => {
    const sec = SECTIONS_1974.find((s) => s.id === b.sec);
    return normalizeTrain({
      id: b.id,
      type: b.type,
      name: { ja: b.name, en: '' },
      dep: b.hhmm,
      dest: { ja: b.dest, en: '' },
      platform: b.plat,
      line: LINE_OF[sec.dir],
      remark: { ja: b.basis === 'U' ? '暫定' : '', en: '' },
    });
  });
}

/** 列車 id から区画 id */
export function sectionOf(train) {
  const m = /^h74-([a-z]+)-/.exec(String(train && train.id).replace(/@.*$/, ''));
  return m ? m[1] : null;
}

/** 区画 id から基本情報（考証メモ・確認区分）を引く */
export function infoOf(train, platformTable) {
  const base = String(train.id).replace(/@.*$/, '');
  return baseTrains1974(platformTable).find((b) => b.id === base) || null;
}

/** 区画ごとの羽根の登録（種別×愛称、行先）。区画の列車と行先候補から求める */
export function flapSectionDefs(sectionIds = SECTIONS_1974.map((s) => s.id)) {
  const base = baseTrains1974();
  return sectionIds.map((id) => {
    const sec = SECTIONS_1974.find((s) => s.id === id);
    const list = base.filter((b) => b.sec === id);
    const seen = new Set();
    const entries = [];
    for (const b of list) {
      const k = `${b.type}|${b.name}`;
      if (seen.has(k)) continue;
      seen.add(k);
      entries.push({ type: TYPE_LABEL[b.type], name: b.name });
    }
    // 運休・番線変更などの操作で現れうる種別（愛称なし）も羽根に登録する
    return { id: sec.id, title: sec.title, note: sec.note, entries, dests: [...DESTS_1974[id], CANCEL_LABEL] };
  });
}
