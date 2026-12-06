/**
 * 同期セッション（DOM 非依存）：操作卓側 ConsoleSession と表示端末側 DisplaySession
 *
 * 方針
 *  - 操作卓が唯一の書き手。表示端末は共有スライス（diff.js）を受け取って重ねるだけ。
 *  - 通信が切れても表示端末は最後の状態で自律運転を続ける（時計は端末の実時刻から進む）。復帰したら状態を再同期する。
 *  - 状態は「差分（patch、版番号つき）」で送り、版が飛んだら全体（snapshot、分割）を要求する。
 *  - 命令は操作卓の署名つき。許可リスト（commands.js）にあるものだけを実行し、結果（ack）を返す。
 *  - 表示端末の発信（挨拶・生存通知・状態要求・時刻問い合わせ・ack）は共有鍵の認証のみ。操作卓はこれらで状態を変えない。
 */
import { importAes, importSignPriv, importSignPub, randomId } from './crypto.js';
import { seal, open, ReplayGuard } from './envelope.js';
import { extractShared, diffShared, applyOps, estimateOffset } from './diff.js';
import { validateCommand, BROADCAST_OK } from './commands.js';

/** 分割の大きさ（文字数）。日本語は 1 文字 3 バイトのため、暗号文（base64）が封筒の上限 48K に収まる大きさにする */
const CHUNK = 8000;
const PATCH_MAX_BYTES = 24000;
const utf8Len = (t) => new TextEncoder().encode(t).length;

async function prepare(cfg) {
  if (cfg.plain) return { plain: true };
  return {
    aes: await importAes(cfg.aes),
    signPriv: cfg.signPriv ? await importSignPriv(cfg.signPriv) : undefined,
    signPub: cfg.signPub ? await importSignPub(cfg.signPub) : undefined,
  };
}

class Base {
  constructor(cfg) {
    this.cfg = cfg;
    this.room = cfg.room;
    this.id = cfg.id;
    this.transport = cfg.transport;
    this.now = cfg.now || Date.now;
    this.epoch = randomId(6);
    this.seq = 0;
    this.guard = new ReplayGuard();
    this.timers = [];
    this.stats = { sent: 0, received: 0, rejected: {} };
  }

  async init() {
    this.keys = await prepare(this.cfg);
    this.transport.onMessage((env) => this._onEnvelope(env));
    this.transport.onState((s) => this._onTransport(s));
  }

  _reject(reason) {
    this.stats.rejected[reason] = (this.stats.rejected[reason] || 0) + 1;
  }

  async _send(type, body, to = '*', signed = false) {
    const keys = this.keys.plain ? { plain: true, kind: signed ? 'c' : 'd' } : signed ? this.keys : { aes: this.keys.aes };
    const env = await seal({ room: this.room, from: this.id, to, seq: ++this.seq, epoch: this.epoch, ts: this.now(), type, body }, keys);
    const ok = this.transport.send(env);
    if (ok) this.stats.sent++;
    return ok;
  }

  async _onEnvelope(env) {
    const r = await open(env, { room: this.room, aes: this.keys.aes, signPub: this.keys.signPub, plain: this.keys.plain });
    if (!r.ok) return this._reject(r.reason);
    if (r.header.from === this.id) return;
    if (r.header.to !== '*' && r.header.to !== this.id) return; // 他端末あて
    if (!this.guard.accept(r.header, this.now())) return this._reject('replay');
    this.stats.received++;
    await this._handle(r);
  }

  _every(ms, fn) {
    this.timers.push(setInterval(fn, ms));
  }

  stop() {
    this.timers.forEach(clearInterval);
    this.timers = [];
    this.transport.close();
  }
}

/** 操作卓側 */
export class ConsoleSession extends Base {
  /**
   * @param {object} cfg { room, id, aes, signPriv, signPub, transport, now, hbMs, offlineAfterMs, onPresence }
   */
  constructor(cfg) {
    super({ ...cfg, id: cfg.id || 'console' });
    this.hbMs = cfg.hbMs || 15000;
    this.offlineAfterMs = cfg.offlineAfterMs || this.hbMs * 3;
    /** 駅×年代（ctx）ごとの共有状態の系列。ctx は 'station@edition'。異なる駅・年代の状態は系列が別で、混ざらない */
    this.feeds = new Map();
    this.devices = new Map();
    this.pending = new Map();
    this.lastSnap = new Map();
    this.onPresence = cfg.onPresence || (() => {});
  }

  async start() {
    await this.init();
    this.transport.connect();
    this._every(this.hbMs, () => this._hbOut());
    this._every(Math.max(250, this.hbMs / 3), () => this.onPresence(this.presence()));
  }

  _onTransport(s) {
    if (s === 'open') this._hbOut();
  }

  _feed(ctx) {
    let f = this.feeds.get(ctx);
    if (!f) this.feeds.set(ctx, (f = { rev: 0, shared: {} }));
    return f;
  }

  get rev() {
    return this._feed('').rev;
  }

  /** 生存通知。系列ごとの版番号だけを送る（状態そのものは送らない） */
  _hbOut() {
    const revs = {};
    for (const [c, f] of this.feeds) revs[c] = f.rev;
    return this._send('hb', { revs }, '*', true);
  }

  /** store.state を渡す。共有スライスに変化があれば差分を送る。ctx：駅×年代の系列（省略時は単一系列） */
  async publish(state, ctx = '') {
    const f = this._feed(ctx);
    const next = extractShared(state);
    const ops = diffShared(f.shared, next);
    if (!ops.length) return false;
    const base = f.rev;
    f.rev += 1;
    f.shared = next;
    if (utf8Len(JSON.stringify(ops)) > PATCH_MAX_BYTES) await this._snapshot('*', ctx, true); // 差分が大きいときは全体を分割して送る
    else await this._send('patch', { ctx, baseRev: base, rev: f.rev, ops }, '*', true);
    return true;
  }

  async _snapshot(to, ctx, force = false) {
    const t = this.now();
    const lk = `${to}|${ctx}`;
    if (!force && t - (this.lastSnap.get(lk) || 0) < 1000) return; // 連続要求を間引く
    this.lastSnap.set(lk, t);
    const f = this._feed(ctx);
    const text = JSON.stringify(f.shared);
    const id = randomId(6);
    const n = Math.max(1, Math.ceil(text.length / CHUNK));
    for (let i = 0; i < n; i++) await this._send('snap', { id, ctx, i, n, rev: f.rev, data: text.slice(i * CHUNK, (i + 1) * CHUNK) }, to, true);
  }

  async _handle({ header, type, body }) {
    if (header.k !== 'd') return; // 操作卓は、表示端末（共有鍵）の発信だけを扱う。署名つきは別の操作卓＝無視
    const id = header.from;
    if (this.cfg.isKnown && !this.cfg.isKnown(id)) return; // 登録されていない端末の発信は扱わない（状態も送らない）
    const d = this.devices.get(id) || { id, firstSeen: this.now() };
    d.lastSeen = this.now();
    if (type === 'hello' || type === 'hb') {
      const ctx = typeof body.ctx === 'string' ? body.ctx.slice(0, 100) : '';
      Object.assign(d, { name: String(body.name || id).slice(0, 40), kind: body.kind, ctx, info: body.info || {}, rev: body.rev, offsetMs: body.offsetMs, rttMs: body.rttMs });
      this.devices.set(id, d);
      if (this.cfg.onDeviceCtx) this.cfg.onDeviceCtx(ctx, id);
      const f = this.feeds.get(ctx);
      if (f && (type === 'hello' || (Number.isFinite(body.rev) && body.rev !== f.rev))) await this._snapshot(id, ctx);
      this.onPresence(this.presence());
    } else if (type === 'req-snap') {
      d.ctx = typeof body.ctx === 'string' ? body.ctx.slice(0, 100) : d.ctx || '';
      this.devices.set(id, d);
      if (this.feeds.has(d.ctx)) await this._snapshot(id, d.ctx);
    } else if (type === 'ping') {
      const t1 = this.now();
      await this._send('pong', { t0: body.t0, t1, t2: this.now() }, id, true);
    } else if (type === 'ack') {
      const key = `${body.cmdId}:${id}`;
      const p = this.pending.get(key);
      if (p) {
        this.pending.delete(key);
        p.resolve({ device: id, ok: body.ok === true, error: body.error, result: body.result });
      }
    }
  }

  /** 端末の接続状態の一覧 */
  presence() {
    const t = this.now();
    return [...this.devices.values()].map((d) => ({
      id: d.id,
      name: d.name,
      kind: d.kind,
      ctx: d.ctx,
      info: d.info,
      rev: d.rev,
      inSync: this.feeds.has(d.ctx) && d.rev === this.feeds.get(d.ctx).rev,
      online: t - d.lastSeen <= this.offlineAfterMs,
      lastSeenMs: t - d.lastSeen,
      lastSeen: d.lastSeen,
      offsetMs: d.offsetMs,
      rttMs: d.rttMs,
    }));
  }

  /**
   * 命令を送る。to：端末 ID または '*'（全端末。BROADCAST_OK の命令だけ）。
   * 戻り値：端末 ID ごとの結果の Promise（個別指定のとき 1 件。一括のときは timeoutMs 後までに届いた ack の配列）
   */
  async command(to, name, args = {}, { timeoutMs = 5000 } = {}) {
    const v = validateCommand(name, args);
    if (!v.ok) return [{ device: to, ok: false, error: v.error }];
    if (to === '*' && !BROADCAST_OK.includes(name)) return [{ device: to, ok: false, error: 'not-broadcastable' }];
    const cmdId = randomId(6);
    const results = [];
    const targets = to === '*' ? this.presence().filter((p) => p.online).map((p) => p.id) : [to];
    const waits = targets.map(
      (id) =>
        new Promise((resolve) => {
          const key = `${cmdId}:${id}`;
          this.pending.set(key, { to: id, resolve });
          setTimeout(() => {
            if (this.pending.delete(key)) resolve({ device: id, ok: false, error: 'timeout' });
          }, timeoutMs);
        }),
    );
    await this._send('cmd', { cmdId, name, args: v.args, targets: to === '*' ? targets : undefined }, to, true);
    for (const w of waits) results.push(await w);
    return results;
  }
}

/** 表示端末側 */
export class DisplaySession extends Base {
  /**
   * @param {object} cfg { room, id, aes, signPub, transport, name, kind, now, hbMs, offlineAfterMs,
   *   onShared(shared, {full}), onCommand(name,args)→Promise<{ok,error?,result?}>, getInfo()→object, onStatus(status) }
   */
  constructor(cfg) {
    super(cfg);
    this.name = cfg.name || cfg.id;
    this.kind = cfg.kind || 'lcd';
    this.ctx = cfg.ctx || ''; // この端末が表示する駅×年代。異なる ctx の状態は受け取らない
    this.consoleEpoch = null;
    this.seenCmds = Array.isArray(cfg.seenCmds) ? cfg.seenCmds.slice(-64) : []; // 実行済みの命令 ID（再起動後も保つ）
    this.cmdMaxAgeMs = cfg.cmdMaxAgeMs || 60000;
    this.hbMs = cfg.hbMs || 15000;
    this.offlineAfterMs = cfg.offlineAfterMs || this.hbMs * 3;
    this.rev = -1;
    this.shared = {};
    this.parts = new Map();
    this.offsetMs = 0;
    this.rttMs = null;
    this.lastConsole = 0;
    this.status = 'offline'; // offline：通信なし／waiting：接続したが操作卓の応答なし／live：同期中。いずれも表示は続ける（自律運転）
    this.lastSnapReq = 0;
  }

  async start() {
    await this.init();
    this.transport.connect();
    this._every(this.hbMs, () => this._hb());
    this._every(Math.max(250, this.hbMs / 3), () => this._updateStatus());
  }

  _setStatus(s) {
    if (s === this.status) return;
    this.status = s;
    if (this.cfg.onStatus) this.cfg.onStatus(s);
  }

  _updateStatus() {
    if (this.transport.state !== 'open') return this._setStatus('offline');
    this._setStatus(this.now() - this.lastConsole <= this.offlineAfterMs ? 'live' : 'waiting');
  }

  _onTransport(s) {
    if (s === 'open') {
      this._hello();
      this._ping();
      this._requestSnap();
    }
    this._updateStatus();
  }

  _info() {
    return this.cfg.getInfo ? this.cfg.getInfo() : {};
  }

  _hello() {
    return this._send('hello', { name: this.name, kind: this.kind, ctx: this.ctx, info: this._info(), rev: this.rev, offsetMs: this.offsetMs, rttMs: this.rttMs }, '*');
  }

  _hb() {
    this._send('hb', { name: this.name, kind: this.kind, ctx: this.ctx, info: this._info(), rev: this.rev, offsetMs: this.offsetMs, rttMs: this.rttMs }, '*');
    this._ping();
  }

  _ping() {
    this._t0 = this.now();
    return this._send('ping', { t0: this._t0 }, '*');
  }

  _requestSnap() {
    const t = this.now();
    if (t - this.lastSnapReq < 1000) return;
    this.lastSnapReq = t;
    return this._send('req-snap', { ctx: this.ctx, haveRev: this.rev }, '*');
  }

  /** 表示する駅×年代を切り替える（再割り当て）。以前の状態は捨て、新しい系列の全体を要求する */
  setCtx(ctx) {
    if (ctx === this.ctx) return;
    this.ctx = ctx;
    this.rev = -1;
    this.shared = {};
    this.parts.clear();
    this.lastSnapReq = 0;
    this._hello();
    this._requestSnap();
  }

  _apply(shared, full) {
    this.shared = shared;
    if (this.cfg.onShared) this.cfg.onShared(shared, { full });
  }

  async _handle({ header, type, body }) {
    if (header.k !== 'c') return; // 状態・命令は操作卓の署名つきだけ
    this.lastConsole = this.now();
    // 操作卓が再起動した（世代が変わった）：版番号は 0 から数え直しになるため、受信済みの版を捨てて全体を取り直す
    if (this.consoleEpoch !== null && header.epoch !== this.consoleEpoch) {
      this.rev = -1;
      this.parts.clear();
    }
    this.consoleEpoch = header.epoch;
    this._updateStatus();
    if (type === 'patch' || type === 'snap') {
      if ((body.ctx || '') !== this.ctx) return; // 別の駅・年代の状態は受け取らない（混在させない）
    }
    if (type === 'patch') {
      if (body.rev <= this.rev) return; // 既に反映済み
      if (body.baseRev !== this.rev) return this._requestSnap(); // 版が飛んだ → 全体を要求
      this.rev = body.rev;
      this._apply(applyOps(this.shared, body.ops), false);
    } else if (type === 'snap') {
      const p = this.parts.get(body.id) || { n: body.n, rev: body.rev, got: new Map() };
      p.got.set(body.i, body.data);
      this.parts.set(body.id, p);
      if (p.got.size === p.n) {
        this.parts.delete(body.id);
        if (p.rev >= this.rev) {
          this.rev = p.rev;
          this._apply(JSON.parse([...Array(p.n).keys()].map((i) => p.got.get(i)).join('')), true);
        }
      }
      while (this.parts.size > 4) this.parts.delete(this.parts.keys().next().value);
    } else if (type === 'hb') {
      const r = body.revs ? body.revs[this.ctx] : undefined;
      if (Number.isFinite(r) && r !== this.rev) this._requestSnap();
    } else if (type === 'pong') {
      if (body.t0 === this._t0) {
        const e = estimateOffset(body.t0, body.t1, body.t2, this.now());
        // 往復が遅い測定は採用しない（最良の測定を残す）
        if (this.rttMs === null || e.rttMs <= this.rttMs * 1.5 + 5) {
          this.offsetMs = e.offsetMs;
          this.rttMs = e.rttMs;
        }
      }
    } else if (type === 'cmd') {
      await this._command(header, body);
    }
  }

  async _command(header, body) {
    if (body.targets && !body.targets.includes(this.id)) return;
    // 古い命令・重複した命令は実行しない（送信から一定時間を過ぎたもの、同じ命令 ID）
    // 時計のずれ（offsetMs）を補正して比べる。ずれが未測定のうちは封筒の許容（5 分）に任せる
    const age = this.now() - (this.rttMs === null ? 0 : this.offsetMs) - header.ts;
    if (this.rttMs !== null && age > this.cmdMaxAgeMs) return this._ack(body.cmdId, { ok: false, error: 'stale' });
    if (this.seenCmds.includes(body.cmdId)) return this._ack(body.cmdId, { ok: false, error: 'duplicate' });
    this.seenCmds.push(body.cmdId);
    if (this.seenCmds.length > 64) this.seenCmds.shift();
    if (this.cfg.onSeenCmds) this.cfg.onSeenCmds([...this.seenCmds]);
    const v = validateCommand(body.name, body.args);
    if (header.to === '*' && !BROADCAST_OK.includes(body.name)) return this._ack(body.cmdId, { ok: false, error: 'not-broadcastable' });
    if (!v.ok) return this._ack(body.cmdId, { ok: false, error: v.error });
    let res;
    try {
      res = this.cfg.onCommand ? await this.cfg.onCommand(body.name, v.args) : { ok: false, error: 'unsupported' };
    } catch (e) {
      res = { ok: false, error: String(e && e.message ? e.message : e).slice(0, 80) };
    }
    if (body.name === 'resync') this._requestSnap();
    return this._ack(body.cmdId, res || { ok: true });
  }

  _ack(cmdId, r) {
    return this._send('ack', { cmdId, ok: r.ok === true, error: r.error, result: r.result }, '*');
  }
}
