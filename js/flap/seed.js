/**
 * 1974年国鉄博多駅の暫定ダイヤ（架空）を、駅×年代の保存先へ登録する — DOM 非依存
 * 発車標（flap-board.html）と操作卓（console.html?edition=jnr1974）の両方から使う。
 */
import { migrateAudioConfig } from '../audio/config.js';
import { stationStorageKey } from '../stations/registry.js';
import { rolloverOps } from '../core/timetable.js';
import { HAKATA_1974, trains1974, sectionOf } from './hakata1974.js';

/** 暫定ダイヤが未登録のときだけ登録する。登録したら true。既存の列車・操作は変更しない */
export function seedHakata1974(store, storage, nowMs = Date.now()) {
  if (store.state.trains.some((t) => sectionOf(t))) return false;
  let audio = null;
  try {
    const raw = JSON.parse(storage.getItem(stationStorageKey(HAKATA_1974.stationId)) || 'null');
    if (raw && raw.audio) audio = migrateAudioConfig(raw.audio); // 現代の博多駅で設定した音響（登録音源の割り当て・簡易ランダム）を引き継ぐ
  } catch {
    audio = null;
  }
  store.update((s) => {
    s.trains = trains1974();
    s.dataMode = 'sample';
    s.settings.stationName = { ja: '博多', en: 'Hakata' };
    s.settings.langMode = 'ja';
    if (audio) s.audio = audio;
    rolloverOps(s, nowMs);
  });
  return true;
}

/** 暫定ダイヤへ置き換える（操作卓の「サンプルダイヤ」）。列車だけを置き換える */
export function resetHakata1974Trains(store, nowMs = Date.now()) {
  store.update((s) => {
    s.trains = trains1974();
    s.dataMode = 'sample';
    rolloverOps(s, nowMs);
  });
}
