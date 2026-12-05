/**
 * 駅の登録簿（DOM非依存）
 *
 * STATION CORE は複数駅に対応する設計とし、駅ごとに次を切り替える。
 *   - 発車標の画面構成・デザイン仕様（profile.lcd）
 *   - 路線・方面・のりば（profile.lines）
 *   - 試験用ダイヤ（profile.sampleUrl）
 *   - 保存データ（ダイヤ・運行情報・表示設定・案内文）… stationStorageKey(id) で駅ごとに独立
 *
 * available: false の駅は「準備中」。駅名・事業者名のみを登録し、設備仕様（番線・路線・
 * 表示器の構成など）は確認できる資料が得られるまで定義しない（架空の仕様を作らない）。
 *
 * 年代（edition）：同じ駅の異なる年代・ダイヤ改正を station.editions に持ち、URL の ?edition=<id> で指定する。
 * 年代ごとにダイヤ・発車標・番線・音響仕様を独立して持ち、保存先も年代ごとに分ける。
 * 既定の年代（defaultEdition）の保存先は年代なしのキーと同じにして、既存データを移行なしで使えるようにする。
 *
 * 表示する駅は端末ごとに URL の ?station=<id> で指定する。指定がない場合は、この端末で
 * 最後に選択した駅（SELECTED_STATION_KEY）、それもなければ既定の駅を使う。
 * これにより、複数の端末が同時に別々の駅を表示する運用に拡張できる。
 */
import { HAKATA } from './jrkyushu-hakata.js';

export const DEFAULT_STATION_ID = HAKATA.id;

/** 端末で最後に選択した駅（ブラウザ単位の既定値） */
export const SELECTED_STATION_KEY = 'stationcore:selectedStation';

/** Phase 1〜Phase 2 途中までの保存先（博多駅のデータとして引き継ぐ。旧データは削除しない） */
export const LEGACY_STORAGE_KEY = 'stationcore:v1:state';

export const STATIONS = Object.freeze([
  HAKATA,
  Object.freeze({
    id: 'jrkyushu-nogata',
    name: { ja: '直方', en: 'Nogata' },
    operator: { ja: 'JR九州', en: 'JR Kyushu' },
    available: false,
  }),
  Object.freeze({
    id: 'heichiku-nogata',
    name: { ja: '直方', en: 'Nogata' },
    operator: { ja: '平成筑豊鉄道', en: 'Heisei Chikuho Railway' },
    available: false,
  }),
]);

export function findStation(id) {
  return STATIONS.find((s) => s.id === id) || null;
}

/** 表示用の駅名（例：「JR九州 博多駅」） */
export function stationLabel(station, lang = 'ja') {
  if (!station) return '';
  return lang === 'en'
    ? `${station.name.en} Station (${station.operator.en})`
    : `${station.operator.ja} ${station.name.ja}駅`;
}

/** 年代を探す（未指定なら既定の年代）。年代を持たない駅は null */
export function findEdition(station, editionId) {
  if (!station || !Array.isArray(station.editions)) return null;
  const id = editionId || station.defaultEdition;
  return station.editions.find((e) => e.id === id) || null;
}

/**
 * 駅・年代ごとの保存キー。
 * 既定の年代（または年代未指定）は `stationcore:v2:station:<駅ID>`、それ以外は `...:<駅ID>@<年代ID>`。
 */
export function stationStorageKey(id, editionId = null) {
  const st = findStation(id);
  const isDefault = !editionId || (st && editionId === st.defaultEdition);
  return isDefault ? `stationcore:v2:station:${id}` : `stationcore:v2:station:${id}@${editionId}`;
}

/**
 * 表示する駅を決める。
 * @returns {{ id: string, station: object|null, edition: object|null, editionId: string|null,
 *   source: 'url'|'saved'|'default', unavailable: boolean, unknown: boolean, unknownEdition: boolean }}
 *   unknown：URL で登録簿にない駅が指定された。unavailable：準備中の駅（または準備中の年代）が指定された。
 *   unknownEdition：駅にない年代が指定された。これらの場合、画面は駅の表示を行わず案内を出す。
 */
export function resolveStation(search, storage) {
  const r = resolveStationOnly(search, storage);
  const params = new URLSearchParams(search || '');
  const reqEdition = params.get('edition');
  const edition = r.station && r.station.available ? findEdition(r.station, reqEdition) : null;
  r.edition = edition;
  r.editionId = edition ? edition.id : reqEdition;
  r.unknownEdition = Boolean(r.station && r.station.available && !edition);
  if (edition && edition.available === false) r.unavailable = true;
  return r;
}

function resolveStationOnly(search, storage) {
  const params = new URLSearchParams(search || '');
  const fromUrl = params.get('station');
  if (fromUrl) {
    const st = findStation(fromUrl);
    return { id: fromUrl, station: st, source: 'url', unknown: !st, unavailable: !!st && !st.available };
  }
  let saved = null;
  try {
    saved = storage ? storage.getItem(SELECTED_STATION_KEY) : null;
  } catch {
    saved = null;
  }
  const st = saved && findStation(saved);
  if (st && st.available) return { id: st.id, station: st, source: 'saved', unknown: false, unavailable: false };
  const def = findStation(DEFAULT_STATION_ID);
  return { id: def.id, station: def, source: 'default', unknown: false, unavailable: false };
}

/** この端末で選択した駅を記録する（利用可能な駅のみ） */
export function saveSelectedStation(storage, id) {
  const st = findStation(id);
  if (!st || !st.available) return false;
  storage.setItem(SELECTED_STATION_KEY, id);
  return true;
}

/**
 * 旧保存先（stationcore:v1:state）のデータを博多駅の保存先へ複写する。
 * 博多駅の保存先にすでにデータがある場合は何もしない。旧データは削除しない。
 */
export function migrateLegacyStorage(storage) {
  try {
    const target = stationStorageKey(DEFAULT_STATION_ID);
    if (storage.getItem(target) !== null) return false;
    const legacy = storage.getItem(LEGACY_STORAGE_KEY);
    if (legacy === null) return false;
    storage.setItem(target, legacy);
    return true;
  } catch {
    return false;
  }
}

/** 同じ駅（・年代）を指定したまま別画面へ移るための URL を作る。既定の年代は付けない。 */
export function withStation(href, id, editionId = null) {
  if (!id) return href;
  const hashAt = href.indexOf('#');
  const hash = hashAt >= 0 ? href.slice(hashAt) : '';
  const base = hashAt >= 0 ? href.slice(0, hashAt) : href;
  const q = base.indexOf('?');
  const path = q >= 0 ? base.slice(0, q) : base;
  const params = new URLSearchParams(q >= 0 ? base.slice(q + 1) : '');
  params.set('station', id);
  const st = findStation(id);
  if (editionId && !(st && editionId === st.defaultEdition)) params.set('edition', editionId);
  else params.delete('edition');
  return `${path}?${params.toString()}${hash}`;
}
