/**
 * 音声設定（DOM非依存）
 *
 * 常設インテリアとしての利用を考慮し、音声はすべて初期設定で OFF。
 * 発車標の表示更新は音声設定を一切参照しない（消音中もダイヤに基づく表示更新を継続する）。
 * 音声の再生処理は未実装（駅放送などは Phase 2 手順7以降で、承認後に実装する）。ここでは設定の構造のみを定める。
 *
 * 構造
 *   master            … 全体の消音スイッチ（false で全音声停止）
 *   announce.mode     … 列車放送の対象：all 全列車／limited 優等列車のみ／manual 手動放送のみ／off 完全消音
 *   channels.<id>     … 音源の種類ごとの個別設定（enabled・volume 0〜100）
 *     announcement    … 駅放送
 *     melody          … 発車メロディー
 *     flapSound       … 機械式発車標（反転フラップ式など）の動作音
 *
 * 実際の事業者の放送音源・チャイムは同梱しない（自作または利用許諾のある音源のみを使う）。
 */
export const ANNOUNCE_MODES = Object.freeze([
  Object.freeze({ id: 'all', ja: '全列車放送', en: 'All trains' }),
  Object.freeze({ id: 'limited', ja: '優等列車のみ放送', en: 'Limited express / rapid only' }),
  Object.freeze({ id: 'manual', ja: '手動放送のみ', en: 'Manual only' }),
  Object.freeze({ id: 'off', ja: '完全消音', en: 'Muted' }),
]);

export const AUDIO_CHANNELS = Object.freeze([
  Object.freeze({ id: 'announcement', ja: '駅放送', en: 'Announcements' }),
  Object.freeze({ id: 'melody', ja: '発車メロディー', en: 'Departure melody' }),
  Object.freeze({ id: 'flapSound', ja: '機械式発車標の動作音', en: 'Flap board sound' }),
]);

export function defaultAudioConfig() {
  const channels = {};
  for (const c of AUDIO_CHANNELS) channels[c.id] = { enabled: false, volume: 70 };
  return { master: false, announce: { mode: 'off' }, channels };
}

export function migrateAudioConfig(raw) {
  const def = defaultAudioConfig();
  if (!raw || typeof raw !== 'object') return def;
  def.master = raw.master === true;
  const mode = raw.announce && raw.announce.mode;
  if (ANNOUNCE_MODES.some((m) => m.id === mode)) def.announce.mode = mode;
  for (const c of AUDIO_CHANNELS) {
    const r = raw.channels && raw.channels[c.id];
    if (!r || typeof r !== 'object') continue;
    def.channels[c.id].enabled = r.enabled === true;
    const v = Number(r.volume);
    if (Number.isFinite(v)) def.channels[c.id].volume = Math.max(0, Math.min(100, Math.round(v)));
  }
  return def;
}

/** その音源を鳴らしてよいか（全体スイッチと個別設定の両方が ON のときのみ） */
export function channelEnabled(audio, channelId) {
  return Boolean(audio && audio.master && audio.channels?.[channelId]?.enabled);
}

/**
 * 「優等列車のみ放送」の対象種別（暫定：特急・臨時。快速を含めるかは未決定のため、ここだけを変更すればよい）
 */
export const LIMITED_TYPES = Object.freeze(['ltd_exp', 'special']);

/** 列車の自動放送の対象か（将来の放送機能の入口） */
export function shouldAnnounceTrain(audio, train) {
  if (!channelEnabled(audio, 'announcement')) return false;
  const mode = audio.announce.mode;
  if (mode === 'all') return true;
  if (mode === 'limited') return Boolean(train && LIMITED_TYPES.includes(train.type));
  return false; // manual / off は自動放送しない
}
