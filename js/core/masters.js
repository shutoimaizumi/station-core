/**
 * マスタデータ（列車種別・行先・列車愛称）
 *
 * 注意：種別ごとの表示色、英語表記、略記は実物の仕様を確認したものではなく、
 * 本シミュレーターの暫定設定である。
 */

/** LED表示色。3色LED（赤・緑・橙＝赤緑同時点灯）を想定。 */
export const LED_COLORS = Object.freeze({ OFF: 0, RED: 1, GREEN: 2, ORANGE: 3 });

/** 列車種別（暫定）。order は種別選択時の並び順。 */
export const TRAIN_TYPES = Object.freeze([
  { id: 'local', ja: '普通', en: 'Local', color: LED_COLORS.GREEN, order: 1 },
  { id: 'section_rapid', ja: '区間快速', en: 'Sec.Rapid', color: LED_COLORS.ORANGE, order: 2 },
  { id: 'rapid', ja: '快速', en: 'Rapid', color: LED_COLORS.ORANGE, order: 3 },
  { id: 'ltd_exp', ja: '特急', en: 'Ltd.Exp', color: LED_COLORS.RED, order: 4 },
  { id: 'special', ja: '臨時', en: 'Special', color: LED_COLORS.RED, order: 5 },
]);

/**
 * 年代別の追加種別（現代の種別選択には含めない。findType だけが参照する）。
 * 1974年（国鉄博多駅）の再現で使う。表示色は暫定。
 */
export const EXTRA_TYPES = Object.freeze([
  { id: 'night_exp', ja: '寝台特急', en: 'Night Ltd.Exp', color: LED_COLORS.RED, order: 6 },
  { id: 'exp', ja: '急行', en: 'Express', color: LED_COLORS.RED, order: 7 },
  { id: 'special_rapid', ja: '特別快速', en: 'Special Rapid', color: LED_COLORS.ORANGE, order: 8 },
]);

export function findType(id) {
  return TRAIN_TYPES.find((t) => t.id === id) || EXTRA_TYPES.find((t) => t.id === id) || null;
}

/**
 * 路線区分（LCD発車標の表示対象）。
 * 博多駅から見た方面区分。試験用ダイヤで行先から推定できない列車は 'other'。
 * 見出しの方面表記は暫定。
 */
export const LINES = Object.freeze([
  // 見出し・方面表記：下り・長崎本線は実物写真（博多駅 在来線LCD発車標）に準拠。上りは暫定。
  { id: 'kagoshima_up', ja: '鹿児島本線上り', en: 'Kagoshima Line', dirJa: '小倉・門司港／中津・大分方面', dirEn: 'for Kokura, Mojiko / Nakatsu, Oita', short: '鹿児島上り', provisional: true },
  { id: 'kagoshima_down', ja: '鹿児島本線下り', en: 'Kagoshima Line', dirJa: '久留米・大牟田／日田・由布院方面', dirEn: 'for Kurume, Omuta / Hita, Yufuin', short: '鹿児島下り' },
  { id: 'nagasaki', ja: '長崎本線', en: 'Nagasaki Line', dirJa: '佐賀・長崎／佐世保方面', dirEn: 'for Saga, Nagasaki / Sasebo', short: '長崎' },
  // Phase 2B 追加。博多駅の発車標での見出し・方面表記・表示画面は未確認（暫定）
  { id: 'kyudai', ja: '久大本線', en: 'Kyudai Line', dirJa: '久留米・日田・由布院方面', dirEn: 'for Kurume, Hita, Yufuin', short: '久大', provisional: true },
  { id: 'fukuhoku', ja: '福北ゆたか線', en: 'Fukuhoku Yutaka Line', dirJa: '吉塚・新飯塚・直方方面', dirEn: 'for Yoshizuka, Shin-Iizuka, Nogata', short: '福北', provisional: true },
  // 直方駅（JR九州）。発車標での見出し・方面表記は未確認（暫定）。福北ゆたか線（筑豊本線）の方面別
  { id: 'nogata_hakata', ja: '福北ゆたか線', en: 'Fukuhoku Yutaka Line', dirJa: '新飯塚・桂川・博多方面', dirEn: 'for Shin-Iizuka, Keisen, Hakata', short: '博多方面', provisional: true },
  { id: 'nogata_orio', ja: '福北ゆたか線', en: 'Fukuhoku Yutaka Line', dirJa: '折尾・黒崎・小倉・門司港方面', dirEn: 'for Orio, Kurosaki, Kokura, Mojiko', short: '折尾方面', provisional: true },
  { id: 'other', ja: '対象外', en: 'Other', dirJa: '', dirEn: '', short: '対象外' },
])

/** LCD発車標の見出しを持つ路線（Phase 2 の画面構成） */
export const LCD_LINE_IDS = Object.freeze(['kagoshima_up', 'kagoshima_down', 'nagasaki']);

/**
 * 管理対象の路線（運行情報・実ダイヤの路線区分）。
 * 実ダイヤでは路線を行先から推定せず、データで明示する。
 */
export const TARGET_LINE_IDS = Object.freeze(['kagoshima_up', 'kagoshima_down', 'nagasaki', 'kyudai', 'fukuhoku']);

/** 直方駅（JR九州）の路線区分（方面別） */
export const NOGATA_LINE_IDS = Object.freeze(['nogata_hakata', 'nogata_orio']);

/** 登録できる路線区分すべて（時刻表データの検証用） */
export const ALL_LINE_IDS = Object.freeze([...TARGET_LINE_IDS, ...NOGATA_LINE_IDS]);

/**
 * いま開いている駅で管理する路線（運行情報・路線別の表示・絞り込み）。駅ごとに openStation が設定する（既定は博多駅）。
 * 駅の保存データを読み込む前に設定すること。
 */
let activeLineIds = TARGET_LINE_IDS;
export function setActiveLineIds(ids) {
  activeLineIds = Object.freeze([...(ids && ids.length ? ids : TARGET_LINE_IDS)]);
}
export function lineIdsInUse() {
  return activeLineIds;
}

export function findLine(id) {
  return LINES.find((l) => l.id === id) || null;
}

/** 運行状況（路線ごと） */
export const LINE_STATUS = Object.freeze([
  { id: 'normal', ja: '平常運転', en: 'Normal service' },
  { id: 'delay', ja: '遅れ', en: 'Delays' },
  { id: 'suspended', ja: '運転見合わせ', en: 'Service suspended' },
  { id: 'resumed', ja: '運転再開', en: 'Service resumed' },
]);

export function findLineStatus(id) {
  return LINE_STATUS.find((s) => s.id === id) || LINE_STATUS[0];
}

/** 行先マスタ（博多駅在来線から想定される主な行先、暫定）。line は行先からの路線推定に使う（愛称による推定を優先）。 */
export const DESTINATIONS = Object.freeze([
  { ja: '門司港', en: 'Mojiko', line: 'kagoshima_up' },
  { ja: '小倉', en: 'Kokura', line: 'kagoshima_up' },
  { ja: '折尾', en: 'Orio', line: 'kagoshima_up' },
  { ja: '赤間', en: 'Akama', line: 'kagoshima_up' },
  { ja: '福間', en: 'Fukuma', line: 'kagoshima_up' },
  { ja: '香椎', en: 'Kashii', line: 'kagoshima_up' },
  { ja: '直方', en: 'Nogata', line: 'other' },
  { ja: '新飯塚', en: 'Shin-Iizuka', line: 'other' },
  { ja: '桂川', en: 'Keisen', line: 'other' },
  { ja: '篠栗', en: 'Sasaguri', line: 'other' },
  { ja: '吉塚', en: 'Yoshizuka', line: 'other' },
  { ja: '南福岡', en: 'Minami-Fukuoka', line: 'kagoshima_down' },
  { ja: '二日市', en: 'Futsukaichi', line: 'kagoshima_down' },
  { ja: '原田', en: 'Haruda', line: 'kagoshima_down' },
  { ja: '鳥栖', en: 'Tosu', line: 'kagoshima_down' },
  { ja: '羽犬塚', en: 'Hainuzuka', line: 'kagoshima_down' },
  { ja: '久留米', en: 'Kurume', line: 'kagoshima_down' },
  { ja: '荒木', en: 'Araki', line: 'kagoshima_down' },
  { ja: '大牟田', en: 'Omuta', line: 'kagoshima_down' },
  { ja: '荒尾', en: 'Arao', line: 'kagoshima_down' },
  { ja: '銀水', en: 'Gimmizu', line: 'kagoshima_down' },
  { ja: '肥前大浦', en: 'Hizen-Oura', line: 'nagasaki' },
  { ja: '佐賀', en: 'Saga', line: 'nagasaki' },
  { ja: '江北', en: 'Kohoku', line: 'nagasaki' },
  { ja: '武雄温泉', en: 'Takeo-Onsen', line: 'nagasaki' },
  { ja: '佐世保', en: 'Sasebo', line: 'nagasaki' },
  { ja: 'ハウステンボス', en: 'Huis Ten Bosch', line: 'nagasaki' },
  { ja: '長崎', en: 'Nagasaki', line: 'nagasaki' },
  { ja: '大分', en: 'Oita' },
  { ja: '別府', en: 'Beppu' },
  { ja: '由布院', en: 'Yufuin', line: 'kagoshima_down' },
  { ja: '日田', en: 'Hita', line: 'kagoshima_down' },
  { ja: '中津', en: 'Nakatsu', line: 'kagoshima_up' },
  { ja: '行橋', en: 'Yukuhashi', line: 'kagoshima_up' },
  { ja: '博多', en: 'Hakata' },
]);

export function findDestination(ja) {
  return DESTINATIONS.find((d) => d.ja === ja) || null;
}

/** 列車愛称マスタ（暫定）。defaultType は愛称選択時に自動設定する種別。 */
export const TRAIN_NAMES = Object.freeze([
  { ja: 'ソニック', en: 'Sonic', defaultType: 'ltd_exp', line: 'kagoshima_up' },
  { ja: 'きらめき', en: 'Kirameki', defaultType: 'ltd_exp', line: 'kagoshima_up' },
  { ja: 'リレーかもめ', en: 'Relay Kamome', defaultType: 'ltd_exp', line: 'nagasaki' },
  { ja: 'みどり', en: 'Midori', defaultType: 'ltd_exp', line: 'nagasaki' },
  { ja: 'ハウステンボス', en: 'Huis Ten Bosch', defaultType: 'ltd_exp', line: 'nagasaki' },
  { ja: 'かいおう', en: 'Kaiou', defaultType: 'ltd_exp', line: 'other' },
  { ja: 'ゆふ', en: 'Yufu', defaultType: 'ltd_exp', line: 'kagoshima_down' },
  { ja: 'ゆふいんの森', en: 'Yufuin no Mori', defaultType: 'ltd_exp', line: 'kagoshima_down' },
]);

export function findTrainName(ja) {
  return TRAIN_NAMES.find((n) => n.ja === ja) || null;
}

/**
 * 路線区分の推定（愛称 → 行先 の順）。推定できない場合は 'other'。
 * 大分・別府行きはソニック（上り）とゆふ（下り）の双方があり得るため行先だけでは決めない。
 */
export function inferLine(train) {
  const n = train && train.name && train.name.ja ? findTrainName(train.name.ja) : null;
  if (n && n.line) return n.line;
  const d = train && train.dest && train.dest.ja ? findDestination(train.dest.ja) : null;
  if (d && d.line) return d.line;
  return 'other';
}

/** 在来線のりば（暫定：1〜8番）。実際の番線と方面の対応は確認していない。 */
export const PLATFORMS = Object.freeze(['1', '2', '3', '4', '5', '6', '7', '8']);

/** 列車状態 */
export const TRAIN_STATUS = Object.freeze([
  { id: 'none', ja: '通常', en: '' },
  { id: 'approach', ja: '接近', en: 'Approaching' },
  { id: 'arriving', ja: '入線', en: 'Arriving' },
  { id: 'stopped', ja: '停車', en: 'Now Boarding' },
  { id: 'departed', ja: '発車', en: 'Departed' },
]);

export function findStatus(id) {
  return TRAIN_STATUS.find((s) => s.id === id) || TRAIN_STATUS[0];
}
