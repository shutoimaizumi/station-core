/**
 * ペアリング（DOM 非依存）：表示端末に部屋の鍵を安全に渡す
 *
 * 目的：QR・URL に鍵そのものを載せない。第三者が QR を撮影・盗み見ても、操作卓の承認なしには鍵を得られない。
 *   1. 操作卓：createOffer() … 会合用の部屋 ID と 1 回限りの秘密 s を作り、QR（URL の # 以降）で表示する。10 分で失効。
 *   2. 表示端末：makeJoin(offer, 端末名, 役割) … 一時の ECDH 鍵を作り、s を知っている証拠（HMAC）をつけて参加要求を送る。
 *   3. 操作卓：verifyJoin() で HMAC を確認し、両画面に同じ照合コード（shortCode）を出す。利用者が一致を確認して承認する。
 *   4. 操作卓：makeGrant() … ECDH で導いた鍵で部屋の資格情報（共有鍵・公開鍵・役割）を暗号化して返す。
 *   5. 表示端末：openGrant() … 復号して保存。操作卓は offer を破棄する（再利用不可）。
 * 操作卓の署名用の秘密鍵は渡さない（表示端末は命令を偽造できない）。操作権限の移譲は別の明示操作（今回は未実装）。
 */
import { randomId, hmac, hmacVerify, generateEcdh, deriveShared, shortCode, encrypt, decrypt } from './crypto.js';

export const OFFER_TTL_MS = 10 * 60 * 1000;
export const ROLES = Object.freeze(['display', 'viewer']);

/** 操作卓：参加の受付を作る。秘密鍵 ecdh は操作卓の端末内だけに保持する */
export async function createOffer(now = Date.now()) {
  const ecdh = await generateEcdh();
  return {
    offer: { v: 1, rendezvous: `pair-${randomId(12)}`, secret: randomId(16), consolePub: ecdh.pubJwk, expiresAt: now + OFFER_TTL_MS },
    ecdhPriv: ecdh.priv,
  };
}

/** QR・URL に載せる内容（# 以降）。鍵（部屋の共有鍵・署名鍵）は含まない */
export function offerToFragment(offer) {
  return new URLSearchParams({ v: String(offer.v), g: offer.rendezvous, s: offer.secret, x: offer.consolePub.x, y: offer.consolePub.y, e: String(offer.expiresAt) }).toString();
}

export function offerFromFragment(fragment) {
  const p = new URLSearchParams(String(fragment).replace(/^#/, ''));
  if (p.get('v') !== '1' || !p.get('g') || !p.get('s') || !p.get('x') || !p.get('y')) return null;
  return { v: 1, rendezvous: p.get('g'), secret: p.get('s'), consolePub: { kty: 'EC', crv: 'P-256', x: p.get('x'), y: p.get('y') }, expiresAt: Number(p.get('e')) };
}

/** 表示端末：参加要求。ecdhPriv は端末内だけに保持 */
export async function makeJoin(offer, { name, role = 'display', id }) {
  if (!ROLES.includes(role)) throw new Error('役割が不正です');
  const ecdh = await generateEcdh();
  const body = { id: id || randomId(8), name: String(name).slice(0, 40), role, pub: ecdh.pubJwk };
  const text = JSON.stringify(body);
  return { join: { body, mac: await hmac(offer.secret, `join|${offer.rendezvous}|${text}`) }, ecdhPriv: ecdh.priv, code: await shortCode(JSON.stringify([offer.consolePub.x, offer.consolePub.y, ecdh.pubJwk.x, ecdh.pubJwk.y])) };
}

/** 操作卓：参加要求の検証。成功すれば照合コードと端末情報を返す（承認は人が行う） */
export async function verifyJoin(offer, join, now = Date.now()) {
  if (now > offer.expiresAt) return { ok: false, reason: 'expired' };
  if (!join || !join.body || typeof join.mac !== 'string') return { ok: false, reason: 'format' };
  if (!(await hmacVerify(offer.secret, join.mac, `join|${offer.rendezvous}|${JSON.stringify(join.body)}`))) return { ok: false, reason: 'mac' };
  if (!ROLES.includes(join.body.role)) return { ok: false, reason: 'role' };
  const code = await shortCode(JSON.stringify([offer.consolePub.x, offer.consolePub.y, join.body.pub.x, join.body.pub.y]));
  return { ok: true, device: { id: join.body.id, name: join.body.name, role: join.body.role }, code };
}

/** 操作卓：承認後、部屋の資格情報を暗号化して渡す。creds：{ room, aes, signPub, dk }（signPriv は含めない。dk はこの端末だけに渡す個別の鍵で、鍵の更新の通知に使う） */
export async function makeGrant(offer, ecdhPriv, join, creds) {
  const key = await deriveShared(ecdhPriv, join.body.pub, `station-core-pair|${offer.rendezvous}`);
  const payload = { room: creds.room, aes: creds.aes, signPub: { kty: creds.signPub.kty, crv: creds.signPub.crv, x: creds.signPub.x, y: creds.signPub.y }, dk: creds.dk, role: join.body.role, id: join.body.id };
  const aad = `grant|${offer.rendezvous}|${join.body.id}`;
  const { iv, ct } = await encrypt(key, JSON.stringify(payload), aad);
  return { id: join.body.id, iv, ct, mac: await hmac(offer.secret, `${aad}|${iv}|${ct}`) };
}

/** 表示端末：資格情報を開く。失敗時は null（HMAC・復号の失敗） */
export async function openGrant(offer, ecdhPriv, grant) {
  const aad = `grant|${offer.rendezvous}|${grant.id}`;
  if (!(await hmacVerify(offer.secret, grant.mac, `${aad}|${grant.iv}|${grant.ct}`))) return null;
  try {
    const key = await deriveShared(ecdhPriv, offer.consolePub, `station-core-pair|${offer.rendezvous}`);
    return JSON.parse(await decrypt(key, grant.iv, grant.ct, aad));
  } catch {
    return null;
  }
}
