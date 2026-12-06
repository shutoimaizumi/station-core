/**
 * STATION CORE オフライン対応（Service Worker）
 *
 * 常設表示で通信が途切れても、登録済みのデータ（LocalStorage）で表示を続けられるよう、
 * 画面を構成するファイルを端末に保存する。
 * - 方式：ネットワーク優先。取得できたら保存し、取得できない（オフライン）ときは保存済みのものを返す。
 * - 外部への通信は行わない（同一オリジンのファイルのみ対象）。時刻表データ自体は LocalStorage にあり、ここでは扱わない。
 */
const CACHE = 'stationcore-v14';
const CORE = [
  './',
  'index.html',
  'board.html',
  'display.html',
  'flap-proto.html',
  'flap-ref.html',
  'flap-board.html',
  'css/flap-board.css',
  'console.html',
  'manifest.webmanifest',
  'assets/favicon.svg',
  'css/board.css',
  'css/console.css',
  'css/display.css',
  'css/flap-proto.css',
  'css/index.css',
  'data/sample-timetable.json',
  'js/flap/engine.js',
  'js/flap/glyphs.js',
  'js/flap/proto.js',
  'js/flap/ref-spec.js',
  'js/flap/render-canvas.js',
  'js/flap/render-css.js',
  'js/flap/render-ref.js',
  'js/flap/board-page.js',
  'js/flap/board-model.js',
  'js/flap/hakata1974.js',
  'js/flap/ref-page.js',
  'js/flap/ref-sample.js',
  'js/flap/sample.js',
  'js/flap/sound.js',
  'js/sync/commands.js',
  'js/sync/crypto.js',
  'js/sync/diff.js',
  'js/sync/envelope.js',
  'js/sync/http-transport.js',
  'js/sync/pairing.js',
  'js/sync/session.js',
  'js/sync/transport.js',
  'js/flap/prefs.js',
  'js/flap/seed.js',
  'js/flap/spec.js',
  'js/core/msgcolor.js',
  'js/console/msg-panel.js',
  'js/console/flap-panel.js',
  'js/console/random-panel.js',
  'js/audio/config.js',
  'js/audio/engine.js',
  'js/audio/leader.js',
  'js/audio/library.js',
  'js/audio/queue.js',
  'js/audio/random.js',
  'js/audio/reading.js',
  'js/audio/scheduler.js',
  'js/audio/station-audio.js',
  'js/audio/texts.js',
  'js/board/main.js',
  'js/board/rotation.js',
  'js/common/first-run.js',
  'js/common/interior.js',
  'js/common/offline.js',
  'js/common/station.js',
  'js/console/audio-panel.js',
  'js/console/main.js',
  'js/console/timetable-panel.js',
  'js/core/backup.js',
  'js/core/demo.js',
  'js/core/holidays.js',
  'js/core/interior.js',
  'js/core/io.js',
  'js/core/masters.js',
  'js/core/model.js',
  'js/core/quickentry.js',
  'js/core/schedule.js',
  'js/core/store.js',
  'js/core/time.js',
  'js/core/timetable.js',
  'js/display/board.js',
  'js/display/layout.js',
  'js/display/main.js',
  'js/index/main.js',
  'js/lcd/content.js',
  'js/lcd/render.js',
  'js/lcd/spec.js',
  'js/led/bitmap.js',
  'js/led/digits.js',
  'js/led/font.js',
  'js/led/renderer.js',
  'js/stations/jrkyushu-hakata.js',
  'js/stations/registry.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(CORE))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('stationcore-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        // 画面は URL パラメータ（駅・画面指定）が違っても同じファイル
        caches.match(req, { ignoreSearch: true }).then((hit) => hit || Promise.reject(new Error('offline'))),
      ),
  );
});
