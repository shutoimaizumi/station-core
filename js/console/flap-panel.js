/**
 * 操作卓「フラップ発車標」タブ（1974年国鉄博多駅の年代）
 *
 * 反転フラップ式発車標の表示設定（区画・行数・回転速度・動作音の音源）を操作卓から一元管理する。
 * 設定は端末ごとの表示設定（js/flap/prefs.js）に保存し、開いている発車標へ storage イベントで届ける。
 * 列車の操作（遅延・運休・番線・行先・状態）は「列車操作」タブ（状態は store.update 経由）。
 * 動作音の有効化はブラウザの制限により、発車標の画面での利用者の操作が必要。
 */
import { SECTIONS_1974 } from '../flap/hakata1974.js';
import { loadPrefs, savePrefs } from '../flap/prefs.js';
import { listSounds } from '../audio/library.js';

export function initFlapPanel({ store, log, esc }) {
  const $ = (id) => document.getElementById(id);
  let prefs = loadPrefs(localStorage);

  $('fl-secs').innerHTML = SECTIONS_1974.map(
    (s) => `<label><input type="checkbox" data-sec="${s.id}">${esc(s.title)}（${esc(s.note)}）</label>`,
  ).join('');

  function save(msg) {
    savePrefs(localStorage, prefs);
    log('fl-log', msg || '発車標へ反映しました。');
  }
  function show() {
    for (const c of document.querySelectorAll('#fl-secs input')) c.checked = prefs.sections.includes(c.dataset.sec);
    $('fl-rows').value = String(prefs.rows);
    $('fl-speed').value = String(prefs.speed);
    $('fl-snd-on').checked = prefs.soundOn;
    const sel = $('fl-snd');
    if ([...sel.options].some((o) => o.value === prefs.sound)) sel.value = prefs.sound;
  }

  async function refreshSounds() {
    let list = [];
    try {
      list = await listSounds();
    } catch {
      list = [];
    }
    $('fl-snd').innerHTML = `<option value="">なし（無音）</option>${list.map((s) => `<option value="${esc(s.id)}">${esc(s.name || s.id)}</option>`).join('')}`;
    show();
  }

  $('fl-secs').addEventListener('change', () => {
    const ids = [...document.querySelectorAll('#fl-secs input')].filter((c) => c.checked).map((c) => c.dataset.sec);
    if (!ids.length) {
      log('fl-log', '区画を 1 つ以上選んでください。', 'err');
      return show();
    }
    if (ids.length > 5) return show();
    prefs = { ...prefs, sections: SECTIONS_1974.map((s) => s.id).filter((x) => ids.includes(x)) };
    save();
  });
  $('fl-rows').addEventListener('change', (e) => {
    prefs = { ...prefs, rows: Number(e.target.value) };
    save();
  });
  $('fl-speed').addEventListener('change', (e) => {
    prefs = { ...prefs, speed: Number(e.target.value) };
    save();
  });
  $('fl-snd').addEventListener('change', (e) => {
    prefs = { ...prefs, sound: e.target.value };
    save(e.target.value ? '動作音の音源を変更しました。' : '動作音は無音にしました。');
  });
  $('fl-snd-on').addEventListener('change', (e) => {
    prefs = { ...prefs, soundOn: e.target.checked };
    save(e.target.checked ? '動作音を使う設定にしました（発車標の画面で「動作音」ボタンを押すと有効になります）。' : '動作音を使わない設定にしました。');
  });
  addEventListener('storage', (e) => {
    if (e.key && e.key.includes('flap:prefs')) {
      prefs = loadPrefs(localStorage);
      show();
    }
  });

  return {
    render() {
      prefs = loadPrefs(localStorage);
      show();
      refreshSounds();
    },
  };
}
