/**
 * 反転フラップ式の再現性の比較（試作画面）。現行の描画（ref-spec / render-ref）をそのまま使い、
 * 色・種別配色・機構の値だけを案ごとに差し替えて並べる。flap-board.html（公開中）には何も影響しない。何も保存しない。
 * 案の値は調査に基づく事実ではない（docs/07 の 11 章：調査では書体・羽根の色・動きの数値は確認できていない）。
 */
import { FlapBoard } from './engine.js';
import { refRowData, buildRefSpec, REF_COLORS, TYPE_FACE_STYLES } from './ref-spec.js';
import { REF_SECTIONS, REF_TRAINS } from './ref-sample.js';
import { RefCanvasRenderer } from './render-ref.js';

const VARIANTS = [
  { id: 'v0', title: '現行（比較の基準）', desc: '公開中の flap-board.html と同じ値。' },
  {
    id: 'v1', title: '案1：羽根を中立の黒・文字を白寄りに',
    desc: '緑がかった黒を、より中立な黒へ。文字の白さと羽根のコントラストを上げる。',
    colors: { flap: '#171917', flapText: '#f3f3ee', panel: '#0a0c0b' },
  },
  {
    id: 'v2', title: '案2：継ぎ目・仕切りの陰影を強め、動きに揺らぎを足す',
    desc: '羽根の合わせ目と仕切りの明暗差を大きく。回転は羽根ごとの速度のばらつき・起動のずれ・着地の跳ね返りを増やす。',
    colors: { seam: '#010202', partitionEdge: 'rgba(190,198,190,0.5)', partition: '#070a08' },
    mech: { speedJitter: 0.14, startSpreadSec: 0.7, bounce: 0.24, settleSec: 0.14 },
  },
  {
    id: 'v3', title: '案3：種別の配色を落ち着いた色調に（経年した印刷面）',
    desc: '特急・急行・快速の地色を彩度低めに。真っ白・真っ赤を避け、使い込んだ印刷面の質感に寄せる。',
    typeStyles: {
      快速: { bg: '#d9d6c6', fg: '#1b1d1c', two: true },
      急行: { bg: '#d9d6c6', fg: '#9c2a2d', two: true },
      特急: { bg: '#9c2a2d', fg: '#f1e9dc', two: true },
      寝台特急: { bg: '#6e1d24', fg: '#f1e9dc', two: true },
    },
    colors: { flapText: '#e6e6dc' },
  },
];

const NEXT = {
  s0: [
    { type: '特急', name: 'かもめ', num: 3, dep: '6:48', dest: '長崎', plat: 5 },
    { type: '急行', name: '', num: 0, dep: '7:02', dest: '大牟田', plat: 4 },
    { type: '特急', name: 'あかつき', num: 1, dep: '7:20', dest: '西鹿児島', plat: 3 },
    { type: '急行', name: 'ありあけ', num: 2, dep: '7:41', dest: '熊本', plat: 4 },
  ],
  s1: [
    { type: '快速', name: '', num: 0, dep: '6:20', dest: '直方', plat: 6 },
    { type: '普通', name: '', num: 0, dep: '6:34', dest: '久留米', plat: 2 },
    { type: '普通', name: '', num: 0, dep: '6:50', dest: '荒尾', plat: 2 },
    { type: '快速', name: '', num: 0, dep: '7:05', dest: '大牟田', plat: 6 },
  ],
  s2: [
    { type: '急行', name: 'ありあけ', num: 1, dep: '6:55', dest: '博多', plat: 8 },
    { type: '特急', name: 'かもめ', num: 4, dep: '7:08', dest: '門司港', plat: 7 },
    { type: '特急', name: 'あかつき', num: 2, dep: '7:30', dest: '大阪', plat: 7 },
    { type: '急行', name: '', num: 0, dep: '7:45', dest: '小倉', plat: 8 },
  ],
};

const grid = document.getElementById('grid');
const cells = VARIANTS.map((v) => {
  const el = document.createElement('div');
  el.className = 'cell';
  el.innerHTML = `<h2>${v.title}</h2><div class="st"></div><p>${v.desc}</p>`;
  grid.appendChild(el);
  const stage = el.querySelector('.st');
  const spec = buildRefSpec({ sections: REF_SECTIONS, rows: 4, typeStyles: v.typeStyles, mech: v.mech });
  spec.colors = { ...REF_COLORS, ...(v.colors || {}) };
  const board = new FlapBoard(spec, { seed: 1 });
  const renderer = new RefCanvasRenderer(stage, spec, board);
  board.apply(refRowData(spec, REF_TRAINS), { stagger: 0 });
  board.settle();
  board.units.forEach((u) => (u.dirty = true));
  return { v, spec, board, renderer, stage, raf: 0, last: 0 };
});

function fitAll() {
  for (const c of cells) {
    c.renderer.resize(c.stage.clientWidth, c.stage.clientHeight);
    c.renderer.render();
  }
}
addEventListener('resize', fitAll);
fitAll();

function loop(c, ts) {
  c.raf = 0;
  const dt = Math.min(0.1, Math.max(0, (ts - c.last) / 1000));
  c.last = ts;
  c.board.step(dt, () => {});
  c.renderer.render();
  if (c.board.busy) c.raf = requestAnimationFrame((t) => loop(c, t));
}

let flip = false;
document.getElementById('go').addEventListener('click', () => {
  flip = !flip;
  for (const c of cells) {
    c.board.apply(refRowData(c.spec, flip ? NEXT : REF_TRAINS), {});
    if (!c.raf) {
      c.last = performance.now();
      c.raf = requestAnimationFrame((t) => loop(c, t));
    }
  }
});
window.__lab = { cells, ready: true };
