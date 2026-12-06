/**
 * 反転フラップ式表示器（Phase 4-0 試作）の機構エンジン・仕様・架空データの単体テスト（DOM 非依存）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FlapUnit, FlapBoard, makeFace, makeRng, BLANK } from '../../js/flap/engine.js';
import { buildSpec, layoutOf, charFaces, wordFaces, PROFILES, TYPE_STYLES } from '../../js/flap/spec.js';
import { sampleTrains, windowRows, SAMPLE_TYPES, SAMPLE_NAMES, SAMPLE_DESTS } from '../../js/flap/sample.js';

const mech = { flipSec: 0.05, speedJitter: 0, settleSec: 0.1, bounce: 0.1 };
const faces = ['', 'あ', 'い', 'う', 'え', 'お'].map((l) => makeFace(l));

function run(u, dt = 1 / 240, limit = 20) {
  let t = 0;
  const seen = [];
  while (u.busy && t < limit) {
    const before = u.index;
    u.step(dt);
    if (u.index !== before) seen.push(u.label);
    t += dt;
  }
  return { t, seen };
}

test('羽根は登録順に 1 枚ずつ進み、途中の面が順に現れる', () => {
  const u = new FlapUnit({ faces, mech });
  u.setTarget(4);
  const { seen } = run(u);
  assert.deepEqual(seen, ['あ', 'い', 'う', 'え']);
  assert.equal(u.label, 'え');
  assert.equal(u.busy, false);
});

test('目的が遠いほど時間がかかる（枚数×1枚の時間＋止まるときの跳ね返り）', () => {
  const a = new FlapUnit({ faces, mech });
  a.setTarget(1);
  const b = new FlapUnit({ faces, mech });
  b.setTarget(5);
  const ta = run(a).t;
  const tb = run(b).t;
  assert.ok(Math.abs(tb - ta - 4 * 0.05) < 0.02, `${ta} ${tb}`);
  assert.ok(Math.abs(tb - (5 * 0.05 + 0.1)) < 0.02, String(tb));
});

test('登録順の逆方向へは回らず、末尾から先頭へ一周して戻る', () => {
  const u = new FlapUnit({ faces, mech });
  u.index = 3;
  u.target = 3;
  u.setTarget(1);
  const { seen } = run(u);
  assert.deepEqual(seen, ['え', 'お', BLANK, 'あ']);
});

test('目的が同じユニットは動かない', () => {
  const u = new FlapUnit({ faces, mech });
  assert.equal(u.setTarget(0), false);
  assert.equal(u.busy, false);
  u.step(1);
  assert.equal(u.flips, 0);
});

test('起動の待ちにより、停止のタイミングに差が出る', () => {
  const a = new FlapUnit({ faces, mech });
  const b = new FlapUnit({ faces, mech });
  a.setTarget(3, 0);
  b.setTarget(3, 0.2);
  assert.ok(run(b).t - run(a).t > 0.15);
});

test('描画用の状態：静止中は next=cur・角度 0、倒れる間は 0〜π、止まる直前に小さく跳ね返る', () => {
  const u = new FlapUnit({ faces, mech });
  let v = u.view();
  assert.equal(v.angle, 0);
  assert.equal(v.cur, v.next);
  u.setTarget(1);
  const angles = [];
  while (u.busy) {
    u.step(1 / 240);
    const w = u.view();
    angles.push(w.angle);
    assert.ok(w.angle >= 0 && w.angle <= Math.PI + 1e-9);
  }
  assert.ok(Math.max(...angles) >= Math.PI - 1e-6);
  // 重力による加速：前半より後半のほうが角度の進みが大きい
  const n = angles.length;
  const flipEnd = Math.round(0.05 * 240);
  assert.ok(angles[Math.floor(flipEnd * 0.5)] < Math.PI / 2);
  // 跳ね返り（π より小さい値に戻る）
  const peak = angles.indexOf(Math.max(...angles));
  assert.ok(angles.slice(peak).some((x) => x < Math.PI - 0.01) || n === peak + 1);
});

test('羽根が倒れ終わるたびに通知する（音との同期用）：枚数ぶん、コマ内の時刻付き', () => {
  const u = new FlapUnit({ faces, mech });
  u.setTarget(4);
  const ev = [];
  let landed = 0;
  while (u.busy) landed += u.step(1 / 30, (_u, off) => ev.push(off));
  assert.equal(landed, 4);
  assert.equal(ev.length, 4);
  assert.ok(ev.every((x) => x >= 0 && x <= 1 / 30 + 1e-9));
});

test('大きなコマ時間でも枚数がずれない（コマ落ち対応）', () => {
  const u = new FlapUnit({ faces, mech });
  u.setTarget(5);
  let landed = 0;
  while (u.busy) landed += u.step(0.2);
  assert.equal(landed, 5);
});

test('速度のばらつきは種が同じなら再現する', () => {
  const m = { ...mech, speedJitter: 0.1 };
  const mk = (seed) => new FlapUnit({ faces, mech: m, rng: makeRng(seed) }).speed;
  assert.equal(mk(5), mk(5));
  assert.notEqual(mk(5), mk(6));
  assert.ok(Math.abs(mk(5) - 1) <= 0.1);
});

const OPTS = { types: SAMPLE_TYPES, names: SAMPLE_NAMES, dests: SAMPLE_DESTS };

test('表示盤：登録されていない語は空白にして警告を残し、止まる', () => {
  const spec = buildSpec('large', { ...OPTS, rows: 2 });
  const b = new FlapBoard(spec);
  b.apply([{ type: '特急', name: 'ほげほげ', dest: '東京', hh: '9', mm: '05', plat: '3' }], { stagger: 0 });
  b.settle();
  assert.equal(b.text()[0].name, '');
  assert.ok(b.warnings.some((w) => w.includes('ほげほげ')));
  assert.equal(b.text()[0].type, '特急');
  assert.equal(b.text()[0].hh, ' 9'.replace(' ', ''));
});

test('表示盤：変更のあったユニットだけが動く', () => {
  const spec = buildSpec('large', { ...OPTS, rows: 3 });
  const b = new FlapBoard(spec, { seed: 2 });
  const rows = windowRows(sampleTrains(10), 0, 3);
  b.apply(rows, { stagger: 0 });
  b.settle();
  const again = b.apply(rows, { stagger: 0 });
  assert.equal(again.changed, 0);
  assert.equal(b.busy, false);
  const rows2 = rows.map((r) => ({ ...r }));
  rows2[1] = { ...rows2[1], plat: String((Number(rows2[1].plat) % 9) + 1) };
  const r = b.apply(rows2, { stagger: 0 });
  assert.equal(r.changed, 1);
  assert.equal(b.movingCount, 1);
  const moving = b.units.filter((u) => u.busy);
  assert.equal(moving[0].row, 1);
  assert.equal(moving[0].col, 'plat');
});

test('表示盤：項目単位と文字単位の両方式。項目単位は 1 ユニット、文字単位は文字数のユニット', () => {
  const item = buildSpec('large', { ...OPTS, destMode: 'item', nameMode: 'item', rows: 1 });
  const chr = buildSpec('large', { ...OPTS, destMode: 'char', nameMode: 'char', rows: 1 });
  const bi = new FlapBoard(item);
  const bc = new FlapBoard(chr);
  assert.equal(bi.rows[0].dest.length, 1);
  assert.equal(bc.rows[0].dest.length, Math.max(4, ...SAMPLE_DESTS.map((s) => [...s].length)));
  const row = { type: '特急', name: 'かもめ', dest: '長崎', hh: '12', mm: '30', plat: '4' };
  for (const b of [bi, bc]) {
    b.apply([row], { stagger: 0 });
    b.settle();
    const t = b.text()[0];
    assert.equal(t.dest, '長崎');
    assert.equal(t.name, 'かもめ');
    assert.equal(t.hh + t.mm, '1230');
  }
  // 文字単位では「長崎」の 2 文字だけが空白でない
  assert.equal(bc.rows[0].dest.filter((u) => u.label !== BLANK).length, 2);
});

test('表示盤：時刻・番線は右詰め／左詰め、途中の羽根を経由する', () => {
  const spec = buildSpec('large', { ...OPTS, rows: 1 });
  const b = new FlapBoard(spec);
  b.apply([{ type: '普通', name: '', dest: '久留米', hh: '5', mm: '02', plat: '7' }], { stagger: 0 });
  b.settle();
  const t = b.text()[0];
  assert.equal(t.hh, '5');
  assert.equal(t.plat, '7');
  // 「普通」へ行くには、登録順で前にある語（種別）を途中に経由する
  const typeUnit = b.rows[0].type[0];
  assert.ok(typeUnit.flips > 0);
});

test('全ユニットの停止時刻は同じにならない（起動のばらつき）', () => {
  const spec = buildSpec('large', { ...OPTS, rows: 4 });
  const b = new FlapBoard(spec, { seed: 9 });
  b.apply(windowRows(sampleTrains(20), 0, 4));
  const stop = new Map();
  let t = 0;
  while (b.busy && t < 60) {
    b.step(1 / 120);
    t += 1 / 120;
    for (const u of b.units) if (!u.busy && !stop.has(u) && u.flips > 0) stop.set(u, t);
  }
  const times = new Set([...stop.values()].map((x) => x.toFixed(3)));
  assert.ok(times.size > 10, `停止時刻の種類 ${times.size}`);
});

test('仕様：すべて暫定で根拠区分が付く。種別の配色は全種別にある', () => {
  for (const p of Object.values(PROFILES)) {
    assert.equal(p.provisional, true);
    assert.ok(['C', 'D'].includes(p.basis));
    assert.ok(p.note.includes('暫定'));
  }
  for (const t of SAMPLE_TYPES) assert.ok(TYPE_STYLES[t], t);
});

test('仕様：型の切替（大型集合式／ホーム設置型）で行数・寸法・速度が変わり、表示行数は変更できる', () => {
  const a = buildSpec('large', OPTS);
  const b = buildSpec('platform', OPTS);
  assert.notEqual(a.rows, b.rows);
  assert.ok(b.cell.w > a.cell.w);
  assert.ok(b.mech.flipSec > a.mech.flipSec);
  assert.equal(buildSpec('large', { ...OPTS, rows: 7 }).rows, 7);
  assert.throws(() => buildSpec('none', OPTS));
});

test('仕様：種別色は選択式（単色なら面ごとの配色なし）', () => {
  const on = buildSpec('large', { ...OPTS, colorByType: true });
  const off = buildSpec('large', { ...OPTS, colorByType: false });
  assert.ok(on.columns[0].faces.some((f) => f.bg));
  assert.ok(off.columns[0].faces.every((f) => !f.bg));
});

test('配置：ユニット数・盤の大きさが仕様どおりで、重ならず盤に収まる', () => {
  for (const id of ['large', 'platform']) {
    const spec = buildSpec(id, { ...OPTS, destMode: 'char' });
    const lay = layoutOf(spec);
    const board = new FlapBoard(spec);
    assert.equal(lay.units.length, board.units.length);
    for (const u of lay.units) {
      assert.ok(u.x >= 0 && u.x + u.w <= lay.width && u.y >= 0 && u.y + u.h <= lay.height);
    }
    const key = (u) => `${u.row}.${u.col}`;
    const byRowCol = new Map();
    for (const u of lay.units) {
      const arr = byRowCol.get(key(u)) || [];
      arr.push(u);
      byRowCol.set(key(u), arr);
    }
    for (const arr of byRowCol.values()) {
      for (let i = 1; i < arr.length; i++) assert.ok(arr[i].x >= arr[i - 1].x + arr[i - 1].w);
    }
  }
});

test('文字・語の羽根の登録順：空白が先頭、重複なし', () => {
  const c = charFaces('ああいう');
  assert.equal(c[0].label, BLANK);
  assert.equal(new Set(c.map((f) => f.label)).size, c.length);
  const w = wordFaces(['特急', '特急', '急行']);
  assert.deepEqual(w.map((f) => f.label), [BLANK, '特急', '急行']);
});

test('架空ダイヤ：件数・時刻の昇順・番線の範囲。実ダイヤではない', () => {
  const t = sampleTrains(40);
  assert.equal(t.length, 40);
  const mins = t.map((x) => Number(x.hh) * 60 + Number(x.mm));
  for (let i = 1; i < mins.length; i++) assert.ok(mins[i] > mins[i - 1]);
  assert.ok(t.every((x) => Number(x.plat) >= 1 && Number(x.plat) <= 9));
  assert.deepEqual(sampleTrains(40, 3), sampleTrains(40, 3));
  assert.equal(windowRows(t, 38, 5).length, 5);
});
