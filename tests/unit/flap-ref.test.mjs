import test from 'node:test';
import assert from 'node:assert/strict';
import { FlapBoard } from '../../js/flap/engine.js';
import { refRowData } from '../../js/flap/ref-spec.js';
import { buildRefSample, REF_TRAINS } from '../../js/flap/ref-sample.js';
import { DIGIT_PATHS, DIGIT_BOX, pathNumbers } from '../../js/flap/glyphs.js';

test('数字グリフ 0〜9 が箱の内に収まる', () => {
  for (const d of '0123456789') {
    assert.ok(DIGIT_PATHS[d], d);
    const n = pathNumbers(DIGIT_PATHS[d]);
    assert.ok(n.every((v) => v >= 0 && v <= DIGIT_BOX.h), d);
  }
});

test('区画式の静止表示：架空ダイヤが各区画・各行に収まる', () => {
  const spec = buildRefSample(4);
  const b = new FlapBoard(spec, { seed: 1 });
  b.apply(refRowData(spec, REF_TRAINS), { stagger: 0 });
  b.settle();
  assert.deepEqual(b.warnings, []);
  const t = b.text();
  assert.equal(t[0]['s0.h2'], '5');
  assert.equal(t[0]['s0.m1'] + t[0]['s0.m2'], '23');
  assert.equal(t[1]['s1.dest'], '直方');
  assert.equal(t[3]['s2.type'], '急行|');
});
