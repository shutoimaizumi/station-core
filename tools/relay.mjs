#!/usr/bin/env node
/**
 * 試験用の中継（依存なし：Node.js 標準ライブラリのみ）
 *
 * 封筒（暗号文）をそのまま同じ部屋の全員へ配るだけ。内容は読めず、鍵も持たない。保存もしない（直近 100 通を再接続用に保持）。
 *   POST /r/<部屋>          封筒（JSON、64KB まで）を送る
 *   GET  /r/<部屋>/events   SSE で受信（?since=<番号> で取りこぼした分を受け取る）
 *   GET  /healthz           稼働確認
 * 既定は 127.0.0.1 のみで待ち受ける（LAN に公開するときは --host 0.0.0.0 と、HTTPS 終端が必要。docs/10）。
 * 乱用対策：部屋 ID は 16 文字以上、部屋数・接続数・送信頻度に上限。
 * 使い方：node tools/relay.mjs [--port 8787] [--host 127.0.0.1] [--origin https://shutoimaizumi.github.io]
 */
import http from 'node:http';

export function createRelay({ origin = '*', maxRooms = 100, maxClientsPerRoom = 16, maxBody = 64 * 1024, ratePerSec = 50 } = {}) {
  const rooms = new Map(); // room → { clients:Set, ring:[], n }
  const buckets = new Map(); // ip → { t, tokens }
  const ROOM = /^[A-Za-z0-9_-]{16,64}$/;

  const allow = (ip) => {
    const now = Date.now();
    const b = buckets.get(ip) || { t: now, tokens: ratePerSec };
    b.tokens = Math.min(ratePerSec, b.tokens + ((now - b.t) / 1000) * ratePerSec);
    b.t = now;
    buckets.set(ip, b);
    if (buckets.size > 5000) buckets.clear();
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  };

  const server = http.createServer((req, res) => {
    const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/healthz') return res.writeHead(200, { ...cors, 'Content-Type': 'text/plain' }).end('ok');
    const m = /^\/r\/([^/]+)(\/events)?$/.exec(url.pathname);
    if (!m || !ROOM.test(m[1])) return res.writeHead(404, cors).end();
    const id = m[1];
    if (!allow(req.socket.remoteAddress)) return res.writeHead(429, cors).end();
    let room = rooms.get(id);
    if (!room) {
      if (rooms.size >= maxRooms) return res.writeHead(503, cors).end();
      room = { clients: new Set(), ring: [], n: 0 };
      rooms.set(id, room);
    }
    if (m[2] && req.method === 'GET') {
      if (room.clients.size >= maxClientsPerRoom) return res.writeHead(503, cors).end();
      res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': ok\n\n');
      const since = Number(url.searchParams.get('since')) || 0;
      for (const e of room.ring) if (e.n > since) res.write(`id: ${e.n}\ndata: ${e.text}\n\n`);
      room.clients.add(res);
      const ka = setInterval(() => res.write(': ka\n\n'), 20000);
      req.on('close', () => {
        clearInterval(ka);
        room.clients.delete(res);
        if (!room.clients.size && !room.ring.length) rooms.delete(id);
      });
      return undefined;
    }
    if (!m[2] && req.method === 'POST') {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > maxBody) {
          res.writeHead(413, cors).end();
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        if (res.writableEnded) return;
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          const j = JSON.parse(text);
          if (!j || typeof j !== 'object' || j.room !== id) throw new Error('bad');
        } catch {
          return res.writeHead(400, cors).end();
        }
        const e = { n: ++room.n, text: text.replace(/\n/g, '') };
        room.ring.push(e);
        if (room.ring.length > 100) room.ring.shift();
        for (const c of room.clients) c.write(`id: ${e.n}\ndata: ${e.text}\n\n`);
        res.writeHead(204, cors).end();
      });
      return undefined;
    }
    return res.writeHead(405, cors).end();
  });
  return { server, rooms };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (k, d) => {
    const i = process.argv.indexOf(`--${k}`);
    return i >= 0 ? process.argv[i + 1] : d;
  };
  const { server } = createRelay({ origin: arg('origin', '*') });
  server.listen(Number(arg('port', 8787)), arg('host', '127.0.0.1'), () => console.log(`relay: http://${arg('host', '127.0.0.1')}:${arg('port', 8787)}`));
}
