/**
 * 封筒（中継サーバーを通る 1 通）の作成と検証 — DOM 非依存
 *
 * 平文のヘッダー（中継が見られる）：{ v, room, from, to, seq, epoch, ts, k }
 *   k：'c' 操作卓の署名つき（命令・状態）／'d' 表示端末の発信（挨拶・生存通知・状態要求）
 * 暗号文：本文（type と body の JSON）。ヘッダーは AAD として認証される（付け替え・改ざんは復号で失敗）。
 * 'c' の封筒は、ヘッダー＋暗号文に ECDSA 署名を付ける。表示端末は公開鍵で検証するので、表示端末には偽造できない。
 */
import { encrypt, decrypt, sign, verify } from './crypto.js';

export const PROTOCOL_VERSION = 1;
/** 送信元の時刻との許容差（ms）。古い封筒の再送を弾く */
export const MAX_SKEW_MS = 5 * 60 * 1000;
/** 1 通の暗号文の最大長（文字）。中継の上限（64KB 想定）に収める。超える内容は分割して送る */
export const MAX_CT_LEN = 48 * 1024;

const headerText = (h) => `${h.v}|${h.room}|${h.from}|${h.to}|${h.seq}|${h.epoch}|${h.ts}|${h.k}`;

/**
 * @param {object} p { room, from, to, seq, epoch, ts, type, body }
 * @param {{ aes: CryptoKey, signPriv?: CryptoKey }} keys  signPriv があれば 'c'（署名つき）
 */
export async function seal(p, keys) {
  if (keys.plain) {
    // 店舗内 LAN 運用（js/sync/lan.js）：暗号化・署名なし。送信者の種別（c／d）は店舗 PC のサーバーが認証トークンで確認する
    const hp = { v: PROTOCOL_VERSION, room: p.room, from: p.from, to: p.to || '*', seq: p.seq, epoch: p.epoch, ts: p.ts, k: keys.kind === 'c' ? 'c' : 'd' };
    const ct = JSON.stringify({ type: p.type, body: p.body === undefined ? null : p.body });
    if (ct.length > MAX_CT_LEN) throw new Error('封筒が大きすぎます（分割して送ってください）');
    return { ...hp, iv: '', ct };
  }
  const h = { v: PROTOCOL_VERSION, room: p.room, from: p.from, to: p.to || '*', seq: p.seq, epoch: p.epoch, ts: p.ts, k: keys.signPriv ? 'c' : 'd' };
  const { iv, ct } = await encrypt(keys.aes, JSON.stringify({ type: p.type, body: p.body === undefined ? null : p.body }), headerText(h));
  if (ct.length > MAX_CT_LEN) throw new Error('封筒が大きすぎます（分割して送ってください）');
  const env = { ...h, iv, ct };
  if (keys.signPriv) env.sig = await sign(keys.signPriv, `${headerText(h)}|${iv}|${ct}`);
  return env;
}

/**
 * 検証して開く。
 * @param {object} env 受け取った封筒
 * @param {{ room: string, aes: CryptoKey, signPub?: CryptoKey }} ctx  signPub：操作卓の公開鍵（'c' の検証に必要）
 * @returns {Promise<{ ok: true, header: object, type: string, body: any } | { ok: false, reason: string }>}
 */
export async function open(env, ctx) {
  if (!env || typeof env !== 'object') return { ok: false, reason: 'format' };
  if (env.v !== PROTOCOL_VERSION) return { ok: false, reason: 'version' };
  if (env.room !== ctx.room) return { ok: false, reason: 'room' };
  if (env.k !== 'c' && env.k !== 'd') return { ok: false, reason: 'format' };
  if (typeof env.iv !== 'string' || typeof env.ct !== 'string' || env.ct.length > MAX_CT_LEN) return { ok: false, reason: 'format' };
  if (typeof env.from !== 'string' || !Number.isFinite(env.seq) || !Number.isFinite(env.ts) || typeof env.epoch !== 'string') return { ok: false, reason: 'format' };
  const h = { v: env.v, room: env.room, from: env.from, to: env.to || '*', seq: env.seq, epoch: env.epoch, ts: env.ts, k: env.k };
  if (ctx.plain) {
    // 平文モード：暗号化していない封筒だけを受け付ける。種別（c／d）の真正性はサーバーが保証する
    if (env.iv !== '' || env.sig !== undefined) return { ok: false, reason: 'format' };
    try {
      const plain = JSON.parse(env.ct);
      if (!plain || typeof plain.type !== 'string') return { ok: false, reason: 'format' };
      return { ok: true, header: h, type: plain.type, body: plain.body };
    } catch {
      return { ok: false, reason: 'format' };
    }
  }
  if (env.iv === '') return { ok: false, reason: 'format' }; // 暗号モードでは平文の封筒を受け付けない
  if (env.k === 'c') {
    if (!ctx.signPub || typeof env.sig !== 'string') return { ok: false, reason: 'unsigned' };
    if (!(await verify(ctx.signPub, env.sig, `${headerText(h)}|${env.iv}|${env.ct}`))) return { ok: false, reason: 'signature' };
  }
  let plain;
  try {
    plain = JSON.parse(await decrypt(ctx.aes, env.iv, env.ct, headerText(h)));
  } catch {
    return { ok: false, reason: 'decrypt' };
  }
  if (!plain || typeof plain.type !== 'string') return { ok: false, reason: 'format' };
  return { ok: true, header: h, type: plain.type, body: plain.body };
}

/** 再送・古い封筒の検出器：送信元ごとに (epoch, seq) の単調増加と時刻の許容差を確認する */
export class ReplayGuard {
  constructor({ maxSkewMs = MAX_SKEW_MS, maxEpochs = 8 } = {}) {
    this.maxSkewMs = maxSkewMs;
    this.maxEpochs = maxEpochs;
    this.seen = new Map(); // from → Map(epoch → lastSeq)
  }

  /** 受理できるなら true（記録する）。再送・巻き戻し・時刻外れは false */
  accept(header, nowMs) {
    if (Math.abs(nowMs - header.ts) > this.maxSkewMs) return false;
    let eps = this.seen.get(header.from);
    if (!eps) this.seen.set(header.from, (eps = new Map()));
    const last = eps.get(header.epoch);
    if (last !== undefined && header.seq <= last) return false;
    eps.set(header.epoch, header.seq);
    while (eps.size > this.maxEpochs) eps.delete(eps.keys().next().value);
    return true;
  }
}
