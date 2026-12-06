/**
 * 搬送路の抽象（DOM 非依存）と、試験用のメモリ内搬送路
 *
 * 搬送路は「同じ部屋に入った全員へ封筒をそのまま配る」だけの単純な発行・購読にする。
 * 暗号・署名・順序・再送対策は封筒とセッション層が行うので、中継（外部サービス・LAN の中継機）は信頼しなくてよい。
 * 実装を差し替えられる：MemoryHub（試験）／HttpTransport（js/sync/http-transport.js。tools/relay.mjs など）／将来：Firebase REST・Cloudflare Workers 等。
 *
 * Transport の約束：
 *   connect(): 接続を始める（失敗しても例外を投げず、状態を 'closed' にして再試行する実装でもよい）
 *   send(envelope): 送る（接続していなければ false。呼び出し側が保存・再送はしない）
 *   onMessage(fn), onState(fn)：状態は 'connecting' | 'open' | 'closed'
 *   close(): 切断して再試行をやめる
 */

/** 試験用の中継。遅延・切断・欠落・順序入れ替えを再現できる */
export class MemoryHub {
  constructor({ latencyMs = 0 } = {}) {
    this.latencyMs = latencyMs;
    this.members = new Set();
    this.log = []; // 通信の記録（中継が見られるもの＝封筒）
    this.dropNext = 0;
  }

  create() {
    const hub = this;
    const t = {
      state: 'closed',
      online: true,
      handlers: [],
      stateHandlers: [],
      connect() {
        hub.members.add(t);
        t._set(t.online ? 'open' : 'closed');
      },
      close() {
        hub.members.delete(t);
        t._set('closed');
      },
      onMessage(fn) {
        t.handlers.push(fn);
      },
      onState(fn) {
        t.stateHandlers.push(fn);
      },
      send(env) {
        if (t.state !== 'open') return false;
        hub.log.push(env);
        if (hub.dropNext > 0) {
          hub.dropNext--;
          return true;
        }
        for (const m of hub.members) {
          if (m === t || m.state !== 'open') continue;
          const deliver = () => m.state === 'open' && m.handlers.forEach((h) => h(JSON.parse(JSON.stringify(env))));
          if (hub.latencyMs > 0) setTimeout(deliver, hub.latencyMs);
          else queueMicrotask(deliver);
        }
        return true;
      },
      _set(s) {
        if (t.state === s) return;
        t.state = s;
        t.stateHandlers.forEach((h) => h(s));
      },
      /** 回線の断・復旧を再現する */
      setOnline(on) {
        t.online = on;
        if (hub.members.has(t)) t._set(on ? 'open' : 'closed');
      },
    };
    return t;
  }
}
