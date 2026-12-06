/**
 * メニュー（index.html）：駅の選択と各画面へのリンク
 */
import { STATIONS, resolveStation, saveSelectedStation, migrateLegacyStorage, withStation } from '../stations/registry.js';
import { registerOffline } from '../common/offline.js';

registerOffline();

const storage = window.localStorage;
migrateLegacyStorage(storage);
let current = resolveStation(location.search, storage);
if (!current.station || !current.station.available) current = resolveStation('', storage);

const list = document.getElementById('station-list');
const links = [...document.querySelectorAll('a.launch')];
const baseHref = new Map(links.map((a) => [a, a.getAttribute('href')]));

function render() {
  list.textContent = '';
  for (const st of STATIONS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'station-item';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(st.id === current.id));
    b.dataset.station = st.id;
    b.disabled = !st.available;
    const op = document.createElement('span');
    op.className = 'station-op';
    op.textContent = st.operator.ja;
    const nm = document.createElement('span');
    nm.className = 'station-name';
    nm.textContent = `${st.name.ja}駅`;
    const state = document.createElement('span');
    state.className = 'station-state';
    state.textContent = st.available ? (st.id === current.id ? '選択中' : '利用可能') : '準備中';
    b.append(op, nm, state);
    b.addEventListener('click', () => {
      if (!saveSelectedStation(storage, st.id)) return;
      current = resolveStation(`?station=${st.id}`, storage);
      render();
    });
    list.appendChild(b);
  }
  renderEditions();
  const flap = Boolean(current.edition && current.edition.display === 'flap');
  const ed = flap ? current.edition.id : null;
  for (const a of links) {
    let href = baseHref.get(a);
    if (flap && /^(board|display)\.html/.test(href)) {
      // 反転フラップ式の年代：LCD・LED の代わりに反転フラップ式発車標を開く。LED 表示は無い
      a.hidden = /^display\.html/.test(href);
      href = href.replace(/^(board|display)\.html/, 'flap-board.html').replace(/[?&]demo=1/, '');
      a.setAttribute('href', href);
      if (a.classList.contains('launch-demo')) a.hidden = true;
      continue;
    }
    a.hidden = false;
    a.setAttribute('href', withStation(href, current.id, ed));
  }
}

/** 年代の選択（年代が複数ある駅のみ） */
function renderEditions() {
  let box = document.getElementById('edition-list');
  if (!box) {
    box = document.createElement('div');
    box.id = 'edition-list';
    box.className = 'station-list';
    box.setAttribute('role', 'radiogroup');
    box.setAttribute('aria-label', '年代');
    box.style.marginTop = '8px';
    list.after(box);
  }
  box.textContent = '';
  const preview = new URLSearchParams(location.search).get('preview') === '1'; // 承認前の確認用
  const all = current.station && current.station.editions ? current.station.editions : [];
  const eds = all.filter((e) => e.menu !== false || preview || e.id === (current.edition && current.edition.id));
  box.hidden = eds.length < 2;
  if (box.hidden) return;
  for (const e of eds) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'edition-item';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(e.id === (current.edition && current.edition.id)));
    b.dataset.edition = e.id;
    const nm = document.createElement('span');
    nm.className = 'station-name';
    nm.textContent = e.label.ja;
    const state = document.createElement('span');
    state.className = 'station-state';
    state.textContent = e.display === 'flap' ? '反転フラップ式' : 'LCD・LED';
    b.append(nm, state);
    b.addEventListener('click', () => {
      current = resolveStation(`?station=${current.id}&edition=${e.id}`, storage);
      render();
    });
    box.appendChild(b);
  }
}
render();
