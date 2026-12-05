/**
 * 駅データのバックアップ・復元（DOM非依存）
 *
 * 駅・年代ごとの保存データ（試験用ダイヤ・実ダイヤ・係員操作・暦・運行情報・案内文・設定・音声設定）を
 * 1つの JSON にまとめて書き出し、別の端末・ブラウザへ移したり、元に戻したりする。
 * 復元前に内容を確認できるよう、解析結果（概要・警告）を返す。
 */
import { migrateState } from './store.js';
import { SCHEMA_VERSION } from './model.js';

export const BACKUP_FORMAT = 'stationcore-backup';

/** バックアップ用の JSON オブジェクト */
export function makeBackup(state, { stationId, edition, exportedAt = new Date().toISOString() } = {}) {
  // 時計（模擬時刻）と保存番号は端末ごとの運用状態のため含めない
  const { clock, revision, updatedAt, ...rest } = state;
  return {
    format: BACKUP_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    stationId: stationId || '',
    edition: edition || '',
    exportedAt,
    note: 'STATION CORE（非公式の趣味用シミュレーター）の駅データです。利用許諾が確認できない時刻表データを含む場合は、公開・再配布しないでください。',
    state: rest,
  };
}

export function backupText(state, opts) {
  return JSON.stringify(makeBackup(state, opts), null, 2);
}

/** バックアップの概要（確認画面用） */
export function backupSummary(state) {
  const tt = state.timetable || { entries: [], meta: {} };
  return {
    dataMode: state.dataMode,
    sampleTrains: (state.trains || []).length,
    timetableEntries: (tt.entries || []).length,
    revisionDate: tt.meta ? tt.meta.revisionDate : null,
    confirmedAt: tt.meta ? tt.meta.confirmedAt : null,
    overrides: Object.keys(state.overrides || {}).length,
    calendarOverrides: Object.keys((state.calendar && state.calendar.dayTypeOverrides) || {}).length,
    stationName: state.settings ? state.settings.stationName.ja : '',
  };
}

/**
 * バックアップを解析する。復元先の駅・年代と異なる場合は警告する（復元は可能）。
 * @returns {{ ok:boolean, state:object|null, errors:string[], warnings:string[], summary:object|null, source:{stationId,edition,exportedAt,schemaVersion}|null }}
 */
export function parseBackup(text, { stationId, edition } = {}) {
  const errors = [];
  const warnings = [];
  let data;
  try {
    data = JSON.parse(String(text || ''));
  } catch (e) {
    return { ok: false, state: null, errors: [`JSON の形式が正しくありません（${e.message}）`], warnings, summary: null, source: null };
  }
  if (!data || typeof data !== 'object' || data.format !== BACKUP_FORMAT) {
    return { ok: false, state: null, errors: ['STATION CORE の駅データ（バックアップ）ではありません'], warnings, summary: null, source: null };
  }
  if (!data.state || typeof data.state !== 'object') errors.push('駅データ（state）がありません');
  if (Number(data.schemaVersion) > SCHEMA_VERSION) errors.push(`新しい版（schemaVersion ${data.schemaVersion}）のデータのため復元できません`);
  if (errors.length) return { ok: false, state: null, errors, warnings, summary: null, source: null };
  const source = { stationId: data.stationId || '', edition: data.edition || '', exportedAt: data.exportedAt || '', schemaVersion: data.schemaVersion };
  if (stationId && source.stationId && source.stationId !== stationId) warnings.push(`別の駅（${source.stationId}）のデータです`);
  if (edition && source.edition && source.edition !== edition) warnings.push(`別の年代（${source.edition}）のデータです`);
  const state = migrateState(data.state);
  return { ok: true, state, errors, warnings, summary: backupSummary(state), source };
}
