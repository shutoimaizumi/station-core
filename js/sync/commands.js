/**
 * 遠隔命令の定義と検証（DOM 非依存）
 *
 * 操作卓から表示端末へ送れる命令を許可リストで限定する。未知の命令・範囲外の値は表示端末側でも拒否する
 * （署名の検証に通っても、許可リストにない操作は実行しない）。
 * 命令は「端末ごと（to=端末ID）」または「全端末（to='*'）」に送れる。
 */
export const DISPLAY_KINDS = Object.freeze(['lcd', 'led', 'flap']);

const isBool = (v) => typeof v === 'boolean';
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const isHHMM = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const isId = (v) => typeof v === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(v);

/** 端末ごとの設定（共有しない設定）。ここにある項目だけを遠隔で変更できる */
export const DEVICE_SETTING_RULES = Object.freeze({
  mute: isBool, // 端末の音を消す（登録音源の再生を止める）
  volume: (v) => isInt(v, 0, 100),
  dimEnabled: isBool, // 夜間減光
  dimLevel: (v) => isInt(v, 0, 90),
  dimFrom: isHHMM,
  dimTo: isHHMM,
  nightMuteEnabled: isBool, // 夜間消音
  nightMuteFrom: isHHMM,
  nightMuteTo: isHHMM,
  keepAwake: isBool, // 画面スリープ抑止
  sections: (v) => Array.isArray(v) && v.length >= 1 && v.length <= 5 && v.every((x) => /^[a-z]{2,4}$/.test(x)), // 反転フラップの表示区画
  rows: (v) => isInt(v, 3, 6),
  speed: (v) => [0.5, 1, 1.6].includes(v),
  soundId: (v) => v === '' || (typeof v === 'string' && /^usr_[A-Za-z0-9]{1,40}$/.test(v)), // 登録音源のみ（標準音は選べない）
  soundOn: isBool,
});

export const COMMANDS = Object.freeze({
  /** 駅・年代・表示器の種類（画面）を割り当てる。表示端末は対応するページへ移る */
  assign: (a) => isId(a.station) && isId(a.edition) && DISPLAY_KINDS.includes(a.display) && (a.screen === undefined || ['A', 'B', 'C', 'auto'].includes(a.screen)),
  /** 端末ごとの設定（DEVICE_SETTING_RULES の項目だけ） */
  'device-settings': (a) => !!a.settings && typeof a.settings === 'object' && Object.keys(a.settings).length > 0 && Object.entries(a.settings).every(([k, v]) => DEVICE_SETTING_RULES[k] && DEVICE_SETTING_RULES[k](v)),
  /** 現在の状態を再同期する */
  resync: () => true,
  /** 画面に端末名を表示して識別する（設置時の確認） */
  identify: (a) => a.seconds === undefined || isInt(a.seconds, 1, 30),
  /** 再読み込み */
  reload: () => true,
  /** 端末名の変更（操作卓の端末管理で付けた名前を端末にも反映する） */
  rename: (a) => typeof a.name === 'string' && a.name.trim().length >= 1 && a.name.length <= 40,
  /** 部屋の鍵の更新（登録解除した端末を締め出すため）。新しい資格情報は端末ごとの鍵（dk）で暗号化した箱で渡す。一括では送らない */
  rekey: (a) => !!a.box && typeof a.box.iv === 'string' && typeof a.box.ct === 'string' && a.box.iv.length < 64 && a.box.ct.length < 4000,
  /** 同期を解除する（登録解除）。端末は鍵を消して単独運転に戻る。一括では送らない */
  unpair: () => true,
});

/** 命令の検証。許可リストにない命令・不正な引数は ok:false */
export function validateCommand(name, args) {
  const rule = COMMANDS[name];
  if (!rule) return { ok: false, error: 'unknown-command' };
  const a = args && typeof args === 'object' ? args : {};
  return rule(a) ? { ok: true, args: a } : { ok: false, error: 'invalid-args' };
}

/** 一括指示（to='*'）で送ってよい命令。駅・年代の割り当ては端末ごとに確認が要るため一括では送らない */
export const BROADCAST_OK = Object.freeze(['device-settings', 'resync', 'identify', 'reload']);
