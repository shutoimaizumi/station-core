/**
 * 長押しの検出（スマートフォン・タブレットで F キーなしに設定メニューを呼び出すため）。
 * 指（マウス）を動かさずに ms ミリ秒押し続けたら handler を呼ぶ。動いた・離した・取り消された場合は呼ばない。
 * 長押しが成立したときは、直後に起きる click を打ち消す（メニューを開いた直後に閉じたり、別の操作にならないように）。
 * ボタン・リンク・入力欄の上の押下は対象外。
 */
export function onLongPress(target, handler, { ms = 700, slop = 14, win = window } = {}) {
  const doc = target.ownerDocument || win.document;
  let timer = 0;
  let start = null;
  let firedAt = 0;
  const clear = () => {
    win.clearTimeout(timer);
    timer = 0;
    start = null;
  };
  const down = (e) => {
    if (e.isPrimary === false || (e.button !== undefined && e.button > 0)) return;
    if (e.target && e.target.closest && e.target.closest('button, a, input, select, textarea, [data-no-longpress]')) return;
    clear();
    start = { x: e.clientX, y: e.clientY };
    timer = win.setTimeout(() => {
      timer = 0;
      firedAt = Date.now();
      handler(e);
    }, ms);
  };
  const move = (e) => {
    if (!start) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > slop) clear();
  };
  const swallowClick = (e) => {
    if (firedAt && Date.now() - firedAt < 800) {
      e.stopPropagation();
      e.preventDefault();
      firedAt = 0;
    }
  };
  // iOS Safari・Android Chrome は長押しでメニュー（選択・コピー）を出すので、この画面では出さない
  const noMenu = (e) => {
    if (e.target && e.target.closest && e.target.closest('input, textarea, select')) return;
    e.preventDefault();
  };
  target.addEventListener('pointerdown', down);
  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', clear);
  target.addEventListener('pointercancel', clear);
  target.addEventListener('pointerleave', clear);
  target.addEventListener('contextmenu', noMenu);
  doc.addEventListener('click', swallowClick, true);
  return () => {
    clear();
    target.removeEventListener('pointerdown', down);
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', clear);
    target.removeEventListener('pointercancel', clear);
    target.removeEventListener('pointerleave', clear);
    target.removeEventListener('contextmenu', noMenu);
    doc.removeEventListener('click', swallowClick, true);
  };
}
