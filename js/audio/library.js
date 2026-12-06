/**
 * 音源ライブラリ（利用者が登録した MP3・WAV。端末内の IndexedDB に保存）
 *
 * - 音源は外部へ送信しない。バックアップ（駅データの書き出し）には音源の参照（ID）だけを含め、音源ファイルは含めない。
 * - 登録できるのは、端末のブラウザで再生できる（デコードできる）MP3・WAV のみ。
 * - 一覧表示を軽くするため、音源の情報（meta）と音声データ（data）を別の保存領域に置く。
 * - 音源はブラウザ（端末）単位で共有し、どの駅・年代の割り当てからも使える。
 */
export const DB_NAME = 'stationcore-audio';
export const MAX_BYTES = 20 * 1024 * 1024;
export const ACCEPT_EXT = ['.mp3', '.wav'];
export const ACCEPT_MIME = ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'];

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) {
      reject(new Error('この端末のブラウザは IndexedDB に対応していません'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('data')) db.createObjectStore('data');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('音源の保存領域を開けませんでした'));
  });
  dbPromise.catch(() => (dbPromise = null));
  return dbPromise;
}

function tx(db, stores, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('保存が中断されました（容量不足の可能性があります）'));
    result = fn(t);
  });
}

function reqValue(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** 登録済み音源の一覧（新しい順） */
export async function listSounds() {
  const db = await openDb();
  const t = db.transaction('meta', 'readonly');
  const all = await reqValue(t.objectStore('meta').getAll());
  return all.sort((a, b) => b.addedAt - a.addedAt);
}

/** 音声データ（ArrayBuffer）。なければ null */
export async function getSoundData(id) {
  const db = await openDb();
  const t = db.transaction('data', 'readonly');
  const v = await reqValue(t.objectStore('data').get(id));
  return v || null;
}

export async function removeSound(id) {
  const db = await openDb();
  await tx(db, ['meta', 'data'], 'readwrite', (t) => {
    t.objectStore('meta').delete(id);
    t.objectStore('data').delete(id);
  });
}

/** 受け付けるファイルか（拡張子・種類・大きさ）。問題があれば理由（日本語）を返す */
export function checkFile(file) {
  const name = String(file && file.name ? file.name : '').toLowerCase();
  const okExt = ACCEPT_EXT.some((e) => name.endsWith(e));
  const okMime = !file.type || ACCEPT_MIME.includes(file.type);
  if (!okExt || !okMime) return 'MP3 または WAV のファイルを選んでください';
  if (!(file.size > 0)) return 'ファイルが空です';
  if (file.size > MAX_BYTES) return `ファイルが大きすぎます（上限 ${MAX_BYTES / 1024 / 1024}MB）`;
  return null;
}

/**
 * 音源を登録する。再生できる（デコードできる）ことを確かめてから保存する。
 * @param {File} file
 * @param {(buf:ArrayBuffer)=>Promise<{duration:number}>} decode 再生確認（engine.decodeCheck）
 */
export async function addSound(file, decode) {
  const err = checkFile(file);
  if (err) throw new Error(err);
  const data = await file.arrayBuffer();
  let info;
  try {
    info = await decode(data.slice(0));
  } catch {
    throw new Error('この端末のブラウザでは再生できない形式です');
  }
  const id = `usr_${Date.now().toString(36)}${Math.floor(Math.random() * 46656).toString(36)}`;
  const meta = {
    id,
    name: String(file.name).slice(0, 80),
    type: file.type || '',
    size: file.size,
    duration: Math.round((info.duration || 0) * 10) / 10,
    addedAt: Date.now(),
  };
  const db = await openDb();
  await tx(db, ['meta', 'data'], 'readwrite', (t) => {
    t.objectStore('meta').put(meta);
    t.objectStore('data').put(data, id);
  });
  return meta;
}
