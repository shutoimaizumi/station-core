/**
 * 遠隔の「割り当て」（駅・年代・表示器の種類）の検証と、移動先 URL の作成（DOM 非依存）
 *
 * 異なる駅・年代の設定を混在させないため、駅と年代が実在し、表示器の種類がその年代の表示器と一致するものだけを受け付ける。
 *   反転フラップ式の年代 ↔ 'flap'（flap-board.html）／それ以外の年代 ↔ 'lcd'（board.html）・'led'（display.html）
 */
import { findStation, findEdition, withStation } from '../stations/registry.js';

const PAGE = { lcd: 'board.html', led: 'display.html', flap: 'flap-board.html' };

export function resolveAssign(args) {
  const st = findStation(args.station);
  if (!st || !st.available) return { ok: false, error: 'unknown-station' };
  const ed = findEdition(st, args.edition);
  if (!ed || !ed.available) return { ok: false, error: 'unknown-edition' };
  const flap = ed.display === 'flap';
  if (flap !== (args.display === 'flap')) return { ok: false, error: 'edition-display-mismatch' };
  let href = PAGE[args.display];
  if (args.display === 'lcd' && args.screen && args.screen !== 'auto') href += `?screen=${args.screen}`;
  return { ok: true, url: withStation(href, st.id, ed.id), ctx: `${st.id}@${ed.id}` };
}

/** ページの種類（board / display / flap-board）→ 表示器の種類 */
export function kindOfPage(pathname) {
  const p = String(pathname).split('/').pop();
  return p === 'display.html' ? 'led' : p === 'flap-board.html' ? 'flap' : 'lcd';
}
