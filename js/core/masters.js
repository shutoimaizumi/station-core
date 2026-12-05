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

export function findType(id) {
  return TRAIN_TYPES.find((t) => t.id === id) || null;
}

/** 行先マスタ（博多駅在来線から想定される主な行先、暫定）。 */
export const DESTINATIONS = Object.freeze([
  { ja: '門司港', en: 'Mojiko' },
  { ja: '小倉', en: 'Kokura' },
  { ja: '折尾', en: 'Orio' },
  { ja: '赤間', en: 'Akama' },
  { ja: '福間', en: 'Fukuma' },
  { ja: '香椎', en: 'Kashii' },
  { ja: '直方', en: 'Nogata' },
  { ja: '新飯塚', en: 'Shin-Iizuka' },
  { ja: '桂川', en: 'Keisen' },
  { ja: '篠栗', en: 'Sasaguri' },
  { ja: '吉塚', en: 'Yoshizuka' },
  { ja: '南福岡', en: 'Minami-Fukuoka' },
  { ja: '二日市', en: 'Futsukaichi' },
  { ja: '原田', en: 'Haruda' },
  { ja: '鳥栖', en: 'Tosu' },
  { ja: '久留米', en: 'Kurume' },
  { ja: '荒木', en: 'Araki' },
  { ja: '大牟田', en: 'Omuta' },
  { ja: '荒尾', en: 'Arao' },
  { ja: '銀水', en: 'Gimmizu' },
  { ja: '肥前大浦', en: 'Hizen-Oura' },
  { ja: '佐賀', en: 'Saga' },
  { ja: '江北', en: 'Kohoku' },
  { ja: '武雄温泉', en: 'Takeo-Onsen' },
  { ja: '佐世保', en: 'Sasebo' },
  { ja: 'ハウステンボス', en: 'Huis Ten Bosch' },
  { ja: '大分', en: 'Oita' },
  { ja: '別府', en: 'Beppu' },
  { ja: '由布院', en: 'Yufuin' },
  { ja: '中津', en: 'Nakatsu' },
  { ja: '行橋', en: 'Yukuhashi' },
  { ja: '博多', en: 'Hakata' },
]);

export function findDestination(ja) {
  return DESTINATIONS.find((d) => d.ja === ja) || null;
}

/** 列車愛称マスタ（暫定）。defaultType は愛称選択時に自動設定する種別。 */
export const TRAIN_NAMES = Object.freeze([
  { ja: 'ソニック', en: 'Sonic', defaultType: 'ltd_exp' },
  { ja: 'きらめき', en: 'Kirameki', defaultType: 'ltd_exp' },
  { ja: 'リレーかもめ', en: 'Relay Kamome', defaultType: 'ltd_exp' },
  { ja: 'みどり', en: 'Midori', defaultType: 'ltd_exp' },
  { ja: 'ハウステンボス', en: 'Huis Ten Bosch', defaultType: 'ltd_exp' },
  { ja: 'かいおう', en: 'Kaiou', defaultType: 'ltd_exp' },
  { ja: 'ゆふ', en: 'Yufu', defaultType: 'ltd_exp' },
  { ja: 'ゆふいんの森', en: 'Yufuin no Mori', defaultType: 'ltd_exp' },
]);

export function findTrainName(ja) {
  return TRAIN_NAMES.find((n) => n.ja === ja) || null;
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
