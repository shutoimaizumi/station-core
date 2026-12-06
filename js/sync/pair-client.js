/**
 * 表示端末側のペアリング（DOM 非依存）
 *
 * 操作卓が出した URL（# 以降に会合情報）を受けて参加を要求し、操作卓の承認後に部屋の資格情報を受け取って保存する。
 * 受け取った資格情報は、この端末の保存領域（stationcore:sync:v1）にだけ置く。
 */
import { offerFromFragment, makeJoin, openGrant } from './pairing.js';
import { saveDisplayConfig, validRelay } from './config.js';

/**
 * @param {{ fragment:string, relay:string, name:string, role?:string, storage, transportFactory({relay,room}), now?:()=>number,
 *   retryMs?:number, onCode(code), onDone(cfg), onError(msg) }} p
 * @returns {Promise<{ cancel():void }>}
 */
export async function joinPairing(p) {
  const now = p.now || Date.now;
  const offer = offerFromFragment(p.fragment);
  if (!offer) throw new Error('参加用の情報が正しくありません');
  if (!validRelay(p.relay)) throw new Error('中継の URL が正しくありません');
  if (now() > offer.expiresAt) throw new Error('参加用の情報の有効期限（10 分）が切れています。操作卓でやり直してください');
  const { join, ecdhPriv, code } = await makeJoin(offer, { name: p.name, role: p.role || 'display' });
  const tr = p.transportFactory({ relay: p.relay, room: offer.rendezvous });
  let done = false;
  let timer = null;
  const finish = () => {
    done = true;
    clearInterval(timer);
    setTimeout(() => tr.close(), 500);
  };
  tr.onMessage(async (m) => {
    if (done || !m || m.t !== 'grant' || !m.grant || m.grant.id !== join.body.id) return;
    const g = await openGrant(offer, ecdhPriv, m.grant);
    if (!g) return; // 偽の応答は無視（HMAC・復号で確認）
    const cfg = { enabled: true, relay: p.relay, id: g.id, name: join.body.name, room: g.room, aes: g.aes, signPub: g.signPub, dk: g.dk, pairedAt: now() };
    saveDisplayConfig(p.storage, cfg);
    finish();
    p.onDone(cfg);
  });
  const post = () => {
    if (done) return;
    if (now() > offer.expiresAt) {
      finish();
      return p.onError('有効期限が切れました');
    }
    tr.send({ room: offer.rendezvous, t: 'join', join });
  };
  tr.onState((s) => s === 'open' && post());
  tr.connect();
  timer = setInterval(post, p.retryMs || 3000);
  p.onCode(code);
  return { cancel: finish };
}
