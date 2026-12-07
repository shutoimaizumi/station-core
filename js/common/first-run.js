/**
 * 初回アクセス時の案内（列車が未登録のとき、表示画面に「試験用ダイヤで表示」ボタンを出す）
 *
 * ダイヤが未登録の端末（列車なし・実ダイヤなし・実ダイヤを選択していない・利用者が全削除していない）では、
 * 初回アクセス時に試験用ダイヤ（架空）を自動登録する（js/core/demo.js の shouldAutoSeed）。
 * 登録済みのダイヤ・設定・時計は変更しない。自動登録できなかった場合（読込失敗など）はボタンで登録できる。
 * URL に ?demo=1 を付けた場合は、未登録なら自動で登録する（従来どおり）。
 */
import { ensureDemoTimetable, autoSeedDemo, shouldAutoSeed, noAutoDemoKey } from '../core/demo.js';
import { stationStorageKey } from '../stations/registry.js';

export function setupFirstRun(store, { embed = false, station = null, kiosk = false } = {}) {
  if (embed) return;
  const params = new URLSearchParams(location.search);
  const box = document.createElement('div');
  box.className = 'first-run';
  box.hidden = true;
  box.innerHTML = `
    <p class="first-run-title">列車が登録されていません</p>
    <p class="first-run-text">試験用ダイヤ（架空のデータ）を登録して表示できます。<br>実際のダイヤとは関係ありません。</p>
    <div class="first-run-actions">
      <button type="button" class="first-run-btn" data-act="demo">試験用ダイヤで表示する</button>
      <a class="first-run-link" href="${station ? station.link('console.html') : 'console.html'}">旅客案内操作卓を開く</a>
    </div>
    <p class="first-run-err" role="alert"></p>`;
  document.body.appendChild(box);
  const err = box.querySelector('.first-run-err');
  /** 自動登録が終わるまで true：この間は「列車がありません」を出さず、盤面も隠す（登録完了後に発車標を表示する） */
  let pending = false;
  const setPending = (v) => {
    pending = v;
    document.body.classList.toggle('seeding', v);
    sync();
  };

  async function load() {
    err.textContent = '';
    try {
      await ensureDemoTimetable(store, undefined, station && station.profile ? station.profile.sampleUrl : undefined);
    } catch (e) {
      err.textContent = `試験用ダイヤを読み込めませんでした（${e.message}）。`;
    }
  }
  box.querySelector('[data-act="demo"]').addEventListener('click', (e) => {
    e.stopPropagation();
    load();
  });
  box.addEventListener('click', (e) => e.stopPropagation());

  const sync = () => {
    const st = store.state;
    // 常設表示（キオスク）・実ダイヤ表示中は出さない（実ダイヤで列車がない時間帯に試験用ダイヤを勧めない）
    box.hidden = pending || kiosk || st.settings.kiosk || st.dataMode === 'real' || st.trains.length > 0;
  };
  store.subscribe(sync);
  sync();
  const storageKey = station && station.id ? stationStorageKey(station.id, station.editionId) : '';
  const declined = () => Boolean(storageKey && window.localStorage.getItem(noAutoDemoKey(storageKey)));
  const sampleUrl = station && station.profile ? station.profile.sampleUrl : undefined;
  // 初回アクセス（ダイヤ未登録）：登録が終わるまで案内を出さない。読込が長引いても 8 秒で案内に切り替える
  if (shouldAutoSeed(store.state, declined())) {
    setPending(true);
    const guard = setTimeout(() => setPending(false), 8000);
    const done = () => {
      clearTimeout(guard);
      setPending(false);
    };
    const run = params.get('demo') === '1' ? ensureDemoTimetable(store, undefined, sampleUrl) : autoSeedDemo(store, { storage: window.localStorage, storageKey, url: sampleUrl });
    run.then(done, (e) => {
      err.textContent = `試験用ダイヤを読み込めませんでした（${e.message}）。`;
      done();
    });
  } else if (params.get('demo') === '1') load();
}
