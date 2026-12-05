/**
 * オフライン対応の登録（sw.js）。通信が途切れても、登録済みのデータで表示を続けるため。
 * file:// で開いた場合や非対応のブラウザでは何もしない。
 */
export function registerOffline(win = window) {
  try {
    if (!('serviceWorker' in win.navigator) || !/^https?:$/.test(win.location.protocol)) return;
    const url = new URL('../../sw.js', import.meta.url);
    win.navigator.serviceWorker.register(url, { scope: new URL('../../', import.meta.url).pathname }).catch(() => {});
  } catch {
    /* 登録できなくても表示には影響しない */
  }
}
