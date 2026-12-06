/**
 * 同期用の暗号部品（DOM 非依存。Web Crypto API だけを使う：ブラウザ・Node.js 共通。外部ライブラリなし）
 *
 * - 内容の秘匿と改ざん検出：AES-256-GCM（部屋の共有鍵）。ヘッダーは追加認証データ（AAD）に含める。
 * - 操作卓の署名：ECDSA P-256 / SHA-256。秘密鍵は操作卓だけが持ち、表示端末は公開鍵だけを持つ（表示端末は操作を偽造できない）。
 * 通信路（中継サーバー）には暗号文しか渡らない。鍵・秘密は GitHub に置かない（ペアリングで端末間だけに渡す）。
 */
const subtle = () => {
  const c = globalThis.crypto;
  if (!c || !c.subtle) throw new Error('この環境は Web Crypto API に対応していません（HTTPS で開いてください）');
  return c.subtle;
};

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64uEncode(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64uDecode(text) {
  const t = String(text).replace(/-/g, '+').replace(/_/g, '/');
  const s = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

/** 暗号論的乱数の識別子（既定 16 バイト＝128 ビット） */
export function randomId(bytes = 16) {
  return b64uEncode(globalThis.crypto.getRandomValues(new Uint8Array(bytes)));
}

/** ペアリング用の短い確認コード（紛らわしい文字を除く 8 文字）。鍵そのものではなく、画面で照合する用途 */
export function randomCode(len = 8) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const u = globalThis.crypto.getRandomValues(new Uint8Array(len));
  return [...u].map((x) => A[x % A.length]).join('');
}

/** 部屋の鍵一式を作る（操作卓が 1 回だけ作る）。aes：共有鍵（raw, b64u）、signPriv／signPub：署名鍵（JWK） */
export async function generateRoomKeys() {
  const aes = b64uEncode(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const pair = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    room: randomId(16),
    aes,
    signPriv: await subtle().exportKey('jwk', pair.privateKey),
    signPub: await subtle().exportKey('jwk', pair.publicKey),
  };
}

export async function importAes(rawB64u) {
  return subtle().importKey('raw', b64uDecode(rawB64u), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function importSignPriv(jwk) {
  return subtle().importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}
export async function importSignPub(jwk) {
  const pub = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true };
  return subtle().importKey('jwk', pub, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
}

/** 暗号化。aad は認証だけされる（ヘッダーの改ざん検出） */
export async function encrypt(aesKey, text, aad) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, aesKey, enc.encode(text));
  return { iv: b64uEncode(iv), ct: b64uEncode(ct) };
}

/** 復号。鍵・ヘッダー・暗号文のいずれかが違えば例外 */
export async function decrypt(aesKey, ivB64u, ctB64u, aad) {
  const pt = await subtle().decrypt({ name: 'AES-GCM', iv: b64uDecode(ivB64u), additionalData: enc.encode(aad) }, aesKey, b64uDecode(ctB64u));
  return dec.decode(pt);
}

export async function sign(privKey, text) {
  return b64uEncode(await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, privKey, enc.encode(text)));
}

export async function verify(pubKey, sigB64u, text) {
  try {
    return await subtle().verify({ name: 'ECDSA', hash: 'SHA-256' }, pubKey, b64uDecode(sigB64u), enc.encode(text));
  } catch {
    return false;
  }
}

/* ---------- ペアリング用（HMAC・ECDH・HKDF） ---------- */
export async function hmac(secretB64u, text) {
  const key = await subtle().importKey('raw', b64uDecode(secretB64u), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64uEncode(await subtle().sign('HMAC', key, enc.encode(text)));
}

export async function hmacVerify(secretB64u, sigB64u, text) {
  const key = await subtle().importKey('raw', b64uDecode(secretB64u), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  try {
    return await subtle().verify('HMAC', key, b64uDecode(sigB64u), enc.encode(text));
  } catch {
    return false;
  }
}

export async function generateEcdh() {
  const pair = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  return { priv: pair.privateKey, pubJwk: await subtle().exportKey('jwk', pair.publicKey) };
}

/** ECDH で共有秘密を作り、HKDF で AES-GCM 鍵にする（pairing 専用の一時鍵） */
export async function deriveShared(priv, peerPubJwk, info) {
  const pub = await subtle().importKey('jwk', { kty: peerPubJwk.kty, crv: peerPubJwk.crv, x: peerPubJwk.x, y: peerPubJwk.y, ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const bits = await subtle().deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const base = await subtle().importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(info) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** 確認用の短い照合コード（両画面に表示して一致を確認する）。テキストの SHA-256 から 8 文字 */
export async function shortCode(text) {
  const h = new Uint8Array(await subtle().digest('SHA-256', enc.encode(text)));
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return [...h.slice(0, 8)].map((x) => A[x % A.length]).join('');
}
