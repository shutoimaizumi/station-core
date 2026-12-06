/**
 * 常設インテリア機能（発車標・発車案内表示の画面で使う）
 *
 * - 画面スリープ抑止：Screen Wake Lock API。画面が隠れると自動で解除されるため、表示に戻ったとき・画面に触れたときに取り直す。
 *   非対応の端末（iPadOS 16.3 以前など）では、端末の「自動ロック」を「なし」にする（docs/02 を参照）。
 * - 夜間輝度調整：指定した時刻帯（日本時間）に、画面全体を黒の半透明で覆って暗くする（表示内容・更新は変えない）。
 * - 定時再読み込み：長時間連続稼働でのメモリ使用量の増加や、更新の取り込み漏れを避けるため、毎日指定時刻に再読み込みする。
 * - 起動時の自動復元：この端末で「起動時に開く」に指定した画面（駅・年代・画面・常設表示の指定を含む URL）を、
 *   URL の指定なしで起動したとき（ホーム画面のアイコンなど）に開く。設定は端末ごと（LocalStorage）。
 */
import { dimOpacity, reloadDue, AUTOSTART_KEY, autostartUrl, parseAutostart, restoreTarget } from '../core/interior.js';
import { secOfDayFromMs } from '../core/time.js';

function navigationType() {
  try {
    const e = performance.getEntriesByType('navigation')[0];
    return e ? e.type : '';
  } catch {
    return '';
  }
}

/** 起動時の自動復元。移る場合は true（呼び出し元はそれ以降の処理をしない） */
export function restoreOnLaunch(win = window) {
  try {
    const saved = parseAutostart(win.localStorage.getItem(AUTOSTART_KEY));
    const to = restoreTarget(saved, { pathname: win.location.pathname, search: win.location.search, navigationType: navigationType() });
    if (!to) return false;
    win.location.replace(to);
    return true;
  } catch {
    return false;
  }
}

export function autostartState(win = window) {
  const saved = parseAutostart(win.localStorage.getItem(AUTOSTART_KEY));
  const here = autostartUrl(win.location.pathname, win.location.search);
  return { saved, here, isThis: Boolean(saved && here && saved.url === here) };
}

/** この画面を「起動時に開く」画面にする／解除する。設定後の状態（true＝この画面） */
export function toggleAutostart(win = window) {
  const s = autostartState(win);
  if (s.isThis) {
    win.localStorage.removeItem(AUTOSTART_KEY);
    return false;
  }
  if (!s.here) return false;
  win.localStorage.setItem(AUTOSTART_KEY, JSON.stringify({ url: s.here, savedAt: Date.now() }));
  return true;
}

/**
 * @param {object} store
 * @param {{ embed?:boolean }} opts
 * @returns {{ wakeNow:()=>void, status:()=>object }}
 */
/** 画面の対応状況の通知先（操作卓の確認用、端末ごと）。保存キーごと */
export function interiorStatusKey(storageKey) {
  return `stationcore:interior-status:${storageKey}`;
}

export function applyInterior(store, { embed = false, statusKey = '' } = {}) {
  const loadedAt = Date.now();
  const body = document.body;
  let lock = null;
  let manualWake = false;
  let wakeState = 'off';

  const dim = document.createElement('div');
  dim.className = 'night-dim';
  dim.setAttribute('aria-hidden', 'true');
  Object.assign(dim.style, { position: 'fixed', inset: '0', background: '#000', pointerEvents: 'none', zIndex: '4', opacity: '0' });
  if (!embed) body.appendChild(dim);

  function wanted() {
    return !embed && (manualWake || store.state.interior.keepAwake);
  }

  function publishStatus() {
    if (embed || !statusKey) return;
    try {
      localStorage.setItem(
        statusKey,
        JSON.stringify({ at: Date.now(), wake: wakeState, wakeSupported: 'wakeLock' in navigator, fullscreen: Boolean(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen), page: location.pathname.split('/').pop() }),
      );
    } catch {
      /* 保存できなくても表示には影響しない */
    }
  }

  function setState(s) {
    wakeState = s;
    body.dataset.wakeLock = s;
    publishStatus();
  }

  async function acquire() {
    if (!wanted() || document.hidden) return;
    if (!('wakeLock' in navigator)) {
      setState('unsupported');
      return;
    }
    if (lock) return;
    try {
      lock = await navigator.wakeLock.request('screen');
      setState('active');
      lock.addEventListener('release', () => {
        lock = null;
        setState(wanted() ? 'released' : 'off');
      });
    } catch {
      setState('denied');
    }
  }

  function releaseIfUnwanted() {
    if (!wanted() && lock) {
      lock.release().catch(() => {});
      lock = null;
    }
    if (!wanted()) setState('off');
  }

  let lastOpacity = -1;
  function update() {
    if (embed) return;
    const op = dimOpacity(store.state.interior, secOfDayFromMs(Date.now()));
    if (op !== lastOpacity) {
      lastOpacity = op;
      dim.style.opacity = String(op);
      body.dataset.nightDim = op > 0 ? String(Math.round(op * 100)) : '';
    }
    if (reloadDue(store.state.interior, loadedAt, Date.now())) location.reload();
    publishStatus();
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) acquire();
  });
  document.addEventListener('pointerdown', () => acquire(), true);
  store.subscribe(() => {
    releaseIfUnwanted();
    acquire();
    update();
  });
  setInterval(update, 30 * 1000);
  update();
  releaseIfUnwanted();
  acquire();

  return {
    /** 全画面ボタンなど、利用者の操作で一時的にスリープ抑止を有効にする（再読み込みまで） */
    wakeNow() {
      manualWake = true;
      acquire();
    },
    status: () => ({ wake: wakeState, dim: lastOpacity }),
  };
}
