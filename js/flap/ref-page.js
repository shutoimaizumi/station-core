/** 区画式反転フラップ 静止表示（参考写真に近い・暫定）。何も保存しない。LCD・LED には触れない */
import { FlapBoard } from './engine.js';
import { refRowData } from './ref-spec.js';
import { buildRefSample, REF_TRAINS } from './ref-sample.js';
import { RefCanvasRenderer } from './render-ref.js';

const stage = document.getElementById('stage');
const spec = buildRefSample(4);
const board = new FlapBoard(spec, { seed: 1 });
const r = new RefCanvasRenderer(stage, spec, board);
board.apply(refRowData(spec, REF_TRAINS), { stagger: 0 });
board.settle();
board.units.forEach((u) => (u.dirty = true));
r.render();
window.__ref = { board, r, ready: true };
const fit = () => {
  r.resize(stage.clientWidth, stage.clientHeight);
  r.render();
};
addEventListener('resize', fit);
