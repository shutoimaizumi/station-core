/**
 * 音声設定（DOM非依存）
 *
 * 常設インテリアとしての利用を考慮し、音声はすべて初期設定で OFF。
 * 発車標の表示更新は音声設定を一切参照しない（消音中もダイヤに基づく表示更新を継続する）。
 * 実在事業者の放送音源・チャイム・発車メロディーは同梱しない（自作の合成音、または利用者が登録した音源のみを使う）。
 *
 * 構造（schemaVersion 4、詳細は docs/03_データ構造定義書.md・docs/04_音響機能設計方針.md）
 *   master              … 全体の消音スイッチ（false で全音声停止）
 *   output              … 音を鳴らす画面：'board' 発車標（初期値）／'console' 操作卓
 *   channels.<id>       … 区分ごとの ON/OFF と音量（0〜100）
 *     announcement      … 自動放送（音声合成）と前置チャイム
 *     melody            … 発車メロディー・発車ベル
 *     flapSound         … 反転フラップ式発車標の動作音
 *   announce            … 自動放送：対象（mode・filter）、種類ごとの ON/OFF（kinds）、タイミング（秒）、文面
 *   departure           … 発車音響：'bell' 発車ベル／'melody' 発車メロディー（ワンコーラス）／'off'
 *   rules               … 音源の割り当て（番線・列車種別ごと）。駅・年代は保存先（駅・年代ごと）で分かれる
 *   night               … 夜間消音（日本時間の時刻帯）
 */
import { TRAIN_TYPES, TARGET_LINE_IDS } from '../core/masters.js';
import { parseHHMM } from '../core/time.js';
import { normalizeReadings } from './reading.js';
import { defaultRandomConfig, normalizeRandom } from './random.js';

/**
 * 放送対象。'custom' は filter（種別・路線・番線・列車番号）で指定する。
 * manual：自動放送はせず、操作卓からの手動放送だけを行う。
 */
export const ANNOUNCE_MODES = Object.freeze([
  Object.freeze({ id: 'all', ja: '全列車放送', en: 'All trains' }),
  Object.freeze({ id: 'limited', ja: '優等列車のみ放送', en: 'Limited express / special only' }),
  Object.freeze({ id: 'custom', ja: '指定した列車のみ放送', en: 'Selected trains' }),
  Object.freeze({ id: 'manual', ja: '手動放送のみ', en: 'Manual only' }),
  Object.freeze({ id: 'off', ja: '完全消音', en: 'Muted' }),
]);

export const AUDIO_CHANNELS = Object.freeze([
  Object.freeze({ id: 'announcement', ja: '自動放送', en: 'Announcements' }),
  Object.freeze({ id: 'melody', ja: '発車メロディー・発車ベル', en: 'Departure melody / bell' }),
  Object.freeze({ id: 'flapSound', ja: '反転フラップ式発車標の動作音', en: 'Flap board sound' }),
]);

/** 放送の種類（kind）。priority は小さいほど優先（暫定）。maxWaitSec を過ぎても鳴らせなければ省略する。 */
export const ANNOUNCE_KINDS = Object.freeze([
  Object.freeze({ id: 'cancel', ja: '運休', priority: 1, maxWaitSec: 120 }),
  Object.freeze({ id: 'platform', ja: '番線変更', priority: 1, maxWaitSec: 120 }),
  Object.freeze({ id: 'approach', ja: '接近放送', priority: 2, maxWaitSec: 30 }),
  Object.freeze({ id: 'delay', ja: '遅延', priority: 4, maxWaitSec: 60 }),
  Object.freeze({ id: 'guidance', ja: '発車案内放送', priority: 5, maxWaitSec: 60 }),
]);

export function findAnnounceKind(id) {
  return ANNOUNCE_KINDS.find((k) => k.id === id) || null;
}

/** 発車音響の方式 */
export const DEPARTURE_MODES = Object.freeze([
  Object.freeze({ id: 'off', ja: '鳴らさない' }),
  Object.freeze({ id: 'bell', ja: '発車ベル' }),
  Object.freeze({ id: 'melody', ja: '発車メロディー（ワンコーラス）' }),
]);

/** 音源の用途（割り当ての kind） */
export const SOUND_KINDS = Object.freeze([
  Object.freeze({ id: 'melody', ja: '発車メロディー' }),
  Object.freeze({ id: 'bell', ja: '発車ベル' }),
  Object.freeze({ id: 'chime', ja: '放送前チャイム' }),
  Object.freeze({ id: 'flap', ja: 'フラップ動作音' }),
]);

/** 本プロジェクトで作成した合成音（js/audio/synth.js で生成。録音・既存音源ではない） */
export const BUILTIN_SOUNDS = Object.freeze([
  Object.freeze({ id: 'builtin:bell', kind: 'bell', ja: '標準の電子ベル（自作の合成音）' }),
  Object.freeze({ id: 'builtin:melody', kind: 'melody', ja: '標準の簡易メロディー（自作の合成音）' }),
  Object.freeze({ id: 'builtin:chime', kind: 'chime', ja: '標準のチャイム（自作の合成音）' }),
  Object.freeze({ id: 'builtin:flap', kind: 'flap', ja: '標準のフラップ動作音（自作の合成音）' }),
]);

export function builtinFor(kind) {
  return BUILTIN_SOUNDS.find((s) => s.kind === kind) || null;
}

/** 放送文のひな形。{platform} {train} {dest} {time} {delay} {origPlatform} を置き換える。自作の一般的な文面（実在の放送の再現ではない） */
export const DEFAULT_TEMPLATES = Object.freeze({
  approach: 'まもなく、{platform}番のりばに、{train}、{dest}行きがまいります。黄色い線の内側でお待ちください。',
  guidance: '{time}発、{train}、{dest}行きは、{platform}番のりばから発車します。',
  delay: '{time}発、{train}、{dest}行きは、およそ{delay}分遅れて運転しています。',
  cancel: '{time}発、{train}、{dest}行きは、運休となりました。',
  platform: '{time}発、{train}、{dest}行きは、{origPlatform}番のりばから、{platform}番のりばに変更となりました。',
});

/** 「優等列車のみ放送」の対象種別（暫定：特急・臨時） */
export const LIMITED_TYPES = Object.freeze(['ltd_exp', 'special']);

/** タイミング（秒）の範囲 */
export const TIMING_LIMITS = Object.freeze({
  approachSec: [0, 1800],
  guidanceSec: [0, 3600],
  noticeLeadSec: [0, 7200],
  startOffsetSec: [-600, 120],
  bellDurationSec: [1, 120],
  delayMin: [1, 120],
});

export function defaultAudioConfig() {
  const channels = {};
  for (const c of AUDIO_CHANNELS) channels[c.id] = { enabled: false, volume: 70 };
  const kinds = {};
  for (const k of ANNOUNCE_KINDS) kinds[k.id] = true;
  const templates = {};
  for (const k of ANNOUNCE_KINDS) templates[k.id] = '';
  return {
    master: false,
    output: 'board',
    channels,
    announce: {
      mode: 'off',
      kinds,
      /** 放送前チャイムを鳴らす */
      chime: true,
      /** 'custom' の対象。空の配列は「指定なし（すべて）」 */
      filter: { types: [], lines: [], platforms: [], trainNos: [] },
      /** 見込み発車時刻の何秒前に鳴らすか。noticeLeadSec：遅延・運休・番線変更を放送する、発車前の時間幅 */
      timing: { approachSec: 90, guidanceSec: 300, noticeLeadSec: 3600 },
      /** 遅延放送の対象とする遅れ（分以上） */
      delayMin: 5,
      /** 放送文（空欄は標準の文面 DEFAULT_TEMPLATES） */
      templates,
      /** 音声合成の声（voiceURI、空欄は日本語の既定の声）と速さ */
      voice: '',
      rate: 1,
      /** 音程（0.5〜2） */
      pitch: 1,
      /** 文（。）の区切りの間（秒）。放送文中の {pause}・{pause:秒}・｜ は、この間または指定の秒数の間を置く */
      gapSec: 0.4,
      /** 読み仮名の利用者辞書（表記 → 読み）。標準辞書より優先。表示する文字列は変えない */
      readings: {},
      useBuiltinReadings: true,
    },
    departure: {
      mode: 'bell',
      /** 見込み発車時刻に対する鳴動開始（負の値＝発車前） */
      startOffsetSec: -30,
      /** 発車ベルの鳴動時間 */
      bellDurationSec: 10,
      /** 放送対象（announce.mode・filter）と同じ列車だけに鳴らす。false なら全列車 */
      useFilter: false,
    },
    rules: [],
    night: { enabled: false, from: '23:00', to: '06:00' },
    /** 高速模擬運転（模擬時刻 ×2 以上）中も自動放送・発車音響を鳴らす。既定は OFF（鳴らさない） */
    fastSim: false,
    /** 簡易ランダム再生モード（js/audio/random.js）。ON のあいだ、詳細設定・標準音・音声合成は動作しない */
    random: defaultRandomConfig(),
  };
}

function clampInt(v, [min, max], def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function strList(v, max = 40, len = 12) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    const s = String(x ?? '').trim().slice(0, len);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

export function validHHMM(v) {
  return typeof v === 'string' && /^\d{2}:\d{2}$/.test(v) && parseHHMM(v) < 24 * 3600;
}

/** 音源の割り当て 1 件を正規化する。不正なら null */
export function normalizeRule(r) {
  if (!r || typeof r !== 'object') return null;
  if (!SOUND_KINDS.some((k) => k.id === r.kind)) return null;
  const soundId = String(r.soundId ?? '').slice(0, 64);
  if (!soundId) return null;
  const start = Number(r.startSec);
  const end = Number(r.endSec);
  return {
    id: String(r.id || '').slice(0, 40) || `r${Math.random().toString(36).slice(2, 9)}`,
    kind: r.kind,
    platform: String(r.platform ?? '').trim().slice(0, 4),
    type: TRAIN_TYPES.some((t) => t.id === r.type) ? r.type : '',
    soundId,
    startSec: Number.isFinite(start) && start > 0 ? Math.round(start * 10) / 10 : 0,
    endSec: Number.isFinite(end) && end > 0 ? Math.round(end * 10) / 10 : 0,
  };
}

/** 保存データの音声設定を現行の構造へ正規化する（旧版の master・announce.mode・channels を引き継ぐ） */
export function migrateAudioConfig(raw) {
  const def = defaultAudioConfig();
  if (!raw || typeof raw !== 'object') return def;
  def.master = raw.master === true;
  if (raw.output === 'console') def.output = 'console';
  for (const c of AUDIO_CHANNELS) {
    const r = raw.channels && raw.channels[c.id];
    if (!r || typeof r !== 'object') continue;
    def.channels[c.id].enabled = r.enabled === true;
    def.channels[c.id].volume = clampInt(r.volume, [0, 100], def.channels[c.id].volume);
  }
  const a = raw.announce && typeof raw.announce === 'object' ? raw.announce : {};
  if (ANNOUNCE_MODES.some((m) => m.id === a.mode)) def.announce.mode = a.mode;
  if (a.kinds && typeof a.kinds === 'object') for (const k of ANNOUNCE_KINDS) if (k.id in a.kinds) def.announce.kinds[k.id] = a.kinds[k.id] === true;
  if ('chime' in a) def.announce.chime = a.chime === true;
  const f = a.filter && typeof a.filter === 'object' ? a.filter : {};
  def.announce.filter = {
    types: strList(f.types).filter((t) => TRAIN_TYPES.some((x) => x.id === t)),
    lines: strList(f.lines, 40, 24).filter((l) => TARGET_LINE_IDS.includes(l)),
    platforms: strList(f.platforms, 40, 4),
    trainNos: strList(f.trainNos, 200, 8).map((s) => s.toUpperCase()),
  };
  const tm = a.timing && typeof a.timing === 'object' ? a.timing : {};
  for (const k of ['approachSec', 'guidanceSec', 'noticeLeadSec']) def.announce.timing[k] = clampInt(tm[k], TIMING_LIMITS[k], def.announce.timing[k]);
  def.announce.delayMin = clampInt(a.delayMin, TIMING_LIMITS.delayMin, def.announce.delayMin);
  if (a.templates && typeof a.templates === 'object') {
    for (const k of ANNOUNCE_KINDS) if (typeof a.templates[k.id] === 'string') def.announce.templates[k.id] = a.templates[k.id].slice(0, 300);
  }
  if (typeof a.voice === 'string') def.announce.voice = a.voice.slice(0, 200);
  const rate = Number(a.rate);
  if (Number.isFinite(rate)) def.announce.rate = Math.max(0.5, Math.min(2, Math.round(rate * 10) / 10));
  const pitch = Number(a.pitch);
  if (Number.isFinite(pitch) && a.pitch !== null && a.pitch !== '') def.announce.pitch = Math.max(0.5, Math.min(2, Math.round(pitch * 10) / 10));
  const gap = Number(a.gapSec);
  if (Number.isFinite(gap) && a.gapSec !== null && a.gapSec !== '') def.announce.gapSec = Math.max(0, Math.min(3, Math.round(gap * 10) / 10));
  def.announce.readings = normalizeReadings(a.readings);
  if ('useBuiltinReadings' in a) def.announce.useBuiltinReadings = a.useBuiltinReadings !== false;
  const d = raw.departure && typeof raw.departure === 'object' ? raw.departure : {};
  if (DEPARTURE_MODES.some((m) => m.id === d.mode)) def.departure.mode = d.mode;
  def.departure.startOffsetSec = clampInt(d.startOffsetSec, TIMING_LIMITS.startOffsetSec, def.departure.startOffsetSec);
  def.departure.bellDurationSec = clampInt(d.bellDurationSec, TIMING_LIMITS.bellDurationSec, def.departure.bellDurationSec);
  def.departure.useFilter = d.useFilter === true;
  def.rules = Array.isArray(raw.rules) ? raw.rules.map(normalizeRule).filter(Boolean).slice(0, 200) : [];
  const n = raw.night && typeof raw.night === 'object' ? raw.night : {};
  def.night.enabled = n.enabled === true;
  def.fastSim = raw.fastSim === true;
  def.random = normalizeRandom(raw.random);
  if (validHHMM(n.from)) def.night.from = n.from;
  if (validHHMM(n.to)) def.night.to = n.to;
  return def;
}

/** その区分の音を鳴らしてよいか（全体スイッチと個別設定の両方が ON のときのみ） */
export function channelEnabled(audio, channelId) {
  return Boolean(audio && audio.master && audio.channels?.[channelId]?.enabled);
}

/** 列車が放送対象の指定（mode・filter）に当てはまるか（チャンネルの ON/OFF は見ない） */
export function trainMatchesTarget(audio, train) {
  const mode = audio && audio.announce ? audio.announce.mode : 'off';
  if (!train) return false;
  if (mode === 'all') return true;
  if (mode === 'limited') return LIMITED_TYPES.includes(train.type);
  if (mode !== 'custom') return false;
  const f = audio.announce.filter || {};
  if (f.types && f.types.length && !f.types.includes(train.type)) return false;
  if (f.lines && f.lines.length && !f.lines.includes(train.line)) return false;
  if (f.platforms && f.platforms.length && !f.platforms.includes(String(train.platform))) return false;
  if (f.trainNos && f.trainNos.length && !f.trainNos.includes(String(train.trainNo || '').toUpperCase())) return false;
  return true;
}

/** 列車の自動放送の対象か */
export function shouldAnnounceTrain(audio, train) {
  if (!channelEnabled(audio, 'announcement')) return false;
  return trainMatchesTarget(audio, train);
}

/** 列車に発車音響（メロディー・ベル）を鳴らすか */
export function shouldPlayDeparture(audio, train) {
  if (!channelEnabled(audio, 'melody') || !audio.departure || audio.departure.mode === 'off') return false;
  if (!train || train.cancelled) return false;
  if (audio.departure.useFilter) return trainMatchesTarget(audio, train);
  return true;
}

/**
 * 時刻帯 [from, to) に含まれるか（日本時間の 0 時起点秒）。from > to は日付をまたぐ時刻帯。from === to は含まない。
 */
export function inTimeWindow(secOfDay, from, to) {
  const f = parseHHMM(from);
  const t = parseHHMM(to);
  if (Number.isNaN(f) || Number.isNaN(t) || f === t) return false;
  return f < t ? secOfDay >= f && secOfDay < t : secOfDay >= f || secOfDay < t;
}

/** 夜間消音中か（実時刻・日本時間で判定する） */
export function isNightMuted(audio, secOfDay) {
  return Boolean(audio && audio.night && audio.night.enabled && inTimeWindow(secOfDay, audio.night.from, audio.night.to));
}

/**
 * 音源の割り当てを決める。条件が細かいものを優先：番線＋種別 → 番線 → 種別 → 既定（条件なし）。
 * 当てはまる割り当てがなければ自作の標準音（builtin）を使う。
 * @returns {{ soundId:string, startSec:number, endSec:number, ruleId:string|null }}
 */
export function resolveSound(rules, kind, train = null) {
  const platform = train ? String(train.platform || '') : '';
  const type = train ? train.type || '' : '';
  let best = null;
  let bestScore = -1;
  for (const r of rules || []) {
    if (!r || r.kind !== kind) continue;
    if (r.platform && r.platform !== platform) continue;
    if (r.type && r.type !== type) continue;
    const score = (r.platform ? 2 : 0) + (r.type ? 1 : 0);
    if (score > bestScore) {
      best = r;
      bestScore = score;
    }
  }
  if (best) return { soundId: best.soundId, startSec: best.startSec || 0, endSec: best.endSec || 0, ruleId: best.id };
  const b = builtinFor(kind);
  return { soundId: b ? b.id : '', startSec: 0, endSec: 0, ruleId: null };
}
