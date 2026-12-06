/**
 * 表示端末の同期エージェント（DOM 非依存）
 *
 * 発車標の画面（board.html・display.html・flap-board.html）が、この端末の同期設定が ON のときだけ起動する。
 * 設定が OFF・未ペアリングなら何もしない（従来どおり単独で動く）。
 *  - 操作卓から届いた共有スライスを、この端末の保存状態（store）へ重ねる（store.update 経由）。表示画面は従来のまま store を読んで描く。
 *  - 通信が切れても、最後の状態で自律運転を続ける。復帰すると最新の状態へ追いつく。
 *  - 操作卓の署名つき命令だけを実行する（許可リストは commands.js）。音を鳴らす命令はない。
 *  - 表示端末は部屋の署名の秘密鍵を持たない。操作卓の権限は得られない。
 */
import { DisplaySession } from './session.js';
import { mergeShared, adjustClock, extractShared } from './diff.js';
import { applyDeviceSettings, summarizeDevice } from './device-settings.js';
import { loadRemote } from '../audio/remote-gain.js';
import { loadDisplayConfig, rawDisplayConfig, saveDisplayConfig, clearDisplayConfig, ctxOf, HB_DEFAULT } from './config.js';
import { importAes, decrypt } from './crypto.js';

const SEEN_KEY = 'stationcore:sync:seen:v1';

export class DisplayAgent {
  /**
   * @param {object} o { storage, store, kind, page, stationId, editionId, transportFactory({relay,room}), resolveAssign(args)→{ok,url,error},
   *   navigate(url), reload(), identify(name,sec), hasSound(id), notifyPrefs(prefs), onStatus(s), onUnpaired(), now, hbMs }
   */
  constructor(o) {
    this.o = o;
    this.now = o.now || Date.now;
    this.session = null;
    this.status = 'off';
    this.ctx = ctxOf(o.stationId, o.editionId);
  }

  /** 設定が有効なら開始する。開始したら true */
  async start() {
    const cfg = loadDisplayConfig(this.o.storage);
    if (!cfg) return false;
    this.cfg = cfg;
    await this._open(cfg);
    return true;
  }

  async _open(cfg) {
    const o = this.o;
    const transport = o.transportFactory({ relay: cfg.relay, room: cfg.room });
    this.session = new DisplaySession({
      room: cfg.room,
      id: cfg.id,
      name: cfg.name,
      kind: o.kind,
      ctx: this.ctx,
      aes: cfg.aes,
      signPub: cfg.signPub,
      transport,
      now: this.now,
      hbMs: o.hbMs || (cfg.hbSec ? cfg.hbSec * 1000 : HB_DEFAULT * 1000),
      seenCmds: this._loadSeen(),
      onSeenCmds: (list) => {
        try {
          o.storage.setItem(SEEN_KEY, JSON.stringify(list));
        } catch {
          /* 保存できなくても動作する */
        }
      },
      getInfo: () => summarizeDevice({ storage: o.storage, store: o.store, kind: o.kind, page: o.page, remote: loadRemote(o.storage) }),
      onStatus: (s) => {
        this.status = s;
        if (o.onStatus) o.onStatus(s);
      },
      onShared: (shared) => this._mirror(shared),
      onCommand: (name, args) => this._command(name, args),
    });
    await this.session.start();
  }

  _loadSeen() {
    try {
      const v = JSON.parse(this.o.storage.getItem(SEEN_KEY) || '[]');
      return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  /** 共有スライスをこの端末の状態へ重ねる。変化がなければ書き込まない */
  _mirror(shared) {
    this.lastShared = shared;
    const s = this.session;
    const adj = shared.clock ? { ...shared, clock: adjustClock(shared.clock, s.offsetMs) } : shared;
    const cur = JSON.stringify(extractShared(this.o.store.state));
    const next = JSON.stringify(extractShared(mergeShared(this.o.store.state, adj)));
    if (cur === next) return;
    this.o.store.update((d) => mergeShared(d, adj));
  }

  async _command(name, args) {
    const o = this.o;
    if (name === 'device-settings') {
      return applyDeviceSettings({ storage: o.storage, store: o.store, kind: o.kind, settings: args.settings, hasSound: o.hasSound, notifyPrefs: o.notifyPrefs });
    }
    if (name === 'assign') {
      const r = o.resolveAssign(args);
      if (!r.ok) return { ok: false, error: r.error };
      setTimeout(() => o.navigate(r.url), 50); // ack を返してから移る
      return { ok: true, result: { url: r.url } };
    }
    if (name === 'identify') {
      if (o.identify) o.identify(this.cfg.name, args.seconds || 8);
      return { ok: true };
    }
    if (name === 'resync') return { ok: true };
    if (name === 'reload') {
      setTimeout(() => o.reload(), 50);
      return { ok: true };
    }
    if (name === 'rename') {
      this.cfg.name = args.name.trim().slice(0, 40);
      this.session.name = this.cfg.name;
      this._persist({ name: this.cfg.name });
      return { ok: true };
    }
    if (name === 'rekey') return this._rekey(args.box);
    if (name === 'unpair') {
      setTimeout(() => this.unpair(), 50);
      return { ok: true };
    }
    return { ok: false, error: 'unsupported' };
  }

  _persist(patch) {
    const raw = rawDisplayConfig(this.o.storage) || {};
    saveDisplayConfig(this.o.storage, { ...raw, ...patch });
  }

  /** 新しい部屋の資格情報を、この端末だけの鍵（dk）で開いて切り替える（登録解除した端末は開けない） */
  async _rekey(box) {
    let next;
    try {
      const key = await importAes(this.cfg.dk);
      next = JSON.parse(await decrypt(key, box.iv, box.ct, `rekey|${this.cfg.id}`));
    } catch {
      return { ok: false, error: 'rekey-failed' };
    }
    if (!next || !next.room || !next.aes || !next.signPub) return { ok: false, error: 'rekey-failed' };
    this._persist({ room: next.room, aes: next.aes, signPub: next.signPub });
    setTimeout(async () => {
      this.session.stop();
      this.cfg = loadDisplayConfig(this.o.storage);
      this.session = null;
      if (this.cfg) await this._open(this.cfg);
    }, 100);
    return { ok: true };
  }

  /** 同期を解除して単独運転へ戻る。表示・設定・登録音源はそのまま */
  unpair() {
    if (this.session) this.session.stop();
    this.session = null;
    clearDisplayConfig(this.o.storage);
    this.status = 'off';
    if (this.o.onStatus) this.o.onStatus('off');
    if (this.o.onUnpaired) this.o.onUnpaired();
  }

  stop() {
    if (this.session) this.session.stop();
    this.session = null;
  }
}
