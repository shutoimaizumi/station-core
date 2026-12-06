/**
 * 遠隔命令 device-settings の適用（DOM 非依存）
 *
 * 命令は commands.js の許可リストで検証済みのものだけが届く。ここでは端末内の正しい保存先へ振り分ける：
 *   mute・volume                … 出力にかける倍率（js/audio/remote-gain.js）。音声設定そのものは書き換えない
 *   dim*・keepAwake             … state.interior（store.update 経由）
 *   nightMute*                  … state.audio.night（store.update 経由）
 *   sections・rows・speed・sound*… 反転フラップの表示設定（js/flap/prefs.js。反転フラップの端末だけ）
 * 音を鳴らす命令はない。soundId はこの端末に登録済みの音源だけ選べる（なければ拒否。標準音は選べない）。
 */
import { saveRemote } from '../audio/remote-gain.js';
import { loadPrefs, savePrefs } from '../flap/prefs.js';

const FLAP_ONLY = ['sections', 'rows', 'speed', 'soundId', 'soundOn'];

/**
 * @param {{ storage, store, kind:'lcd'|'led'|'flap', settings:object, hasSound?:(id:string)=>Promise<boolean>|boolean, notifyPrefs?:(prefs)=>void }} p
 * @returns {Promise<{ok:boolean, error?:string, result?:object}>}
 */
export async function applyDeviceSettings({ storage, store, kind, settings, hasSound, notifyPrefs }) {
  const s = settings || {};
  const keys = Object.keys(s);
  if (kind !== 'flap' && keys.some((k) => FLAP_ONLY.includes(k))) return { ok: false, error: 'not-for-this-device' };
  if (s.soundId) {
    const exists = hasSound ? await hasSound(s.soundId) : false;
    if (!exists) return { ok: false, error: 'sound-not-registered' }; // この端末に未登録の音源は選べない（誤再生・無音の取り違えを避ける）
  }
  const remote = {};
  if ('mute' in s) remote.mute = s.mute;
  if ('volume' in s) remote.volume = s.volume;
  if (Object.keys(remote).length) saveRemote(storage, remote);

  const interior = keys.some((k) => /^(dim|keepAwake)/.test(k));
  const night = keys.some((k) => /^nightMute/.test(k));
  if (interior || night) {
    store.update((d) => {
      if ('keepAwake' in s) d.interior.keepAwake = s.keepAwake;
      if ('dimEnabled' in s) d.interior.dim.enabled = s.dimEnabled;
      if ('dimLevel' in s) d.interior.dim.level = s.dimLevel;
      if ('dimFrom' in s) d.interior.dim.from = s.dimFrom;
      if ('dimTo' in s) d.interior.dim.to = s.dimTo;
      if ('nightMuteEnabled' in s) d.audio.night.enabled = s.nightMuteEnabled;
      if ('nightMuteFrom' in s) d.audio.night.from = s.nightMuteFrom;
      if ('nightMuteTo' in s) d.audio.night.to = s.nightMuteTo;
      return d;
    });
  }
  if (keys.some((k) => FLAP_ONLY.includes(k))) {
    const p = loadPrefs(storage);
    if ('sections' in s) p.sections = s.sections;
    if ('rows' in s) p.rows = s.rows;
    if ('speed' in s) p.speed = s.speed;
    if ('soundId' in s) p.sound = s.soundId;
    if ('soundOn' in s) p.soundOn = s.soundOn;
    savePrefs(storage, p);
    if (notifyPrefs) notifyPrefs(loadPrefs(storage));
  }
  return { ok: true };
}

/** 状況の要約（生存通知に載せる。小さく保つ）。mode：時刻モード */
export function summarizeDevice({ storage, store, kind, page, remote }) {
  const st = store.state;
  const c = st.clock || {};
  const mode = c.mode === 'sim' ? 'sim' : c.mode === 'manual' ? 'manual' : 'real';
  const dim = st.interior && st.interior.dim ? st.interior.dim : {};
  return {
    page, // 'board' | 'display' | 'flap-board'
    kind,
    clock: mode,
    vol: remote.volume,
    mute: remote.mute,
    dim: dim.enabled ? dim.level : 0,
    awake: Boolean(st.interior && st.interior.keepAwake),
    night: Boolean(st.audio && st.audio.night && st.audio.night.enabled),
  };
}
