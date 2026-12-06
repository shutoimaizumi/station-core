/**
 * 操作卓の同期エージェント（DOM 非依存）：端末管理の本体
 *
 *  - 同期は初期 OFF。ON にすると部屋の鍵（共有鍵・署名鍵）をこの操作卓の端末内に作る。
 *  - 登録済みの端末（レジストリ）だけを扱う。端末が表示する駅×年代（ctx）ごとに状態の系列を持ち、混在させない。
 *  - 状態はこのブラウザの保存領域から読む（操作卓の画面・別タブの編集どちらも反映）。毎秒の時刻情報は送らない（時計は基準値だけ共有）。
 *  - 端末の登録解除：端末へ解除を通知し、部屋の鍵を作り直して残りの端末へ新しい鍵を渡す。解除した端末は新しい部屋に入れない。
 */
import { ConsoleSession } from './session.js';
import { generateRoomKeys, randomId, importAes, encrypt } from './crypto.js';
import { createOffer, offerToFragment, verifyJoin, makeGrant } from './pairing.js';
import { loadConsoleConfig, saveConsoleConfig, validRelay, HB_MIN, HB_MAX } from './config.js';

export class ConsoleAgent {
  /** @param {{ storage, transportFactory({relay,room}), getState(ctx)→state|null, ownCtx?:string, now?, onChange?:()=>void, tickMs?:number }} o */
  constructor(o) {
    this.o = o;
    this.now = o.now || Date.now;
    this.cfg = loadConsoleConfig(o.storage);
    this.session = null;
    this.legacy = [];
    this.ctxs = new Set(o.ownCtx ? [o.ownCtx] : []);
    this.lastSig = new Map();
    this.pair = null;
    this.presence = [];
  }

  get enabled() {
    return this.cfg.enabled && !!this.session;
  }

  _save() {
    saveConsoleConfig(this.o.storage, this.cfg);
  }

  _changed() {
    if (this.o.onChange) this.o.onChange();
  }

  /** 保存済みの設定が ON なら開始する */
  async start() {
    if (!this.cfg.enabled || !this.cfg.keys || !validRelay(this.cfg.relay)) return false;
    await this._open();
    return true;
  }

  async _open() {
    const { relay, keys, hbSec } = this.cfg;
    this.session = new ConsoleSession({
      room: keys.room,
      id: 'console',
      aes: keys.aes,
      signPriv: keys.signPriv,
      signPub: keys.signPub,
      transport: this.o.transportFactory({ relay, room: keys.room }),
      now: this.now,
      hbMs: hbSec * 1000,
      isKnown: (id) => this.cfg.devices.some((d) => d.id === id),
      onDeviceCtx: (ctx) => {
        if (ctx && !this.ctxs.has(ctx)) {
          this.ctxs.add(ctx);
          this.tick();
        }
      },
      onPresence: (p) => {
        this.presence = p;
        this._changed();
      },
    });
    await this.session.start();
    for (const l of this.cfg.legacy || []) this._openLegacy(l);
    this.timer = setInterval(() => this.tick(), this.o.tickMs || 1000);
    await this.tick();
  }

  /** 設定を ON にする（初回は鍵を作る） */
  async enable(relay) {
    if (!validRelay(relay)) throw new Error('中継の URL が正しくありません（https:// で始まる URL。試験用のみ http://localhost）');
    this.cfg.relay = relay;
    this.cfg.enabled = true;
    if (!this.cfg.keys) this.cfg.keys = await generateRoomKeys();
    this._save();
    if (this.session) await this._close();
    await this._open();
    this._changed();
  }

  async disable() {
    this.cfg.enabled = false;
    this._save();
    await this._close();
    this.presence = [];
    this._changed();
  }

  async _close() {
    clearInterval(this.timer);
    if (this.session) this.session.stop();
    this.session = null;
    for (const e of this.legacy) e.sess.stop();
    this.legacy = [];
    this.lastSig.clear();
  }

  setHeartbeat(sec) {
    this.cfg.hbSec = Math.max(HB_MIN, Math.min(HB_MAX, Math.round(Number(sec) || 30)));
    this._save();
  }

  /** 状態の系列ごとに、変化があれば差分を送る */
  async tick() {
    if (!this.session) return;
    for (const ctx of this.ctxs) {
      const st = this.o.getState(ctx);
      if (!st) continue;
      const sig = `${st.revision}|${st.updatedAt}`;
      if (this.lastSig.get(ctx) === sig) continue;
      this.lastSig.set(ctx, sig);
      await this.session.publish(st, ctx);
    }
  }

  /** 登録端末と接続状況をあわせた一覧 */
  devices() {
    const byId = new Map(this.presence.map((p) => [p.id, p]));
    return this.cfg.devices.map((d) => {
      const p = byId.get(d.id) || {};
      return {
        id: d.id,
        name: d.name,
        role: d.role,
        pairedAt: d.pairedAt,
        online: p.online === true,
        inSync: p.inSync === true,
        ctx: p.ctx || '',
        kind: p.kind || '',
        info: p.info || {},
        lastSeen: p.lastSeen || 0,
        lastSeenMs: p.lastSeenMs,
        rttMs: p.rttMs,
      };
    });
  }

  /** 命令。to：端末 ID または '*'（一括。登録済みで接続中の端末すべて） */
  async command(to, name, args = {}) {
    if (!this.session) return [{ device: to, ok: false, error: 'sync-off' }];
    if (to !== '*' && !this.cfg.devices.some((d) => d.id === to)) return [{ device: to, ok: false, error: 'unknown-device' }];
    return this.session.command(to, name, args);
  }

  async rename(id, name) {
    const d = this.cfg.devices.find((x) => x.id === id);
    if (!d) return false;
    d.name = String(name).trim().slice(0, 40) || d.name;
    this._save();
    this._changed();
    if (this.session) this.command(id, 'rename', { name: d.name });
    return true;
  }

  /* ---------- ペアリング ---------- */

  /** 参加の受付を始める。返り値の fragment を、表示端末で開く URL の # 以降に付ける（鍵は含まない） */
  async beginPairing() {
    if (!this.cfg.enabled || !this.cfg.keys) throw new Error('同期が OFF です');
    this.cancelPairing();
    const { offer, ecdhPriv } = await createOffer(this.now());
    const tr = this.o.transportFactory({ relay: this.cfg.relay, room: offer.rendezvous });
    this.pair = { offer, ecdhPriv, tr, state: 'waiting', request: null, join: null };
    tr.onMessage(async (m) => {
      const p = this.pair;
      if (!p || p.state !== 'waiting' || !m || m.t !== 'join') return;
      const v = await verifyJoin(p.offer, m.join, this.now());
      if (!v.ok) return;
      if (this.cfg.devices.some((d) => d.id === v.device.id)) return; // 登録済みの ID は不可
      p.state = 'request';
      p.join = m.join;
      p.request = { ...v.device, code: v.code };
      this._changed();
    });
    tr.connect();
    this._changed();
    return { fragment: offerToFragment(offer), code: null, expiresAt: offer.expiresAt };
  }

  /** 照合コードの一致を確認して承認する。端末を登録して資格情報を渡す */
  async approve() {
    const p = this.pair;
    if (!p || p.state !== 'request') return false;
    const dk = randomId(32);
    const { room, aes, signPub } = this.cfg.keys;
    const grant = await makeGrant(p.offer, p.ecdhPriv, p.join, { room, aes, signPub, dk });
    const dev = { id: p.request.id, name: p.request.name, role: p.request.role, dk, pairedAt: this.now() };
    this.cfg.devices.push(dev);
    this._save();
    p.tr.send({ room: p.offer.rendezvous, t: 'grant', grant });
    p.state = 'done';
    const tr = p.tr;
    setTimeout(() => tr.close(), 3000); // 端末が受け取るまで少し残す
    this._changed();
    return true;
  }

  reject() {
    this.cancelPairing();
  }

  cancelPairing() {
    if (this.pair && this.pair.state !== 'done') this.pair.tr.close();
    this.pair = null;
    this._changed();
  }

  /* ---------- 登録解除と鍵の更新 ---------- */

  /** 端末を登録解除する。端末へ解除を通知（届けば端末は鍵を消す）→ 鍵を作り直して残りの端末へ渡す */
  async unregister(id) {
    const dev = this.cfg.devices.find((d) => d.id === id);
    if (!dev) return false;
    if (this.session) await this.session.command(id, 'unpair', {}, { timeoutMs: 2500 }).catch(() => {});
    this.cfg.devices = this.cfg.devices.filter((d) => d.id !== id);
    const old = this.cfg.keys;
    const remaining = this.cfg.devices.map((d) => d.id);
    this.cfg.keys = await generateRoomKeys();
    this.cfg.legacy = [...(this.cfg.legacy || []), { keys: old, pending: remaining }].filter((l) => l.pending.length);
    this._save();
    await this._close();
    await this._open();
    this._changed();
    return true;
  }

  /** 旧い部屋：まだ新しい鍵を受け取っていない端末が来たら、端末ごとの鍵で包んだ新しい資格情報だけを渡す（状態は送らない） */
  _openLegacy(l) {
    const room = l.keys.room;
    let entry = null;
    const sess = new ConsoleSession({
      room,
      id: 'console',
      aes: l.keys.aes,
      signPriv: l.keys.signPriv,
      signPub: l.keys.signPub,
      transport: this.o.transportFactory({ relay: this.cfg.relay, room }),
      now: this.now,
      hbMs: 60000,
      isKnown: (id) => l.pending.includes(id),
      onPresence: (list) => {
        for (const p of list) if (p.online && l.pending.includes(p.id) && !entry.busy) this._sendRekey(entry, p.id);
      },
    });
    entry = { l, sess, busy: false };
    this.legacy.push(entry);
    sess.start();
  }

  async _sendRekey(entry, id) {
    const { l, sess } = entry;
    const dev = this.cfg.devices.find((d) => d.id === id);
    if (!dev) return;
    entry.busy = true;
    try {
      const key = await importAes(dev.dk);
      const k = this.cfg.keys;
      const box = await encrypt(key, JSON.stringify({ room: k.room, aes: k.aes, signPub: { kty: k.signPub.kty, crv: k.signPub.crv, x: k.signPub.x, y: k.signPub.y } }), `rekey|${id}`);
      const [r] = await sess.command(id, 'rekey', { box }, { timeoutMs: 4000 });
      if (r && r.ok) {
        l.pending = l.pending.filter((x) => x !== id);
        this.cfg.legacy = (this.cfg.legacy || []).filter((x) => x.pending.length);
        this._save();
        if (!l.pending.length) {
          sess.stop();
          this.legacy = this.legacy.filter((x) => x !== entry);
        }
      }
    } finally {
      entry.busy = false;
    }
  }
}
