/**
 * HTTP 搬送路（DOM 非依存）：POST で送り、SSE（Server-Sent Events）で受ける
 *
 * fetch のストリームで SSE を読むため、EventSource に依存せず、ブラウザ・Node.js のどちらでも動く。
 * 接続が切れたら指数バックオフ（1 秒〜30 秒）で再接続する（表示端末は切断中も自律運転を続ける）。
 * 中継（tools/relay.mjs など）は封筒をそのまま配るだけ。暗号・署名は封筒の層で行う。
 * 外部サービスへ接続する実装を足すときも、この Transport の約束（transport.js）に合わせる。
 */
export class HttpTransport {
  /**
   * @param {{ baseUrl: string, room: string, fetchImpl?: typeof fetch, minRetryMs?: number, maxRetryMs?: number }} opt
   */
  constructor({ baseUrl, room, token, fetchImpl, minRetryMs = 1000, maxRetryMs = 30000 }) {
    this.token = token || null; // 店舗 PC のサーバーの認証トークン（表示端末）。操作卓（店舗 PC 本体）は不要
    this.base = String(baseUrl).replace(/\/$/, '');
    this.room = room;
    this.fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    this.minRetryMs = minRetryMs;
    this.maxRetryMs = maxRetryMs;
    this.state = 'closed';
    this.handlers = [];
    this.stateHandlers = [];
    this.lastId = 0;
    this.closing = false;
    this.abort = null;
    this.retry = minRetryMs;
  }

  _auth() {
    return this.token ? { Authorization: `Bearer ${this.token}` } : {};
  }

  onMessage(fn) {
    this.handlers.push(fn);
  }

  onState(fn) {
    this.stateHandlers.push(fn);
  }

  _set(s) {
    if (this.state === s) return;
    this.state = s;
    this.stateHandlers.forEach((h) => h(s));
  }

  connect() {
    this.closing = false;
    this._loop();
  }

  close() {
    this.closing = true;
    if (this.abort) this.abort.abort();
    this._set('closed');
  }

  async _loop() {
    while (!this.closing) {
      this._set('connecting');
      this.abort = new AbortController();
      try {
        const res = await this.fetch(`${this.base}/r/${this.room}/events?since=${this.lastId}`, { signal: this.abort.signal, headers: { Accept: 'text/event-stream', ...this._auth() } });
        if (res.status === 401 || res.status === 403) this.denied = true; // 登録解除された（認証トークンが無効）
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        this._set('open');
        this.retry = this.minRetryMs;
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            this._event(buf.slice(0, i));
            buf = buf.slice(i + 2);
          }
        }
      } catch {
        /* 切断・失敗：下で再接続する */
      }
      if (this.closing) break;
      this._set('closed');
      await new Promise((r) => setTimeout(r, this.retry));
      this.retry = Math.min(this.maxRetryMs, this.retry * 2);
    }
  }

  _event(block) {
    let id = null;
    const data = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('id:')) id = Number(line.slice(3).trim());
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (Number.isFinite(id)) this.lastId = Math.max(this.lastId, id);
    if (!data.length) return;
    let env;
    try {
      env = JSON.parse(data.join('\n'));
    } catch {
      return;
    }
    this.handlers.forEach((h) => h(env));
  }

  send(env) {
    if (this.state !== 'open') return false;
    this.fetch(`${this.base}/r/${this.room}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...this._auth() }, body: JSON.stringify(env), keepalive: true }).catch(() => {});
    return true;
  }
}
